// One WalletConnect SignClient for every chain that pairs directly, on storage
// of its own.
//
// AppKit runs a second WalletConnect core for Solana. Left on the default
// "wc@2:core" prefix both cores share one keychain and subscribe to the same
// topics, so a response can reach the instance that can't decrypt it — which
// surfaces as "onRelayMessage() -> failed to process an inbound message" and a
// signature that never arrives.

import { SignClient } from "@walletconnect/sign-client";
import { KeyValueStorage } from "@walletconnect/keyvaluestorage";
import { ResilientStorage } from "./resilient-storage";
import {
  disableRelayProxy,
  enableRelayProxy,
  isRelayProxyEnabled,
} from "./relay-proxy";
import { isMobileBrowser } from "../platform";
import { isWcDebug, wcLog } from "./wc-debug";
import { BLOCKED_NETWORK_HELP, PROPOSAL_EXPIRED_HELP } from "./network-help";

// Changing this orphans existing sessions: they live under the old prefix.
const STORAGE_PREFIX = "settu";

// A relay that accepts the WebSocket but cannot carry a message, or that the
// network blocks outright, leaves connect() pending forever rather than
// rejecting. Bounded so it surfaces as an error.
//
// The direct attempt is kept short because a blocked carrier never answers,
// and we have the proxy to fall back to. The proxied attempt gets longer: it
// is the last resort, and it adds a hop.
const DIRECT_TIMEOUT_MS = 10_000;
const PROXY_TIMEOUT_MS = 20_000;

const UNREACHABLE_MESSAGE = `Couldn't reach the wallet connection network. ${BLOCKED_NETWORK_HELP}`;

let clientPromise: ReturnType<typeof SignClient.init> | null = null;

type Client = Awaited<ReturnType<typeof SignClient.init>>;

class RelayTimeoutError extends Error {
  constructor() {
    super(UNREACHABLE_MESSAGE);
    this.name = "RelayTimeoutError";
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new RelayTimeoutError()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Drops the shared client and shuts its socket for good.
 *
 * Only forgetting it isn't enough. A forgotten client keeps its socket, and on
 * the next network change (switching to Wi-Fi, say) WalletConnect reconnects it.
 * It then shares storage and topics with the fresh client, and can take the
 * wallet's approval meant for that one, which the user sees as an approval
 * that never lands.
 */
function discardClient(): void {
  const dead = clientPromise;
  clientPromise = null;
  dead
    ?.then(async (client) => {
      const relayer = client.core.relayer as unknown as {
        transportOpen: (...args: unknown[]) => Promise<void>;
      };
      // Reconnects go through transportOpen; make it a no-op on this one.
      relayer.transportOpen = async () => {};
      await client.core.relayer.transportClose();
    })
    .catch(() => {});
}

// Where the wallet sends the user back. It has to be the page holding the
// pairing: the origin alone is the landing page, and returning there tears
// down the /app screen waiting for the response. Read per connect, because the
// client outlives the page it was created on.
function returnTarget(): string {
  if (typeof window === "undefined") return "https://settu.xyz";
  return `${window.location.origin}${window.location.pathname}`;
}

async function attempt<T>(
  propose: (client: Client) => Promise<T>,
  ms: number,
): Promise<T> {
  wcLog(`connect attempt via ${isRelayProxyEnabled() ? "proxy" : "direct"} (${ms / 1000}s)`);
  try {
    const client = await withTimeout(getSignClient(), ms);
    client.metadata.redirect = { native: "", universal: returnTarget() };
    wcLog(`client ready, return to ${returnTarget()}`);
    const result = await withTimeout(propose(client), ms);
    wcLog("pairing uri ready");
    return result;
  } catch (error) {
    wcLog(`attempt failed: ${(error as Error)?.message ?? error}`);
    discardClient();
    throw error;
  }
}

export interface ProposalExpiry {
  /** Rejects once the pairing proposal lapses. Never resolves. */
  expired: Promise<never>;
  dispose: () => void;
}

/**
 * Watches for the pairing proposal lapsing.
 *
 * A proposal has its own lifetime, shorter than our approval timeout. Once it
 * passes, the wallet's approval has nothing to land on and the screen simply
 * stops — the failure every phone report described, and an unhandled
 * "Proposal expired" rejection in the console. Racing this makes it a clear,
 * retryable error at the moment it actually dies.
 *
 * Mirrors watchSheetDismissal in appkit.ts.
 */
export function watchProposalExpiry(): ProposalExpiry {
  let dispose = () => {};
  const expired = new Promise<never>((_resolve, reject) => {
    getSignClient()
      .then((client) => {
        // No wcLog here: the debug block in getSignClient already traces
        // proposal_expire, and logging twice muddles the phone trace this
        // exists to make readable.
        const onExpire = () => reject(new Error(PROPOSAL_EXPIRED_HELP));
        client.on("proposal_expire", onExpire);
        dispose = () => client.off("proposal_expire", onExpire);
      })
      .catch(() => {
        // No client means the caller already failed for a better reason.
      });
  });
  return { expired, dispose };
}

/**
 * Pairs through the shared client, bounded, and drops that client if it fails.
 *
 * Which transport is tried first depends on the device, because the failure
 * modes differ — see pairProxyFirst. Either way the winning choice is
 * remembered, so later page loads and reconnects start there.
 */
export async function createPairing<T>(
  propose: (client: Client) => Promise<T>,
): Promise<T> {
  if (isRelayProxyEnabled()) return attempt(propose, PROXY_TIMEOUT_MS);
  if (isMobileBrowser()) return pairProxyFirst(propose);
  return pairDirectFirst(propose);
}

/**
 * Phones: proxy first, direct only if our proxy is the thing that's down.
 *
 * Switching on a failed *pairing* was never enough. The reported failure
 * happens after pairing succeeds: the user leaves for their wallet, the
 * backgrounded tab drops its socket, and the reconnect hits
 * ERR_NAME_NOT_RESOLVED because the carrier won't resolve the relay. By then
 * createPairing has long returned, so nothing is left to catch it and the
 * proposal simply expires.
 *
 * Opening on the proxy removes that: this page loaded from our own origin, so
 * that host demonstrably resolves on this connection, and the reconnect uses
 * the same address as the first socket. It also skips the 10s direct timeout
 * that every blocked phone used to pay.
 */
async function pairProxyFirst<T>(
  propose: (client: Client) => Promise<T>,
): Promise<T> {
  enableRelayProxy();
  try {
    return await attempt(propose, PROXY_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof RelayTimeoutError)) throw error;
    // Our proxy, not the carrier. Direct still works for most phones, so fall
    // back rather than make a Vercel outage a total mobile outage.
    disableRelayProxy();
    wcLog("proxy timed out: falling back to direct");
    return attempt(propose, DIRECT_TIMEOUT_MS);
  }
}

/** Desktop: unchanged. Extensions and broadband mean direct nearly always wins. */
async function pairDirectFirst<T>(
  propose: (client: Client) => Promise<T>,
): Promise<T> {
  try {
    return await attempt(propose, DIRECT_TIMEOUT_MS);
  } catch (error) {
    // Only a timeout points at a blocked network; a rejection is something
    // else, and routing around it would hide it.
    if (!(error instanceof RelayTimeoutError)) throw error;
    enableRelayProxy();
    wcLog("direct timed out: switching this device to the proxy");
    return attempt(propose, PROXY_TIMEOUT_MS);
  }
}

export function getSignClient() {
  if (!clientPromise) {
    const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
    if (!projectId) {
      throw new Error("NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is missing");
    }
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://settu.xyz";
    clientPromise = SignClient.init({
      projectId,
      customStoragePrefix: STORAGE_PREFIX,
      // The default storage, reopened if iOS Safari drops its IndexedDB
      // connection while the user is away signing (resilient-storage.ts).
      storage: new ResilientStorage(() => new KeyValueStorage()),
      metadata: {
        name: "Settu",
        description: "Convert USDC to your bank account in minutes.",
        url: origin,
        icons: [`${origin}/icons/icon-192.png`],
        // Without this the wallet has no way to hand its response back: the
        // user approves, the wallet reports success, and the signature is
        // dropped on the relay. Confirmed against Freighter on mobile.
        // Refreshed before every connect; see attempt().
        redirect: { native: "", universal: returnTarget() },
      },
    });
    if (isWcDebug()) {
      void clientPromise
        .then((client) => {
          const relayer = client.core.relayer;
          relayer.on("relayer_connect", () => wcLog("relayer connected"));
          relayer.on("relayer_disconnect", () => wcLog("relayer disconnected"));
          relayer.on("relayer_message", (m: { topic?: string }) =>
            wcLog(`message in on ${m?.topic?.slice(0, 8) ?? "?"}`),
          );
          client.on("session_connect", () => wcLog("session_connect event"));
          client.on("proposal_expire", () => wcLog("proposal expired"));
        })
        .catch(() => {});
    }
  }
  return clientPromise;
}

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  FormCard,
  type GasFeeOptions,
  type OfframpSourceChainKey,
} from "@/components/FormCard";
import { AgentPanel } from "@/components/AgentPanel";
import { Header } from "@/components/Header";
import { ProgressSteps } from "@/components/ProgressSteps";
import { RecentTransactionsTable } from "@/components/RecentTransactionsTable";
import { RightPanel, type PlatformStats } from "@/components/RightPanel";
import { PlatformStatsCard } from "@/components/PlatformStatsCard";
import { OnrampPanel } from "@/components/OnrampPanel";
import { useStellarWallet } from "@/hooks/useStellarWallet";
import { useWalletBar } from "@/components/app/WalletBar";
import { useActiveWallet } from "@/components/app/ActiveWallet";
import { Keypair } from "@solana/web3.js";
import {
  EVM_SOURCE_CHAINS,
  isCctpBridgeChain,
  type EvmChainKey,
} from "@/lib/cctp/evm-chains";
import { TransactionStorage, Transaction } from "@/lib/transaction-storage";
import { ErrorToast } from "@/components/ErrorToast";
import { driveBridgeTransfer } from "@/lib/offramp/bridge-stream";
import {
  TransactionProgressModal,
  type OfframpStep,
} from "@/components/TransactionProgressModal";
import { createOnrampOrder } from "@/lib/onramp/client";
import type { ResolvedOnrampOrder } from "@/lib/offramp/agent-onramp-resolver";
import type { OnrampKycInput } from "@/lib/onramp/kyc";
import * as StellarSdk from "@stellar/stellar-sdk";
import { closeSheet } from "@/lib/wallet/appkit";
import { isMobileBrowser } from "@/lib/platform";
import { sourceChainOptions } from "@/lib/offramp/source-chain-options";
import {
  isOnrampChainEnabled,
  parseDeliveryChain,
  type OnrampDeliveryChain,
} from "@/lib/onramp/delivery-chains";
import { raceBurnAgainstRecovery } from "@/lib/offramp/burn-race";
import { transfersAwaitingBurn } from "@/lib/offramp/resume-burn";
import { friendlyOrderError } from "@/lib/offramp/paycrest-order-errors";

/** Run a promise with a timeout. Rejects with a clear message on expiry. */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms / 1000}s`)),
      ms,
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Wait for a wallet signature, but not forever.
 *
 * Mobile WalletConnect (Freighter iOS in particular) can silently drop the
 * wallet's response over the relay: the user approves, the wallet stays
 * foregrounded, and back in the browser `signTransaction` never settles —
 * the underlying WalletConnect request only rejects at its ~5-minute expiry,
 * and until then the progress modal has no way out. Cap it ourselves with an
 * actionable message. (The `redirect` metadata added to the kit's WC config
 * is the real fix for the drop; this is the backstop for when it still
 * happens.)
 */
async function signWithTimeout(
  sign: () => Promise<string>,
  ms = 150_000,
): Promise<string> {
  try {
    return await withTimeout(sign(), ms, "Wallet signature");
  } catch (err: any) {
    if (/timed out/i.test(err?.message || "")) {
      throw new Error(
        "We didn't hear back from your wallet. If you approved it, the transaction may still go through — check your recent transactions in a minute. Otherwise close this and try again (a desktop browser is more reliable for this step).",
      );
    }
    throw err;
  }
}

// Not everything thrown is an Error — a WalletConnect/RPC rejection can be a
// bare object, and `.message` is then undefined, which renders the failure
// modal with no explanation at all. Always produce something readable.
function describeError(error: unknown): string {
  const message = (error as { message?: unknown })?.message;
  if (typeof message === "string" && message.trim()) return message;
  if (typeof error === "string" && error.trim()) return error;

  // A thrown Error with no message would otherwise reach the user as a blank
  // modal. Full detail goes to the console; the UI gets a code at most, since
  // stack frames are minified here and mean nothing to whoever is reading.
  console.error("[offramp] failure with no message", error);
  const code = (error as { code?: unknown })?.code;
  return code === undefined
    ? "Something went wrong and the wallet gave no reason. Please try again."
    : `The wallet returned an error (code ${String(code)}). Please try again.`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(
      value,
      (_key, v) => (typeof v === "bigint" ? v.toString() : v),
      2,
    );
  } catch {
    return String(value);
  }
}

function decodeTxResultCode(errorResultXdr?: string): string | null {
  if (!errorResultXdr) return null;
  try {
    const txResult = StellarSdk.xdr.TransactionResult.fromXDR(
      errorResultXdr,
      "base64",
    );
    const txCode = txResult.result().switch().name;
    const opResults = txResult.result().results();
    const firstOpCode =
      opResults && opResults.length > 0
        ? opResults[0]?.tr()?.switch()?.name
        : undefined;
    return firstOpCode ? `${txCode}/${firstOpCode}` : txCode;
  } catch {
    return null;
  }
}

function formatSorobanError(payload: any): string {
  if (!payload) return "Unknown Soroban error";
  const txCode = decodeTxResultCode(payload.errorResultXdr);
  const status = payload.status ? `status=${payload.status}` : null;
  const code = txCode ? `txCode=${txCode}` : null;
  const message =
    payload.error?.message ||
    payload.errorResult?.message ||
    payload.detail ||
    null;
  const raw = safeJson(payload);
  return [status, code, message, `raw=${raw}`].filter(Boolean).join(" | ");
}

/**
 * Submit a signed Soroban XDR via the server route and return the broadcast
 * tx hash as soon as the RPC accepts it (status PENDING or already SUCCESS).
 * Throws only on a genuine submit failure — an ERROR/TRY_AGAIN_LATER status,
 * a missing hash, or a network error.
 *
 * Confirmation is deliberately a SEPARATE step (`confirmSoroban`): a caller
 * that must not strand an on-chain effect — the CCTP burn, whose mint
 * recipient is fixed at burn time and can never be redirected — can persist
 * the hash and register the transfer BEFORE waiting for confirmation, so a
 * slow Soroban RPC that times out the poll can't orphan a burn that actually
 * landed. (A real incident: a burn confirmed on-chain, the 90s poll timed
 * out, the flow threw before registering, and ~10 USDC was stuck — burned
 * but with nothing to ever mint it.)
 */
// Generous on purpose. Aborting this request does NOT cancel anything: the
// signed burn may already be at the RPC, and once it lands it is irreversible
// and its mint recipient can never be redirected. A tight deadline here
// doesn't protect the user, it just makes the client give up on a transfer
// that is still going through — which is how a burn ends up with nothing
// recorded against it. 15s sat too close to a slow-but-fine submit under RPC
// load, and the failure it produced was the expensive kind.
const SUBMIT_TIMEOUT_MS = 60_000;

async function submitSoroban(signedXdr: string): Promise<string> {
  const submitAbort = new AbortController();
  const submitTimer = setTimeout(() => submitAbort.abort(), SUBMIT_TIMEOUT_MS);
  let submitResponse: Response;
  try {
    submitResponse = await fetch("/api/offramp/bridge/submit-soroban", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: submitAbort.signal,
      body: JSON.stringify({ signedXdr }),
    });
  } catch (fetchErr: any) {
    if (fetchErr?.name === "AbortError") {
      // Deliberately does not say "try again". By this point the wallet has
      // signed and the transaction may well have broadcast; retrying burns a
      // second time. Recovery re-registers anything that landed without
      // being recorded — from this order's own status poll within seconds,
      // and from the sweep as a backstop — so the honest instruction is to
      // wait and check, not to repeat the transfer.
      throw new Error(
        "We lost contact while submitting your transfer. It may still have gone through, " +
          "so do NOT retry — that could send your USDC twice. Check History in a few minutes; " +
          "if it hasn't appeared, contact support with your wallet address and we'll recover it.",
      );
    }
    throw new Error(`Submit transaction network error: ${fetchErr.message}`);
  } finally {
    clearTimeout(submitTimer);
  }

  const submitPayload = await submitResponse.json().catch(() => ({}));
  if (!submitResponse.ok) {
    throw new Error(
      submitPayload?.error ||
        `Soroban transaction error: ${formatSorobanError(submitPayload?.details || submitPayload)}`,
    );
  }
  if (!submitPayload?.hash) {
    throw new Error(`Soroban submit missing hash: ${safeJson(submitPayload)}`);
  }
  if (
    submitPayload.status !== "SUCCESS" &&
    submitPayload.status !== "PENDING"
  ) {
    throw new Error(
      `Transaction not confirmed (status: ${submitPayload?.status}). ` +
        (submitPayload?.error || "Please try again."),
    );
  }
  return submitPayload.hash as string;
}

type SorobanConfirmation = "confirmed" | "failed" | "timeout";

/**
 * Poll the lightweight tx-status endpoint until a submitted Soroban tx is
 * confirmed. RETURNS the outcome rather than throwing on timeout, so the
 * caller decides what a timeout means: for an already-registered burn it's
 * just "still bridging" (the SSE stream + daily cron will finish the mint,
 * and the payout poll is the real completion signal), not a failed offramp.
 */
async function confirmSoroban(txHash: string): Promise<SorobanConfirmation> {
  const maxPollAttempts = 30; // 30 × 3s = 90s
  for (let i = 0; i < maxPollAttempts; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const statusRes = await fetch(`/api/offramp/bridge/tx-status/${txHash}`);
    const statusData = await statusRes.json().catch(() => ({}));
    if (statusData?.status === "SUCCESS") return "confirmed";
    if (statusData?.status === "FAILED") return "failed";
    // NOT_FOUND — keep polling
  }
  return "timeout";
}

/**
 * Submit + wait for confirmation, throwing on anything but success. Used for
 * the pre-burn approve tx, where there's no permanent-strand risk (nothing
 * is burned yet) and the caller re-checks the allowance afterwards anyway.
 */
async function submitAndConfirmSoroban(signedXdr: string): Promise<string> {
  const hash = await submitSoroban(signedXdr);
  const outcome = await confirmSoroban(hash);
  if (outcome === "failed") {
    throw new Error(
      "Transaction failed on-chain. Your wallet was not debited.",
    );
  }
  if (outcome === "timeout") {
    throw new Error(
      "Transaction was not confirmed within 90s. It may have expired. Your wallet was likely not debited.",
    );
  }
  return hash;
}

/**
 * Registers a confirmed on-chain burn/transfer so the backend can attest+mint
 * it — the only link between "funds left the wallet" and "USDC actually
 * reaches Paycrest's receive address". A burn with no successful registration
 * is cryptographically stuck: Circle will attest it, but nothing ever submits
 * the mint, and the mint recipient is fixed at burn time — it can't be
 * redirected or re-burned onto a fresh order. This happened for real (twice):
 * a user's 9 USDC burned on Stellar but never registered, discovered only
 * when Paycrest's order sat at "initiated" with the user's bank never paid.
 *
 * Two layers of defense, in order:
 * 1. Retry `fetch` a few times (the server route is idempotent — see
 *    register-transfer/route.ts — so retrying after an ambiguous failure,
 *    e.g. the first attempt actually succeeded but the response never
 *    arrived, can't corrupt an already-advancing transfer).
 * 2. `navigator.sendBeacon`, fired the INSTANT the tab is backgrounded —
 *    not only as a last resort after every retry fails. The confirmed
 *    real-world failure mode here is mobile: the user switches to their
 *    wallet app to approve, and the OS suspends the tab's JS mid-`await`
 *    before a failing fetch's own catch block ever gets to run — so the
 *    old "beacon only after retries exhaust" fallback never fired at all.
 *    `visibilitychange`/`pagehide` are the standard way to flush something
 *    reliably at the exact moment a tab may be about to die, which is
 *    exactly the moment the user just left it to go sign in their wallet.
 *
 * Never throws — this must not block the rest of the offramp flow (the SSE
 * stream open + status polling that follow), same as the fire-and-forget
 * intent of the code this replaces.
 *
 * Server-side backstop: `reconcileUnregisteredBurns` (Stellar only, see
 * burn-backstop.ts) independently re-derives an unregistered burn from
 * on-chain history and registers it — wired into a frequent external sweep
 * (see the GitHub Actions workflow), not just the once-daily onramp cron.
 */
async function registerWithBeaconFallback(
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<void> {
  let beaconSent = false;
  const flushBeacon = () => {
    if (beaconSent) return;
    beaconSent = true;
    try {
      navigator.sendBeacon?.(
        endpoint,
        new Blob([JSON.stringify(payload)], { type: "application/json" }),
      );
    } catch {
      // Nothing more we can do client-side — the frequent server-side sweep
      // (see above) is the remaining backstop for a Stellar source.
    }
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") flushBeacon();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", flushBeacon);

  try {
    const attempts = 3;
    const delaysMs = [1000, 3000];
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) return;
      } catch {
        // network error — fall through to retry/backoff below
      }
      if (i < delaysMs.length) {
        await new Promise((resolve) => setTimeout(resolve, delaysMs[i]));
      }
    }
    // Every plain attempt failed and the tab never hid — last resort.
    flushBeacon();
  } finally {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", flushBeacon);
  }
}

async function registerBridgeTransfer(payload: {
  burnTxHash: string;
  mintRecipient: string;
  amount: string;
  paycrestOrderId: string;
  /**
   * Who signed the burn, as a FALLBACK for attribution only.
   *
   * The server prefers Horizon's source_account, which is cryptographic
   * proof and can't be forged by a modified client. But that lookup has a
   * 5s timeout and public Horizon regularly takes longer, and when it
   * returns null this field was absent — so `attributed` came out falsy and
   * the permanent history record was silently never written. The transfer
   * still bridged and paid out; it just vanished from the user's History
   * and produced no completion notification.
   *
   * Unverified by definition, so the server only falls back to it when the
   * chain lookup fails, which keeps the anti-spoofing intent intact.
   */
  connectedAddress?: string;
}): Promise<void> {
  return registerWithBeaconFallback(
    "/api/offramp/bridge/register-transfer",
    payload,
  );
}

/**
 * The EVM-source equivalent of registerBridgeTransfer above. Generic over the
 * endpoint: CCTP-bridge chains register at /register-transfer (which drives
 * the same attest/mint state machine), Base's direct transfer at
 * /base-direct-register (record-only).
 */
async function registerEvmTransfer(
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<void> {
  return registerWithBeaconFallback(endpoint, payload);
}

/**
 * Asks the server for this order's burn while the page waits on the wallet
 * (see burn-race.ts and the status route's `awaitingBurn`). Null means not
 * found yet, including when the request itself fails.
 */
function checkServerForBurn(orderId: string): () => Promise<string | null> {
  return async () => {
    const res = await fetch(
      `/api/offramp/paycrest/order/${encodeURIComponent(orderId)}?awaitingBurn=1`,
    );
    if (!res.ok) return null;
    const payload = await res.json().catch(() => null);
    return typeof payload?.data?.burnTxHash === "string"
      ? payload.data.burnTxHash
      : null;
  };
}

// The wallet normally answers within seconds; give it that long before the
// server starts looking, then look on every return to the page and on a
// steady interval.
const BURN_RACE_TIMING = { firstCheckAfterMs: 20_000, intervalMs: 10_000 };

export interface StellarampDashboardProps {
  /** Which surface to open on; the app shell routes give one per URL. */
  readonly initialMode?: "offramp" | "onramp" | "agent";
  /**
   * Render only the working surface — no page chrome, header or mode tabs —
   * because the app shell (sidebar + top bar) now provides those.
   */
  readonly embedded?: boolean;
}

const SOURCE_CHAIN_KEY = "settu:offramp-source-chain";

export function StellarampDashboard({
  initialMode = "offramp",
  embedded = false,
}: StellarampDashboardProps = {}) {
  const router = useRouter();
  const {
    wallet,
    isConnected,
    isConnecting,
    connect,
    disconnect,
    signTransaction,
  } = useStellarWallet();

  // Parallel, independent non-Stellar wallet paths — EVM (EIP-6963 /
  // WalletConnect) and Solana (Wallet Standard). Only one wallet of the three
  // is ever connected at a time; switching the source-chain dropdown tears
  // the others down (see handleSourceChainChange).
  // Shared with the whole app shell (see ActiveWallet.tsx), so the wallet and
  // the chosen source chain survive leaving this screen. Onramp shares the
  // same choice when that chain can receive onramps (see delivery-chains.ts),
  // and falls back to Stellar when it can't (e.g. Optimism, offramp-only).
  const {
    evm: evmWallet,
    solana: solanaWallet,
    sourceChain: sharedSourceChain,
    setSourceChain,
  } = useActiveWallet();
  const sharedAsDelivery = parseDeliveryChain(sharedSourceChain);
  const sourceChain: OfframpSourceChainKey =
    initialMode === "onramp"
      ? sharedAsDelivery && isOnrampChainEnabled(sharedAsDelivery)
        ? sharedSourceChain
        : "stellar"
      : sharedSourceChain;

  // Phones only: keep the offramp's source chain across a remount (sidebar →
  // another screen → back) and a reload, or the restored EVM/Solana wallet is
  // hidden behind a Stellar "Connect Wallet". It also rides in the URL
  // (?source=solana) because Phantom has no WalletConnect: AppKit reopens
  // this exact URL inside Phantom's in-app browser, a fresh page that would
  // otherwise land on Stellar. Desktop keeps its current behaviour.
  // If iOS closed this page while the user was in their wallet app, the flow
  // that would have registered their burn died with it. Its local record
  // survives, so check those once when the screen opens (see resume-burn.ts):
  // the server registers any burn it finds, and the record picks up its hash.
  useEffect(() => {
    if (initialMode !== "offramp") return;
    const waiting = transfersAwaitingBurn(TransactionStorage.getAll(), Date.now());
    if (waiting.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const t of waiting) {
        const hash = await checkServerForBurn(t.payoutOrderId!)().catch(() => null);
        if (cancelled) return;
        if (!hash) continue;
        const patch = {
          stellarTxHash: hash, // reused field: the burn hash on every chain
          bridgeStatus: "pending",
          status: "pending" as const,
          error: undefined,
        };
        TransactionStorage.update(t.id, patch);
        setUserTransactions((prev) =>
          prev.map((row) => (row.id === t.id ? { ...row, ...patch } : row)),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialMode]);

  const sourceRestoredRef = useRef(false);
  useEffect(() => {
    if (initialMode !== "offramp" || !isMobileBrowser()) return;
    const valid = new Set<string>(sourceChainOptions().map((o) => o.code));
    let saved = new URLSearchParams(window.location.search).get("source");
    if (!saved) {
      try {
        saved = window.localStorage.getItem(SOURCE_CHAIN_KEY);
      } catch {
        // Storage blocked: start on Stellar.
      }
    }
    if (saved && valid.has(saved)) {
      setSourceChain(saved as OfframpSourceChainKey);
    }
    sourceRestoredRef.current = true;
  }, [initialMode]);
  useEffect(() => {
    if (initialMode !== "offramp" || !isMobileBrowser()) return;
    if (!sourceRestoredRef.current) return;
    try {
      window.localStorage.setItem(SOURCE_CHAIN_KEY, sourceChain);
    } catch {
      // Storage blocked: the URL below still carries it.
    }
    const url = new URL(window.location.href);
    if (sourceChain === "stellar") url.searchParams.delete("source");
    else url.searchParams.set("source", sourceChain);
    window.history.replaceState(window.history.state, "", url);
  }, [sourceChain, initialMode]);

  const isSolanaSource = sourceChain === "solana";
  const isEvmSource = sourceChain !== "stellar" && !isSolanaSource;
  const isExternalSource = isEvmSource || isSolanaSource;

  // Unified view of whichever non-Stellar wallet the current source uses.
  const externalWallet = isSolanaSource
    ? {
        isConnected: solanaWallet.isConnected,
        isConnecting: solanaWallet.isConnecting,
        address: solanaWallet.address ?? undefined,
      }
    : {
        isConnected: evmWallet.isConnected,
        isConnecting: evmWallet.isConnecting,
        address: evmWallet.address ?? undefined,
      };

  // What the offramp UI (FormCard, RightPanel, ProgressSteps) should treat as
  // "connected" / "connecting" — whichever wallet path the current source uses.
  const uiIsConnected =
    sourceChain === "stellar" ? isConnected : externalWallet.isConnected;
  const uiIsConnecting =
    sourceChain === "stellar" ? isConnecting : externalWallet.isConnecting;
  const activeUserAddress =
    sourceChain === "stellar" ? wallet?.publicKey : externalWallet.address;

  const [mode, setMode] = useState<"offramp" | "onramp" | "agent">(initialMode);

  // Which surface started the currently-running (or last-run) offramp —
  // decides whether TransactionProgressModal or AgentPanel narrates it.
  // handleExecuteTrade/EVM/Solana are unmodified; this only wraps the call.
  const [offrampInitiator, setOfframpInitiator] = useState<"form" | "agent">(
    "form",
  );
  // The same value, written synchronously. The state setter above is called
  // immediately before handleExecuteTrade in the same event handler, so the
  // already-captured closure inside it still sees the *previous* value —
  // which recorded every agent-run offramp as initiator "form" and left the
  // dashboard's "Withdraw by agent" tile permanently at $0. Rendering reads
  // the state; anything written into a record reads this ref.
  const offrampInitiatorRef = useRef<"form" | "agent">("form");

  // The shared top header reflects the external wallet only for an offramp
  // from a non-Stellar source; onramp is always the Stellar path. Agent Mode
  // is an offramp surface too — it shares sourceChain/uiIsConnected with
  // FormCard rather than owning its own — so it needs the same treatment or
  // the header (and handleConnect/handleDisconnect below) silently fall back
  // to the Stellar wallet while the user is actually on a Solana/EVM source.
  const isOfframpSurface = mode === "offramp" || mode === "agent";
  // Onramp now follows the chosen chain too (sourceChain above already falls
  // back to Stellar where onramp can't deliver), so every surface does.
  const headerUsesExternal = isExternalSource;

  const activeSourceChainLabel =
    sourceChain === "stellar"
      ? "Stellar"
      : isSolanaSource
        ? "Solana"
        : (EVM_SOURCE_CHAINS[sourceChain as EvmChainKey]?.label ??
          "the source chain");
  const [currentTxId, setCurrentTxId] = useState<string | null>(null);
  const [isExecutingOfframp, setIsExecutingOfframp] = useState(false);
  const [formResetKey, setFormResetKey] = useState(0);
  const [offrampStep, setOfframpStep] = useState<OfframpStep>("idle");
  const [offrampError, setOfframpError] = useState<string | null>(null);

  // The error state carries no position, so the modal would grey every step and
  // hide how far the flow actually got. Remember the last real one.
  const lastOfframpStepRef = useRef<OfframpStep>("idle");
  useEffect(() => {
    if (offrampStep !== "error" && offrampStep !== "idle") {
      lastOfframpStepRef.current = offrampStep;
    }
  }, [offrampStep]);
  // Bumped whenever an offramp starts or is cancelled. A flow whose id no
  // longer matches must not write step/error state — otherwise a signature
  // that resolves late (or a cancelled flow's WalletConnect request finally
  // expiring) clobbers the modal for whatever the user is doing now.
  const offrampFlowRef = useRef(0);
  const [toastError, setToastError] = useState<string | null>(null);
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [tradeState, setTradeState] = useState<{
    stellarTxHash?: string;
    bridgeStatus?: string;
    payoutOrderId?: string;
    payoutStatus?: string;
    error?: string;
  }>({});
  const [userTransactions, setUserTransactions] = useState<Transaction[]>([]);
  const [stellarUsdcBalance, setStellarUsdcBalance] = useState<string | null>(
    null,
  );
  const [stellarXlmBalance, setStellarXlmBalance] = useState<string | null>(
    null,
  );
  const [stellarSubentryCount, setStellarSubentryCount] = useState<
    number | null
  >(null);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);
  // Connected non-Stellar wallet's balances on the current source chain
  // (offramp only) — for the header readout + FormCard's USDC check.
  const [externalBalances, setExternalBalances] = useState<{
    usdc: string;
    native: string;
    nativeSymbol: string;
  } | null>(null);
  // Raw numeric balances. The display strings above go through
  // toLocaleString with maximumFractionDigits: 6, but Stellar USDC carries 7
  // decimals — parsing those back can round *up* and pass a balance check the
  // wallet cannot actually cover, failing later on-chain instead. Every
  // comparison must use these.
  const [stellarUsdcBalanceRaw, setStellarUsdcBalanceRaw] = useState<
    number | null
  >(null);
  const [stellarXlmBalanceRaw, setStellarXlmBalanceRaw] = useState<
    number | null
  >(null);
  const [pricingState, setPricingState] = useState<{
    amount: string;
    quote: {
      destinationAmount: string;
      rate: number;
      currency: string;
      estimatedTimeMs: number;
    } | null;
    isLoadingQuote: boolean;
    currency: string;
    gasFeeOptions: GasFeeOptions | null;
  }>({
    amount: "",
    quote: null,
    isLoadingQuote: false,
    currency: "NGN",
    gasFeeOptions: null,
  });

  const [platformStats, setPlatformStats] = useState<PlatformStats | null>(
    null,
  );

  // Fetch stats on mount
  useEffect(() => {
    fetch("/api/stats")
      .then((r) => r.json())
      .then(setPlatformStats)
      .catch(() => {});
  }, []);

  // The onramp completion itself is recorded server-side (finalizeOnrampOrder
  // pushes to the live transactions feed regardless of what detected
  // delivery — cron, SSE, or a manual retry/status check). This just
  // refreshes the client's view of that already-written state.
  const handleOnrampDelivered = useCallback(() => {
    fetch("/api/stats")
      .then((r) => r.json())
      .then(setPlatformStats)
      .catch(() => {});
  }, []);

  // Load user transactions when wallet connects
  useEffect(() => {
    if (wallet?.publicKey) {
      const txs = TransactionStorage.getByUser(wallet.publicKey);
      setUserTransactions(txs);
    }
  }, [wallet?.publicKey]);

  // Poll the connected non-Stellar wallet's balances (any offramp surface —
  // FormCard or Agent Mode). EVM -> evm-balances, Solana -> solana-balances;
  // both normalised to { usdc, native, nativeSymbol }. Pulled out as a
  // callback so a transaction's completion can force an immediate re-read
  // instead of waiting up to 20s for the next poll tick.
  const externalWalletAddress = isSolanaSource
    ? solanaWallet.address
    : evmWallet.address;
  const refreshExternalBalance = useCallback(async () => {
    if (!isOfframpSurface || !isExternalSource || !externalWalletAddress) {
      return;
    }
    try {
      let normalised: {
        usdc: string;
        native: string;
        nativeSymbol: string;
      } | null = null;
      if (isSolanaSource) {
        const res = await fetch(
          `/api/offramp/bridge/solana-balances?address=${externalWalletAddress}`,
        );
        if (!res.ok) return;
        const d = await res.json();
        normalised = { usdc: d.usdc, native: d.sol, nativeSymbol: "SOL" };
      } else {
        const params = new URLSearchParams({
          address: externalWalletAddress,
          chain: sourceChain,
        });
        const res = await fetch(
          `/api/offramp/bridge/evm-balances?${params.toString()}`,
        );
        if (!res.ok) return;
        const d = await res.json();
        normalised = {
          usdc: d.usdc,
          native: d.native,
          nativeSymbol: d.nativeSymbol,
        };
      }
      setExternalBalances(normalised);
    } catch {
      // keep whatever we had
    }
  }, [isOfframpSurface, isExternalSource, isSolanaSource, sourceChain, externalWalletAddress]);

  useEffect(() => {
    if (!isOfframpSurface || !isExternalSource || !externalWalletAddress) {
      setExternalBalances(null);
      return;
    }
    refreshExternalBalance();
    const iv = setInterval(refreshExternalBalance, 20_000);
    return () => clearInterval(iv);
  }, [isOfframpSurface, isExternalSource, externalWalletAddress, refreshExternalBalance]);

  // Load connected wallet USDC balance from Stellar Horizon — pulled out as
  // a callback (not just effect-internal) so a transaction's completion can
  // trigger an immediate re-read instead of waiting for the next wallet
  // reconnect, which is the only other thing that used to refresh it.
  const refreshStellarBalance = useCallback(async () => {
    if (!wallet?.publicKey) {
      setStellarUsdcBalance(null);
      setStellarXlmBalance(null);
      setStellarUsdcBalanceRaw(null);
      setStellarXlmBalanceRaw(null);
      setStellarSubentryCount(null);
      return;
    }

    setIsLoadingBalance(true);
    try {
      const response = await fetch(
        `https://horizon.stellar.org/accounts/${wallet.publicKey}`,
      );
      if (!response.ok) {
        throw new Error(`Horizon account request failed: ${response.status}`);
      }

      const account = await response.json();
      const balances = Array.isArray(account?.balances)
        ? account.balances
        : [];
      const preferredIssuer = process.env.NEXT_PUBLIC_STELLAR_USDC_ISSUER;

      // Find USDC balance
      const usdcTrustline = balances.find((balance: any) => {
        if (
          balance?.asset_type !== "credit_alphanum4" &&
          balance?.asset_type !== "credit_alphanum12"
        ) {
          return false;
        }
        if (balance?.asset_code !== "USDC") return false;
        if (preferredIssuer) return balance?.asset_issuer === preferredIssuer;
        return true;
      });

      const parsed = Number.parseFloat(usdcTrustline?.balance ?? "0");
      const displayValue = Number.isFinite(parsed)
        ? parsed.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 6,
          })
        : "0.00";
      setStellarUsdcBalance(displayValue);
      setStellarUsdcBalanceRaw(Number.isFinite(parsed) ? parsed : 0);

      // Find XLM (native) balance
      const nativeBalance = balances.find(
        (balance: any) => balance?.asset_type === "native",
      );
      const xlmParsed = Number.parseFloat(nativeBalance?.balance ?? "0");
      const xlmDisplay = Number.isFinite(xlmParsed)
        ? xlmParsed.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 4,
          })
        : "0.00";
      setStellarXlmBalance(xlmDisplay);
      setStellarXlmBalanceRaw(Number.isFinite(xlmParsed) ? xlmParsed : 0);

      const subentryCount = Number.parseInt(account?.subentry_count, 10);
      setStellarSubentryCount(
        Number.isFinite(subentryCount) ? subentryCount : null,
      );
    } catch (error) {
      setStellarUsdcBalance("0.00");
      setStellarXlmBalance("0.00");
      setStellarUsdcBalanceRaw(null);
      setStellarXlmBalanceRaw(null);
      setStellarSubentryCount(null);
    } finally {
      setIsLoadingBalance(false);
    }
  }, [wallet?.publicKey]);

  useEffect(() => {
    refreshStellarBalance();
  }, [refreshStellarBalance]);

  // Whatever the outcome, the wallet's balance just changed (or the user
  // needs to see that it didn't) — this fires for every offramp path
  // (FormCard AND Agent Mode both funnel through handleExecuteTrade's same
  // offrampStep) regardless of which of the three source-chain execution
  // branches set it, so there's exactly one place to keep this in sync
  // instead of six call sites that could drift.
  useEffect(() => {
    if (offrampStep !== "success" && offrampStep !== "error") return;
    refreshStellarBalance();
    refreshExternalBalance();
  }, [offrampStep, refreshStellarBalance, refreshExternalBalance]);

  // One path for every platform — the kit's modal picks the wallet and handles
  // extension, in-app browser and mobile deep-link transports itself.
  const handleConnect = async () => {
    // Stellar keeps the original Stellar Wallets Kit path below entirely
    // unchanged. A non-Stellar chain opens its own picker, on every surface:
    // offramp, Agent Mode, and onramp (which only lands on a non-Stellar
    // chain when that chain can receive onramps).
    if (isSolanaSource) {
      void solanaWallet.connect().catch((e: any) => {
        setToastError(e?.message || "Failed to connect wallet");
      });
      return;
    }
    if (isEvmSource) {
      void evmWallet.openConnect().catch((e: any) => {
        // Declining in the wallet is a normal action, not an error.
        const message = e?.message || "Failed to connect wallet";
        if (!/reject|denied|cancel|closed|dismiss/i.test(message)) {
          setToastError(message);
        }
      });
      return;
    }

    try {
      const connected = await connect();
      if (connected?.publicKey) {
        fetch("/api/stats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: connected.publicKey }),
        })
          .then((r) => r.json())
          .then(setPlatformStats)
          .catch(() => {});
      }
    } catch (error: any) {
      // Surface real connect failures. This used to be swallowed, which turned
      // any misconfiguration into a silent no-op — the hardest kind of bug to
      // report. Closing the wallet picker is a normal action, not a failure,
      // so that one stays quiet.
      const message: string = error?.message || "Failed to connect wallet";
      const isUserCancelled =
        /reject|denied|cancel|closed|dismiss|user (closed|declined)/i.test(
          message,
        );
      if (!isUserCancelled) setToastError(message);
    }
  };

  const handleDisconnect = async () => {
    // Disconnect whichever wallet is actually in use.
    if (isSolanaSource) {
      await solanaWallet.disconnect();
    } else if (isEvmSource) {
      await evmWallet.disconnect();
    } else {
      await disconnect();
    }
    setUserTransactions([]);
  };

  /**
   * Switching the source chain tears down whichever wallet is currently
   * connected — Stellar / EVM / Solana can't be connected at once, and a
   * fresh connect is required for the new chain either way.
   */
  const handleSourceChainChange = async (next: OfframpSourceChainKey) => {
    if (next === sourceChain) return;

    // Switch first, tear down after. The teardown below can take seconds —
    // disconnecting Stellar pulls in the wallet kit's dynamic import — and
    // until `sourceChain` updates, handleConnect still routes to the *old*
    // chain's provider, so a connect click in that window opened the wrong
    // wallet picker entirely. `previous` keeps the teardown pointed at the
    // chain we're leaving.
    const previous = sourceChain;
    setUserTransactions([]);
    setSourceChain(next);

    // Close the shared sheet and tear down regardless of connection state. The
    // old code only cleaned up an already-connected wallet, so switching chains
    // mid-connect left that attempt running and both chains showed
    // "connecting" at once, neither ever settling.
    try {
      await closeSheet();
    } catch {
      // Nothing open.
    }

    try {
      if (previous === "stellar") {
        await disconnect();
      } else if (previous === "solana") {
        await solanaWallet.disconnect();
      } else {
        // Bumps the attempt counter, which abandons any pairing in flight.
        evmWallet.closeConnect();
        await evmWallet.disconnect();
      }
    } catch {
      // A teardown failure shouldn't block the switch — worst case a stale
      // session lingers in the other adapter until its own next connect.
    }
  };

  const handleExecuteTrade = async (tradeData: {
    amount: string;
    rate: number;
    destinationAmount: string;
    token: string;
    sourceChain: OfframpSourceChainKey;
    beneficiary: {
      institution: string;
      accountIdentifier: string;
      accountName: string;
      currency: string;
      memo?: string;
    };
  }) => {
    // Non-Stellar sources take completely separate paths — branch before any
    // of the Stellar-specific wallet/balance/XLM-reserve logic below.
    if (tradeData.sourceChain === "solana") {
      return handleExecuteSolanaTrade(tradeData);
    }
    if (tradeData.sourceChain && tradeData.sourceChain !== "stellar") {
      return handleExecuteEvmTrade(tradeData);
    }

    if (!wallet) {
      throw new Error("Wallet not connected");
    }

    // Pre-flight: check USDC balance against the raw figure, never the
    // formatted display string (which rounds, and can round up).
    const usdcBal = stellarUsdcBalanceRaw ?? 0;
    const sendAmount = parseFloat(tradeData.amount);
    if (usdcBal < sendAmount) {
      setToastError(
        `Insufficient USDC balance. You have ${usdcBal.toFixed(2)} USDC but are trying to send ${sendAmount} USDC.`,
      );
      return;
    }

    // Pre-flight: every CCTP offramp submits at least one Soroban transaction
    // (the burn — plus an approve tx the first time, or after allowance is
    // exhausted), always paid in XLM as Stellar's own network fee. Unlike the
    // old Allbridge relayer fee, there's no separate bridge-side XLM charge
    // to quote in advance — the bridge fee is always USDC, deducted from the
    // amount (shown above). This check only needs to cover Stellar's real
    // account reserve plus a conservative buffer for network fees.
    if (stellarSubentryCount === null) {
      setToastError(
        "Still loading account data — please wait a moment and try again.",
      );
      return;
    }
    // Stellar's base reserve (0.5 XLM per subentry, 2 base reserves minimum)
    // has been a stable, unchanged network parameter for years.
    const STELLAR_BASE_RESERVE_XLM = 0.5;
    const minReserve = (2 + stellarSubentryCount) * STELLAR_BASE_RESERVE_XLM;
    // Soroban resource fees are typically a small fraction of an XLM; this
    // covers an approve tx + a burn tx with comfortable headroom.
    const NETWORK_FEE_BUFFER_XLM = 0.5;
    const xlmBal = stellarXlmBalanceRaw ?? 0;
    const needed = minReserve + NETWORK_FEE_BUFFER_XLM;
    if (xlmBal < needed) {
      setToastError(
        `Insufficient XLM. You have ${xlmBal.toFixed(2)} XLM but need ~${needed.toFixed(2)} XLM (${minReserve.toFixed(1)} account reserve + network fees). Add more XLM to your wallet.`,
      );
      return;
    }

    const baseReturnAddress = process.env.NEXT_PUBLIC_BASE_RETURN_ADDRESS;
    if (!baseReturnAddress) {
      throw new Error("NEXT_PUBLIC_BASE_RETURN_ADDRESS is missing");
    }

    const txId = TransactionStorage.generateId();
    const myFlow = ++offrampFlowRef.current;
    setCurrentTxId(txId);
    setIsExecutingOfframp(true);
    setOfframpStep("initiating");
    setOfframpError(null);
    setShowProgressModal(true);

    // Create initial transaction record
    const transaction: Transaction = {
      id: txId,
      timestamp: Date.now(),
      userAddress: wallet.publicKey,
      amount: tradeData.amount,
      currency: "NGN",
      kind: "offramp",
      // The payout is known here, at submit. Without it History shows "—" for
      // rate and amount until the Paycrest webhook settles, which can be
      // minutes — and forever for a transfer whose webhook is never delivered.
      fiatAmount: tradeData.destinationAmount,
      initiator: offrampInitiatorRef.current,
      beneficiary: tradeData.beneficiary,
      status: "pending",
    };
    TransactionStorage.save(transaction);
    setUserTransactions(TransactionStorage.getByUser(wallet.publicKey));

    try {
      setTradeState({ bridgeStatus: "building", payoutStatus: "pending" });

      // 1) Compute post-bridge amount for Paycrest order amount
      const bridgeQuoteResponse = await withTimeout(
        fetch("/api/offramp/bridge/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount: tradeData.amount }),
        }),
        15_000,
        "Bridge quote",
      );
      if (!bridgeQuoteResponse.ok) {
        const payload = await bridgeQuoteResponse.json().catch(() => ({}));
        throw new Error(
          payload?.error ||
            `Bridge quote request failed: ${bridgeQuoteResponse.status}`,
        );
      }
      const bridgeQuotePayload = await bridgeQuoteResponse.json();
      const paycrestOrderAmount = Number.parseFloat(
        bridgeQuotePayload?.receiveAmount,
      );
      if (!Number.isFinite(paycrestOrderAmount) || paycrestOrderAmount <= 0) {
        throw new Error("Invalid bridge receive amount for payout order");
      }
      // Floor to 6 decimals to ensure actual bridge deposit >= order amount.
      // Using toFixed(6) can round UP, causing a tiny overshoot that prevents
      // Paycrest from matching the deposit to the order.
      const normalizedOrderAmount = Math.floor(paycrestOrderAmount * 1e6) / 1e6;
      const normalizedRate = Number(tradeData.rate.toFixed(6));

      // 2) Create Paycrest order first via internal API route (avoids browser CORS/key exposure)
      const orderAbort = new AbortController();
      const orderTimer = setTimeout(() => orderAbort.abort(), 20_000);
      let orderResponse: Response;
      try {
        orderResponse = await fetch("/api/offramp/paycrest/order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: orderAbort.signal,
          body: JSON.stringify({
            amount: normalizedOrderAmount,
            token: tradeData.token,
            network: "base",
            sourceChain: tradeData.sourceChain,
            senderAddress: wallet.publicKey,
            rate: normalizedRate,
            reference: txId,
            recipient: {
              institution: tradeData.beneficiary.institution,
              accountIdentifier: tradeData.beneficiary.accountIdentifier,
              accountName: tradeData.beneficiary.accountName,
              memo: tradeData.beneficiary.memo || "Settu offramp",
              currency: tradeData.beneficiary.currency,
            },
            returnAddress: baseReturnAddress,
          }),
        });
      } catch (fetchErr: any) {
        if (fetchErr?.name === "AbortError") {
          throw new Error(friendlyOrderError({}, 504));
        }
        console.error("Paycrest order network error", fetchErr);
        throw new Error(friendlyOrderError({}, 502));
      } finally {
        clearTimeout(orderTimer);
      }
      if (!orderResponse.ok) {
        const payload = await orderResponse.json().catch(() => ({}));
        // The raw payload is for the console; the user gets a plain line.
        console.error("Paycrest order failed", orderResponse.status, payload);
        throw new Error(friendlyOrderError(payload, orderResponse.status));
      }
      const orderPayload = await orderResponse.json();
      const paycrestOrder = orderPayload?.data || orderPayload;
      const payoutOrderId: string | undefined = paycrestOrder?.id;
      const settlementAddress: string | undefined =
        paycrestOrder?.receiveAddress;
      if (!payoutOrderId || !settlementAddress) {
        throw new Error("Paycrest order response missing id/receiveAddress");
      }
      setTradeState((prev) => ({
        ...prev,
        payoutOrderId,
        payoutStatus: "pending",
      }));
      TransactionStorage.update(txId, {
        payoutOrderId,
        payoutStatus: "pending",
      });
      setUserTransactions(TransactionStorage.getByUser(wallet.publicKey));

      // 3) Build CCTP burn tx to Paycrest settlement wallet (server route to
      // avoid client RPC issues) — may require an approve step first.
      const buildBurnTxPayload = async () => {
        const buildAbort = new AbortController();
        const buildTimer = setTimeout(() => buildAbort.abort(), 30_000);
        try {
          const res = await fetch("/api/offramp/bridge/build-tx", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: buildAbort.signal,
            body: JSON.stringify({
              amount: tradeData.amount,
              fromAddress: wallet.publicKey,
              toAddress: settlementAddress,
            }),
          });
          if (!res.ok) {
            const payload = await res.json().catch(() => ({}));
            throw new Error(
              payload?.error ||
                `Failed to build bridge transaction: ${res.status}`,
            );
          }
          return res.json();
        } catch (fetchErr: any) {
          if (fetchErr?.name === "AbortError") {
            throw new Error(
              "Build transaction timed out (30s). Please try again.",
            );
          }
          throw fetchErr;
        } finally {
          clearTimeout(buildTimer);
        }
      };

      let buildTxPayload = await buildBurnTxPayload();

      if (buildTxPayload.needsApproval) {
        setOfframpStep("awaiting-signature");
        const signedApprove = await signWithTimeout(() =>
          signTransaction(buildTxPayload.approveXdr),
        );
        if (offrampFlowRef.current !== myFlow) return;
        setOfframpStep("submitting");
        await submitAndConfirmSoroban(signedApprove);

        // Re-request now that the allowance should be sufficient, and bail if
        // it somehow still isn't — better a clean "try again" than a burn
        // that reverts on a zero allowance.
        buildTxPayload = await buildBurnTxPayload();
        if (buildTxPayload.needsApproval) {
          throw new Error(
            "The USDC approval didn't go through. Please try again in a moment.",
          );
        }
      }

      const xdr: string | undefined = buildTxPayload?.xdr;
      if (!xdr) {
        throw new Error("Bridge transaction payload missing XDR");
      }

      // 4) Sign and submit the burn
      setOfframpStep("awaiting-signature");
      const signedXdr = await signWithTimeout(() => signTransaction(xdr));
      if (offrampFlowRef.current !== myFlow) return;
      setOfframpStep("submitting");

      let stellarTxHash: string;
      let hasSorobanOps = true;
      let signedTx:
        | StellarSdk.Transaction
        | StellarSdk.FeeBumpTransaction
        | null = null;
      try {
        signedTx = StellarSdk.TransactionBuilder.fromXDR(
          signedXdr,
          StellarSdk.Networks.PUBLIC,
        );
        if ("operations" in signedTx) {
          hasSorobanOps = signedTx.operations.some(
            (op: any) => op.type === "invokeHostFunction",
          );
        }
      } catch (parseErr) {}

      // Whether the burn still needs its on-chain confirmation polled below.
      // The classic-tx path already waits for confirmation inside
      // submitTransaction; the Soroban path does not (by design — see below).
      let burnNeedsConfirm = false;
      if (hasSorobanOps) {
        // Get the broadcast hash — do NOT wait for confirmation here.
        stellarTxHash = await submitSoroban(signedXdr);
        burnNeedsConfirm = true;
      } else if (signedTx) {
        // Classic tx path
        const server = new StellarSdk.Horizon.Server(
          "https://horizon.stellar.org",
        );
        const result = await server.submitTransaction(signedTx);
        stellarTxHash = result.hash;
      } else {
        throw new Error("Unable to parse or submit signed transaction");
      }

      setTradeState((prev) => ({
        ...prev,
        stellarTxHash,
        bridgeStatus: "pending",
      }));

      // 5) Register the transfer BEFORE confirming the burn on-chain.
      //
      // This creates the CctpTransferRecord + ledger entry and opens the SSE
      // stream that drives attest→mint. It is NOT mere bookkeeping — the mint
      // recipient is fixed at burn time and can't be redirected or re-burned
      // onto a new order, so this record is the ONLY thing that will ever get
      // the burn minted to Paycrest's receive address (via the stream here,
      // the daily cron, or the server-side backstop). Registering before the
      // confirmation poll is deliberate: a slow Soroban RPC that times out
      // the poll must not orphan a burn that actually landed — which is
      // exactly how a real user's ~10 USDC once got stuck, burned on Stellar
      // with nothing to mint it. registerBridgeTransfer retries + falls back
      // to sendBeacon; still awaited so the UI doesn't move on before the
      // first attempt has landed.
      await registerBridgeTransfer({
        burnTxHash: stellarTxHash,
        mintRecipient: settlementAddress,
        amount: tradeData.amount,
        paycrestOrderId: payoutOrderId,
        connectedAddress: wallet?.publicKey,
      });
      driveBridgeTransfer(stellarTxHash);

      // Update transaction with tx hash
      TransactionStorage.update(txId, {
        stellarTxHash,
        bridgeStatus: "pending",
      });
      setUserTransactions(TransactionStorage.getByUser(wallet.publicKey));

      // 5b) Now confirm the burn on-chain for the stepper. Non-fatal on
      // timeout: the transfer is registered, so the stream just opened (and
      // the cron) will carry it to mint, and the payout poll below is the
      // real completion signal. Only a definitive on-chain FAILED aborts.
      if (burnNeedsConfirm) {
        const outcome = await confirmSoroban(stellarTxHash);
        if (outcome === "failed") {
          throw new Error(
            "The burn transaction failed on-chain. No USDC left your wallet — please try again.",
          );
        }
        // "timeout" → keep going; the mint will complete in the background.
      }

      // 6) Poll bridge + payout status independently.
      setOfframpStep("processing");
      // Bridge polling is best-effort — Allbridge status API may 404 for a while.
      // Payout polling is what actually matters (Paycrest settling to the bank).
      const bridgeResult = pollBridgeStatus(txId, stellarTxHash).catch(
        (err) => {
          // Don't fail the overall flow — bridge may still complete in background
        },
      );
      const payoutResult = pollPayoutStatus(txId, payoutOrderId);

      // Switch to "settling" once bridge is likely done (after a short delay)
      bridgeResult.then(() => {
        setOfframpStep((prev) => (prev === "processing" ? "settling" : prev));
      });

      // Payout settlement is the critical path — once fiat arrives, we're done.
      // Bridge polling is best-effort background info; don't block success on it.
      await payoutResult;

      // Mark as completed immediately — bridge may still be polling in background
      setOfframpStep("success");
      TransactionStorage.update(txId, { status: "completed" });
      setUserTransactions(TransactionStorage.getByUser(wallet.publicKey));

      // The offramp completion itself is now recorded server-side (the
      // Paycrest webhook pushes to the live transactions feed + volume on
      // `settled`, regardless of whether this tab is still open). Just
      // refresh the client's view of that already-written state.
      fetch("/api/stats")
        .then((r) => r.json())
        .then(setPlatformStats)
        .catch(() => {});

      // Reset the form so the user can start a fresh offramp
      setFormResetKey((k) => k + 1);
    } catch (error: any) {
      // A cancelled flow (or one the user has since restarted) must not
      // repaint the modal — its late signature rejection lands here too.
      if (offrampFlowRef.current !== myFlow) return;

      setTradeState((prev) => ({ ...prev, error: describeError(error) }));
      setOfframpStep("error");
      setOfframpError(describeError(error));

      // Mark as failed
      TransactionStorage.update(txId, {
        status: "failed",
        error: describeError(error),
      });
      setUserTransactions(TransactionStorage.getByUser(wallet.publicKey));

      // Don't re-throw — the modal already shows the error to the user.
      // Re-throwing would cause an unhandled promise rejection.
    } finally {
      if (offrampFlowRef.current === myFlow) {
        setIsExecutingOfframp(false);
        setCurrentTxId(null);
      }
      // Don't close modal or reset step here — user dismisses modal manually
    }
  };

  const handleFormInitiateOfframp = useCallback(
    (tradeData: Parameters<typeof handleExecuteTrade>[0]) => {
      offrampInitiatorRef.current = "form";
      setOfframpInitiator("form");
      return handleExecuteTrade(tradeData);
    },
    [handleExecuteTrade],
  );

  const handleAgentInitiateOfframp = useCallback(
    (tradeData: Parameters<typeof handleExecuteTrade>[0]) => {
      offrampInitiatorRef.current = "agent";
      setOfframpInitiator("agent");
      return handleExecuteTrade(tradeData);
    },
    [handleExecuteTrade],
  );

  // ResolvedOnrampOrder (Agent Mode's shape) and CreateOnrampOrderInput
  // (the order-creation route's shape) differ slightly — destinationAddress
  // vs userStellarAddress, and refundAccount carries an extra currency
  // field Agent Mode's resolver includes for symmetry with offramp's
  // beneficiary shape. This just maps one to the other.
  const handleAgentInitiateOnramp = (order: ResolvedOnrampOrder, kyc: OnrampKycInput) =>
    createOnrampOrder(
      {
        fiatAmount: order.fiatAmount,
        currency: order.currency,
        userStellarAddress: order.destinationAddress,
        refundAccount: {
          institution: order.refundAccount.institution,
          accountIdentifier: order.refundAccount.accountIdentifier,
          accountName: order.refundAccount.accountName,
        },
        // Typed into the agent's confirmation card, not the chat.
        kyc,
      },
      { initiator: "agent" },
    );

  // Same invalidation the progress modal's own Cancel does (search for
  // `offrampFlowRef.current++` in this file to find it) — AgentPanel needs
  // an equivalent so its own "waiting on your wallet" message can offer a
  // way out, without needing the modal itself. Factored out here so both
  // callers share exactly one reset sequence.
  const handleCancelOfframpFlow = useCallback(() => {
    offrampFlowRef.current++;
    setShowProgressModal(false);
    setOfframpStep("idle");
    setOfframpError(null);
    setTradeState({});
    setIsExecutingOfframp(false);
    setCurrentTxId(null);
  }, []);

  /**
   * Offramp from an EVM source chain. Shares the Paycrest order + payout
   * polling machinery with the Stellar path, but the on-chain leg is
   * different: CCTP-bridge chains do approve(if needed) + depositForBurn and
   * feed the same attest/mint state machine; Base does a plain USDC
   * transfer() straight to Paycrest's receive address with no bridge at all.
   * Every signature is the user's own WalletConnect-connected wallet.
   */
  const handleExecuteEvmTrade = async (tradeData: {
    amount: string;
    rate: number;
    destinationAmount: string;
    token: string;
    sourceChain: OfframpSourceChainKey;
    beneficiary: {
      institution: string;
      accountIdentifier: string;
      accountName: string;
      currency: string;
      memo?: string;
    };
  }) => {
    const chainKey = tradeData.sourceChain as EvmChainKey;
    const chainConfig = EVM_SOURCE_CHAINS[chainKey];
    if (!chainConfig) {
      setToastError(`Unsupported source chain: ${chainKey}`);
      return;
    }
    const connectedAddress = evmWallet.address;
    if (!connectedAddress) {
      setToastError("Connect your EVM wallet first.");
      return;
    }

    const baseReturnAddress = process.env.NEXT_PUBLIC_BASE_RETURN_ADDRESS;
    if (!baseReturnAddress) {
      throw new Error("NEXT_PUBLIC_BASE_RETURN_ADDRESS is missing");
    }

    const isBridge = isCctpBridgeChain(chainConfig);
    const txId = TransactionStorage.generateId();
    const myFlow = ++offrampFlowRef.current;
    setCurrentTxId(txId);
    setIsExecutingOfframp(true);
    setOfframpStep("initiating");
    setOfframpError(null);
    setShowProgressModal(true);

    const transaction: Transaction = {
      id: txId,
      timestamp: Date.now(),
      userAddress: connectedAddress,
      amount: tradeData.amount,
      currency: "NGN",
      kind: "offramp",
      // The payout is known here, at submit. Without it History shows "—" for
      // rate and amount until the Paycrest webhook settles, which can be
      // minutes — and forever for a transfer whose webhook is never delivered.
      fiatAmount: tradeData.destinationAmount,
      initiator: offrampInitiatorRef.current,
      beneficiary: tradeData.beneficiary,
      status: "pending",
    };
    TransactionStorage.save(transaction);
    setUserTransactions(TransactionStorage.getByUser(connectedAddress));

    try {
      setTradeState({ bridgeStatus: "building", payoutStatus: "pending" });

      // 1) Bridge quote → Paycrest order amount (identical to the Stellar path).
      const bridgeQuoteResponse = await withTimeout(
        fetch("/api/offramp/bridge/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount: tradeData.amount }),
        }),
        15_000,
        "Bridge quote",
      );
      if (!bridgeQuoteResponse.ok) {
        const payload = await bridgeQuoteResponse.json().catch(() => ({}));
        throw new Error(
          payload?.error ||
            `Bridge quote request failed: ${bridgeQuoteResponse.status}`,
        );
      }
      const bridgeQuotePayload = await bridgeQuoteResponse.json();
      const paycrestOrderAmount = Number.parseFloat(
        bridgeQuotePayload?.receiveAmount,
      );
      if (!Number.isFinite(paycrestOrderAmount) || paycrestOrderAmount <= 0) {
        throw new Error("Invalid bridge receive amount for payout order");
      }
      const normalizedOrderAmount = Math.floor(paycrestOrderAmount * 1e6) / 1e6;
      const normalizedRate = Number(tradeData.rate.toFixed(6));

      // 2) Create the Paycrest order (identical to the Stellar path — the
      // payout side has no idea what chain the USDC came from).
      const orderAbort = new AbortController();
      const orderTimer = setTimeout(() => orderAbort.abort(), 20_000);
      let orderResponse: Response;
      try {
        orderResponse = await fetch("/api/offramp/paycrest/order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: orderAbort.signal,
          body: JSON.stringify({
            amount: normalizedOrderAmount,
            token: tradeData.token,
            network: "base",
            sourceChain: tradeData.sourceChain,
            senderAddress: connectedAddress,
            rate: normalizedRate,
            reference: txId,
            recipient: {
              institution: tradeData.beneficiary.institution,
              accountIdentifier: tradeData.beneficiary.accountIdentifier,
              accountName: tradeData.beneficiary.accountName,
              memo: tradeData.beneficiary.memo || "Settu offramp",
              currency: tradeData.beneficiary.currency,
            },
            returnAddress: baseReturnAddress,
          }),
        });
      } catch (fetchErr: any) {
        if (fetchErr?.name === "AbortError") {
          throw new Error(friendlyOrderError({}, 504));
        }
        console.error("Paycrest order network error", fetchErr);
        throw new Error(friendlyOrderError({}, 502));
      } finally {
        clearTimeout(orderTimer);
      }
      if (!orderResponse.ok) {
        const payload = await orderResponse.json().catch(() => ({}));
        // The raw payload is for the console; the user gets a plain line.
        console.error("Paycrest order failed", orderResponse.status, payload);
        throw new Error(friendlyOrderError(payload, orderResponse.status));
      }
      const orderPayload = await orderResponse.json();
      const paycrestOrder = orderPayload?.data || orderPayload;
      const payoutOrderId: string | undefined = paycrestOrder?.id;
      const settlementAddress: string | undefined =
        paycrestOrder?.receiveAddress;
      if (!payoutOrderId || !settlementAddress) {
        throw new Error("Paycrest order response missing id/receiveAddress");
      }
      setTradeState((prev) => ({
        ...prev,
        payoutOrderId,
        payoutStatus: "pending",
      }));
      TransactionStorage.update(txId, {
        payoutOrderId,
        payoutStatus: "pending",
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      // 3) Make sure the wallet is on the right chain BEFORE asking for a
      // signature — the spec's explicit wrong-network handling.
      setOfframpStep("awaiting-signature");
      try {
        await evmWallet.switchChain(chainConfig.chainId);
      } catch {
        throw new Error(
          `Please switch your wallet to ${chainConfig.label} and try again.`,
        );
      }

      // 4) Build + sign the on-chain leg.
      let settlementTxHash: string;

      if (isBridge) {
        const buildEvmTx = async () => {
          const res = await fetch("/api/offramp/bridge/evm-build-tx", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              amount: tradeData.amount,
              fromAddress: connectedAddress,
              toAddress: settlementAddress,
              sourceChain: chainKey,
            }),
          });
          if (!res.ok) {
            const payload = await res.json().catch(() => ({}));
            throw new Error(
              payload?.error ||
                `Failed to build burn transaction: ${res.status}`,
            );
          }
          return res.json() as Promise<{
            calls: { to: `0x${string}`; data: `0x${string}` }[];
            chainId: number;
          }>;
        };

        let built = await buildEvmTx();
        if (built.calls.length > 1) {
          // Send the approve on its own, then wait until the server sees the
          // new allowance (i.e. the approve actually mined) before the burn —
          // firing both blind would revert the burn on a slow chain.
          await evmWallet.signAndSendCalls([built.calls[0]], built.chainId);
          setOfframpStep("submitting");
          const start = Date.now();
          while (Date.now() - start < 120_000) {
            await new Promise((r) => setTimeout(r, 4000));
            built = await buildEvmTx();
            if (built.calls.length === 1) break;
          }
          if (built.calls.length > 1) {
            throw new Error(
              "The approval didn't confirm in time. Please try again.",
            );
          }
          setOfframpStep("awaiting-signature");
        }

        // The wallet broadcasts the burn itself, so on a phone its reply can
        // be lost while the burn still lands; the server check covers that
        // (see burn-race.ts). The burn is the last call.
        const burn = await raceBurnAgainstRecovery({
          wallet: evmWallet
            .signAndSendCalls(built.calls, built.chainId)
            .then((hashes) => hashes[hashes.length - 1]),
          check: checkServerForBurn(payoutOrderId),
          doc: document,
          abandoned: () => offrampFlowRef.current !== myFlow,
          ...BURN_RACE_TIMING,
        });
        settlementTxHash = burn.burnTxHash;
        setOfframpStep("submitting");

        setTradeState((prev) => ({
          ...prev,
          stellarTxHash: settlementTxHash,
          bridgeStatus: "pending",
        }));

        // Register the burn so the attest/mint state machine picks it up —
        // same permanent-strand risk as the Stellar path, so same retry +
        // sendBeacon fallback (registerEvmTransfer). A burn the server
        // found is already registered.
        if (burn.via === "wallet") {
          await registerEvmTransfer("/api/offramp/bridge/register-transfer", {
            burnTxHash: settlementTxHash,
            mintRecipient: settlementAddress,
            amount: tradeData.amount,
            paycrestOrderId: payoutOrderId,
            sourceChain: chainKey,
            connectedAddress,
          });
        }
        driveBridgeTransfer(settlementTxHash);
      } else {
        // Base: plain USDC transfer() straight to Paycrest's receive address.
        const res = await fetch("/api/offramp/bridge/base-direct-tx", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount: tradeData.amount,
            toAddress: settlementAddress,
          }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(
            payload?.error || `Failed to build transfer: ${res.status}`,
          );
        }
        const { to, data, chainId } = await res.json();
        const hashes = await evmWallet.signAndSendCalls(
          [{ to, data }],
          chainId,
        );
        settlementTxHash = hashes[0];
        setOfframpStep("submitting");

        setTradeState((prev) => ({
          ...prev,
          stellarTxHash: settlementTxHash,
          bridgeStatus: "completed",
        }));

        await registerEvmTransfer("/api/offramp/bridge/base-direct-register", {
          txHash: settlementTxHash,
          connectedAddress,
          amountUsdc: tradeData.amount,
          destinationCurrency: tradeData.beneficiary.currency,
          destinationAmount: String(tradeData.destinationAmount),
          paycrestOrderId: payoutOrderId,
        });
      }

      TransactionStorage.update(txId, {
        stellarTxHash: settlementTxHash, // reused field — EVM burn/transfer hash
        bridgeStatus: isBridge ? "pending" : "completed",
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      // 5) Poll payout (the critical path). For the CCTP path also poll bridge
      // status as best-effort background info.
      setOfframpStep("processing");
      if (isBridge) {
        pollBridgeStatus(txId, settlementTxHash)
          .then(() => {
            setOfframpStep((prev) =>
              prev === "processing" ? "settling" : prev,
            );
          })
          .catch(() => {
            // Bridge may still complete in the background — don't fail the flow.
          });
      }
      await pollPayoutStatus(txId, payoutOrderId);

      setOfframpStep("success");
      TransactionStorage.update(txId, { status: "completed" });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      fetch("/api/stats")
        .then((r) => r.json())
        .then(setPlatformStats)
        .catch(() => {});
      setFormResetKey((k) => k + 1);
    } catch (error: any) {
      if (offrampFlowRef.current !== myFlow) return;
      setTradeState((prev) => ({ ...prev, error: describeError(error) }));
      setOfframpStep("error");
      setOfframpError(describeError(error));
      TransactionStorage.update(txId, {
        status: "failed",
        error: describeError(error),
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));
    } finally {
      if (offrampFlowRef.current === myFlow) {
        setIsExecutingOfframp(false);
        setCurrentTxId(null);
      }
    }
  };

  /**
   * Offramp from Solana. Always CCTP-bridge (Solana -> Base). Shares the
   * Paycrest order + polling machinery with the Stellar/EVM paths; the
   * on-chain leg is: client generates the ephemeral MessageSent event
   * keypair -> server builds an unsigned VersionedTransaction -> client
   * partial-signs with the keypair -> the wallet signs + sends.
   */
  const handleExecuteSolanaTrade = async (tradeData: {
    amount: string;
    rate: number;
    destinationAmount: string;
    token: string;
    sourceChain: OfframpSourceChainKey;
    beneficiary: {
      institution: string;
      accountIdentifier: string;
      accountName: string;
      currency: string;
      memo?: string;
    };
  }) => {
    const connectedAddress = solanaWallet.address;
    if (!connectedAddress) {
      setToastError("Connect your Solana wallet first.");
      return;
    }
    const baseReturnAddress = process.env.NEXT_PUBLIC_BASE_RETURN_ADDRESS;
    if (!baseReturnAddress) {
      throw new Error("NEXT_PUBLIC_BASE_RETURN_ADDRESS is missing");
    }

    const txId = TransactionStorage.generateId();
    const myFlow = ++offrampFlowRef.current;
    setCurrentTxId(txId);
    setIsExecutingOfframp(true);
    setOfframpStep("initiating");
    setOfframpError(null);
    setShowProgressModal(true);

    const transaction: Transaction = {
      id: txId,
      timestamp: Date.now(),
      userAddress: connectedAddress,
      amount: tradeData.amount,
      currency: "NGN",
      kind: "offramp",
      // The payout is known here, at submit. Without it History shows "—" for
      // rate and amount until the Paycrest webhook settles, which can be
      // minutes — and forever for a transfer whose webhook is never delivered.
      fiatAmount: tradeData.destinationAmount,
      initiator: offrampInitiatorRef.current,
      beneficiary: tradeData.beneficiary,
      status: "pending",
    };
    TransactionStorage.save(transaction);
    setUserTransactions(TransactionStorage.getByUser(connectedAddress));

    try {
      setTradeState({ bridgeStatus: "building", payoutStatus: "pending" });

      // 1) Bridge quote → Paycrest order amount (identical to the other paths).
      const bridgeQuoteResponse = await withTimeout(
        fetch("/api/offramp/bridge/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount: tradeData.amount }),
        }),
        15_000,
        "Bridge quote",
      );
      if (!bridgeQuoteResponse.ok) {
        const payload = await bridgeQuoteResponse.json().catch(() => ({}));
        throw new Error(
          payload?.error ||
            `Bridge quote request failed: ${bridgeQuoteResponse.status}`,
        );
      }
      const bridgeQuotePayload = await bridgeQuoteResponse.json();
      const paycrestOrderAmount = Number.parseFloat(
        bridgeQuotePayload?.receiveAmount,
      );
      if (!Number.isFinite(paycrestOrderAmount) || paycrestOrderAmount <= 0) {
        throw new Error("Invalid bridge receive amount for payout order");
      }
      const normalizedOrderAmount = Math.floor(paycrestOrderAmount * 1e6) / 1e6;
      const normalizedRate = Number(tradeData.rate.toFixed(6));

      // 2) Create the Paycrest order (identical to the other paths).
      const orderAbort = new AbortController();
      const orderTimer = setTimeout(() => orderAbort.abort(), 20_000);
      let orderResponse: Response;
      try {
        orderResponse = await fetch("/api/offramp/paycrest/order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: orderAbort.signal,
          body: JSON.stringify({
            amount: normalizedOrderAmount,
            token: tradeData.token,
            network: "base",
            sourceChain: tradeData.sourceChain,
            senderAddress: connectedAddress,
            rate: normalizedRate,
            reference: txId,
            recipient: {
              institution: tradeData.beneficiary.institution,
              accountIdentifier: tradeData.beneficiary.accountIdentifier,
              accountName: tradeData.beneficiary.accountName,
              memo: tradeData.beneficiary.memo || "Settu offramp",
              currency: tradeData.beneficiary.currency,
            },
            returnAddress: baseReturnAddress,
          }),
        });
      } catch (fetchErr: any) {
        if (fetchErr?.name === "AbortError") {
          throw new Error(friendlyOrderError({}, 504));
        }
        console.error("Paycrest order network error", fetchErr);
        throw new Error(friendlyOrderError({}, 502));
      } finally {
        clearTimeout(orderTimer);
      }
      if (!orderResponse.ok) {
        const payload = await orderResponse.json().catch(() => ({}));
        // The raw payload is for the console; the user gets a plain line.
        console.error("Paycrest order failed", orderResponse.status, payload);
        throw new Error(friendlyOrderError(payload, orderResponse.status));
      }
      const orderPayload = await orderResponse.json();
      const paycrestOrder = orderPayload?.data || orderPayload;
      const payoutOrderId: string | undefined = paycrestOrder?.id;
      const settlementAddress: string | undefined =
        paycrestOrder?.receiveAddress;
      if (!payoutOrderId || !settlementAddress) {
        throw new Error("Paycrest order response missing id/receiveAddress");
      }
      setTradeState((prev) => ({
        ...prev,
        payoutOrderId,
        payoutStatus: "pending",
      }));
      TransactionStorage.update(txId, {
        payoutOrderId,
        payoutStatus: "pending",
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      // 3) Build the unsigned burn tx (client generates the event keypair).
      setOfframpStep("awaiting-signature");
      const eventKeypair = Keypair.generate();
      const buildRes = await fetch("/api/offramp/bridge/solana-build-tx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: tradeData.amount,
          ownerAddress: connectedAddress,
          toAddress: settlementAddress,
          eventAccountPubkey: eventKeypair.publicKey.toBase58(),
        }),
      });
      if (!buildRes.ok) {
        const payload = await buildRes.json().catch(() => ({}));
        throw new Error(
          payload?.error ||
            `Failed to build burn transaction: ${buildRes.status}`,
        );
      }
      const { transactionBase64 } = await buildRes.json();

      // 4) Partial-sign with the event keypair + wallet signs + sends. The
      // wallet broadcasts it, so on a phone its reply can be lost while the
      // burn still lands; the server check covers that (see burn-race.ts).
      const burn = await raceBurnAgainstRecovery({
        wallet: solanaWallet.signAndSendBurn(transactionBase64, eventKeypair),
        check: checkServerForBurn(payoutOrderId),
        doc: document,
        abandoned: () => offrampFlowRef.current !== myFlow,
        ...BURN_RACE_TIMING,
      });
      const burnSignature = burn.burnTxHash;
      console.log("[offramp] Solana burn signature:", burnSignature);
      setOfframpStep("submitting");
      setTradeState((prev) => ({
        ...prev,
        stellarTxHash: burnSignature,
        bridgeStatus: "pending",
      }));

      // 5) Register the burn (same permanent-strand risk + retry/sendBeacon).
      // A burn the server found is already registered.
      if (burn.via === "wallet") {
        await registerEvmTransfer("/api/offramp/bridge/register-transfer", {
          burnTxHash: burnSignature,
          mintRecipient: settlementAddress,
          amount: tradeData.amount,
          paycrestOrderId: payoutOrderId,
          sourceChain: "solana",
          connectedAddress,
        });
      }
      driveBridgeTransfer(burnSignature);

      TransactionStorage.update(txId, {
        stellarTxHash: burnSignature, // reused field — Solana burn signature
        bridgeStatus: "pending",
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      // 6) Poll payout (critical) + bridge status (best-effort background).
      setOfframpStep("processing");
      pollBridgeStatus(txId, burnSignature)
        .then(() => {
          setOfframpStep((prev) => (prev === "processing" ? "settling" : prev));
        })
        .catch(() => {});
      await pollPayoutStatus(txId, payoutOrderId);

      setOfframpStep("success");
      TransactionStorage.update(txId, { status: "completed" });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));

      fetch("/api/stats")
        .then((r) => r.json())
        .then(setPlatformStats)
        .catch(() => {});
      setFormResetKey((k) => k + 1);
    } catch (error: any) {
      if (offrampFlowRef.current !== myFlow) return;
      setTradeState((prev) => ({ ...prev, error: describeError(error) }));
      setOfframpStep("error");
      setOfframpError(describeError(error));
      TransactionStorage.update(txId, {
        status: "failed",
        error: describeError(error),
      });
      setUserTransactions(TransactionStorage.getByUser(connectedAddress));
    } finally {
      if (offrampFlowRef.current === myFlow) {
        setIsExecutingOfframp(false);
        setCurrentTxId(null);
      }
    }
  };

  const pollBridgeStatus = async (txId: string, txHash: string) => {
    const maxAttempts = 60;
    let attempts = 0;
    let consecutiveErrors = 0;
    const MAX_ERRORS = 10; // give up after 10 consecutive errors

    while (attempts < maxAttempts) {
      try {
        const response = await fetch(`/api/offramp/bridge/status/${txHash}`);
        if (!response.ok) {
          consecutiveErrors++;
          if (consecutiveErrors >= MAX_ERRORS) {
            return; // soft exit — don't throw
          }
          await new Promise((resolve) => setTimeout(resolve, 10000));
          attempts++;
          continue;
        }

        consecutiveErrors = 0; // reset on success
        const payload = await response.json();
        const status = payload?.data || payload;

        setTradeState((prev) => ({ ...prev, bridgeStatus: status.status }));
        TransactionStorage.update(txId, { bridgeStatus: status.status });
        if (activeUserAddress)
          setUserTransactions(TransactionStorage.getByUser(activeUserAddress));

        if (status.status === "completed") return;
        if (status.status === "failed")
          throw new Error("Bridge transfer failed");
      } catch (error: any) {
        if (error?.message === "Bridge transfer failed") throw error;
        consecutiveErrors++;
        if (consecutiveErrors >= MAX_ERRORS) {
          return; // soft exit
        }
      }

      await new Promise((resolve) => setTimeout(resolve, 5000));
      attempts++;
    }

    // Timeout is NOT fatal — bridge may still complete
  };

  const pollPayoutStatus = (txId: string, orderId: string) => {
    // Webhook-driven: the server persists Paycrest events to Redis and streams
    // them here over SSE. Resolve only on "settled"; reject ONLY on a positive
    // failure signal ("refunded"/"expired"). A dropped stream is *unknown*, not
    // failed — we reconnect and, as a backstop, poll the status endpoint. This
    // avoids showing "failed" when the payout actually succeeded but the stream
    // closed (Vercel maxDuration, network blip) before delivering "settled".
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let source: EventSource | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        settled = true;
        source?.close();
        source = null;
        if (pollTimer) clearInterval(pollTimer);
      };

      const applyStatus = (status: string): "resolve" | "reject" | null => {
        setTradeState((prev) => ({ ...prev, payoutStatus: status }));
        TransactionStorage.update(txId, { payoutStatus: status });
        if (activeUserAddress)
          setUserTransactions(TransactionStorage.getByUser(activeUserAddress));

        // Advance the modal to "settling" once the deposit is validated or the
        // onchain release is underway.
        if (
          status === "validated" ||
          status === "fulfilled" ||
          status === "settling" ||
          status === "settled"
        ) {
          setOfframpStep((prev) =>
            prev === "processing" || prev === "settling" ? "settling" : prev,
          );
        }

        // Fiat has reached the recipient once the payout is validated —
        // Paycrest's own "payout confirmed by provider". `settled` is them
        // squaring up onchain with the provider ~16s later, which the user
        // isn't waiting on. `fulfilled` is the status where the bank is
        // actually credited; it emits no webhook today, but the API-poll
        // fallback can surface it, so accept it too.
        // Deliberately client-side: the webhook computes one status before the
        // onramp/offramp split, and the onramp bridge triggers on "settled".
        if (
          status === "validated" ||
          status === "fulfilled" ||
          status === "settled"
        )
          return "resolve";
        // Only these two mean real failure.
        if (status === "refunded" || status === "expired") return "reject";
        return null;
      };

      const connect = () => {
        if (settled) return;
        source = new EventSource(`/api/offramp/stream/${orderId}`);

        source.onmessage = (evt) => {
          let record: { status?: string };
          try {
            record = JSON.parse(evt.data);
          } catch {
            return;
          }
          if (!record.status) return;
          const decision = applyStatus(record.status);
          if (decision === "resolve") {
            cleanup();
            resolve();
          } else if (decision === "reject") {
            cleanup();
            reject(new Error(`Payout ${record.status} before settlement`));
          }
        };

        source.onerror = () => {
          // A closed connection is NOT a failure. Close this handle; the
          // fallback poller below keeps checking and will reconnect implicitly
          // by continuing to read authoritative status from Redis.
          if (source && source.readyState === EventSource.CLOSED) {
            source.close();
            source = null;
            // Re-open the stream shortly, unless we've already finished.
            if (!settled) setTimeout(connect, 3000);
          }
        };
      };

      // Backstop: independent of the stream, poll the Redis-backed status
      // endpoint. This resolves/reject even if SSE never delivers the terminal
      // event (e.g. webhook wrote it but the stream had dropped at that moment).
      const poll = async () => {
        if (settled) return;
        try {
          const res = await fetch(`/api/offramp/paycrest/order/${orderId}`);
          if (!res.ok) return;
          const payload = await res.json();
          const status = (payload?.data || payload)?.status;
          if (!status) return;
          const decision = applyStatus(status);
          if (decision === "resolve") {
            cleanup();
            resolve();
          } else if (decision === "reject") {
            cleanup();
            reject(new Error(`Payout ${status} before settlement`));
          }
        } catch {
          // ignore; try again next interval
        }
      };

      connect();
      pollTimer = setInterval(poll, 12000);
    });
  };

  const getSubtitle = () => {
    if (isConnecting) return "Connecting to wallet...";
    return "Convert USDC to your bank account in minutes.";
  };

  // Tell the app shell's top bar which wallet this screen is actually using
  // — Stellar, or the EVM/Solana wallet the current source chain needs — so
  // the pill shows and connects that one instead of always Stellar.
  const { publish: publishWalletBar } = useWalletBar();
  const handleConnectRef = useRef(handleConnect);
  const handleDisconnectRef = useRef(handleDisconnect);
  handleConnectRef.current = handleConnect;
  handleDisconnectRef.current = handleDisconnect;
  useEffect(() => {
    if (!embedded) return;
    publishWalletBar(
      {
        address: activeUserAddress,
        isConnected: uiIsConnected,
        isConnecting: uiIsConnecting,
      },
      {
        connect: () => void handleConnectRef.current(),
        disconnect: () => void handleDisconnectRef.current(),
      },
    );
    return () => publishWalletBar(null);
  }, [embedded, activeUserAddress, uiIsConnected, uiIsConnecting, publishWalletBar]);

  // Leave a finished (done/failed) flow: shared by the legacy modal's close
  // and the embedded form's in-page cards.
  const closeOfframpFlow = () => {
    setShowProgressModal(false);
    setOfframpStep("idle");
    setOfframpError(null);
    setTradeState({});
    setIsExecutingOfframp(false);
  };

  const handlePricingUpdate = useCallback(
    (data: {
      amount: string;
      quote: {
        destinationAmount: string;
        rate: number;
        currency: string;
        estimatedTimeMs: number;
      } | null;
      isLoadingQuote: boolean;
      currency: string;
      gasFeeOptions: GasFeeOptions | null;
    }) => {
      setPricingState(data);
    },
    [],
  );

  // The agent screen is a pinned-input chat that has to fill the app
  // shell's full remaining height (so its own message list — not the whole
  // page — is what scrolls, with the input flush at the bottom). CSS
  // height:100% doesn't reliably resolve through a chain of ancestors sized
  // by flex-grow rather than an explicit height, so instead every wrapper
  // down to AgentPanel gets flex-1 + min-h-0 to stretch via the same
  // flex-grow mechanism the app shell itself uses. Every other embedded
  // screen keeps its plain block layout — a scrolling form has no reason to
  // fill exactly the viewport's remaining height.
  const embeddedAgent = embedded && mode === "agent";

  return (
    <main
      className={
        embedded
          ? embeddedAgent
            ? "flex min-h-0 flex-1 flex-col"
            : ""
          : "min-h-screen p-4"
      }
    >
      <section
        className={
          embedded
            ? embeddedAgent
              ? "flex min-h-0 flex-1 flex-col"
              : ""
            : "min-h-[88vh] border border-[var(--line-soft)] bg-[var(--bg)]"
        }
      >
        <div
          className={
            embedded
              ? embeddedAgent
                ? "flex min-h-0 flex-1 flex-col gap-6"
                : "flex flex-col gap-6"
              : "flex flex-col gap-6 px-[2.6rem] py-8 max-[720px]:p-4"
          }
        >
          {!embedded && (
          <Header
            subtitle={getSubtitle()}
            isConnected={
              headerUsesExternal ? externalWallet.isConnected : isConnected
            }
            isConnecting={
              headerUsesExternal ? externalWallet.isConnecting : isConnecting
            }
            walletAddress={
              headerUsesExternal ? externalWallet.address : wallet?.publicKey
            }
            // For a non-Stellar source the header shows that chain's USDC +
            // native gas token instead of the Stellar USDC + XLM reserve.
            stellarUsdcBalance={
              headerUsesExternal
                ? (externalBalances?.usdc ?? null)
                : stellarUsdcBalance
            }
            stellarXlmBalance={
              headerUsesExternal
                ? (externalBalances?.native ?? null)
                : stellarXlmBalance
            }
            nativeCurrencyLabel={
              headerUsesExternal
                ? (externalBalances?.nativeSymbol ??
                  (isSolanaSource ? "SOL" : "ETH"))
                : "XLM"
            }
            isBalanceLoading={
              headerUsesExternal
                ? externalWallet.isConnected && !externalBalances
                : isLoadingBalance
            }
            onConnect={handleConnect}
            onDisconnect={handleDisconnect}
          />
          )}

          {/* Equal-width flex-1 tabs so all three always fit the viewport —
              a dropdown here tested badly (users on mobile didn't notice
              Agent Mode existed at all); shrinking the same tab buttons
              down with smaller mobile padding/text/tracking is what
              actually fits, not fixed 150px-min-width buttons that only
              worked at sm and up. */}
          {!embedded && (
          <div className="flex gap-1 sm:gap-2">
            {(["onramp", "offramp", "agent"] as const).map((m) => {
              const isActive = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  aria-pressed={isActive}
                  // Inline styles here, not bg-*/border-* utility classes: a
                  // global unlayered `button { background: none; border: 0 }`
                  // reset in globals.css always wins over layered Tailwind
                  // utilities regardless of source order, which silently
                  // dropped the active-state fill (only the focus ring showed,
                  // vanishing on blur). Inline style has the highest
                  // specificity, so it renders correctly without having to
                  // touch that global reset and risk changing every other
                  // button's look.
                  style={{
                    border: "2px solid var(--accent)",
                    backgroundColor: isActive ? "var(--accent)" : "var(--surface)",
                    color: isActive ? "var(--accent-contrast)" : "var(--accent)",
                  }}
                  className="min-w-0 flex-1 px-1.5 py-[0.5rem] text-[0.62rem] font-semibold uppercase tracking-[0.04em] rounded-none transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/70 sm:flex-none sm:min-w-[150px] sm:px-4 sm:py-[0.6rem] sm:text-[0.75rem] sm:tracking-[0.08em]"
                >
                  {m === "onramp"
                    ? "On-ramp"
                    : m === "offramp"
                      ? "Off-ramp"
                      : "Agent"}
                </button>
              );
            })}
          </div>
          )}

          {embedded && mode === "onramp" ? (
            // The app shell's onramp screen: just the panel, which carries
            // its own deposit-account and done/failed views. The legacy
            // branch below keeps the old three-card grid for the
            // (now unused) non-embedded dashboard.
            <OnrampPanel
              isConnected={uiIsConnected}
              isConnecting={uiIsConnecting}
              walletAddress={activeUserAddress}
              deliveryChain={sourceChain as OnrampDeliveryChain}
              onDeliveryChainChange={handleSourceChainChange}
              onConnect={handleConnect}
              onDelivered={handleOnrampDelivered}
              onSettled={refreshStellarBalance}
              usdcBalance={sourceChain === "stellar" ? stellarUsdcBalanceRaw : null}
              isLoadingBalance={isLoadingBalance}
            />
          ) : mode === "onramp" ? (
            <div className="grid grid-cols-[1fr_370px] gap-3 max-[1100px]:grid-cols-1">
              <div className="max-[1100px]:order-1">
                <OnrampPanel
                  isConnected={uiIsConnected}
                  isConnecting={uiIsConnecting}
                  walletAddress={activeUserAddress}
                  deliveryChain={sourceChain as OnrampDeliveryChain}
                  onDeliveryChainChange={handleSourceChainChange}
                  onConnect={handleConnect}
                  onDelivered={handleOnrampDelivered}
                  onSettled={refreshStellarBalance}
                />
              </div>
              <div className="col-start-2 max-[1100px]:order-2 max-[1100px]:col-auto">
                <PlatformStatsCard stats={platformStats} />
              </div>
              <div className="col-start-1 max-[1100px]:order-3 max-[1100px]:col-auto">
                <RecentTransactionsTable
                  rows={platformStats?.recentTransactions ?? []}
                  isLive={true}
                />
              </div>
            </div>
          ) : embedded && mode === "offramp" ? (
            // The app shell's offramp screen: just the form, with the flow's
            // processing/done/failed states rendered in its place rather than
            // in the modal below.
            <FormCard
              isConnected={uiIsConnected}
              isConnecting={uiIsConnecting}
              isExecutingOfframp={isExecutingOfframp}
              resetKey={formResetKey}
              onConnect={handleConnect}
              sourceChain={sourceChain}
              onSourceChainChange={handleSourceChainChange}
              walletAddress={activeUserAddress ?? null}
              onInitiateOfframp={handleFormInitiateOfframp}
              onPricingUpdate={handlePricingUpdate}
              usdcBalance={
                sourceChain === "stellar"
                  ? stellarUsdcBalanceRaw
                  : externalBalances
                    ? Number(externalBalances.usdc)
                    : null
              }
              isLoadingBalance={
                sourceChain === "stellar"
                  ? isLoadingBalance
                  : externalWallet.isConnected && !externalBalances
              }
              flow={{
                step: showProgressModal && offrampInitiator === "form" ? offrampStep : "idle",
                error: offrampError,
                failedAtStep: lastOfframpStepRef.current,
                onCancel: handleCancelOfframpFlow,
                onClose: closeOfframpFlow,
                onViewTransaction: () => {
                  closeOfframpFlow();
                  router.push("/app/history");
                },
              }}
            />
          ) : embedded && mode === "agent" ? (
            // The app shell's agent screen: just the chat, full height —
            // no RightPanel/RecentTransactionsTable/ProgressSteps, which
            // belong to the legacy tabbed layout below.
            <AgentPanel
              isConnected={uiIsConnected}
              isConnecting={uiIsConnecting}
              onConnect={handleConnect}
              activeSourceChain={sourceChain}
              sourceChainLabel={activeSourceChainLabel}
              offrampStep={offrampStep}
              offrampError={offrampError}
              active={offrampInitiator === "agent"}
              onCancelFlow={handleCancelOfframpFlow}
              onInitiateOfframp={handleAgentInitiateOfframp}
              onInitiateOnramp={handleAgentInitiateOnramp}
              connectedStellarAddress={wallet?.publicKey ?? null}
              onOnrampSettled={refreshStellarBalance}
            />
          ) : (
            <>
              <div className="grid grid-cols-[1fr_370px] gap-3 max-[1100px]:grid-cols-1">
                <div className="max-[1100px]:order-1">
                  {/* Both stay mounted (hidden, not unmounted) so switching
                      between Off-ramp and Agent doesn't wipe the chat
                      history or an in-progress form — only conditional
                      rendering here would tear one down every time. */}
                  <div hidden={mode !== "agent"}>
                    <AgentPanel
                      isConnected={uiIsConnected}
                      isConnecting={uiIsConnecting}
                      onConnect={handleConnect}
                      activeSourceChain={sourceChain}
                      sourceChainLabel={activeSourceChainLabel}
                      offrampStep={offrampStep}
                      offrampError={offrampError}
                      active={offrampInitiator === "agent"}
                      onCancelFlow={handleCancelOfframpFlow}
                      onInitiateOfframp={handleAgentInitiateOfframp}
                      onInitiateOnramp={handleAgentInitiateOnramp}
                      connectedStellarAddress={wallet?.publicKey ?? null}
                      onOnrampSettled={refreshStellarBalance}
                    />
                  </div>
                  <div hidden={mode !== "offramp"}>
                    <FormCard
                      isConnected={uiIsConnected}
                      isConnecting={uiIsConnecting}
                      isExecutingOfframp={isExecutingOfframp}
                      resetKey={formResetKey}
                      onConnect={handleConnect}
                      sourceChain={sourceChain}
                      onSourceChainChange={handleSourceChainChange}
                      walletAddress={activeUserAddress ?? null}
                      onInitiateOfframp={handleFormInitiateOfframp}
                      onPricingUpdate={handlePricingUpdate}
                      usdcBalance={
                        sourceChain === "stellar"
                          ? stellarUsdcBalanceRaw
                          : externalBalances
                            ? Number(externalBalances.usdc)
                            : null
                      }
                      isLoadingBalance={
                        sourceChain === "stellar"
                          ? isLoadingBalance
                          : externalWallet.isConnected && !externalBalances
                      }
                    />
                  </div>
                </div>
                <div className="row-span-2 col-start-2 max-[1100px]:order-2 max-[1100px]:row-auto max-[1100px]:col-auto">
                  <RightPanel
                    stats={platformStats}
                    isConnected={uiIsConnected}
                    isConnecting={uiIsConnecting}
                    amount={pricingState.amount}
                    quote={pricingState.quote}
                    isLoadingQuote={pricingState.isLoadingQuote}
                    currency={pricingState.currency}
                    onConnect={handleConnect}
                  />
                </div>
                <div className="col-start-1 max-[1100px]:order-3 max-[1100px]:col-auto">
                  <RecentTransactionsTable
                    rows={platformStats?.recentTransactions ?? []}
                    isLive={true}
                  />
                </div>
              </div>

              <ProgressSteps
                isConnected={uiIsConnected}
                isConnecting={uiIsConnecting}
              />
            </>
          )}
        </div>
      </section>

      <ErrorToast message={toastError} onDismiss={() => setToastError(null)} />

      <TransactionProgressModal
        isOpen={showProgressModal && offrampInitiator === "form" && !embedded}
        currentStep={offrampStep}
        failedAtStep={lastOfframpStepRef.current}
        error={offrampError}
        sourceChainLabel={activeSourceChainLabel}
        onCancel={handleCancelOfframpFlow}
        onClose={closeOfframpFlow}
      />
    </main>
  );
}

/**
 * Where an onramp can deliver USDC.
 *
 * Two ways a chain gets its USDC:
 *  - "bridge" (Stellar only): Paycrest settles on Base into the platform hot
 *    wallet and we CCTP-bridge it on, because Paycrest has no Stellar support.
 *  - "direct" (every other chain): Paycrest settles straight into the user's
 *    own wallet on that network. No hot wallet, no bridge, nothing custodial,
 *    and `settled` from Paycrest IS delivery.
 *
 * The distinction is load-bearing: a direct order must never reach the
 * bridge, or it would burn USDC out of the hot wallet that belongs to other
 * users' Stellar orders. See handleOnrampSettled.
 *
 * Pure and dependency-free so the browser bundle can use it too.
 */

export type OnrampDeliveryChain =
  | "stellar"
  | "base"
  | "ethereum"
  | "arbitrum"
  | "polygon"
  | "solana";

type AddressKind = "stellar" | "evm" | "solana";

export interface OnrampDeliveryChainConfig {
  code: OnrampDeliveryChain;
  label: string;
  delivery: "bridge" | "direct";
  /** Paycrest's network id for the order. Stellar orders settle on Base. */
  paycrestNetwork: string;
  addressKind: AddressKind;
  /** Explorer transaction URL prefix (hash appended). */
  explorerTx: string;
  /**
   * Smallest order Paycrest accepts on this network, in USDC, where it is
   * higher than the default. Paycrest only reveals it in the 400 at order
   * creation (no API returns it up front), so it is kept here and enforced
   * in the form before the user fills anything in.
   */
  minUsdc?: number;
}

/** Floor for every network without its own; matches the offramp form. */
export const DEFAULT_ONRAMP_MIN_USDC = 0.7;

// Order here is the order the picker shows.
export const ONRAMP_DELIVERY_CHAINS: Record<OnrampDeliveryChain, OnrampDeliveryChainConfig> = {
  stellar: {
    code: "stellar",
    label: "Stellar",
    delivery: "bridge",
    paycrestNetwork: "base",
    addressKind: "stellar",
    explorerTx: "https://stellar.expert/explorer/public/tx/",
  },
  base: {
    code: "base",
    label: "Base",
    delivery: "direct",
    paycrestNetwork: "base",
    addressKind: "evm",
    explorerTx: "https://basescan.org/tx/",
  },
  ethereum: {
    code: "ethereum",
    label: "Ethereum",
    delivery: "direct",
    paycrestNetwork: "ethereum",
    addressKind: "evm",
    explorerTx: "https://etherscan.io/tx/",
  },
  arbitrum: {
    code: "arbitrum",
    label: "Arbitrum",
    delivery: "direct",
    paycrestNetwork: "arbitrum-one",
    addressKind: "evm",
    explorerTx: "https://arbiscan.io/tx/",
  },
  polygon: {
    code: "polygon",
    label: "Polygon",
    delivery: "direct",
    paycrestNetwork: "polygon",
    addressKind: "evm",
    explorerTx: "https://polygonscan.com/tx/",
  },
  solana: {
    code: "solana",
    label: "Solana",
    delivery: "direct",
    paycrestNetwork: "solana",
    addressKind: "solana",
    explorerTx: "https://solscan.io/tx/",
    // Paycrest rejects Solana orders under about 1 USDC ("below the minimum
    // of 1502.29" NGN at a ~1,502 rate, 2026-12-10). 1.05 leaves room for
    // the rate moving between the quote and the order.
    minUsdc: 1.05,
  },
};

const ADDRESS_PATTERN: Record<AddressKind, RegExp> = {
  stellar: /^G[A-Z2-7]{55}$/,
  evm: /^0x[a-fA-F0-9]{40}$/,
  // Base58 public key: no 0, O, I or l.
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
};

/**
 * Rollout gate: `NEXT_PUBLIC_ONRAMP_DELIVERY_CHAINS_ENABLED`, a comma list of
 * chain codes. Separate from the offramp allowlist on purpose: buying on a
 * chain depends on Paycrest buy-side liquidity there, which is a different
 * question from whether we can burn from it. Stellar is always on.
 * Read fresh each call so tests can flip it.
 */
function enabledDirectChains(): Set<string> {
  const raw = process.env.NEXT_PUBLIC_ONRAMP_DELIVERY_CHAINS_ENABLED ?? "";
  return new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function parseDeliveryChain(value: unknown): OnrampDeliveryChain | null {
  const v = String(value ?? "").trim().toLowerCase();
  return v in ONRAMP_DELIVERY_CHAINS ? (v as OnrampDeliveryChain) : null;
}

export function isOnrampChainEnabled(chain: OnrampDeliveryChain): boolean {
  if (chain === "stellar") return true;
  return chain in ONRAMP_DELIVERY_CHAINS && enabledDirectChains().has(chain);
}

export function onrampDeliveryChainOptions(): { code: OnrampDeliveryChain; name: string }[] {
  return Object.values(ONRAMP_DELIVERY_CHAINS)
    .filter((c) => isOnrampChainEnabled(c.code))
    .map((c) => ({ code: c.code, name: c.label }));
}

export function onrampMinUsdc(chain: OnrampDeliveryChain): number {
  return ONRAMP_DELIVERY_CHAINS[chain].minUsdc ?? DEFAULT_ONRAMP_MIN_USDC;
}

export function isDirectDelivery(chain: OnrampDeliveryChain): boolean {
  return ONRAMP_DELIVERY_CHAINS[chain].delivery === "direct";
}

export function paycrestNetworkFor(chain: OnrampDeliveryChain): string {
  return ONRAMP_DELIVERY_CHAINS[chain].paycrestNetwork;
}

export function isValidDeliveryAddress(chain: OnrampDeliveryChain, address: string): boolean {
  if (!address) return false;
  return ADDRESS_PATTERN[ONRAMP_DELIVERY_CHAINS[chain].addressKind].test(address);
}

/** The chain an onramp record delivers to. Records from before multichain are Stellar. */
export function deliveryChainOf(record: {
  deliveryChain?: OnrampDeliveryChain;
  userStellarAddress?: string;
  recipientAddress?: string;
}): OnrampDeliveryChain {
  return record.deliveryChain ?? "stellar";
}

/** The wallet an onramp record delivers to, on its delivery chain. */
export function deliveryAddressOf(record: {
  recipientAddress?: string;
  userStellarAddress?: string;
}): string | undefined {
  return record.recipientAddress ?? record.userStellarAddress;
}

export function deliveryChainLabel(chain: OnrampDeliveryChain): string {
  return ONRAMP_DELIVERY_CHAINS[chain].label;
}

export function explorerTxUrl(chain: OnrampDeliveryChain, hash: string | undefined): string | null {
  return hash ? `${ONRAMP_DELIVERY_CHAINS[chain].explorerTx}${hash}` : null;
}

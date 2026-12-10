/**
 * Catch a direct-delivery onramp up with Paycrest's own view of it.
 *
 * Direct orders are paid straight into the user's wallet, so Paycrest's
 * `settled` is delivery — but we only learn of it from the webhook, and a
 * missed webhook (2026-11-25: the old domain's redirect swallowed every one)
 * would leave the user watching "pending" forever. The status stream calls
 * this on a slow cadence so an open tab resolves from the API instead.
 *
 * Read-only with respect to money: it only marks records. Stellar orders are
 * skipped outright — their delivery is the bridge, and reaching it from here
 * is exactly what must never happen for a direct order and needs its own
 * locking for a Stellar one.
 */

import type { OnrampStatus } from "../offramp/types";
import { deliveryChainOf, isDirectDelivery, type OnrampDeliveryChain } from "./delivery-chains";

const TERMINAL = new Set<OnrampStatus>(["delivered", "refunded", "expired"]);
// Paycrest statuses we copy across as-is (everything short of delivery).
const PASS_THROUGH = new Set<OnrampStatus>([
  "pending",
  "deposited",
  "validated",
  "settling",
  "refunding",
  "refunded",
  "expired",
]);

export interface ReconcileDeps {
  fetchStatus: (orderId: string) => Promise<{ status: string; txHash?: string; amount?: string }>;
  markDelivered: (
    orderId: string,
    opts: { deliveryTxHash?: string; deliveredUsdc?: string },
  ) => Promise<void>;
  updateStatus: (orderId: string, status: OnrampStatus) => Promise<void>;
}

/** Returns the status applied, or null when nothing was (or should be) changed. */
export async function reconcileDirectOnramp(
  record: { orderId: string; status: OnrampStatus; deliveryChain?: OnrampDeliveryChain },
  deps: ReconcileDeps,
): Promise<OnrampStatus | null> {
  if (!isDirectDelivery(deliveryChainOf(record))) return null;
  if (TERMINAL.has(record.status)) return null;

  let live: { status: string; txHash?: string; amount?: string };
  try {
    live = await deps.fetchStatus(record.orderId);
  } catch {
    return null;
  }
  const status = String(live?.status ?? "").toLowerCase() as OnrampStatus;

  if (status === "settled") {
    await deps.markDelivered(record.orderId, {
      deliveryTxHash: live.txHash,
      deliveredUsdc: live.amount,
    });
    return "delivered";
  }
  if (PASS_THROUGH.has(status)) {
    await deps.updateStatus(record.orderId, status);
    return status;
  }
  return null;
}

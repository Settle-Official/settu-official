/**
 * Keeps an order rate inside what Paycrest will accept.
 *
 * Paycrest rejects an order whose rate is more than PAYCREST_RATE_TOLERANCE
 * above its own market rate for that amount (see paycrest-order-errors.ts).
 * The provider book can price a band well above that market rate — on
 * 2 Dec 2026 the NGN/Base book offered 1431.91 for 1–9.99 USDC against a
 * market rate of 1423.91 — and a quote built from the book alone then promised
 * a rate no order could be placed at. Every such order failed with RATE_MOVED.
 *
 * Capping both the quote and the order at the same figure means the user is
 * shown what they will actually get, and the order is accepted first time.
 */

/** Paycrest's published tolerance around its market rate (0.2%). */
export const PAYCREST_RATE_TOLERANCE = 0.002;

/**
 * How far above the market rate we place a capped rate: under the tolerance,
 * so 2dp rounding and a market tick between quote and order can't push it out.
 */
const CAP_HEADROOM = 0.0015;

/**
 * The book rate, unless it sits beyond Paycrest's tolerance of `marketRate`, in
 * which case the highest rate Paycrest will reliably accept. Never raises a
 * rate. No usable market rate (lookup failed) leaves the book rate as it is —
 * the order route's tolerance-error retry still covers that case.
 */
export function capToPaycrestMarket(
  bookRate: number,
  marketRate: number | null | undefined,
): number {
  if (marketRate == null || !Number.isFinite(marketRate) || marketRate <= 0) {
    return bookRate;
  }
  const ceiling = Math.floor(marketRate * (1 + CAP_HEADROOM) * 100) / 100;
  return bookRate > ceiling ? ceiling : bookRate;
}

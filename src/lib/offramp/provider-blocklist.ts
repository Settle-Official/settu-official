/**
 * Paycrest providers Settu must not route offramp orders to.
 *
 * Set `PAYCREST_BLOCKED_PROVIDER_IDS` (comma-separated, exact IDs) in Vercel to
 * stop sending orders to a provider that is failing — e.g. WYjUQLBk on
 * 10 Dec 2026, whose orders were refunded or vanished from Paycrest's API while
 * the USDC sat in the Gateway. Read on every call, so a change takes effect on
 * the next request after redeploy-free env updates propagate (or a redeploy).
 * Server-only: never exposed to the client.
 */
export function blockedProviderIds(): string[] {
  return (process.env.PAYCREST_BLOCKED_PROVIDER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when `providerId` is on the blocklist. Provider IDs are case-sensitive. */
export function isProviderBlocked(providerId: string | null | undefined): boolean {
  if (!providerId) return false;
  return blockedProviderIds().includes(providerId.trim());
}

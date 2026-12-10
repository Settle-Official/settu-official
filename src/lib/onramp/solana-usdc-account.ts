/**
 * Does a Solana wallet already hold a USDC token account?
 *
 * Paycrest's onramp delivers to `destination.recipient.address` and requires
 * that wallet to "already have a token account for the stablecoin's mint"
 * (docs.paycrest.io/resources/supported-stablecoins). Without one the
 * settlement cannot land, so the order route checks before taking the user's
 * money rather than after.
 *
 * Plain JSON-RPC so the route doesn't pull in @solana/web3.js.
 */

export type SolanaUsdcAccountState = "exists" | "missing" | "unknown";

export async function checkSolanaUsdcAccount(
  owner: string,
  opts: { rpcUrl: string; mint: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<SolanaUsdcAccountState> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(opts.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountsByOwner",
        params: [owner, { mint: opts.mint }, { encoding: "jsonParsed" }],
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
    });
    if (!res.ok) return "unknown";
    const body = (await res.json().catch(() => null)) as
      | { result?: { value?: unknown } }
      | null;
    const value = body?.result?.value;
    if (!Array.isArray(value)) return "unknown";
    return value.length > 0 ? "exists" : "missing";
  } catch {
    return "unknown";
  }
}

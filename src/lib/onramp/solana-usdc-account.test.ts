import test from "node:test";
import assert from "node:assert/strict";
import { checkSolanaUsdcAccount } from "./solana-usdc-account";

const OWNER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function rpc(result: unknown, status = 200) {
  const calls: any[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(result), { status });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("asks the RPC for the owner's token accounts of the USDC mint", async () => {
  const { fetchImpl, calls } = rpc({ jsonrpc: "2.0", id: 1, result: { value: [{ pubkey: "x" }] } });
  await checkSolanaUsdcAccount(OWNER, { rpcUrl: "https://rpc.example", mint: MINT, fetchImpl });
  assert.equal(calls[0].url, "https://rpc.example");
  assert.equal(calls[0].body.method, "getTokenAccountsByOwner");
  assert.equal(calls[0].body.params[0], OWNER);
  assert.deepEqual(calls[0].body.params[1], { mint: MINT });
});

test("an existing USDC account means delivery can go ahead", async () => {
  const { fetchImpl } = rpc({ jsonrpc: "2.0", id: 1, result: { value: [{ pubkey: "x" }] } });
  assert.equal(await checkSolanaUsdcAccount(OWNER, { rpcUrl: "u", mint: MINT, fetchImpl }), "exists");
});

test("no USDC account is reported as missing, not as an error", async () => {
  const { fetchImpl } = rpc({ jsonrpc: "2.0", id: 1, result: { value: [] } });
  assert.equal(await checkSolanaUsdcAccount(OWNER, { rpcUrl: "u", mint: MINT, fetchImpl }), "missing");
});

test("an RPC error or a bad response is 'unknown' — never mistaken for either answer", async () => {
  for (const body of [
    { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid param" } },
    { nonsense: true },
  ]) {
    const { fetchImpl } = rpc(body);
    assert.equal(await checkSolanaUsdcAccount(OWNER, { rpcUrl: "u", mint: MINT, fetchImpl }), "unknown");
  }
  const { fetchImpl } = rpc({}, 503);
  assert.equal(await checkSolanaUsdcAccount(OWNER, { rpcUrl: "u", mint: MINT, fetchImpl }), "unknown");
  const throwing = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  assert.equal(await checkSolanaUsdcAccount(OWNER, { rpcUrl: "u", mint: MINT, fetchImpl: throwing }), "unknown");
});

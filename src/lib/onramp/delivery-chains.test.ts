import test from "node:test";
import assert from "node:assert/strict";
import {
  ONRAMP_DELIVERY_CHAINS,
  onrampDeliveryChainOptions,
  isOnrampChainEnabled,
  isDirectDelivery,
  isValidDeliveryAddress,
  paycrestNetworkFor,
  deliveryChainOf,
  deliveryAddressOf,
  explorerTxUrl,
  parseDeliveryChain,
  onrampMinUsdc,
  DEFAULT_ONRAMP_MIN_USDC,
} from "./delivery-chains";

const ENV = "NEXT_PUBLIC_ONRAMP_DELIVERY_CHAINS_ENABLED";
function withEnv(value: string | undefined, fn: () => void) {
  const prev = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env[ENV];
    else process.env[ENV] = prev;
  }
}

const EVM = "0x7EF9BC8B9cea37b8236Ce85EcD63fa32e753df94";
const SOL = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const XLM = "GDUQGISOOWDLTRILUXXWSXU4I4LQXZUOYRGQCTDNLOWBITPT7YR73R6D";

test("Stellar is always offered, and nothing else until enabled", () => {
  withEnv(undefined, () => {
    assert.deepEqual(onrampDeliveryChainOptions().map((o) => o.code), ["stellar"]);
    assert.equal(isOnrampChainEnabled("stellar"), true);
    assert.equal(isOnrampChainEnabled("base"), false);
  });
});

test("the env flag turns chains on, in a fixed order, ignoring unknown names", () => {
  withEnv(" solana, base ,optimism,bogus", () => {
    assert.deepEqual(
      onrampDeliveryChainOptions().map((o) => o.code),
      ["stellar", "base", "solana"],
    );
    assert.equal(isOnrampChainEnabled("optimism" as never), false);
  });
});

test("only Stellar bridges through the hot wallet; every other chain is direct", () => {
  assert.equal(isDirectDelivery("stellar"), false);
  for (const c of ["base", "ethereum", "arbitrum", "polygon", "solana"] as const) {
    assert.equal(isDirectDelivery(c), true, c);
  }
});

test("each direct chain maps to Paycrest's own network id", () => {
  assert.equal(paycrestNetworkFor("base"), "base");
  assert.equal(paycrestNetworkFor("ethereum"), "ethereum");
  assert.equal(paycrestNetworkFor("arbitrum"), "arbitrum-one");
  assert.equal(paycrestNetworkFor("polygon"), "polygon");
  assert.equal(paycrestNetworkFor("solana"), "solana");
  // Stellar orders settle on Base, into the hot wallet.
  assert.equal(paycrestNetworkFor("stellar"), "base");
});

test("addresses are checked against the chain they will be paid on", () => {
  assert.equal(isValidDeliveryAddress("stellar", XLM), true);
  assert.equal(isValidDeliveryAddress("stellar", EVM), false);
  for (const c of ["base", "ethereum", "arbitrum", "polygon"] as const) {
    assert.equal(isValidDeliveryAddress(c, EVM), true, c);
    assert.equal(isValidDeliveryAddress(c, EVM.toLowerCase()), true, c);
    assert.equal(isValidDeliveryAddress(c, SOL), false, c);
    assert.equal(isValidDeliveryAddress(c, XLM), false, c);
  }
  assert.equal(isValidDeliveryAddress("solana", SOL), true);
  assert.equal(isValidDeliveryAddress("solana", EVM), false);
  // Base58 has no 0, O, I or l.
  assert.equal(isValidDeliveryAddress("solana", "0OIl" + SOL.slice(4)), false);
  assert.equal(isValidDeliveryAddress("base", ""), false);
  assert.equal(isValidDeliveryAddress("base", ` ${EVM} `), false, "callers trim first");
});

test("unknown chain strings are rejected, known ones parsed", () => {
  assert.equal(parseDeliveryChain("Arbitrum"), "arbitrum");
  assert.equal(parseDeliveryChain("optimism"), null);
  assert.equal(parseDeliveryChain(undefined), null);
  assert.equal(parseDeliveryChain(""), null);
});

test("records written before this change read as Stellar", () => {
  const legacy = { userStellarAddress: XLM };
  assert.equal(deliveryChainOf(legacy), "stellar");
  assert.equal(deliveryAddressOf(legacy), XLM);
  const direct = { deliveryChain: "solana" as const, recipientAddress: SOL };
  assert.equal(deliveryChainOf(direct), "solana");
  assert.equal(deliveryAddressOf(direct), SOL);
});

test("explorer links point at the chain that carried the delivery", () => {
  const h = "0xabc";
  assert.match(explorerTxUrl("base", h)!, /basescan\.org\/tx\/0xabc$/);
  assert.match(explorerTxUrl("arbitrum", h)!, /arbiscan\.io\/tx\/0xabc$/);
  assert.match(explorerTxUrl("solana", "sig")!, /solscan\.io\/tx\/sig$/);
  assert.match(explorerTxUrl("stellar", "abc")!, /stellar\.expert.*\/tx\/abc$/);
  assert.equal(explorerTxUrl("base", undefined), null);
});

test("every chain has a label for the UI", () => {
  for (const c of Object.values(ONRAMP_DELIVERY_CHAINS)) assert.ok(c.label.length > 0);
});

test("Solana's order floor is above Paycrest's ~1 USDC minimum; the rest use the default", () => {
  // Paycrest: "Amount is below the minimum of 1502.29 for this network" at a ~1,502 NGN rate.
  assert.ok(onrampMinUsdc("solana") > 1);
  for (const chain of ["stellar", "base", "ethereum", "arbitrum", "polygon"] as const) {
    assert.equal(onrampMinUsdc(chain), DEFAULT_ONRAMP_MIN_USDC);
  }
});

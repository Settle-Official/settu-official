import test from "node:test";
import assert from "node:assert/strict";

import {
  selectTopProviders,
  PROVIDER_QUEUE_LIMIT,
  DEFAULT_MIN_SUCCESS_PERCENT,
} from "./provider-routing";
import type { MarketOffer, MarketSide } from "./types";

// Fixture mirrors a real `GET /v2/markets?side=sell&fiat=NGN&token=USDC&network=base`
// response: 16 tiers across 5 distinct providers, with one provider (MKgxdEsQ)
// publishing four separate bands.
function offer(
  providerId: string,
  rate: string,
  min: string,
  max: string,
  balance: string,
  successPercent: string | null,
  settled = 100,
  overrides: Partial<MarketOffer> = {},
): MarketOffer {
  return {
    providerId,
    side: "sell",
    token: "USDC",
    fiat: "NGN",
    network: "base",
    rate,
    rateType: "floating",
    min,
    max,
    balance,
    balanceCurrency: "NGN",
    balanceUsd: "0",
    settled,
    successPercent,
    ...overrides,
  };
}

const BOOK: MarketOffer[] = [
  offer("MKgxdEsQ", "1360.32", "100", "1000", "948775.07", "98.42", 2431),
  offer("MKgxdEsQ", "1360.32", "1001", "3000", "948775.07", "98.42", 2431),
  offer("WYjUQLBk", "1360.32", "101", "500", "1075728.81", "98.23", 9425),
  offer("hvMxgGXM", "1360.32", "500", "2000", "212206.98", "97.18", 414),
  offer("FZvfAEyg", "1360.32", "100.000999", "249", "112072.18", "98.43", 2322),
  offer("FZvfAEyg", "1360.32", "250.000999", "400", "112072.18", "98.43", 2322),
  offer("FZvfAEyg", "1360.32", "400.000999", "2000", "112072.18", "98.43", 2322),
  offer("WYjUQLBk", "1359.72", "30", "100.99", "1075728.81", "98.23", 9425),
  offer("kVMyxKfB", "1359.32", "250", "2000", "327853956.26", "95.67", 4485),
  offer("MKgxdEsQ", "1359.32", "31", "99", "948775.07", "98.42", 2431),
  offer("FZvfAEyg", "1359.32", "50.000999", "99.9", "112072.18", "98.43", 2322),
  offer("etoMCRIY", "1359.32", "0.5", "7000", "40384523.21", "90.11", 4410),
  offer("MKgxdEsQ", "1358.32", "5", "30", "948775.07", "98.42", 2431),
  offer("FZvfAEyg", "1358.32", "30.000999", "50", "112072.18", "98.43", 2322),
  offer("WYjUQLBk", "1358.12", "5", "29.99", "1075728.81", "98.23", 9425),
  offer("FZvfAEyg", "1354.32", "10.000999", "30", "112072.18", "98.43", 2322),
];

const BASE_OPTS = {
  side: "sell" as MarketSide,
  fiat: "NGN",
  token: "USDC",
  network: "base",
};

function shuffle<T>(items: T[], seed = 7): T[] {
  // Deterministic LCG shuffle so a failure is reproducible.
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

test("returns three distinct providers, never the same one twice", () => {
  const result = selectTopProviders(BOOK, { ...BASE_OPTS, amount: 500 });

  assert.equal(result.providerIds.length, PROVIDER_QUEUE_LIMIT);
  assert.equal(
    new Set(result.providerIds).size,
    PROVIDER_QUEUE_LIMIT,
    "queue must not repeat a provider — that would be one point of failure, not three",
  );
});

test("phase ordering: best rate does not rescue a provider whose band excludes the amount", () => {
  // Top of the book by rate, but only fills 5-10 USDC.
  const book = [
    ...BOOK,
    offer("NARROW01", "9999.99", "5", "10", "999999999", "99.99", 5000),
  ];
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 500 });

  assert.ok(
    !result.providerIds.includes("NARROW01"),
    "a provider that cannot settle the amount must be filtered out before ranking",
  );
  // Best eligible offer still leads the queue; the order is priced at the queue's floor.
  assert.equal(Number(result.offers[0].rate), 1360.32);
  assert.ok(result.rate <= 1360.32);
});

test("phase ordering: best rate does not rescue a provider with insufficient balance", () => {
  // Band covers the amount and the rate is unbeatable, but it can only pay 100 NGN.
  const book = [
    ...BOOK,
    offer("BROKE001", "9999.99", "1", "5000", "100", "99.99", 5000),
  ];
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 500 });

  assert.ok(
    !result.providerIds.includes("BROKE001"),
    "liquidity is a capability gate, not a ranking penalty",
  );
  // Best eligible offer still leads the queue; the order is priced at the queue's floor.
  assert.equal(Number(result.offers[0].rate), 1360.32);
  assert.ok(result.rate <= 1360.32);
});

test("picks the tier whose band contains the amount, not another band of the same provider", () => {
  const result = selectTopProviders(BOOK, { ...BASE_OPTS, amount: 500 });
  const mk = result.offers.find((o) => o.providerId === "MKgxdEsQ");

  assert.ok(mk, "MKgxdEsQ should qualify at 500");
  assert.equal(mk.min, "100");
  assert.equal(mk.max, "1000");
});

test("excludes providers whose bands top out below the amount", () => {
  const result = selectTopProviders(BOOK, { ...BASE_OPTS, amount: 2500 });

  // Only MKgxdEsQ (1001-3000) and etoMCRIY (0.5-7000) have a band covering 2500,
  // and MKgxdEsQ is then dropped on liquidity: 2500 * 1360.32 = 3,400,800 NGN
  // needed against a 948,775 NGN balance. Both gates are doing work here.
  assert.deepEqual(result.providerIds, ["etoMCRIY"]);
  assert.ok(!result.providerIds.includes("WYjUQLBk"), "band tops out at 500");
  assert.ok(!result.providerIds.includes("hvMxgGXM"), "band tops out at 2000");
});

test("rate ties break by successPercent, then settled, then providerId", () => {
  const book = [
    offer("bbb", "1000", "1", "5000", "99999999", "95.00", 100),
    offer("aaa", "1000", "1", "5000", "99999999", "95.00", 100),
    offer("ccc", "1000", "1", "5000", "99999999", "95.00", 900),
    offer("ddd", "1000", "1", "5000", "99999999", "99.00", 100),
  ];
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 100, limit: 4 });

  // ddd: highest success. ccc: same success as aaa/bbb but more settled.
  // aaa before bbb: alphabetical final key.
  assert.deepEqual(result.providerIds, ["ddd", "ccc", "aaa", "bbb"]);
});

test("ordering is stable regardless of the order the API returned rows in", () => {
  const expected = selectTopProviders(BOOK, { ...BASE_OPTS, amount: 500 }).providerIds;

  for (let seed = 1; seed <= 5; seed++) {
    const result = selectTopProviders(shuffle(BOOK, seed), {
      ...BASE_OPTS,
      amount: 500,
    });
    assert.deepEqual(result.providerIds, expected, `unstable for seed ${seed}`);
  }
});

test("drops a provider whose balance cannot cover amount * rate", () => {
  // 10 USDC * 1400 = 14,000 NGN required; provider holds 13,999.
  const book = [offer("THIN0001", "1400", "1", "100", "13999", "99.00")];
  assert.deepEqual(
    selectTopProviders(book, { ...BASE_OPTS, amount: 10 }).providerIds,
    [],
  );

  const funded = [offer("THIN0001", "1400", "1", "100", "14000", "99.00")];
  assert.deepEqual(
    selectTopProviders(funded, { ...BASE_OPTS, amount: 10 }).providerIds,
    ["THIN0001"],
  );
});

test("a null successPercent fails the floor", () => {
  const book = [
    offer("NOHIST01", "1400", "1", "100", "99999999", null),
    offer("HASHIST1", "1300", "1", "100", "99999999", "95.00"),
  ];
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 10 });

  assert.deepEqual(result.providerIds, ["HASHIST1"]);
  assert.equal(result.relaxedSuccessFloor, false);
});

test("relaxes the success floor rather than returning nothing", () => {
  const book = [
    offer("WEAK0001", "1400", "1", "100", "99999999", "40.00"),
    offer("WEAK0002", "1300", "1", "100", "99999999", null),
  ];
  // Spread limit off: this test is about the success floor, not the price spread.
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 10, maxQueueSpread: 1 });

  assert.equal(result.relaxedSuccessFloor, true);
  assert.deepEqual(result.providerIds, ["WEAK0001", "WEAK0002"]);
  assert.ok(DEFAULT_MIN_SUCCESS_PERCENT > 40);
});

test("empty and malformed books return an empty selection instead of throwing", () => {
  for (const book of [
    [],
    undefined as unknown as MarketOffer[],
    [offer("BAD00001", "not-a-number", "1", "100", "99999999", "99.00")],
    [offer("BAD00002", "1400", "abc", "xyz", "99999999", "99.00")],
    [offer("BAD00003", "1400", "1", "100", "not-a-balance", "99.00")],
  ]) {
    const result = selectTopProviders(book, { ...BASE_OPTS, amount: 10 });
    assert.deepEqual(result.providerIds, []);
    assert.equal(result.rate, 0);
  }
});

test("ignores rows from other corridors in the same book", () => {
  const book = [
    offer("NGNONLY1", "1400", "1", "100", "99999999", "99.00"),
    offer("KESONLY1", "129", "1", "100", "99999999", "99.00", 100, {
      fiat: "KES",
      balanceCurrency: "KES",
    }),
    offer("USDTONLY", "1450", "1", "100", "99999999", "99.00", 100, {
      token: "USDT",
    }),
    offer("POLYONLY", "1500", "1", "100", "99999999", "99.00", 100, {
      network: "polygon",
    }),
    offer("BUYSIDE1", "1600", "1", "100", "99999999", "99.00", 100, {
      side: "buy",
    }),
  ];
  const result = selectTopProviders(book, { ...BASE_OPTS, amount: 10 });

  assert.deepEqual(result.providerIds, ["NGNONLY1"]);
});

test("buy side ranks by lowest rate", () => {
  const book: MarketOffer[] = [
    offer("EXPENSIV", "1500", "1", "1000", "99999999", "99.00", 100, { side: "buy" }),
    offer("CHEAPEST", "1400", "1", "1000", "99999999", "99.00", 100, { side: "buy" }),
    offer("MIDPRICE", "1450", "1", "1000", "99999999", "99.00", 100, { side: "buy" }),
  ];
  // Ranking alone (spread limit off): cheapest first.
  const ranked = selectTopProviders(book, { ...BASE_OPTS, side: "buy", amount: 10, maxQueueSpread: 1 });
  assert.deepEqual(ranked.providerIds, ["CHEAPEST", "MIDPRICE", "EXPENSIV"]);
  assert.equal(ranked.rate, 1500); // buy side: priced at the queue's highest

  // Default spread: the 3.6%/7% dearer backups are dropped, not priced in.
  const result = selectTopProviders(book, { ...BASE_OPTS, side: "buy", amount: 10 });
  assert.deepEqual(result.providerIds, ["CHEAPEST"]);
  assert.equal(result.rate, 1400);
});

test("respects an explicit limit", () => {
  const result = selectTopProviders(BOOK, { ...BASE_OPTS, amount: 500, limit: 1 });
  assert.equal(result.providerIds.length, 1);
});

test("a non-positive amount selects nothing", () => {
  for (const amount of [0, -5, Number.NaN]) {
    assert.deepEqual(
      selectTopProviders(BOOK, { ...BASE_OPTS, amount }).providerIds,
      [],
    );
  }
});

// --- provider blocklist ------------------------------------------------------
import { blockedProviderIds, isProviderBlocked } from "./provider-blocklist";

test("a blocked provider is never selected, even with the best rate", () => {
  // 10 Dec 2026: WYjUQLBk topped the ~100 USDC band and kept stranding orders.
  const book = [
    offer("WYjUQLBk", "1484.96", "99.01", "999.99", "3000000", "98.28"),
    offer("YyPrHKaI", "1483.47", "30", "99.99", "3000000", "99.27"),
    offer("etoMCRIY", "1481.61", "10", "99.99", "20000000", "92.67"),
  ];
  const open = selectTopProviders(book, { ...BASE_OPTS, amount: 99.7009 });
  assert.equal(open.providerIds[0], "WYjUQLBk");

  const blocked = selectTopProviders(book, { ...BASE_OPTS, amount: 99.7009, excludeProviderIds: ["WYjUQLBk"] });
  assert.ok(!blocked.providerIds.includes("WYjUQLBk"));
  assert.equal(blocked.providerIds[0], "YyPrHKaI");
  // etoMCRIY (1481.61) is within the queue spread, so the order is priced where it can fill too.
  assert.equal(blocked.rate, 1481.61);
});

test("blocklist env: comma-separated exact IDs, whitespace ignored, empty means none", () => {
  const before = process.env.PAYCREST_BLOCKED_PROVIDER_IDS;
  try {
    process.env.PAYCREST_BLOCKED_PROVIDER_IDS = " WYjUQLBk , ,abc123 ";
    assert.deepEqual(blockedProviderIds(), ["WYjUQLBk", "abc123"]);
    assert.equal(isProviderBlocked("WYjUQLBk"), true);
    assert.equal(isProviderBlocked("wyjuqlbk"), false); // IDs are case-sensitive
    assert.equal(isProviderBlocked(""), false);
    delete process.env.PAYCREST_BLOCKED_PROVIDER_IDS;
    assert.deepEqual(blockedProviderIds(), []);
    assert.equal(isProviderBlocked("WYjUQLBk"), false);
  } finally {
    if (before === undefined) delete process.env.PAYCREST_BLOCKED_PROVIDER_IDS;
    else process.env.PAYCREST_BLOCKED_PROVIDER_IDS = before;
  }
});


// --- queue floor pricing -----------------------------------------------------

test("22 Dec 2026: priced at the queue floor, so the backup can take it when the top provider stalls", () => {
  // YyPrHKaI topped the ~50 USDC band and filled nothing for 3 hours; etoMCRIY
  // couldn't take orders priced at YyPrHKaI's 1456.06. HECFtPpW held ₦219.
  const book = [
    offer("YyPrHKaI", "1456.06", "30", "99.99", "2857541", "99.37", 2214),
    offer("HECFtPpW", "1456.05", "0.1", "5000", "219", "100", 110),
    offer("etoMCRIY", "1454.2", "10", "99.99", "8669547", "92.76", 6405),
  ];
  const r = selectTopProviders(book, { ...BASE_OPTS, amount: 49.85 });
  assert.deepEqual(r.providerIds, ["YyPrHKaI", "etoMCRIY"]);
  assert.equal(r.rate, 1454.2, "every queued provider must be able to fill the order's rate");
});

test("a backup far below the best rate is dropped, not allowed to reprice the user", () => {
  const book = [
    offer("TOPPROV1", "1456", "1", "1000", "99999999", "99"),
    offer("NEARPROV", "1454", "1", "1000", "99999999", "99"), // 0.14% below: kept
    offer("FARPROV1", "1440", "1", "1000", "99999999", "99"), // 1.1% below: dropped
  ];
  const r = selectTopProviders(book, { ...BASE_OPTS, amount: 50 });
  assert.deepEqual(r.providerIds, ["TOPPROV1", "NEARPROV"]);
  assert.equal(r.rate, 1454);
});

test("queue spread stays inside Paycrest's 0.2% market-rate tolerance", async () => {
  const { MAX_QUEUE_SPREAD } = await import("./provider-routing");
  const { PAYCREST_RATE_TOLERANCE } = await import("./paycrest-rate-cap");
  assert.ok(MAX_QUEUE_SPREAD < PAYCREST_RATE_TOLERANCE);
});

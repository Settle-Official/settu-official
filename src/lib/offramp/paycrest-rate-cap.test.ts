import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PAYCREST_RATE_TOLERANCE,
  capToPaycrestMarket,
} from "./paycrest-rate-cap";

// Live NGN/Base figures from 2 Dec 2026: for 1–9.99 USDC the book's best offer
// was 1431.91 while Paycrest's own market rate for that band was 1423.91, so
// every order at the book rate was rejected as outside Paycrest's tolerance.
const BOOK_RATE = 1431.91;
const MARKET_RATE = 1423.91;

test("caps a book rate that Paycrest would reject to just inside its tolerance", () => {
  const capped = capToPaycrestMarket(BOOK_RATE, MARKET_RATE);

  assert.ok(capped < BOOK_RATE, "the over-tolerance book rate is not used");
  // Strictly inside the tolerance band, so Paycrest accepts it first time.
  assert.ok(capped < MARKET_RATE * (1 + PAYCREST_RATE_TOLERANCE));
  // ...and never below Paycrest's own market rate.
  assert.ok(capped >= MARKET_RATE);
});

test("leaves a book rate already within tolerance untouched", () => {
  // The 10–29.99 band on the same day: book 1431.92, market 1433.92.
  assert.equal(capToPaycrestMarket(1431.92, 1433.92), 1431.92);
});

test("never raises a book rate that sits below the market rate", () => {
  assert.equal(capToPaycrestMarket(1400, 1433.92), 1400);
});

test("falls back to the book rate when there is no usable market rate", () => {
  assert.equal(capToPaycrestMarket(BOOK_RATE, null), BOOK_RATE);
  assert.equal(capToPaycrestMarket(BOOK_RATE, 0), BOOK_RATE);
  assert.equal(capToPaycrestMarket(BOOK_RATE, Number.NaN), BOOK_RATE);
});

test("rounds the capped rate to 2dp, as Paycrest quotes rates", () => {
  const capped = capToPaycrestMarket(BOOK_RATE, MARKET_RATE);
  assert.equal(capped, Number(capped.toFixed(2)));
});

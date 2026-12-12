import test from "node:test";
import assert from "node:assert/strict";
import { isFestiveDate } from "./season";

const on = (iso: string) => isFestiveDate(new Date(`${iso}T12:00:00`));

test("runs from 10 December", () => {
  assert.equal(on("2026-12-09"), false);
  assert.equal(on("2026-12-10"), true);
  assert.equal(on("2026-12-25"), true);
  assert.equal(on("2026-12-31"), true);
});

test("carries across the new year and stops on the 31st", () => {
  assert.equal(on("2027-01-01"), true);
  assert.equal(on("2027-01-06"), true);
  assert.equal(on("2027-01-30"), true);
  assert.equal(on("2027-01-31"), false);
  // February is the first clear month, and a leap year must not change that.
  assert.equal(on("2028-02-01"), false);
});

test("the rest of the year is plain — this is the point of the gate", () => {
  for (const date of [
    "2027-02-14",
    "2027-03-01",
    "2027-06-30",
    "2027-09-15",
    "2027-11-30",
  ]) {
    assert.equal(on(date), false, date);
  }
});

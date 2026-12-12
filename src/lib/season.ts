// Seasonal decoration, and the switch that turns it off by itself.
//
// Decoration nobody removes is the usual outcome — a snowy tree still up in
// March. This closes on its own, and the env override exists so it can be
// killed without a code change if it ever needs to be.

/** 10 December to 30 January, inclusive. Month is 1-based for readability. */
const START = { month: 12, day: 10 };
const END = { month: 1, day: 30 };

export function isFestiveDate(date: Date): boolean {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (month === START.month) return day >= START.day;
  if (month === END.month) return day <= END.day;
  return false;
}

/**
 * Whether to show the Christmas treatment.
 *
 * NEXT_PUBLIC_FESTIVE forces it either way: "1" to preview out of season,
 * "0" to switch it off mid-season without waiting for a date.
 */
export function isFestive(now: Date = new Date()): boolean {
  const override = process.env.NEXT_PUBLIC_FESTIVE;
  if (override === "1") return true;
  if (override === "0") return false;
  return isFestiveDate(now);
}

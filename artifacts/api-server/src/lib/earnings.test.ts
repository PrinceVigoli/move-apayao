import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeEarningDays } from "./earnings";

test("walk-ups count in the day's totals and are reported separately", () => {
  const days = mergeEarningDays(
    [{ date: "2026-12-15", count: 2, total: 100 }],
    [{ date: "2026-12-15", count: 1, total: 35.5 }],
  );
  assert.deepEqual(days, [
    {
      date: "2026-12-15",
      tripCount: 3,
      totalEarnings: 135.5,
      avgFare: 45.17,
      walkUpCount: 1,
      walkUpEarnings: 35.5,
    },
  ]);
});

test("a day with only walk-ups, or only app trips, still appears, in date order", () => {
  const days = mergeEarningDays(
    [{ date: "2026-12-16", count: 1, total: 60 }],
    [{ date: "2026-12-14", count: 2, total: 80 }],
  );
  assert.deepEqual(
    days.map((d) => [d.date, d.tripCount, d.totalEarnings, d.walkUpCount]),
    [
      ["2026-12-14", 2, 80, 2],
      ["2026-12-16", 1, 60, 0],
    ],
  );
});

test("numeric sums from Postgres (strings) are added as numbers", () => {
  const days = mergeEarningDays([], [{ date: "2026-12-15", count: 1, total: "40.25" as unknown as number }]);
  assert.equal(days[0]!.totalEarnings, 40.25);
});

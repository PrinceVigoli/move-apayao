import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDateRange } from "./http";

test("parseDateRange: default end date is today in Manila, not UTC (C6)", () => {
  // 16:00 UTC on 17 Dec is already 00:00 on 18 Dec in Manila.
  const now = new Date("2026-12-17T16:00:00.000Z");
  assert.deepEqual(parseDateRange({}, { defaultDays: 30, now }), {
    startDate: "2026-11-18",
    endDate: "2026-12-18",
  });
});

test("parseDateRange: one millisecond before Manila midnight is still the previous day", () => {
  const now = new Date("2026-12-17T15:59:59.999Z");
  assert.equal(parseDateRange({}, { now }).endDate, "2026-12-17");
});

test("parseDateRange: an invalid endDate falls back to the Manila today", () => {
  const now = new Date("2026-12-17T20:00:00.000Z");
  assert.equal(parseDateRange({ endDate: "not-a-date" }, { now }).endDate, "2026-12-18");
});

test("parseDateRange: explicit dates are kept and the span is clamped", () => {
  const now = new Date("2026-12-17T00:00:00.000Z");
  assert.deepEqual(parseDateRange({ startDate: "2026-12-01", endDate: "2026-12-10" }, { now }), {
    startDate: "2026-12-01",
    endDate: "2026-12-10",
  });
  assert.deepEqual(
    parseDateRange({ startDate: "2020-01-01", endDate: "2026-12-10" }, { maxDays: 10, now }),
    { startDate: "2026-11-30", endDate: "2026-12-10" },
  );
});

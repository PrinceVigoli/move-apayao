import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  CUSTOM_MAX_DAYS,
  PERIOD_CHIPS,
  WALK_UP_FARE_LABEL,
  addDays,
  applyRangeTap,
  breakdownLines,
  clampCustomRange,
  classifyEarningsError,
  daysInclusive,
  defaultCustomRange,
  earningsQueryParams,
  earningsStats,
  formatKm,
  formatPeso,
  manilaDateOfIso,
  manilaToday,
  minutesA11yLabel,
  minutesLabel,
  monthGrid,
  pesoA11yLabel,
  retryEarnings,
  totalsLines,
  tripKey,
  tripListDay,
  unmeasuredCaveat,
  workSummaryParams,
  workSummaryStats,
} from "./earnings-view";

const ZERO_BREAKDOWN = {
  base: 40,
  distance: 18.4,
  extraPassengers: 0,
  rounding: 0,
  minimumTopUp: 0,
  unexplained: 0,
  total: 58.4,
};

describe("copy (Part 18)", () => {
  it("chips and footnote are verbatim", () => {
    assert.deepEqual(
      PERIOD_CHIPS.map((c) => [c.key, c.label]),
      [
        ["today", "Today"],
        ["week", "This week"],
        ["month", "This month"],
        ["custom", "Custom"],
      ],
    );
    assert.equal(WALK_UP_FARE_LABEL, "Walk-up fare (entered by you)");
    assert.equal(CUSTOM_MAX_DAYS, 92);
  });
});

describe("Manila days", () => {
  it("manilaToday rolls over at 16:00Z", () => {
    assert.equal(manilaToday(Date.parse("2026-12-16T15:59:59.999Z")), "2026-12-16");
    assert.equal(manilaToday(Date.parse("2026-12-16T16:00:00Z")), "2026-12-17");
    assert.equal(manilaDateOfIso("2026-12-31T16:30:00.000Z"), "2027-01-01");
    assert.equal(manilaDateOfIso("2026-12-31T15:30:00.000Z"), "2026-12-31");
  });

  it("tripListDay adds the year only for other years and never throws", () => {
    const now = Date.parse("2026-12-22T04:00:00Z");
    const thisYear = tripListDay("2026-12-21T02:00:00Z", now);
    assert.match(thisYear, /Dec 21/);
    assert.doesNotMatch(thisYear, /2026/);
    // 16:30Z on Dec 31 is already Jan 1 in Manila: this year, no year shown.
    assert.match(tripListDay("2025-12-31T16:30:00Z", now), /Jan 1/);
    assert.doesNotMatch(tripListDay("2025-12-31T16:30:00Z", now), /2025|2026/);
    assert.match(tripListDay("2025-06-01T02:00:00Z", now), /2025/);
    assert.equal(tripListDay("not a date", now), "—");
    assert.equal(tripListDay("", now), "—");
  });

  it("addDays and daysInclusive cross months, years and leap days", () => {
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2028-03-01", -1), "2028-02-29");
    assert.equal(daysInclusive("2026-12-17", "2026-12-17"), 1);
    assert.equal(daysInclusive("2026-12-01", "2026-12-31"), 31);
  });
});

describe("clampCustomRange", () => {
  const today = "2026-12-17";

  it("keeps a valid range as is", () => {
    assert.deepEqual(clampCustomRange("2026-12-01", "2026-12-10", today), {
      from: "2026-12-01",
      to: "2026-12-10",
      adjusted: false,
    });
  });

  it("swaps a reversed range", () => {
    assert.deepEqual(clampCustomRange("2026-12-10", "2026-12-01", today), {
      from: "2026-12-01",
      to: "2026-12-10",
      adjusted: true,
    });
  });

  it("never ends after today", () => {
    assert.deepEqual(clampCustomRange("2026-12-10", "2026-12-25", today), {
      from: "2026-12-10",
      to: "2026-12-17",
      adjusted: true,
    });
    assert.deepEqual(clampCustomRange("2026-12-20", "2026-12-25", today), {
      from: "2026-12-17",
      to: "2026-12-17",
      adjusted: true,
    });
  });

  it("caps the span at 92 days, keeping the end", () => {
    const exact = clampCustomRange(addDays(today, -91), today, today);
    assert.equal(exact?.adjusted, false);
    assert.equal(daysInclusive(exact!.from, exact!.to), 92);

    const over = clampCustomRange("2026-01-01", today, today);
    assert.deepEqual(over, { from: addDays(today, -91), to: today, adjusted: true });
    assert.equal(daysInclusive(over!.from, over!.to), 92);
  });

  it("rejects malformed dates", () => {
    assert.equal(clampCustomRange("2026-13-01", today, today), null);
    assert.equal(clampCustomRange("yesterday", today, today), null);
    assert.equal(clampCustomRange("2026-02-30", "2026-03-01", today), null);
  });

  it("the default custom range is the last 7 days", () => {
    assert.deepEqual(defaultCustomRange(today), { from: "2026-12-11", to: today });
  });
});

describe("query params", () => {
  it("named periods send only the period (the server picks Manila days)", () => {
    assert.deepEqual(earningsQueryParams({ period: "today" }), { period: "today", limit: 50 });
    assert.deepEqual(earningsQueryParams({ period: "week" }, 100), {
      period: "week",
      limit: 50,
      offset: 100,
    });
    assert.deepEqual(workSummaryParams({ period: "month" }), { period: "month" });
  });

  it("custom sends from and to", () => {
    const sel = { period: "custom", from: "2026-12-01", to: "2026-12-10" } as const;
    assert.deepEqual(earningsQueryParams(sel), {
      period: "custom",
      from: "2026-12-01",
      to: "2026-12-10",
      limit: 50,
    });
    assert.deepEqual(workSummaryParams(sel), {
      period: "custom",
      from: "2026-12-01",
      to: "2026-12-10",
    });
  });
});

describe("range picker", () => {
  it("first tap starts a range, second ends it (in either order)", () => {
    let r = applyRangeTap({ from: null, to: null }, "2026-12-05");
    assert.deepEqual(r, { from: "2026-12-05", to: null });
    r = applyRangeTap(r, "2026-12-09");
    assert.deepEqual(r, { from: "2026-12-05", to: "2026-12-09" });
    // A third tap starts over.
    r = applyRangeTap(r, "2026-12-02");
    assert.deepEqual(r, { from: "2026-12-02", to: null });
    r = applyRangeTap(r, "2026-11-28");
    assert.deepEqual(r, { from: "2026-11-28", to: "2026-12-02" });
  });

  it("monthGrid is Monday-first with blank leading cells", () => {
    // 1 Dec 2026 is a Tuesday.
    const grid = monthGrid(2026, 12);
    assert.deepEqual(grid[0], [null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    assert.equal(grid.every((w) => w.length === 7), true);
    const days = grid.flat().filter(Boolean);
    assert.equal(days.length, 31);
    assert.equal(days[30], "2026-12-31");
    // Feb 2027 starts on a Monday.
    assert.equal(monthGrid(2027, 2)[0][0], "2027-02-01");
  });
});

describe("formatting", () => {
  it("formats pesos with centavos and separators, never -0", () => {
    assert.equal(formatPeso(0), "₱0.00");
    assert.equal(formatPeso(246.5), "₱246.50");
    assert.equal(formatPeso(1234567.891), "₱1,234,567.89");
    assert.equal(formatPeso(-0.4), "−₱0.40");
    assert.equal(formatPeso(-0.004), "₱0.00");
    assert.equal(formatPeso(0.1 + 0.2), "₱0.30");
  });

  it("peso a11y labels read naturally", () => {
    assert.equal(pesoA11yLabel(246.5), "246.50 pesos");
    assert.equal(pesoA11yLabel(-0.4), "minus 0.40 pesos");
    assert.equal(pesoA11yLabel(1), "1.00 peso");
  });

  it("formats km to one decimal", () => {
    assert.equal(formatKm(0), "0.0 km");
    assert.equal(formatKm(5.34), "5.3 km");
    assert.equal(formatKm(1234.56), "1,234.6 km");
  });

  it("minutes to an hours label", () => {
    assert.equal(minutesLabel(null), null);
    assert.equal(minutesLabel(0), "0 min");
    assert.equal(minutesLabel(45), "45 min");
    assert.equal(minutesLabel(60), "1 h");
    assert.equal(minutesLabel(150), "2 h 30 min");
    assert.equal(minutesLabel(605.6), "10 h 6 min");
    assert.equal(minutesA11yLabel(null), null);
    assert.equal(minutesA11yLabel(61), "1 hour 1 minute");
    assert.equal(minutesA11yLabel(150), "2 hours 30 minutes");
    assert.equal(minutesA11yLabel(0), "0 minutes");
  });
});

describe("line visibility", () => {
  it("hides Extra passengers, Minimum fare top-up and Rounding at 0, and Other unless unexplained is not 0", () => {
    const keys = breakdownLines(ZERO_BREAKDOWN).map((l) => l.key);
    assert.deepEqual(keys, ["base", "distance"]);
  });

  it("shows Rounding and Other when non-zero (including negatives and one centavo)", () => {
    const lines = breakdownLines({
      ...ZERO_BREAKDOWN,
      extraPassengers: 10,
      minimumTopUp: 5,
      rounding: -0.4,
      unexplained: 0.01,
    });
    assert.deepEqual(
      lines.map((l) => [l.key, l.label]),
      [
        ["base", "Base fare"],
        ["distance", "Distance"],
        ["extraPassengers", "Extra passengers"],
        ["minimumTopUp", "Minimum fare top-up"],
        ["rounding", "Rounding"],
        ["unexplained", "Other"],
      ],
    );
  });

  it("splits the distance into the way to the pickup and the trip, to the centavo", () => {
    for (const [distance, pickupDistance] of [[69.64, 20.31], [0.3, 0.1], [45, 45], [1234.56, 0.01]] as const) {
      const lines = breakdownLines({ ...ZERO_BREAKDOWN, distance, pickupDistance });
      assert.deepEqual(
        lines.map((l) => [l.key, l.label]),
        [["base", "Base fare"], ["pickupDistance", "Driver to pickup"], ["tripDistance", "Trip distance"]],
      );
      assert.equal(lines[1]!.amount, pickupDistance);
      assert.equal(Math.round(lines[1]!.amount * 100) + Math.round(lines[2]!.amount * 100), Math.round(distance * 100));
    }
  });

  it("keeps one Distance line when the server does not split it, or no way to the pickup was paid", () => {
    const one = [["base", ZERO_BREAKDOWN.base], ["distance", 30]];
    const at = (over: { pickupDistance?: number }) =>
      breakdownLines({ ...ZERO_BREAKDOWN, distance: 30, ...over }).map((l) => [l.key, l.amount]);
    assert.deepEqual(at({}), one);
    assert.deepEqual(at({ pickupDistance: undefined }), one);
    assert.deepEqual(at({ pickupDistance: 0 }), one, "walk-ups and trips before the update");
  });

  it("the period's lines are split the same way and still add up to all cash collected", () => {
    const lines = totalsLines({ ...ZERO_BREAKDOWN, base: 120, distance: 69.64, pickupDistance: 20.31, walkUps: 1, walkUpFare: 47.5 });
    assert.deepEqual(lines.map((l) => l.key), ["base", "pickupDistance", "tripDistance", "walkUpFare"]);
    assert.equal(lines.reduce((s, l) => s + Math.round(l.amount * 100), 0), 23_714);
  });

  it("treats float noise below a centavo as zero", () => {
    const keys = breakdownLines({ ...ZERO_BREAKDOWN, rounding: 1e-9, unexplained: -0.004 }).map((l) => l.key);
    assert.equal(keys.includes("rounding"), false);
    assert.equal(keys.includes("unexplained"), false);
  });

  it("shows Extra passengers and Minimum fare top-up at one centavo, hides float noise below it", () => {
    const withExtra = breakdownLines({ ...ZERO_BREAKDOWN, extraPassengers: 0.01 }).map((l) => l.key);
    assert.deepEqual(withExtra, ["base", "distance", "extraPassengers"]);
    const withTopUp = breakdownLines({ ...ZERO_BREAKDOWN, minimumTopUp: 0.01 }).map((l) => l.key);
    assert.deepEqual(withTopUp, ["base", "distance", "minimumTopUp"]);
    const noise = breakdownLines({ ...ZERO_BREAKDOWN, extraPassengers: 0.004, minimumTopUp: 0.004 }).map((l) => l.key);
    assert.deepEqual(noise, ["base", "distance"]);
  });

  it("totals add a walk-up line only when there were walk-ups", () => {
    const totals = {
      trips: 4,
      walkUps: 1,
      fare: 246.5,
      base: 120,
      distance: 69.64,
      extraPassengers: 10,
      rounding: -0.64,
      minimumTopUp: 0,
      unexplained: 0,
      walkUpFare: 47.5,
      km: 5.3,
      unmeasuredTrips: 2,
      passengers: 7,
      onlineMinutes: null,
    };
    const lines = totalsLines(totals);
    assert.deepEqual(lines.map((l) => l.key), [
      "base",
      "distance",
      "extraPassengers",
      "rounding",
      "walkUpFare",
    ]);
    assert.equal(lines.find((l) => l.key === "walkUpFare")?.label, "Walk-up fares (entered by you)");
    const sum = lines.reduce((s, l) => s + Math.round(l.amount * 100), 0);
    assert.equal(sum, Math.round(totals.fare * 100));
    assert.equal(
      totalsLines({ ...totals, walkUps: 0, walkUpFare: 0 }).some((l) => l.key === "walkUpFare"),
      false,
    );
  });

  it("stats hide hours online when null and show it when known", () => {
    const base = { trips: 4, km: 5.3, passengers: 7, onlineMinutes: null as number | null };
    assert.deepEqual(earningsStats(base).map((s) => s.key), ["trips", "km", "passengers"]);
    const withOnline = earningsStats({ ...base, onlineMinutes: 150 });
    assert.deepEqual(withOnline.map((s) => s.key), ["trips", "km", "passengers", "online"]);
    assert.equal(withOnline[3].value, "2 h 30 min");
    assert.equal(withOnline[3].label, "Hours online");
    assert.equal(withOnline[1].value, "5.3 km");
  });

  it("work summary stats carry no pesos", () => {
    const stats = workSummaryStats({ runs: 2, km: 32.4, passengers: 4, activeMinutes: 150 });
    assert.deepEqual(stats.map((s) => [s.key, s.value]), [
      ["runs", "2"],
      ["km", "32.4 km"],
      ["passengers", "4"],
      ["active", "2 h 30 min"],
    ]);
    assert.equal(stats.some((s) => s.value.includes("₱")), false);
  });

  it("the work summary says trip, as the e-jeep home does", () => {
    const [trips, , , time] = workSummaryStats({ runs: 2, km: 32.4, passengers: 4, activeMinutes: 150 });
    assert.deepEqual([trips.label, trips.a11y], ["Trips", "2 trips"]);
    assert.equal(workSummaryStats({ runs: 1, km: 0, passengers: 0, activeMinutes: 0 })[0].a11y, "1 trip");
    assert.equal(time.label, "Time on trips");
    assert.match(time.a11y, / on trips$/);
    const card = readFileSync(new URL("../components/WorkSummaryCard.tsx", import.meta.url), "utf8");
    assert.match(card, /No completed trips in this period\./);
    assert.equal(card.match(/\{d\.runs === 1 \? "trip" : "trips"\}/g)?.length, 2);
    assert.doesNotMatch(card, /"runs?"|completed runs/);
  });

  it("unmeasured caveat", () => {
    assert.equal(unmeasuredCaveat(0), null);
    assert.equal(unmeasuredCaveat(1), "1 trip had no measured distance and is not counted in km.");
    assert.equal(unmeasuredCaveat(3), "3 trips had no measured distance and are not counted in km.");
  });

  it("trip keys combine source and id", () => {
    assert.equal(tripKey({ source: "app", id: 7 }), "app:7");
    assert.notEqual(tripKey({ source: "app", id: 7 }), tripKey({ source: "walk_up", id: 7 }));
  });
});

describe("errors", () => {
  it("classifies wrong-app, bad request, offline and other", () => {
    assert.equal(
      classifyEarningsError({ status: 403, data: { code: "WRONG_SERVICE_APP" } }),
      "wrong_app",
    );
    assert.equal(classifyEarningsError({ status: 403, data: { error: "Forbidden" } }), "other");
    assert.equal(classifyEarningsError({ status: 400, data: { error: "Range too long" } }), "bad_request");
    assert.equal(classifyEarningsError(new TypeError("Network request failed")), "offline");
    assert.equal(classifyEarningsError(new Error("Boom")), "other");
  });

  it("does not retry 400, 401 or 403, and retries others twice", () => {
    assert.equal(retryEarnings(0, { status: 400 }), false);
    assert.equal(retryEarnings(0, { status: 401 }), false);
    assert.equal(retryEarnings(0, { status: 403, data: { code: "WRONG_SERVICE_APP" } }), false);
    assert.equal(retryEarnings(0, { status: 500 }), true);
    assert.equal(retryEarnings(1, { status: 500 }), true);
    assert.equal(retryEarnings(2, { status: 500 }), false);
  });
});

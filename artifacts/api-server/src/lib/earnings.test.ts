import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EARNINGS_MAX_DAYS,
  EARNINGS_TRIP_PAGE_MAX,
  WALK_UP_FARE_LABEL,
  buildEarnings,
  buildWorkSummary,
  fareBreakdown,
  fareBreakdownCentavos,
  measuredKm,
  mergeEarningDays,
  passengersForReservations,
  resolveEarningsPeriod,
  type AppTripRow,
  type WalkUpRow,
} from "./earnings";
import { LEGACY_DEFAULT_FARE_POLICY, chargedKm, estimateFare } from "./fare";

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

// ---------------------------------------------------------------------------
// fareBreakdown (Part 18, C7)

const policy = { baseFare: 40, perKmFare: 12, minimumFare: 40, extraPassengerFare: 10 };
const sumParts = (b: ReturnType<typeof fareBreakdown>) =>
  Math.round((b.base + b.distance + b.extraPassengers + b.rounding + b.minimumTopUp + b.unexplained) * 100);

test("fareBreakdown: a normal trip (3.27 km x P12 + base) sums exactly to estimateFare", () => {
  const fare = estimateFare(3.27, 1, policy); // 40 + 39.24 = 79.24 -> 79
  assert.equal(fare, 79);
  const b = fareBreakdown({ fareAmount: fare, distanceKm: 3.27, pickupLegKm: null, passengerCount: 1 }, policy);
  assert.deepEqual(b, {
    base: 40,
    distance: 39.24,
    pickupDistance: 0,
    extraPassengers: 0,
    rounding: -0.24,
    minimumTopUp: 0,
    unexplained: 0,
    total: 79,
  });
  assert.equal(sumParts(b), 7900);
});

test("fareBreakdown: a trip that hits the minimum gets a minimum top-up", () => {
  const p = { ...policy, baseFare: 20, minimumFare: 50 };
  const fare = estimateFare(1.5, 1, p); // 20 + 18 = 38 < 50
  assert.equal(fare, 50);
  const b = fareBreakdown({ fareAmount: fare, distanceKm: 1.5, pickupLegKm: null, passengerCount: 1 }, p);
  assert.equal(b.minimumTopUp, 12);
  assert.equal(b.rounding, 0);
  assert.equal(b.unexplained, 0);
  assert.equal(sumParts(b), 5000);
});

test("fareBreakdown: extra passengers are their own line", () => {
  const fare = estimateFare(2, 3, policy); // 40 + 24 + 20 = 84
  const b = fareBreakdown({ fareAmount: fare, distanceKm: 2, pickupLegKm: null, passengerCount: 3 }, policy);
  assert.equal(b.extraPassengers, 20);
  assert.equal(b.distance, 24);
  assert.equal(b.unexplained, 0);
  assert.equal(b.total, 84);
});

test("fareBreakdown: a fare the policy can't explain shows the difference as unexplained, never rescaled", () => {
  // The policy changed, or the fare was entered by hand: 100 instead of 79.
  const b = fareBreakdown({ fareAmount: 100, distanceKm: 3.27, pickupLegKm: null, passengerCount: 1 }, policy);
  assert.equal(b.base, 40);
  assert.equal(b.distance, 39.24);
  assert.equal(b.rounding, -0.24);
  assert.equal(b.unexplained, 21);
  assert.equal(b.total, 100);
  assert.equal(sumParts(b), 10000);
  // A one-centavo difference is real money too: it is unexplained, not hidden.
  assert.equal(fareBreakdown({ fareAmount: 79.01, distanceKm: 3.27, pickupLegKm: null, passengerCount: 1 }, policy).unexplained, 0.01);
});

test("fareBreakdown: a trip with no fare policy puts everything into unexplained", () => {
  const b = fareBreakdown({ fareAmount: 66, distanceKm: 3.27, pickupLegKm: null, passengerCount: 2 }, null);
  assert.deepEqual(b, {
    base: 0,
    distance: 0,
    pickupDistance: 0,
    extraPassengers: 0,
    rounding: 0,
    minimumTopUp: 0,
    unexplained: 66,
    total: 66,
  });
});

test("fareBreakdown: 1,000 random trips sum exactly to estimateFare with no unexplained part", () => {
  let seed = 46;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const twoDp = (max: number) => Math.round(rand() * max * 100) / 100;
  for (let i = 0; i < 1000; i++) {
    const p = { baseFare: twoDp(60), perKmFare: twoDp(20), minimumFare: twoDp(80), extraPassengerFare: twoDp(15) };
    const km = Math.round(rand() * 30_000) / 1000;
    const passengers = 1 + Math.floor(rand() * 6);
    // Every other trip also has a driver's road to the pickup (release 2).
    const leg = i % 2 === 0 ? null : Math.round(rand() * 10_000) / 1000;
    const fare = estimateFare(chargedKm({ distanceKm: km, pickupLegKm: leg }), passengers, p);
    const c = fareBreakdownCentavos({ fareAmount: fare, distanceKm: km, pickupLegKm: leg, passengerCount: passengers }, p);
    assert.ok(c.pickupDistance >= 0 && c.pickupDistance <= c.distance, "the pickup part is inside distance");
    if (leg === null) assert.equal(c.pickupDistance, 0);
    assert.equal(c.unexplained, 0, JSON.stringify({ p, km, passengers, fare, c }));
    assert.equal(c.base + c.distance + c.extraPassengers + c.rounding + c.minimumTopUp, Math.round(fare * 100));
    assert.equal(c.total, Math.round(fare * 100));
    assert.ok(Math.abs(c.rounding) <= 51, `rounding ${c.rounding} stays within about P0.50`);
  }
});

test("fareBreakdown: the driver's road to the pickup is inside distance, and nothing is in Other", () => {
  // 1.5 km to the pickup + 2.0 km trip = 3.5 x 8 = 28; 40 + 28 = 68.
  const b = fareBreakdown({ fareAmount: 68, distanceKm: 2, pickupLegKm: 1.5, passengerCount: 1 }, LEGACY_DEFAULT_FARE_POLICY);
  assert.deepEqual(b, {
    base: 40,
    distance: 28,
    pickupDistance: 12,
    extraPassengers: 0,
    rounding: 0,
    minimumTopUp: 0,
    unexplained: 0,
    total: 68,
  });
  // Old apps add up the lines they know; pickupDistance is not one more line.
  assert.equal(sumParts(b), 6800);
});

test("fareBreakdown: no policy leaves the pickup part at 0", () => {
  const b = fareBreakdown({ fareAmount: 68, distanceKm: 2, pickupLegKm: 1.5, passengerCount: 1 }, null);
  assert.equal(b.pickupDistance, 0);
  assert.equal(b.unexplained, 68);
});

// ---------------------------------------------------------------------------
// Periods (Manila days, Monday-to-Sunday weeks)

const at = (iso: string) => new Date(iso);

test("period: today is the server's Manila date, switching at 16:00 UTC", () => {
  const before = resolveEarningsPeriod({ period: "today" }, at("2026-12-16T15:59:59.999Z"));
  const after = resolveEarningsPeriod({ period: "today" }, at("2026-12-16T16:00:00Z"));
  assert.ok(before.ok && after.ok);
  assert.equal(before.range.startDate, "2026-12-16");
  assert.equal(after.range.startDate, "2026-12-17");
  assert.equal(after.range.start.toISOString(), "2026-12-16T16:00:00.000Z");
  assert.equal(after.range.endExclusive.toISOString(), "2026-12-17T16:00:00.000Z");
  // No period means today.
  const dflt = resolveEarningsPeriod({}, at("2026-12-16T16:00:00Z"));
  assert.ok(dflt.ok && dflt.range.startDate === "2026-12-17");
});

test("period: a week runs Monday to Sunday in Manila", () => {
  // Sunday 2026-12-20 23:30 Manila is still in the week of Monday 12-14.
  const sunday = resolveEarningsPeriod({ period: "week" }, at("2026-12-20T15:30:00Z"));
  assert.ok(sunday.ok);
  assert.deepEqual([sunday.range.startDate, sunday.range.endDate], ["2026-12-14", "2026-12-20"]);
  assert.equal(sunday.range.start.toISOString(), "2026-12-13T16:00:00.000Z");
  // Half an hour later it is Monday 12-21 in Manila: a new week.
  const monday = resolveEarningsPeriod({ period: "week" }, at("2026-12-20T16:30:00Z"));
  assert.ok(monday.ok);
  assert.deepEqual([monday.range.startDate, monday.range.endDate], ["2026-12-21", "2026-12-27"]);
});

test("period: a month is the Manila calendar month, including Feb 29", () => {
  const dec = resolveEarningsPeriod({ period: "month" }, at("2026-12-31T15:59:00Z"));
  assert.ok(dec.ok);
  assert.deepEqual([dec.range.startDate, dec.range.endDate], ["2026-12-01", "2026-12-31"]);
  // 16:00 UTC on Dec 31 is Jan 1 in Manila.
  const jan = resolveEarningsPeriod({ period: "month" }, at("2026-12-31T16:00:00Z"));
  assert.ok(jan.ok);
  assert.deepEqual([jan.range.startDate, jan.range.endDate], ["2027-01-01", "2027-01-31"]);
  const feb = resolveEarningsPeriod({ period: "month" }, at("2028-02-10T00:00:00Z"));
  assert.ok(feb.ok);
  assert.equal(feb.range.endDate, "2028-02-29");
});

test("period: custom needs from and to, at most 92 days, not after today", () => {
  const now = at("2026-12-17T04:00:00Z");
  const ok = resolveEarningsPeriod({ period: "custom", from: "2026-11-01", to: "2026-12-17" }, now);
  assert.ok(ok.ok);
  assert.deepEqual([ok.range.startDate, ok.range.endDate], ["2026-11-01", "2026-12-17"]);
  assert.equal(EARNINGS_MAX_DAYS, 92);
  assert.equal(resolveEarningsPeriod({ period: "custom", from: "2026-09-17", to: "2026-12-17" }, now).ok, true);
  assert.equal(resolveEarningsPeriod({ period: "custom", from: "2026-09-16", to: "2026-12-17" }, now).ok, false);
  assert.equal(resolveEarningsPeriod({ period: "custom", from: "2026-12-01", to: "2026-12-18" }, now).ok, false);
  assert.equal(resolveEarningsPeriod({ period: "custom", from: "2026-12-01" }, now).ok, false);
  assert.equal(resolveEarningsPeriod({ period: "custom", from: "2026-12-05", to: "2026-12-01" }, now).ok, false);
  assert.equal(resolveEarningsPeriod({ period: "year" }, now).ok, false);
  assert.equal(resolveEarningsPeriod({ period: ["week", "month"] }, now).ok, false);
});

// ---------------------------------------------------------------------------
// Measured vs route km (C8)

test("measuredKm: only GPS or road-matched sources count as measured", () => {
  for (const source of ["gps", "gps_partial", "osrm_match", "osrm_partial"]) {
    assert.equal(measuredKm(4.2, source), 4.2, source);
  }
  assert.equal(measuredKm(0, "no_gps"), null);
  assert.equal(measuredKm(null, "gps"), null);
  assert.equal(measuredKm(3, null), null);
  assert.equal(measuredKm(3, "google_routes"), null, "a route estimate is never 'km driven'");
});

// ---------------------------------------------------------------------------
// Earnings aggregation

const range = (() => {
  const r = resolveEarningsPeriod({ period: "week" }, at("2026-12-17T04:00:00Z"));
  assert.ok(r.ok);
  return r.range;
})();

const appTrip = (over: Partial<AppTripRow>): AppTripRow => ({
  id: 1,
  completedAt: at("2026-12-15T02:00:00Z"),
  pickupAddress: "Luna Public Market",
  dropoffAddress: "Apayao State College",
  distanceKm: 3.27,
  pickupLegKm: null,
  travelledKm: 3.5,
  travelledKmSource: "osrm_match",
  passengerCount: 1,
  fareAmount: 79,
  policy,
  ...over,
});

const walkUp = (over: Partial<WalkUpRow>): WalkUpRow => ({
  id: 1,
  endedAt: at("2026-12-15T05:00:00Z"),
  distanceM: 1800,
  distanceSource: "gps",
  passengerCount: 2,
  fare: 35.55,
  ...over,
});

test("earnings: rows carry the route km and the measured km from different columns (C8)", () => {
  const e = buildEarnings({
    range,
    appTrips: [appTrip({ distanceKm: 3.27, travelledKm: 3.5 }), appTrip({ id: 2, travelledKm: null, travelledKmSource: null })],
    walkUps: [],
  });
  const one = e.trips.find((t) => t.id === 1)!;
  assert.equal(one.routeKm, 3.27);
  assert.equal(one.km, 3.5);
  assert.equal(one.kmMeasured, true);
  const two = e.trips.find((t) => t.id === 2)!;
  assert.equal(two.km, null);
  assert.equal(two.kmMeasured, false);
  assert.equal(e.totals.km, 3.5, "the km stat sums measured km only");
  assert.equal(e.totals.unmeasuredTrips, 1);
});

test("earnings: a trip shows its pickup km, and the totals say how much of distance it is", () => {
  const legacy = LEGACY_DEFAULT_FARE_POLICY;
  const e = buildEarnings({
    range,
    appTrips: [
      appTrip({ id: 1, distanceKm: 2, pickupLegKm: 1.5, fareAmount: 68, policy: legacy }),
      appTrip({ id: 2, distanceKm: 3, pickupLegKm: 0.7, fareAmount: 70, policy: legacy }), // 40 + 29.6 = 69.6
      appTrip({ id: 3, distanceKm: 3, fareAmount: 64, policy: legacy }), // before release 2
    ],
    walkUps: [walkUp({ fare: 50 })],
  });
  const row = (id: number, source = "app") => e.trips.find((t) => t.id === id && t.source === source)!;
  assert.equal(row(1).pickupKm, 1.5);
  assert.equal(row(1).routeKm, 2, "route km stays the trip leg");
  assert.equal(row(1).breakdown!.pickupDistance, 12);
  assert.equal(row(3).pickupKm, null);
  assert.equal(row(3).breakdown!.pickupDistance, 0);
  assert.equal(row(1, "walk_up").pickupKm, null);
  assert.equal(e.totals.distance, 28 + 29.6 + 24);
  assert.equal(e.totals.pickupDistance, 17.6);
  assert.equal(e.totals.unexplained, 0);
  // The totals still add up without pickupDistance: it is a part of distance.
  const { base, distance, extraPassengers, rounding, minimumTopUp, unexplained, walkUpFare, fare } = e.totals;
  assert.equal(
    Math.round((base + distance + extraPassengers + rounding + minimumTopUp + unexplained + walkUpFare) * 100),
    Math.round(fare * 100),
  );
});

test("earnings: walk-ups have no breakdown, their own label and total, and no unexplained part (C9)", () => {
  const e = buildEarnings({ range, appTrips: [appTrip({})], walkUps: [walkUp({})] });
  const w = e.trips.find((t) => t.source === "walk_up")!;
  assert.equal(w.breakdown, null);
  assert.equal(w.fareLabel, WALK_UP_FARE_LABEL);
  assert.equal(w.km, 1.8);
  assert.equal(w.routeKm, null);
  assert.equal(e.totals.walkUpFare, 35.55);
  assert.equal(e.totals.unexplained, 0);
  assert.equal(e.totals.walkUps, 1);
  assert.equal(e.totals.trips, 2);
  assert.equal(e.totals.fare, 114.55);
  assert.equal(e.totals.passengers, 3);
});

test("earnings for the admin of a town: where a passenger got in and off is left out, and nothing else", () => {
  const rows = { range, appTrips: [appTrip({}), appTrip({ id: 2, pickupAddress: null, dropoffAddress: null })], walkUps: [walkUp({})] };
  const all = buildEarnings(rows);
  assert.deepEqual(
    all.trips.map((t) => [t.source, t.id, t.pickupLabel, t.dropoffLabel]),
    [["walk_up", 1, null, null], ["app", 2, null, null], ["app", 1, "Luna Public Market", "Apayao State College"]],
  );
  const forTown = buildEarnings({ ...rows, hidePlaces: true });
  assert.doesNotMatch(JSON.stringify(forTown), /Luna Public Market|Apayao State College/);
  assert.deepEqual(forTown, { ...all, trips: all.trips.map((t) => ({ ...t, pickupLabel: null, dropoffLabel: null })) });
});

test("earnings: totals and days equal the sum of their rows exactly, to the centavo", () => {
  const appTrips: AppTripRow[] = [];
  const walkUps: WalkUpRow[] = [];
  for (let i = 0; i < 60; i++) {
    const km = 1 + ((i * 37) % 90) / 10 + 0.013 * i;
    const leg = i % 2 === 0 ? null : 0.111 * (i % 13);
    appTrips.push(
      appTrip({
        id: i + 1,
        completedAt: new Date(range.start.getTime() + i * 2.7 * 3_600_000),
        distanceKm: km,
        pickupLegKm: leg,
        travelledKm: i % 3 === 0 ? null : km + 0.1,
        passengerCount: 1 + (i % 4),
        fareAmount: i % 7 === 0 ? 99.99 : estimateFare(chargedKm({ distanceKm: km, pickupLegKm: leg }), 1 + (i % 4), policy),
        policy: i % 11 === 0 ? null : policy,
      }),
    );
    if (i % 5 === 0) {
      walkUps.push(walkUp({ id: i + 1, endedAt: new Date(range.start.getTime() + i * 2.5 * 3_600_000), fare: 30.1 + i / 100 }));
    }
  }
  const e = buildEarnings({ range, appTrips, walkUps, limit: 200 });
  const c = (x: number) => Math.round(x * 100);
  const rows = e.trips;
  assert.equal(rows.length, appTrips.length + walkUps.length);
  assert.equal(c(e.totals.fare), rows.reduce((s, r) => s + c(r.fare), 0));
  const app = rows.filter((r) => r.breakdown);
  for (const key of ["base", "distance", "pickupDistance", "extraPassengers", "rounding", "minimumTopUp", "unexplained"] as const) {
    assert.equal(c(e.totals[key]), app.reduce((s, r) => s + c(r.breakdown![key]), 0), key);
  }
  // The breakdown lines plus walk-up cash are the whole cash total.
  const lines = ["base", "distance", "extraPassengers", "rounding", "minimumTopUp", "unexplained", "walkUpFare"] as const;
  assert.equal(lines.reduce((s, k) => s + c(e.totals[k]), 0), c(e.totals.fare));
  assert.equal(c(e.totals.fare), e.byDay.reduce((s, d) => s + c(d.fare), 0));
  assert.equal(e.totals.trips, e.byDay.reduce((s, d) => s + d.trips, 0));
  const m = (x: number) => Math.round(x * 1000);
  assert.equal(m(e.totals.km), rows.reduce((s, r) => s + m(r.km ?? 0), 0));
  assert.equal(m(e.totals.km), e.byDay.reduce((s, d) => s + m(d.km), 0));
  assert.equal(e.totals.passengers, rows.reduce((s, r) => s + r.passengers, 0));
});

test("earnings: newest first, at most 200 per page, totals cover every row", () => {
  const appTrips = Array.from({ length: 250 }, (_, i) =>
    appTrip({ id: i + 1, completedAt: new Date(range.start.getTime() + i * 60_000) }),
  );
  const first = buildEarnings({ range, appTrips, walkUps: [] });
  assert.equal(EARNINGS_TRIP_PAGE_MAX, 200);
  assert.equal(first.trips.length, 200);
  assert.equal(first.trips[0]!.id, 250);
  assert.equal(first.tripsTotal, 250);
  assert.equal(first.nextOffset, 200);
  assert.equal(first.totals.trips, 250);
  assert.equal(first.totals.fare, 250 * 79);
  const second = buildEarnings({ range, appTrips, walkUps: [], offset: 200 });
  assert.equal(second.trips.length, 50);
  assert.equal(second.trips[49]!.id, 1);
  assert.equal(second.nextOffset, null);
});

test("earnings: days are Manila days, newest first; onlineMinutes is null when not recorded", () => {
  const e = buildEarnings({
    range,
    appTrips: [
      appTrip({ id: 1, completedAt: at("2026-12-14T15:59:59Z") }), // Mon 23:59 Manila
      appTrip({ id: 2, completedAt: at("2026-12-14T16:00:00Z") }), // Tue 00:00 Manila
    ],
    walkUps: [],
  });
  assert.deepEqual(
    e.byDay.map((d) => [d.date, d.trips]),
    [
      ["2026-12-15", 1],
      ["2026-12-14", 1],
    ],
  );
  assert.equal(e.totals.onlineMinutes, null);
  assert.deepEqual(e.period, { from: "2026-12-14", to: "2026-12-20" });
  assert.ok(!("passengerId" in e.trips[0]!), "no passenger identity on a row");
});

// ---------------------------------------------------------------------------
// E-jeep work summary (C10)

test("passengersForReservations counts each place once per reservation (3 seats over 2 segments + a walk-in = 4)", () => {
  const rows = [
    ...[1, 2, 3].flatMap((n) => [0, 1].map(() => ({ reservationId: 10, placeType: "seated", placeNumber: n }))),
    { reservationId: 11, placeType: "standing", placeNumber: 1 },
  ];
  assert.equal(passengersForReservations(rows), 4);
});

test("work summary: runs, measured km, passengers and active minutes by Manila day", () => {
  const s = buildWorkSummary({
    range,
    runs: [
      { id: 1, startedAt: at("2026-12-15T00:00:00Z"), endedAt: at("2026-12-15T01:30:00Z"), distanceKm: 32.4, distanceSource: "osrm_match" },
      { id: 2, startedAt: at("2026-12-15T02:00:00Z"), endedAt: at("2026-12-15T03:00:30Z"), distanceKm: 0, distanceSource: "no_gps" },
      { id: 3, startedAt: null, endedAt: at("2026-12-16T03:00:00Z"), distanceKm: 31.9, distanceSource: "gps_partial" },
    ],
    places: [
      { runId: 1, reservationId: 10, placeType: "seated", placeNumber: 1 },
      { runId: 1, reservationId: 10, placeType: "seated", placeNumber: 1 },
      { runId: 1, reservationId: 10, placeType: "seated", placeNumber: 2 },
      { runId: 3, reservationId: 12, placeType: "standing", placeNumber: 4 },
    ],
  });
  assert.equal(s.runs, 3);
  assert.equal(s.km, 64.3);
  assert.equal(s.unmeasuredRuns, 1);
  assert.equal(s.passengers, 3);
  assert.equal(s.activeMinutes, 90 + 61);
  assert.deepEqual(s.byDay, [
    { date: "2026-12-16", runs: 1, km: 31.9, passengers: 1, activeMinutes: 0 },
    { date: "2026-12-15", runs: 2, km: 32.4, passengers: 2, activeMinutes: 151 },
  ]);
  assert.deepEqual(s.period, { from: "2026-12-14", to: "2026-12-20" });
});

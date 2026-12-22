import assert from "node:assert/strict";
import test from "node:test";
import {
  countRunOutcomes, countRunOutcomesByDirection, prepareStops, runStopsOutcome, sameStops, slugKey, stopKeysMismatch, stopsBodyError, stopsVersion,
  STOP_PIN_BOUNDS, UpdateFixedLoopStopsBody, type StopInput, type StopLists,
} from "./fixed-loop-stops";

// The production pilot's stops (scripts/src/configure-fixed-loop.ts).
const market = { key: "pudtol_market", name: "Pudtol Public Market" };
const dagupan = { key: "dagupan_gym", name: "Dagupan Gym, Luna, Apayao" };
const school = { key: "luna_nhs", name: "Luna National High School, Luna, Apayao" };
const capitol = { key: "capitol", name: "Apayao Provincial Capitol, San Isidro Sur, Luna, Apayao", lat: 18.3311841, lon: 121.372348 };
const asc = { key: "asc", name: "Apayao State College, Luna, Apayao", lat: 18.3321469, lon: 121.3779476 };
const tumog = { key: "tumog_nhs", name: "Tumog National High School, Luna, Apayao" };
const CURRENT: StopLists = { outboundStops: [market, dagupan, school, capitol, asc], returnStops: [asc, tumog, dagupan, market] };

const ok = (input: { outboundStops: StopInput[]; returnStops: StopInput[] }) => {
  const result = prepareStops(CURRENT, input);
  if (!result.ok) assert.fail(result.error);
  return result.value;
};
const fails = (input: { outboundStops: StopInput[]; returnStops: StopInput[] }, pattern: RegExp) => {
  const result = prepareStops(CURRENT, input);
  assert.equal(result.ok, false, "expected a validation error");
  if (!result.ok) assert.match(result.error, pattern);
};

test("the current stops round-trip unchanged with the same version", () => {
  const value = ok(CURRENT);
  assert.deepEqual(value, CURRENT);
  assert.equal(stopsVersion(value), stopsVersion(CURRENT));
});

test("rename, reorder, remove and pin changes are accepted and change the version", () => {
  const value = ok({
    outboundStops: [{ ...market, name: "  Pudtol   Market " }, { ...school, lat: 18.33, lon: 121.36 }, capitol, asc],
    returnStops: [asc, dagupan, tumog, { ...market, name: "Pudtol Market" }],
  });
  assert.equal(value.outboundStops[0]!.name, "Pudtol Market", "names are trimmed and spaces collapsed");
  assert.deepEqual(value.outboundStops.map(s => s.key), ["pudtol_market", "luna_nhs", "capitol", "asc"]);
  assert.deepEqual(value.outboundStops[1], { key: "luna_nhs", name: school.name, lat: 18.33, lon: 121.36 });
  assert.notEqual(stopsVersion(value), stopsVersion(CURRENT));
});

test("clearing a pin stores the stop without lat and lon", () => {
  const value = ok({ outboundStops: [market, dagupan, school, { ...capitol, lat: null, lon: null }, asc], returnStops: CURRENT.returnStops });
  assert.deepEqual(value.outboundStops[3], { key: "capitol", name: capitol.name });
});

test("pins are rounded to 7 decimals", () => {
  // market is in both directions, so the return copy carries the same pin.
  const pinned = { ...market, lat: 18.234567891234, lon: 121.40000000049 };
  const value = ok({ outboundStops: [pinned, asc], returnStops: [asc, pinned] });
  assert.deepEqual(pick(value.outboundStops[0]!), { lat: 18.2345679, lon: 121.4 });
  assert.deepEqual(pick(value.returnStops[1]!), { lat: 18.2345679, lon: 121.4 });
});
const pick = (s: { lat?: number | null; lon?: number | null }) => ({ lat: s.lat, lon: s.lon });

test("new stops get a unique slug key; a new stop in both directions shares one key", () => {
  const value = ok({
    outboundStops: [market, { name: "Luna Town Hall", lat: 18.3, lon: 121.35 }, { name: "Capitol" }, asc],
    returnStops: [asc, { key: "", name: "Luna  Town Hall", lat: 18.3, lon: 121.35 }, market],
  });
  assert.equal(value.outboundStops[1]!.key, "luna_town_hall");
  // "capitol" is taken by the existing (removed) stop, so the new one gets a suffix.
  assert.equal(value.outboundStops[2]!.key, "capitol_2");
  assert.equal(value.returnStops[1]!.key, "luna_town_hall");
  assert.equal(value.returnStops[1]!.name, "Luna Town Hall");
});

test("a new stop that matches an existing stop of the other direction reuses its key", () => {
  const value = ok({ outboundStops: CURRENT.outboundStops, returnStops: [{ name: asc.name, lat: asc.lat, lon: asc.lon }, { name: capitol.name, lat: capitol.lat, lon: capitol.lon }, market] });
  assert.deepEqual(value.returnStops.map(s => s.key), ["asc", "capitol", "pudtol_market"]);
});

test("same-key stops across directions must match name and pin", () => {
  fails({ outboundStops: [market, { ...asc, name: "ASC" }], returnStops: [asc, market] }, /same place, so they need the same name/);
  fails({ outboundStops: [market, { ...asc, lat: 18.4 }], returnStops: [asc, market] }, /map pin must match/);
  fails({ outboundStops: [market, { ...asc, lat: null, lon: null }], returnStops: [asc, market] }, /map pin must match/);
});

test("new stops with the same name but a different pin in each direction get separate keys", () => {
  const value = ok({ outboundStops: [market, { name: "Plaza", lat: 18.3, lon: 121.3 }], returnStops: [{ name: "Plaza" }, market] });
  assert.equal(value.outboundStops[1]!.key, "plaza");
  assert.equal(value.returnStops[0]!.key, "plaza_2");
});

test("slug keys", () => {
  assert.equal(slugKey("Apayao State College, Luna"), "apayao_state_college_luna");
  assert.equal(slugKey("Sta. Niño Chapel"), "sta_nino_chapel");
  assert.equal(slugKey("!!!"), "stop");
  assert.ok(slugKey("x".repeat(100)).length <= 40);
});

test("stop counts, names and keys are validated with actionable messages", () => {
  fails({ outboundStops: [market], returnStops: CURRENT.returnStops }, /outbound direction needs at least 2 stops/);
  fails({ outboundStops: CURRENT.outboundStops, returnStops: Array.from({ length: 31 }, (_, i) => ({ name: `Stop ${i}` })) }, /return direction can have at most 30 stops/);
  fails({ outboundStops: [market, { name: "   " }], returnStops: CURRENT.returnStops }, /Outbound stop 2: enter a name/);
  fails({ outboundStops: [market, { name: "x".repeat(121) }], returnStops: CURRENT.returnStops }, /longer than 120 characters/);
  fails({ outboundStops: [market, { name: "Bad\u0007name" }], returnStops: CURRENT.returnStops }, /cannot be shown/);
  fails({ outboundStops: [market, { key: "made_up", name: "Somewhere" }], returnStops: CURRENT.returnStops }, /unknown stop key "made_up"/);
});

test("pins need both coordinates, valid ranges and the Apayao box", () => {
  fails({ outboundStops: [market, { ...asc, lon: null }], returnStops: CURRENT.returnStops }, /set both latitude and longitude/);
  fails({ outboundStops: [market, { name: "X", lat: 91, lon: 121 }], returnStops: CURRENT.returnStops }, /not a valid latitude and longitude/);
  fails({ outboundStops: [market, { name: "X", lat: 18, lon: 181 }], returnStops: CURRENT.returnStops }, /not a valid latitude and longitude/);
  // A mis-click into the Babuyan Channel north of Luzon, and one at 0,0.
  fails({ outboundStops: [market, { name: "Sea", lat: 19.2, lon: 121.4 }], returnStops: CURRENT.returnStops }, /outside the Apayao service area/);
  fails({ outboundStops: [market, { name: "Null island", lat: 0, lon: 0 }], returnStops: CURRENT.returnStops }, /outside the Apayao service area/);
  const b = STOP_PIN_BOUNDS;
  ok({ outboundStops: [{ name: "SW corner", lat: b.minLat, lon: b.minLon }, { name: "NE corner", lat: b.maxLat, lon: b.maxLon }], returnStops: CURRENT.returnStops });
});

test("duplicate stops within a direction are rejected", () => {
  fails({ outboundStops: [market, dagupan, dagupan, asc], returnStops: CURRENT.returnStops }, /Outbound stops 2 and 3 are the same stop .* twice in a row/);
  fails({ outboundStops: [market, { name: "Dagupan Gym, LUNA, Apayao" }, dagupan, asc], returnStops: CURRENT.returnStops }, /twice in a row/);
  fails({ outboundStops: [market, { name: "A", lat: 18.3, lon: 121.3 }, { name: "B", lat: 18.3, lon: 121.3 }], returnStops: CURRENT.returnStops }, /have the same map pin/);
  fails({ outboundStops: [market, dagupan, school, dagupan], returnStops: CURRENT.returnStops }, /stops 2 and 4 are the same stop/);
  fails({ outboundStops: [market, { name: "Plaza" }, school, { name: "plaza" }], returnStops: CURRENT.returnStops }, /both named "plaza"/);
});

test("the request schema checks shapes and names the stop at fault", () => {
  const version = stopsVersion(CURRENT);
  assert.equal(UpdateFixedLoopStopsBody.safeParse({ expectedVersion: version, ...CURRENT }).success, true);
  const error = (body: unknown) => {
    const parsed = UpdateFixedLoopStopsBody.safeParse(body);
    assert.equal(parsed.success, false);
    return parsed.success ? "" : stopsBodyError(parsed.error);
  };
  assert.match(error({ ...CURRENT }), /stops version is missing/);
  assert.match(error({ expectedVersion: version, outboundStops: [market], returnStops: CURRENT.returnStops }), /outbound direction needs at least 2 stops/);
  assert.match(error({ expectedVersion: version, outboundStops: [market, { name: 5 }], returnStops: CURRENT.returnStops }), /Outbound stop 2: enter a name/);
  assert.match(error({ expectedVersion: version, outboundStops: CURRENT.outboundStops, returnStops: [market, { name: "X", lat: "18" }] }), /Return stop 2: the map pin must be a pair of numbers/);
  assert.match(error({ expectedVersion: version, outboundStops: CURRENT.outboundStops, returnStops: [market, { name: "X", lat: Number.NaN, lon: 1 }] }), /map pin must be a pair of numbers/);
  assert.match(error({ expectedVersion: version, outboundStops: "x", returnStops: CURRENT.returnStops }), /Send the outbound stops as a list/);
});

test("the version ignores JSON key order and changes with any stop field", () => {
  const reordered = { outboundStops: CURRENT.outboundStops.map(s => ({ ...("lat" in s ? { lon: s.lon, lat: s.lat } : {}), name: s.name, key: s.key })), returnStops: CURRENT.returnStops };
  assert.equal(stopsVersion(reordered), stopsVersion(CURRENT));
  assert.notEqual(stopsVersion({ ...CURRENT, returnStops: [...CURRENT.returnStops].reverse() }), stopsVersion(CURRENT));
  assert.notEqual(stopsVersion({ outboundStops: CURRENT.returnStops, returnStops: CURRENT.outboundStops }), stopsVersion(CURRENT));
});

test("only future scheduled departures without any reservation switch to new stops", () => {
  const now = new Date("2026-12-22T02:00:00Z"); // 10:00 Manila
  const later = new Date("2026-12-22T08:00:00Z");
  const earlier = new Date("2026-12-22T00:00:00Z");
  const run = (status: string, departureAt: Date, reservationCount = 0, serviceDate = "2026-12-22") => ({ status, departureAt, reservationCount, serviceDate });
  assert.equal(runStopsOutcome(run("scheduled", later), now), "update");
  assert.equal(runStopsOutcome(run("scheduled", later, 1), now), "keep", "a reservation of any status keeps the old stops");
  assert.equal(runStopsOutcome(run("boarding", later), now), "keep");
  assert.equal(runStopsOutcome(run("on_route", earlier), now), "keep");
  assert.equal(runStopsOutcome(run("scheduled", earlier), now), "keep", "today's departure that has not started yet");
  assert.equal(runStopsOutcome(run("scheduled", new Date("2026-12-21T08:00:00Z"), 0, "2026-12-21"), now), "ignore");
  assert.equal(runStopsOutcome(run("scheduled", now), now), "keep", "departing now is not in the future");
  assert.equal(runStopsOutcome(run("completed", earlier), now), "ignore");
  assert.equal(runStopsOutcome(run("cancelled", later), now), "ignore");
  assert.deepEqual(countRunOutcomes([run("scheduled", later), run("scheduled", later, 2), run("on_route", earlier), run("completed", earlier)], now), { willUpdate: 1, willKeep: 2, withReservations: 1 });
});

test("counts are also split by direction", () => {
  const now = new Date("2026-12-22T02:00:00Z");
  const later = new Date("2026-12-22T08:00:00Z");
  const run = (direction: "to_asc" | "to_pudtol", reservationCount = 0) => ({ direction, status: "scheduled", departureAt: later, reservationCount, serviceDate: "2026-12-22" });
  assert.deepEqual(countRunOutcomesByDirection([run("to_asc"), run("to_asc", 1), run("to_pudtol")], now), {
    willUpdate: 2, willKeep: 1, withReservations: 1,
    byDirection: {
      outboundStops: { willUpdate: 1, willKeep: 1, withReservations: 1 },
      returnStops: { willUpdate: 1, willKeep: 0, withReservations: 0 },
    },
  });
});

test("sameStops compares key, name, pin and order", () => {
  assert.ok(sameStops(CURRENT.outboundStops, CURRENT.outboundStops.map(s => ({ ...s }))));
  assert.ok(!sameStops(CURRENT.outboundStops, [...CURRENT.outboundStops].reverse()));
  assert.ok(!sameStops([market, asc], [market, { ...asc, lat: 18.4 }]));
  assert.ok(!sameStops([market, asc], [{ ...market, name: "Market" }, asc]));
});

test("a new stop never takes a key that departures still carry", () => {
  const result = prepareStops(CURRENT, { outboundStops: [market, { name: "Old Plaza" }, asc], returnStops: CURRENT.returnStops }, ["old_plaza", "old_plaza_2"]);
  if (!result.ok) assert.fail(result.error);
  assert.equal(result.value.outboundStops[1]!.key, "old_plaza_3");
});

test("a booking naming stop keys is refused when the departure's stops changed", () => {
  const stops = CURRENT.outboundStops;
  assert.equal(stopKeysMismatch(stops, [{ index: 0, key: "pudtol_market" }, { index: 3, key: "capitol" }]), false);
  assert.equal(stopKeysMismatch(stops, [{ index: 0, key: "pudtol_market" }, { index: 3, key: "luna_nhs" }]), true);
  assert.equal(stopKeysMismatch(stops, [{ index: 9, key: "asc" }]), true, "a key beyond the list is a mismatch");
  assert.equal(stopKeysMismatch(stops, [{ index: 0 }, { index: 3, key: null }]), false, "older apps send no keys");
});

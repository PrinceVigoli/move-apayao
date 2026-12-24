/** The Charging tab: a saved list without signal, never "nothing here" (release 2, D18). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chargingView, parseStations, savedStations, stationsByDistance, type StationLike } from "./charging-view";
import { dataView } from "./lgu-signal";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const station = (id: string, lat: number, over: Partial<StationLike> = {}): StationLike => ({
  id,
  name: `Station ${id}`,
  lat,
  lon: 121.4,
  distanceKm: null,
  ...over,
});
const A = station("a", 18.1);
const B = station("b", 18.3);

/** What React Query says for a request that waits for signal. */
const paused = dataView({ data: undefined, isError: false, error: null, fetchStatus: "paused" }, true);
const pausedNotNoticed = dataView({ data: undefined, isError: false, error: null, fetchStatus: "paused" }, false);

test("no signal with a saved list: the saved list, marked as saved", () => {
  for (const view of [paused, pausedNotNoticed]) {
    assert.deepEqual(chargingView({ view, data: undefined, saved: [A, B] }), {
      kind: "list",
      stations: [A, B],
      saved: true,
    });
  }
  // The request's own older answer counts too.
  assert.deepEqual(chargingView({ view: "saved", data: [A], saved: [A, B] }), {
    kind: "list",
    stations: [A],
    saved: true,
  });
});

test("no signal with nothing saved: says no signal, never that there are no stations", () => {
  assert.deepEqual(chargingView({ view: paused, data: undefined, saved: null }), { kind: "no_signal" });
  assert.deepEqual(chargingView({ view: paused, data: undefined, saved: [] }), { kind: "no_signal" });
  assert.deepEqual(chargingView({ view: "saved", data: [], saved: [] }), { kind: "no_signal" });
  // The phone's copy is still being read: not known yet.
  assert.deepEqual(chargingView({ view: paused, data: undefined, saved: undefined }), { kind: "loading" });
});

test("only the server's own empty list means there are no stations", () => {
  assert.deepEqual(chargingView({ view: "fresh", data: [], saved: [A] }), { kind: "empty" });
  assert.deepEqual(chargingView({ view: "fresh", data: [A], saved: null }), { kind: "list", stations: [A], saved: false });
});

test("loading shows the saved list meanwhile; a refusal is an error", () => {
  assert.deepEqual(chargingView({ view: "loading", data: undefined, saved: [A] }), {
    kind: "list",
    stations: [A],
    saved: false,
  });
  assert.deepEqual(chargingView({ view: "loading", data: undefined, saved: [] }), { kind: "loading" });
  assert.deepEqual(chargingView({ view: "loading", data: undefined, saved: undefined }), { kind: "loading" });
  assert.deepEqual(chargingView({ view: "error", data: undefined, saved: [A] }), { kind: "error" });
});

test("saved stations: the tab's own copy, else the newest saved request from another place", () => {
  const queries = [
    { data: [A], updatedAt: 1 },
    { data: [A, B], updatedAt: 5 },
    { data: undefined, updatedAt: 9 },
    { data: "broken", updatedAt: 8 },
  ];
  assert.deepEqual(savedStations([B], queries), [B]);
  assert.deepEqual(savedStations(null, queries), [A, B]);
  assert.deepEqual(savedStations(undefined, queries), [A, B], "shown before the tab's own copy is read");
  assert.equal(savedStations(null, []), null);
  assert.equal(savedStations(undefined, []), undefined);
});

test("a broken copy is ignored, and a broken station left out", () => {
  assert.equal(parseStations("{"), null);
  assert.equal(parseStations(null), null);
  assert.equal(parseStations('{"id":"a"}'), null);
  assert.deepEqual(parseStations(JSON.stringify([A, null, { ...B, lat: null }, { ...B, id: 3 }])), [A]);
});

test("a saved list is sorted from where the driver is now, by name without a position", () => {
  const list = stationsByDistance([B, A], { lat: 18.1, lon: 121.4 });
  assert.deepEqual(list.map((s) => [s.id, s.distanceKm]), [["a", 0], ["b", 22.2]]);
  // The saved distance was from somewhere else: not shown.
  const unknown = stationsByDistance([{ ...B, distanceKm: 3 }, { ...A, distanceKm: 9 }], null);
  assert.deepEqual(unknown.map((s) => [s.id, s.distanceKm]), [["a", null], ["b", null]]);
});

test("wiring: the tab reads the paused state, keeps Directions and draws the driver's vehicle", () => {
  const tab = read("../app/(tabs)/charging.tsx");
  assert.match(tab, /dataView\(query, offline\)/);
  assert.match(tab, /Saved list\. It will update when you have signal\./);
  assert.match(tab, /title="No signal"\s*body="The list will load when it's back\."/);
  assert.match(tab, /view\.kind === "empty" \?[\s\S]{0,200}No charging stations yet/);
  assert.equal(tab.split("No charging stations yet").length - 1, 1);
  assert.match(tab, /title="Directions"/);
  assert.match(tab, /<LguVehiclePin mode=\{vehicle\} \/>/);
  assert.match(tab, /customMapStyle=\{LIGHT_MAP_STYLE\}/);
});

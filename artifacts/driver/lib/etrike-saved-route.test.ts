/** The e-trike route kept on the phone for a start without signal (release 2, D19). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ETRIKE_SAVED_ROUTE_KEY,
  buildSavedRoute,
  createSavedRouteStore,
  parseSavedRoute,
  type SavableEtrikeRoute,
} from "./etrike-saved-route";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const NOW = "2026-12-24T01:00:00.000Z";

/** What GET /drivers/me/etrike-route answers, with everything that must not be saved. */
const answer = (over: Record<string, unknown> = {}) =>
  ({
    route: { id: 7, name: "Route 1", fare: 15, municipality: "Luna", vehiclesOnline: 2 },
    stops: [
      { id: 1, name: "Market", sequence: 1, lat: 18.1, lon: 121.1, isEnd: true, directionLabel: "towards School", waitingCount: 3, spotWaitingCount: 1 },
      { id: 2, name: "School", sequence: 2, lat: 18.2, lon: 121.2, isEnd: true, directionLabel: "towards Market", waitingCount: 0 },
    ],
    lastStopId: 1,
    full: true,
    online: true,
    stopsVersion: 4,
    spotWaits: [{ id: 9, lat: 18.15, lon: 121.15, nextStopId: 2, label: "By the bridge" }],
    ...over,
  }) as unknown as SavableEtrikeRoute;

test("no counts, waiting points, Full, last stop or duty are saved", () => {
  const json = JSON.stringify(buildSavedRoute("driver-1", answer(), "abc", NOW));
  assert.doesNotMatch(json, /waiting|spot|full|lastStop|online|bridge|18\.15/i);
  assert.deepEqual(JSON.parse(json), {
    v: 1,
    owner: "driver-1",
    savedAt: NOW,
    route: { id: 7, name: "Route 1", fare: 15 },
    stopsVersion: 4,
    polyline: "abc",
    stops: [
      { id: 1, name: "Market", sequence: 1, lat: 18.1, lon: 121.1, isEnd: true, directionLabel: "towards School" },
      { id: 2, name: "School", sequence: 2, lat: 18.2, lon: 121.2, isEnd: true, directionLabel: "towards Market" },
    ],
  });
});

test("an old server sends no stopsVersion: saved as unknown", () => {
  assert.equal(buildSavedRoute("d", answer({ stopsVersion: undefined }), null, NOW).stopsVersion, null);
});

test("another driver's route, or a broken copy, is never read", () => {
  const saved = buildSavedRoute("driver-1", answer(), null, NOW);
  const raw = JSON.stringify(saved);
  assert.deepEqual(parseSavedRoute(raw, "driver-1"), saved);
  assert.equal(parseSavedRoute(raw, "driver-2"), null);
  assert.equal(parseSavedRoute(raw, null), null);
  for (const bad of [
    null,
    "",
    "{",
    "null",
    "[]",
    JSON.stringify({ ...saved, v: 2 }),
    JSON.stringify({ ...saved, route: null }),
    JSON.stringify({ ...saved, stops: [{ id: 1 }] }),
    JSON.stringify({ ...saved, stops: [] }),
  ]) {
    assert.equal(parseSavedRoute(bad, "driver-1"), null, String(bad));
  }
});

/** A phone with one signed-in driver. */
function phone(initial: Record<string, string> = {}) {
  const disk = new Map(Object.entries(initial));
  let writes = 0;
  let signedIn: string | null = "driver-1";
  let full = false;
  const store = createSavedRouteStore({
    storage: {
      getItem: async (k) => disk.get(k) ?? null,
      setItem: async (k, v) => {
        if (full) throw new Error("disk full");
        writes += 1;
        disk.set(k, v);
      },
      removeItem: async (k) => void disk.delete(k),
    },
    signedIn: async () => signedIn,
    now: () => Date.parse(NOW),
  });
  return {
    store,
    saved: () => parseSavedRoute(disk.get(ETRIKE_SAVED_ROUTE_KEY) ?? null, "driver-1"),
    raw: () => disk.get(ETRIKE_SAVED_ROUTE_KEY),
    writes: () => writes,
    signIn: (id: string | null) => (signedIn = id),
    fill: () => (full = true),
  };
}

test("kept across an app restart", async () => {
  const first = phone();
  await first.store.keep("driver-1", answer(), "abc");
  const second = phone({ [ETRIKE_SAVED_ROUTE_KEY]: first.raw()! });
  assert.equal(second.store.getState().owner, null, "not read yet");
  await second.store.load("driver-1");
  assert.equal(second.store.getState().route?.route.name, "Route 1");
});

test("written only when the route changed, not when people start waiting", async () => {
  const p = phone();
  await p.store.keep("driver-1", answer(), "abc");
  const busier = answer({ lastStopId: 2, full: false });
  busier.stops = busier.stops.map((s) => ({ ...s, waitingCount: 8 }));
  await p.store.keep("driver-1", busier, "abc");
  assert.equal(p.writes(), 1);
  await p.store.keep("driver-1", answer({ route: { id: 7, name: "Route 1", fare: 20 } }), "abc");
  assert.equal(p.writes(), 2);
  assert.equal(p.saved()?.route.fare, 20);
});

test("a line not known yet does not wipe the saved one, unless the stops changed", async () => {
  const p = phone();
  await p.store.keep("driver-1", answer(), "abc");
  await p.store.keep("driver-1", answer(), undefined);
  assert.equal(p.saved()?.polyline, "abc");
  await p.store.keep("driver-1", answer({ stopsVersion: 5 }), undefined);
  assert.equal(p.saved()?.polyline, null, "the old line belongs to the old stops");
  await p.store.keep("driver-1", answer({ stopsVersion: 5 }), "def");
  assert.equal(p.saved()?.polyline, "def");
  await p.store.keep("driver-1", answer({ stopsVersion: 5 }), null);
  assert.equal(p.saved()?.polyline, null, "the server knows no road");
});

test("forgotten when unassigned, and a save already under way does not bring it back", async () => {
  const p = phone();
  void p.store.keep("driver-1", answer(), "abc");
  await p.store.forget();
  assert.equal(p.raw(), undefined);
  assert.equal(p.store.getState().route, null);
});

test("after sign-out nothing is saved for the driver who left", async () => {
  const p = phone();
  await p.store.keep("driver-1", answer(), "abc");
  p.signIn(null);
  await p.store.forget();
  await p.store.keep("driver-1", answer(), "abc");
  assert.equal(p.raw(), undefined);
});

test("another driver on the same phone: not shown, and replaced by their own", async () => {
  const p = phone();
  await p.store.keep("driver-1", answer(), "abc");
  p.signIn("driver-2");
  await p.store.load("driver-2");
  assert.deepEqual(p.store.getState(), { owner: "driver-2", route: null });
  await p.store.keep("driver-2", answer({ route: { id: 8, name: "Route 2", fare: 15 } }), null);
  assert.equal(JSON.parse(p.raw()!).owner, "driver-2");
});

test("a full phone does not leave an older route behind", async () => {
  const p = phone();
  await p.store.keep("driver-1", answer(), "abc");
  p.fill();
  await p.store.keep("driver-1", answer({ route: { id: 8, name: "Route 2", fare: 15 } }), null);
  assert.equal(p.raw(), undefined);
  assert.equal(p.store.getState().route?.route.name, "Route 2", "still known until the app closes");
});

test("wiring: saved from the server's answer; gone when unassigned, denied, another class, or signed out", () => {
  const panel = read("../components/EtrikeRoutePanel.tsx");
  assert.match(panel, /signal === "unassigned" \|\| signal === "denied"\) forgetEtrikeRoute\(\)/);
  assert.match(panel, /keepEtrikeRoute\(userId, assignment, /);
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /if \(notEtrike\) forgetEtrikeRoute\(\)/);
  const auth = read("../contexts/AuthContext.tsx");
  const signOut = auth.slice(auth.indexOf("async signOut("), auth.indexOf("setAuthed(false);", auth.indexOf("async signOut(")));
  assert.match(signOut, /apiSignOut\(\)[\s\S]*forgetEtrikeRoute\(\)/);
});

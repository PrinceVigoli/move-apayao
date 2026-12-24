import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { MapLiveResponse, MapRoutesResponse } from "@workspace/api-client-react";
import { homeFocus, homeSheet, linesText, servicePress, type HomeSheet } from "./home-view";
import type { HomeView } from "./live-map";
import { tabBarHeight } from "./tabs";

const vehicles = <T>(list: T[] = []) => ({ online: list.length, vehicles: list });
const live = (over: Partial<MapLiveResponse> = {}): MapLiveResponse => ({
  generatedAt: "2026-12-23T22:00:00.000Z", staleAfterSeconds: 180,
  ejeep: vehicles(), etrikes: vehicles(), ctrikes: vehicles(),
  nextEjeepDeparture: { runId: 5, departureAt: "2026-12-23T23:30:00.000Z", direction: "to_asc", fromStopName: "Market", toStopName: "ASC" },
  unavailable: [], ...over,
});
const at = { lat: 18.3, lon: 121.4, capturedAt: "2026-12-23T21:59:58.000Z" };
const etrike = { id: 7, routeId: 12, routeName: "Luna", plateNumber: null, full: false, directionLabel: null, ...at };
const ctrike = { driverId: "a", firstName: "Ramon", plateNumber: null, vehicleColor: null, rating: 5, isNewDriver: false, ...at };

const line = { polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", lengthM: 1, stopMeasuresM: [], stopPinned: [] };
const routes = (ejeepLine: boolean, etrikes: number): MapRoutesResponse => ({
  version: "v", hopRadiusM: 100, attribution: "",
  ejeep: {
    serviceId: 1, name: "Loop", unitLabel: "",
    directions: (["to_asc", "to_pudtol"] as const).map((direction) => ({
      direction, stops: [{ key: "a", name: "A", lat: 18.2, lon: 121.3 }],
      line: ejeepLine ? line : null, noLineReason: ejeepLine ? null : ("not_ready" as const),
    })),
  },
  etrikeRoutes: Array.from({ length: etrikes }, (_, i) => ({
    id: 12 + i, name: `Route ${i}`, fare: 15, municipality: null, stopsVersion: 1, line, stops: [],
  })),
});
const view = (over: Partial<HomeView> = {}): HomeView => ({ filter: "all", routeId: null, direction: "to_asc", ...over });
const sheet = (over: Partial<Parameters<typeof homeSheet>[0]> = {}): HomeSheet =>
  homeSheet({ routes: routes(true, 1), live: live({ ctrikes: vehicles([ctrike]) }), view: view(), running: false, ...over });

describe("the sheet", () => {
  it("asks where to go", () => {
    assert.deepEqual(sheet(), { title: "Where to?", text: null, search: true, choose: null, button: null });
    // Not sure yet, no update, or an old server: never "No rides online".
    assert.equal(sheet({ live: null }).title, "Where to?");
    assert.equal(sheet({ live: live({ unavailable: ["ctrikes"] }) }).title, "Where to?");
  });

  it("nothing online: the next departure and the timetable", () => {
    assert.deepEqual(sheet({ live: live() }), {
      title: "No rides online right now",
      text: "Next e-jeep leaves Pudtol at 7:30 AM. The lines show where the e-jeep and e-trikes pass.",
      search: false,
      choose: null,
      button: { title: "See the e-jeep timetable", href: "/ejeep" },
    });
    assert.equal(
      sheet({ live: live({ nextEjeepDeparture: null }) }).text,
      "No more e-jeep trips today. The lines show where the e-jeep and e-trikes pass.",
    );
  });

  it("promises only the lines that are on the map", () => {
    assert.equal(linesText(routes(false, 1)), "The lines show where the e-trikes pass.");
    assert.equal(linesText(routes(true, 0)), "The lines show where the e-jeep passes.");
    assert.equal(linesText(routes(false, 0)), "");
    assert.equal(linesText(undefined), "");
    assert.equal(sheet({ live: live(), routes: undefined }).text, "Next e-jeep leaves Pudtol at 7:30 AM.");
  });

  it("e-jeep: which way when none is running, and always the timetable", () => {
    const ejeep = view({ filter: "ejeep" });
    assert.deepEqual(sheet({ view: ejeep }), {
      title: "No e-jeep online right now", text: "Next e-jeep leaves Pudtol at 7:30 AM.", search: false,
      choose: "direction", button: { title: "See the e-jeep timetable", href: "/ejeep" },
    });
    const on = sheet({ view: ejeep, running: true, live: live({ ejeep: vehicles([{} as never]) }) });
    assert.deepEqual([on.title, on.text, on.choose], ["E-jeep", null, null]);
    for (const unknown of [null, live({ unavailable: ["ejeep"] })]) {
      assert.deepEqual([sheet({ view: ejeep, live: unknown }).title, sheet({ view: ejeep, live: unknown }).text], ["E-jeep", null]);
    }
    // An old server has one list of stops, no directions.
    const old = routes(false, 1);
    old.ejeep!.directions.length = 1;
    assert.equal(sheet({ view: ejeep, routes: old }).choose, null);
  });

  it("e-trike: which route first, then its stops", () => {
    const open = sheet({ view: view({ filter: "etrike" }), routes: routes(true, 2), live: live({ etrikes: vehicles([etrike]) }) });
    assert.deepEqual(open, { title: "E-trike", text: null, search: false, choose: "route", button: { title: "See the e-trike routes", href: "/etrike" } });
    const one = (id: number) => sheet({ view: view({ filter: "etrike", routeId: id }), routes: routes(true, 2), live: live({ etrikes: vehicles([etrike]) }) });
    assert.deepEqual([one(12).title, one(12).choose, one(12).button], ["Route 0", "route", { title: "See the stops", href: "/etrike/12" }]);
    assert.deepEqual([one(13).title, one(13).text], ["Route 1", "No e-trike on this route right now"]);
    // The only route needs no question.
    assert.equal(sheet({ view: view({ filter: "etrike", routeId: 12 }) }).choose, null);
    assert.equal(sheet({ view: view({ filter: "etrike", routeId: 12 }), live: null }).text, null);
  });
});

describe("a tap on a service", () => {
  it("filters; with an old server it opens that ride's own screen", () => {
    assert.deepEqual(servicePress("live", "all", "etrike"), { filter: "etrike" });
    assert.deepEqual(servicePress("stale", "etrike", "etrike"), { filter: "all" });
    assert.deepEqual(
      (["ejeep", "etrike", "ctrike"] as const).map((s) => servicePress("off", "all", s)),
      [{ href: "/ejeep" }, { href: "/etrike" }, { href: "/ctrike" }],
    );
  });
});

describe("the first frame", () => {
  const near = { latitude: 18.3, longitude: 121.4 };
  it("a person inside the area: 1.5 km around them, once, and never against their own panning", () => {
    const focus = homeFocus(routes(true, 1), view(), near);
    assert.deepEqual(focus, { key: "me", type: "center", point: near, delta: 0.027, once: true, polite: true });
  });
  it("a person elsewhere, or no position: all lines", () => {
    for (const user of [null, { latitude: 14.6, longitude: 121 }]) {
      const focus = homeFocus(routes(true, 1), view(), user);
      assert.ok(focus?.type === "fit" && focus.key === "all" && focus.points.length === 10);
    }
    assert.equal(homeFocus(undefined, view(), null), null);
  });
  it("a filter shows its own line; c-trikes go anywhere, so the map stays", () => {
    const ejeep = homeFocus(routes(true, 1), view({ filter: "ejeep" }), near);
    assert.ok(ejeep?.type === "fit" && ejeep.key === "ejeep" && !ejeep.polite);
    assert.equal(homeFocus(routes(true, 2), view({ filter: "etrike", routeId: 13 }), near)?.key, "etrike:13");
    assert.equal(homeFocus(routes(true, 1), view({ filter: "ctrike" }), near)?.key, "me");
    // The direction switch does not move the map.
    assert.equal(homeFocus(routes(true, 1), view({ filter: "ejeep", direction: "to_pudtol" }), near)?.key, "ejeep");
  });
});

describe("the screen", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const home = read("../app/(tabs)/index.tsx");

  it("opens without asking for location", () => {
    assert.match(home, /useLocation\(\{ ask: false \}\)/);
    const hook = read("../hooks/useLocation.ts");
    assert.match(hook, /void \(ask \? load\(\) : recheck\(\)\);/);
    // The one place that asks, inside load(); recheck() only reads.
    assert.equal(hook.match(/requestForegroundPermissionsAsync\(/g)?.length, 1);
    const recheck = hook.match(/const recheck = useCallback\([\s\S]*?\}, \[/)?.[0] ?? "";
    assert.match(recheck, /getForegroundPermissionsAsync\(\)/);
    assert.doesNotMatch(recheck, /requestForeground/);
  });

  it("shows the active ride, the counts and the stale words", () => {
    assert.match(home, /<ActiveRideCards limit=\{1\} \/>/);
    assert.match(home, /serviceCount\(live, service, state\)/);
    assert.match(home, /state === "stale"/);
    assert.match(home, /title="Can't update live rides"/);
    assert.match(home, /The lines still show the routes\./);
    assert.match(home, /Turn on location to see where you are/);
    assert.match(home, /pathname: "\/ctrike", params: \{ focus: "dropoff" \}/);
    assert.match(home, /accessibilityLabel="Open profile"/);
  });

  it("the map gets the measured bars, and the sheet stays above the tab bar", () => {
    assert.match(home, /insets=\{\{ top: topHeight, right: 0, bottom: tabBar \+ sheetHeight, left: 0 \}\}/);
    assert.match(home, /setSheetHeight\(e\.nativeEvent\.layout\.height\)/);
    assert.match(home, /maxHeight: windowHeight \* 0\.6/);
    assert.equal(tabBarHeight("android", 24), 88);
    assert.equal(tabBarHeight("ios", 34), 84);
    assert.equal(tabBarHeight("web", 34), 84);
    assert.match(read("../app/(tabs)/_layout.tsx"), /tabBarHeight\(Platform\.OS, insets\.bottom\)/);
  });

  it("the old cards are gone", () => {
    for (const path of ["home-cards.ts", "service-choice.ts", "../hooks/useServiceChoice.ts", "../hooks/useManilaGreeting.ts"]) {
      assert.equal(existsSync(new URL(path, import.meta.url)), false, path);
    }
    // "Help us improve your ride" is now only in Profile.
    assert.doesNotMatch(home, /\/feedback/);
    assert.match(read("../app/(tabs)/profile.tsx"), /title="Send feedback"/);
  });
});

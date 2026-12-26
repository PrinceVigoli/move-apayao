import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { MapLiveResponse, MapRoutesResponse } from "@workspace/api-client-react";
import {
  barSheetMaxHeight,
  homeFocus,
  homeSheet,
  linesText,
  servicePress,
  sheetMaxHeight,
  tripSheetMaxHeight,
  trackSheetMaxHeight,
  type HomeSheet,
} from "./home-view";
import type { HomeView } from "./live-map";
import { NO_FOCUS, planFocus } from "./map-focus";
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
  homeSheet({ routes: routes(true, 1), live: live({ ctrikes: vehicles([ctrike]) }), view: view(), running: false, riding: null, ...over });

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

  it("nothing online below the passenger's own ride: no other rides", () => {
    // Seen on a phone (26 Dec 2026): "Right now: C-trike ride" and under it "No rides online right now".
    for (const filter of ["all", "ejeep", "etrike", "ctrike"] as const) {
      assert.equal(sheet({ live: live(), riding: "trip", view: view({ filter }) }).title, "No other rides online right now");
      assert.equal(sheet({ live: live(), riding: "ticket", view: view({ filter }) }).title, "No other rides online right now");
    }
    assert.equal(sheet({ riding: "trip" }).title, "Where to?");
    // In a c-trike, with an e-trike on the map; on board of the e-jeep there is no c-trike yet.
    const none = { view: view({ filter: "ctrike" }), live: live({ etrikes: vehicles([etrike]) }) };
    assert.equal(sheet({ ...none, riding: "trip" }).text, "No other c-trike online right now");
    assert.equal(sheet({ ...none, riding: "ticket" }).text, "No c-trike online right now");
    // On board of an e-jeep whose phone is silent, with an e-trike on the map.
    const silent = { view: view({ filter: "ejeep" }), live: live({ etrikes: vehicles([etrike]) }) };
    assert.equal(sheet({ ...silent, riding: "ticket" }).title, "E-jeep");
    assert.equal(sheet({ ...silent, riding: "trip" }).title, "No e-jeep online right now");
    // Not for a ride that is only booked, looked for or waited for (active-ride.test.ts).
    const home = readFileSync(new URL("../app/(tabs)/index.tsx", import.meta.url), "utf8");
    assert.match(home, /const riding = rides\.cards\.find\(\(ride\) => ride\.riding\)\?\.kind \?\? null;/);
    assert.match(home, /homeSheet\(\{ routes, live, view, running, riding \}\)/);
  });

  it("promises only the lines that are on the map", () => {
    assert.equal(linesText(routes(false, 1), view()), "The lines show where the e-trikes pass.");
    assert.equal(linesText(routes(true, 0), view()), "The lines show where the e-jeep passes.");
    assert.equal(linesText(routes(false, 0), view()), "");
    assert.equal(linesText(undefined, view()), "");
    assert.equal(sheet({ live: live(), routes: undefined }).text, "Next e-jeep leaves Pudtol at 7:30 AM.");
  });

  it("nothing online with a filter: names only the lines that filter leaves on the map", () => {
    const text = (over: Partial<HomeView>, r = routes(true, 2)) => sheet({ live: live(), routes: r, view: view(over) }).text;
    assert.equal(text({ filter: "ejeep" }), "Next e-jeep leaves Pudtol at 7:30 AM. The lines show where the e-jeep passes.");
    assert.equal(text({ filter: "etrike" }), "Next e-jeep leaves Pudtol at 7:30 AM. The lines show where the e-trikes pass.");
    // C-trikes go anywhere: then there is no line at all.
    assert.equal(text({ filter: "ctrike" }), "Next e-jeep leaves Pudtol at 7:30 AM.");
    const noRoad = routes(true, 2);
    noRoad.etrikeRoutes[1]!.line = null;
    assert.equal(text({ filter: "etrike", routeId: 13 }, noRoad), "Next e-jeep leaves Pudtol at 7:30 AM.");
  });

  it("c-trike: says when none is online, and the search stays", () => {
    const ctrikes = view({ filter: "ctrike" });
    const none = sheet({ view: ctrikes, live: live({ etrikes: vehicles([etrike]) }) });
    assert.deepEqual([none.title, none.text, none.search], ["Where to?", "No c-trike online right now", true]);
    assert.equal(sheet({ view: ctrikes }).text, null);
    for (const unknown of [null, live({ unavailable: ["ctrikes"] })]) {
      assert.equal(sheet({ view: ctrikes, live: unknown }).text, null);
    }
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
    assert.equal(homeFocus(routes(true, 2), view({ filter: "etrike", routeId: 13 }), near)?.key, "etrike:13:0");
    assert.equal(homeFocus(routes(true, 1), view({ filter: "ctrike" }), near)?.key, "me");
    // The direction switch does not move the map.
    assert.equal(homeFocus(routes(true, 1), view({ filter: "ejeep", direction: "to_pudtol" }), near)?.key, "ejeep");
  });
});

describe("a person who asks for their own place", () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const home = readFileSync(new URL("../app/(tabs)/index.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const far = { latitude: 14.6, longitude: 121 };
  it("is shown it, also with a filter, after panning, or outside the area", () => {
    for (const over of [{}, { filter: "ejeep" as const }]) {
      const focus = homeFocus(routes(true, 1), view(over), far, 5);
      assert.deepEqual(focus, { key: "asked:5", type: "center", point: far, once: true });
      assert.equal(planFocus({ ...NO_FOCUS, key: "all", touched: true }, focus, none).run, true);
    }
    // Still looking, or refused: the map stays as it was.
    assert.equal(homeFocus(routes(true, 1), view(), null, 5)?.key, "all");
  });
  it("but who does something else on the map after that looks at that: the map stays there when the position comes", () => {
    const near = { latitude: 18.3, longitude: 121.4 };
    const focus = homeFocus(routes(true, 1), view(), near, null);
    assert.equal(planFocus({ ...NO_FOCUS, key: "all", touched: true }, focus, none).run, false);
    // Moved, or a ride or a stop tapped.
    assert.match(home, /<AppMap[^>]*?onTouch=\{dropWish\}/);
    // A place tapped. A tap that only closes a vehicle's card is no other place.
    assert.match(
      home,
      /if \(popup && popup\.kind !== "point"\) closePopup\(\);\s*else \{\s*(?:\/\/.*\s*)*dropWish\(\);\s*setPopup\(\{ kind: "point", point, /,
    );
  });
  it("and once it is found, a touch does not make the map fly to the whole line of the chosen ride", () => {
    // Without the wish the line would be a new place to show.
    assert.match(home, /const dropWish = \(\) => \{\s*if \(!user\) setAskedForMe\(null\);\s*\};/);
    for (const over of [{ filter: "ejeep" as const }, { filter: "etrike" as const, routeId: 13 }]) {
      const found = planFocus(NO_FOCUS, homeFocus(routes(true, 2), view(over), far, 5), none);
      assert.equal(found.run, true);
      // Moved the map, then location is switched off: the line does not take the map either.
      const lost = homeFocus(routes(true, 2), view(over), null, 5);
      assert.ok(lost?.type === "fit" && lost.key.startsWith(over.filter));
      assert.equal(planFocus({ ...found.memory, touched: true }, lost, none).run, false);
      assert.equal(planFocus(found.memory, lost, none).run, true);
      // Another ride or route is chosen: that is shown, wherever they looked before.
      const chosen = homeFocus(routes(true, 2), view(over), far, null);
      assert.equal(planFocus({ ...found.memory, touched: true }, chosen, none).run, true);
    }
  });
  it("a route chip shows that route, also while their own place is looked for or shown", () => {
    assert.match(
      home,
      /onPress=\{\(\) => \{\s*setRoute\(route\.id\);\s*setChipPresses\(\(times\) => times \+ 1\);\s*setAskedForMe\(null\);\s*\}\}/,
    );
  });
  it("and so does the chip of the route that is chosen already, when the map is somewhere else by then", () => {
    const loop = (presses: number, user: typeof far | null = null) =>
      homeFocus(routes(true, 2), view({ filter: "etrike", routeId: 13 }), user, null, presses);
    const moved = { ...planFocus(NO_FOCUS, loop(1), none).memory, touched: true };
    const again = planFocus(moved, loop(2), none);
    assert.equal(again.run, true);
    // Only a press: not a position that comes later.
    assert.equal(planFocus({ ...again.memory, touched: true }, loop(2, far), none).run, false);
    assert.equal(planFocus(again.memory, loop(2, far), none).run, false);
    assert.equal(home.match(/setChipPresses\(/g)?.length, 1);
    // The three rides at the top do what they did.
    assert.equal(homeFocus(routes(true, 2), view({ filter: "ejeep" }), far, null, 2)?.key, "ejeep");
    assert.equal(homeFocus(routes(true, 2), view({ filter: "etrike", routeId: null }), far, null, 2)?.key, "etrike");
    assert.equal(homeFocus(routes(true, 2), view(), far, null, 2)?.key, "all");
  });
});

describe("the sheet's height", () => {
  it("leaves the buttons and notices at the top free, but is never too small to use", () => {
    assert.equal(sheetMaxHeight(800, 150, 88), 480);
    // A small phone with large text.
    assert.equal(sheetMaxHeight(640, 300, 88), 228);
    assert.equal(sheetMaxHeight(640, 500, 88), 192);
  });

  it("with both places set it may be higher, as long as 120 dp of map stay under the bars at the top", () => {
    // The owner's phone, and a tall narrow one: 68% of the screen, or up to that map.
    assert.equal(tripSheetMaxHeight(891, 163), 891 * 0.68);
    assert.equal(tripSheetMaxHeight(780, 163), 780 - 163 - 120);
    // A small phone: 60% leaves less map than that already. As it was.
    assert.equal(tripSheetMaxHeight(640, 163), 640 * 0.6);
    // Notices or large text at the top.
    assert.equal(tripSheetMaxHeight(891, 220), 891 - 220 - 120);
    for (const [height, top] of [[891, 240], [891, 420], [780, 200], [640, 300], [640, 500]] as const) {
      assert.equal(tripSheetMaxHeight(height, top), sheetMaxHeight(height, top, 0), `${height}, ${top}`);
    }
    for (let top = 60; top < 600; top += 7) {
      for (const height of [640, 780, 891, 1000]) {
        const [before, now] = [sheetMaxHeight(height, top, 0), tripSheetMaxHeight(height, top)];
        assert.ok(now >= before && now <= Math.max(before, height * 0.68));
        assert.ok(now === before || height - top - now >= 120, `${height}, ${top}`);
      }
    }
  });

  it("grows for a pinned bar with very large text, but never over the back button", () => {
    // Not measured yet, or a bar that fits: as usual.
    assert.equal(barSheetMaxHeight(640, 90, 0), sheetMaxHeight(640, 90, 0));
    assert.equal(barSheetMaxHeight(640, 90, 290), sheetMaxHeight(640, 90, 0));
    // The whole bar, and a part of the list to scroll.
    assert.equal(barSheetMaxHeight(640, 90, 430), 502);
    assert.equal(barSheetMaxHeight(640, 90, 600), 542);
  });

  it("on the tracking page shows the whole panel on a tall phone, and leaves the map room on a small one", () => {
    // The green bar, and the three buttons above the phone's own three. With
    // two long places the panel is 507 dp on a phone 360 wide.
    for (const [page, green] of [[780, 105], [800, 105], [891, 112]] as const) {
      assert.ok(trackSheetMaxHeight(page, green, 128) >= 507, String(page));
    }
    // It was 465 to 509 there: 26 to 70 dp of map.
    assert.equal(trackSheetMaxHeight(640, 105, 128), 384);
    // Text twice as large: the green bar with Close stays free.
    assert.equal(trackSheetMaxHeight(800, 190, 184), 480);
    assert.equal(trackSheetMaxHeight(640, 230, 330), 402);
    // A very long title: the pinned bar is still whole.
    assert.equal(trackSheetMaxHeight(640, 460, 250), 250);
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
    assert.match(home, /<ActiveRideList limit=\{1\} \{\.\.\.rides\} \/>/);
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
    assert.match(home, /maxHeight: sheetMaxHeight\(windowHeight, topHeight, tabBar\)/);
    assert.equal(tabBarHeight("android", 24), 88);
    assert.equal(tabBarHeight("ios", 34), 84);
    assert.equal(tabBarHeight("web", 34), 84);
    assert.match(read("../app/(tabs)/_layout.tsx"), /tabBarHeight\(Platform\.OS, insets\.bottom\)/);
  });

  it("the location button works while no position is known yet", () => {
    assert.match(home, /void turnOnLocation\(location\)/);
    const turnOn = read("../components/TrikeLocationGate.tsx").match(/export async function turnOnLocation[\s\S]*?\n\}/)?.[0] ?? "";
    assert.match(turnOn, /if \(gate === "ok"\) return location\.refresh\(\);/);
    assert.match(turnOn, /if \(canAskAgain\) return location\.refresh\(\);/);
    assert.match(home, /onRecenter=\{user \? \(\) => undefined : askLocation\}/);
    // useMemo must know the presses too: else a press on the chosen chip does not move the map.
    assert.match(home, /homeFocus\(routes, view, user, askedForMe, chipPresses\),\s*\[routes, view, user, askedForMe, chipPresses\]/);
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

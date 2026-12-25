/** The route does not load: one card, no Google Maps (release 2, D11). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  NUDGE_RADIUS_M,
  ROUTE_RETRY_MS,
  arrivalCardOnly,
  compassText,
  directionTo,
  routeFetchDelayMs,
  routeProblemShown,
  routeProblemText,
  routeRetryMs,
  sharedPlaceText,
} from "./navigation";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const straight = { distanceM: 1200, compass: "northwest" as const };

test("the card's words for each case", () => {
  assert.deepEqual(routeProblemText({ place: "pickup", straight, offline: false }), {
    title: "Route not loading",
    line: "Pickup is 1.2 km north-west",
  });
  assert.deepEqual(routeProblemText({ place: "pickup", straight, offline: true }), {
    title: "No signal",
    line: "Pickup is 1.2 km north-west. The route loads when signal is back.",
  });
  assert.deepEqual(routeProblemText({ place: "dropoff", straight: null, offline: false }), {
    title: "Route not loading",
    line: "Waiting for your location…",
  });
  assert.equal(
    routeProblemText({ place: "dropoff", straight: { distanceM: 340, compass: "south" }, offline: false }).line,
    "Drop-off is 340 m south",
  );
  // No position and no signal: no direction is made up.
  assert.deepEqual(routeProblemText({ place: "pickup", straight: null, offline: true }), {
    title: "No signal",
    line: "The route loads when signal is back.",
  });
});

test("compass words on screen; the constant behind the voice does not change", () => {
  assert.equal(compassText("northwest"), "north-west");
  assert.equal(compassText("northeast"), "north-east");
  assert.equal(compassText("southeast"), "south-east");
  assert.equal(compassText("southwest"), "south-west");
  for (const c of ["north", "east", "south", "west"] as const) assert.equal(compassText(c), c);
  assert.equal(directionTo({ lat: 18.2, lon: 121.4 }, { lat: 18.21, lon: 121.39 }).compass, "northwest");
});

test("the card shows only while there is no road to follow", () => {
  const base = { navigating: true, hasRoute: false, offRoute: false, offline: false, failed: false };
  assert.equal(routeProblemShown(base), false, "still getting the route");
  assert.equal(routeProblemShown({ ...base, failed: true }), true);
  assert.equal(routeProblemShown({ ...base, offline: true }), true);
  // A kept route goes on without signal, as long as the driver is on it.
  assert.equal(routeProblemShown({ ...base, hasRoute: true, offline: true }), false);
  assert.equal(routeProblemShown({ ...base, hasRoute: true, failed: true }), false);
  assert.equal(routeProblemShown({ ...base, hasRoute: true, offRoute: true }), false, "finding a new route");
  assert.equal(routeProblemShown({ ...base, hasRoute: true, offRoute: true, offline: true }), true);
  assert.equal(routeProblemShown({ ...base, hasRoute: true, offRoute: true, failed: true }), true);
  // Arrived, or waiting for the fare OK: nowhere to drive.
  assert.equal(routeProblemShown({ ...base, navigating: false, offline: true, failed: true }), false);
});

test("at the place the arrival card is the one message; who drove past it has the way back", () => {
  assert.equal(arrivalCardOnly(true, 63, false), true, "at the pickup");
  assert.equal(arrivalCardOnly(true, 2 * NUDGE_RADIUS_M, true), true);
  // The arrival card stays up for the rest of the way once it came.
  for (const m of [2 * NUDGE_RADIUS_M + 1, 500, 2000]) assert.equal(arrivalCardOnly(true, m, true), false, `${m} m past`);
  // On the way there, also close by: no arrival card, so the card about the route stays.
  for (const m of [80, 2000, undefined]) assert.equal(arrivalCardOnly(false, m, false), false);
});

test("past the place the two cards do not take turns: the way back stays until the vehicle is there again", () => {
  const walk = [
    [63, "arrival"],
    [140, "arrival"],
    [149, "arrival"],
    [151, "route"],
    // A GPS that wanders at 150 m.
    [149, "route"],
    [151, "route"],
    [100, "route"],
    [76, "route"],
    [74, "arrival"],
  ] as const;
  let only = arrivalCardOnly(false, 80, false);
  for (const [m, card] of walk) {
    only = arrivalCardOnly(true, m, only);
    assert.equal(only ? "arrival" : "route", card, `${m} m`);
    // Drawn again at the same place, the page keeps its card.
    assert.equal(arrivalCardOnly(true, m, only), only, `${m} m, again`);
  }
});

test("a failed route is asked again every 30 s, and only while visible and online", () => {
  assert.equal(ROUTE_RETRY_MS, 30_000);
  assert.equal(routeRetryMs({ kind: "unavailable" }, true), 30_000);
  assert.equal(routeRetryMs({ kind: "other" }, true), 30_000);
  assert.equal(routeRetryMs({ kind: "network" }, false), 10_000, "before the card shows");
  assert.equal(routeRetryMs({ kind: "waiting_gps" }, false), 5_000);
  // Retry-After wins, card or not.
  assert.equal(routeRetryMs({ kind: "rate_limited", retryAfterMs: 90_000 }, true), 90_000);
  assert.equal(routeRetryMs({ kind: "rate_limited", retryAfterMs: 4_000 }, true), 4_000);

  const now = 1_000_000;
  const base = { online: true, visible: true, failed: true, notBeforeMs: 0, nowMs: now };
  assert.equal(routeFetchDelayMs(base), 0);
  assert.equal(routeFetchDelayMs({ ...base, visible: false }), null, "another screen is in front");
  assert.equal(routeFetchDelayMs({ ...base, online: false }), null);
  // Not failed yet: the next leg is fetched behind the chat, too.
  assert.equal(routeFetchDelayMs({ ...base, visible: false, failed: false }), 0);
  // Signal back, or the screen in front again, during a server's Retry-After.
  assert.equal(routeFetchDelayMs({ ...base, notBeforeMs: now + 20_000 }), 20_000);
});

test("where the passenger's shared place is", () => {
  const point = { lat: 18.2, lon: 121.4 };
  assert.equal(sharedPlaceText({ lat: 18.2, lon: 121.41 }, point), "1.1 km west of you");
  assert.equal(sharedPlaceText(null, point), null);
  assert.equal(sharedPlaceText(point, point), "You're there");
});

/** Every source file of the app, without tests. */
function sources(): { file: string; src: string }[] {
  return ["../app/", "../components/", "../hooks/", "../lib/", "../contexts/"].flatMap((dir) =>
    readdirSync(new URL(dir, import.meta.url), { recursive: true, encoding: "utf8" })
      .map((f) => f.replace(/\\/g, "/"))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f))
      .map((f) => ({ file: dir + f, src: read(dir + f) })),
  );
}

test("source: only the LGU stop rows open an outside map", () => {
  const users = sources().filter(({ src }) => /from "(@\/lib|\.)\/external-maps"/.test(src));
  assert.deepEqual(users.map((u) => u.file), ["../app/trip/[id].tsx"]);
  const trip = users[0]!.src;
  const calls = trip.split("openExternalNavigation(").length - 1;
  const guarded = [...trip.matchAll(/\{!IN_APP_NAVIGATION && \([\s\S]*?openExternalNavigation\([\s\S]*?\n {16}\)\}/g)];
  assert.equal(calls, 2);
  assert.equal(guarded.length, 2);
  assert.doesNotMatch(trip, /Open (pickup|drop-off) in Google Maps/);
  for (const file of ["navigate.tsx", "chat.tsx"]) {
    assert.doesNotMatch(read(`../app/trip/[id]/${file}`), /Google Maps|external-maps|geo:|maps app/, file);
  }
});

test("wiring: one failure message on the navigation screen", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.equal(nav.match(/<RouteNotLoadingCard/g)?.length, 1);
  assert.doesNotMatch(nav, /Navigation unavailable|Couldn't get the route|reconnect to reroute|The route loads when/);
  // The card takes the banner's place, and the off-route notice's.
  assert.match(nav, /\(!routeProblem \|\| gpsDenied\) &&/);
  assert.match(nav, /\{offRoute && !routeProblem && \(/);
  // A dotted line, never a made-up road.
  assert.match(nav, /routeProblem && fix && destination && \(\s*<MapStraightLine/);
  // A request on a weak signal ends by itself, so the next one can start.
  assert.match(nav, /controller\.abort\(\), ROUTE_REQUEST_LIMIT_MS/);
  assert.match(nav, /signal: controller\.signal/);
});

test("wiring: at the place there is one message and one filled button", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  // The dotted line stays, the card about the route goes.
  assert.match(nav, /const cardOnly = arrivalCardOnly\(showNudge, straight\?\.distanceM, cardOnlyRef\.current\);\s*cardOnlyRef\.current = cardOnly;/);
  assert.match(nav, /\{routeProblem && !cardOnly && \(\s*<RouteNotLoadingCard/);
  // Further on it is the other way round. Never both: with large text the arrival card lay over "Try again".
  assert.match(nav, /\{showNudge && \(!routeProblem \|\| cardOnly\) && \(\s*<View style=\{\[styles\.card,/);
  assert.equal(nav.match(/\{showNudge &&/g)?.length, 1);
  const card = read("../components/RouteNotLoadingCard.tsx");
  assert.match(card, /title="Try again"\s+variant="outline"/);
  // At least 48 dp at every size.
  assert.match(read("../components/ui/Button.tsx"), /const height = size === "lg" \? 56 : minTarget;[\s\S]*minHeight: height,/);
});

test("wiring: the foot's text takes two lines before the buttons go to a second row, and is never cut", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  const text = nav.slice(nav.indexOf("style={[styles.left,"), nav.indexOf("<View style={styles.barButtons}>"));
  assert.match(text, /\[styles\.left, \{ flexBasis: FOOT_TEXT_WIDTH \* fontScale \}\]/);
  assert.match(text, /\{breakAtDot\(leftText\)\}/);
  assert.doesNotMatch(text, /numberOfLines|adjustsFontSizeToFit/);
  assert.match(nav, /const \{ fontScale \} = useWindowDimensions\(\);/);
  assert.match(nav, /\n {2}left: \{ flexGrow: 1, flexShrink: 1 \},/);
  // What the sums in lib/navigation.test.ts count with.
  assert.match(nav, /flexWrap: "wrap",\s*alignItems: "center",\s*rowGap: 10,\s*columnGap: 8,\s*paddingHorizontal: 14,[\s\S]*?borderWidth: 1,/);
  assert.match(nav, /barButtons: \{ flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" \}/);
});

test("wiring: retries through the tested rules, and Try again works off route too", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /routeFetchDelayMs\(\{/);
  assert.match(nav, /visible: screenVisible/);
  assert.match(nav, /scheduleRetry\(routeRetryMs\(failure, failed\)\)/);
  assert.match(nav, /\[desiredLeg, activeLeg, offline, retryTick, screenVisible\]/);
  // Off route with the card up, a new route follows the same rule, not the 15 s reroute clock.
  const guard = nav.slice(nav.indexOf('if (reason === "reroute") {'), nav.indexOf("inFlight.current = true;"));
  assert.match(guard, /routeFetchDelayMs\(\{/);
  assert.match(guard, /visible: screenVisibleRef\.current/);
  assert.match(guard, /failed: failedLegRef\.current === leg/);
  assert.match(nav, /if \(failed && reason === "reroute"\) rerouteAfter\.current = startedAt \+ ROUTE_RETRY_MS;/);
  assert.match(nav, /if \(offline\) rerouteAfter\.current = 0;/);
  const again = nav.slice(nav.indexOf("const retryNow ="), nav.indexOf("// ── Progress, reroute"));
  assert.match(again, /reroute\(\)/);
  assert.match(again, /fetchRoute\("leg"\)/);
});

test("wiring: a failure for the leg before does not hold back the new leg", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  const failed = nav.slice(nav.indexOf("const failure = classifyRouteError(e);"), nav.indexOf("// Once told, the driver"));
  const moved = failed.indexOf("if (desiredLegRef.current !== leg) {");
  assert.ok(moved > 0);
  // Before anything closes the screen or shows the card for the wrong place.
  assert.ok(moved < failed.indexOf("exitScreen()"));
  assert.match(failed.slice(moved), /legChanged = true;\s*return false;/);
  // Retry-After holds for both legs.
  assert.ok(failed.indexOf("notBefore.current = Date.now() + failure.retryAfterMs") < moved);
});

test("wiring: plain words while the position is not known", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /"Waiting for your location…"/);
  assert.doesNotMatch(nav, /Waiting for GPS|precise GPS fix/);
});

test("wiring: a shared place opens on MOVE's own map, with SOS in reach", () => {
  const chat = read("../app/trip/[id]/chat.tsx");
  assert.match(chat, /Tap to see on the map/);
  assert.match(chat, /<SharedLocationMap/);
  const map = read("../components/SharedLocationMap.tsx");
  assert.match(map, /<RouteMap/);
  assert.match(map, /onRequestClose=\{onClose\}/);
  assert.match(map, /<SosButton/);
  assert.doesNotMatch(map, /Linking/);
});

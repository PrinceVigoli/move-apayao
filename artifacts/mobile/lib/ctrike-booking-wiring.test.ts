import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Phone test fixes, 2026-12-23. Source checks: these screens need React
// Native, which these node tests cannot load.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const booking = () => read("../components/OnDemandBookingScreen.tsx");

test("P2: the booking sheet has no pilot banner", () => {
  assert.doesNotMatch(booking(), /Pilot:/);
  assert.doesNotMatch(booking(), /pilotNotice/);
});

test("P6: the C-trike option card uses the map's c-trike icon, not a truck", () => {
  const screen = booking();
  const card = screen.match(/<ListRow[\s\S]*?title="C-trike"/)?.[0] ?? "";
  assert.ok(card, "the C-trike option card is rendered");
  assert.doesNotMatch(card, /icon="truck"/);
  assert.match(card, /<MaterialCommunityIcons\s+name=\{vehicleIconName\(\{ serviceClass: "ctrike" \}\)\}/);
});

test("P1: a failed fare preview shows why (too close, outside the area...)", () => {
  const screen = booking();
  assert.match(screen, /setFarePreviewError\(farePreviewErrorMessage\(error\)\)/);
  assert.match(screen, /\{farePreviewError\}\s*<\/InlineNotice>/);
  // Book failures use the same wording, and a 409 opens the active trip
  // from the ApiError body (not the old `response.data`).
  assert.match(screen, /Alert\.alert\("Booking failed", bookErrorMessage\(error\)\)/);
  assert.match(screen, /const activeTripId = activeTripIdOf\(error\)/);
  assert.doesNotMatch(screen, /error\?\.response\?\.data\?\.activeTripId/);
});

test("P3: the nearby count refreshes on a focus-scoped 15 s timer", () => {
  const screen = booking();
  // One focus effect owns the poll: start on focus, stop on blur.
  const poll =
    screen.match(/useFocusEffect\(\s*useCallback\(\(\) => \{\s*\/\/ Joins a fetch[\s\S]*?\}, \[\]\),\s*\);/)?.[0] ?? "";
  assert.ok(poll, "the nearby poll is a focus effect");
  assert.match(poll, /setInterval\(\(\) => \{\s*if \(inFront\) refresh\(\);\s*\}, CTRIKE_POLL_MS\)/);
  assert.match(poll, /clearInterval\(timer\)/);
  // "In front" starts true on focus and then follows the change events only:
  // a stale AppState.currentState (stuck at "background" on some Android
  // starts) must not stop the poll, and the first refresh is unconditional.
  assert.match(poll, /let inFront = true;\s*refresh\(\);/);
  assert.match(poll, /inFront = isForegroundAppState\(state\);\s*if \(state === "active"\) refresh\(\);/);
  assert.doesNotMatch(poll, /AppState\.currentState/);
  assert.match(poll, /refetchNearbyRef\.current\(\{ cancelRefetch: false \}\)/);
  // No second, React Query-driven poll on the same query.
  const query = screen.match(/useGetNearbyDrivers\([\s\S]*?\n {2}\);/)?.[0] ?? "";
  assert.doesNotMatch(query, /refetchInterval/);
});

test("P3: the location re-check and useScreenVisible ignore a stale AppState.currentState", () => {
  const recheck =
    booking().match(/useFocusEffect\(\s*useCallback\(\(\) => \{[\s\S]*?LOCATION_RECHECK_MS\);/)?.[0] ?? "";
  assert.ok(recheck, "the location re-check is a focus effect");
  assert.match(recheck, /let inFront = true;/);
  assert.match(recheck, /inFront = isForegroundAppState\(state\);/);
  assert.match(recheck, /if \(inFront\) void recheck\(\);/);
  assert.doesNotMatch(recheck, /AppState\.currentState/);
  const hook =
    read("../hooks/useTripChat.ts").match(/export function useScreenVisible\(\)[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(hook, "useScreenVisible is found");
  // Gaining focus marks the app as on screen; change events keep it current.
  assert.match(hook, /setFocused\(true\);[\s\S]*?setActive\(true\);[\s\S]*?return \(\) => setFocused\(false\);/);
});

const tripScreen = () => read("../app/trip/[id].tsx");

test("P4: a trip that found no c-trike offers Book again with the same points", () => {
  const screen = tripScreen();
  const button = screen.match(/\{isNoDriverCancel\(trip\) && trip\.requestedClass !== "etrike" && \(\s*<Button\s+title="Book again"[\s\S]*?onPress=\{bookAgain\}/)?.[0];
  assert.ok(button, "Book again is shown under the no-driver notice");
  assert.match(
    screen,
    /router\.dismissTo\(\{ pathname: "\/ctrike", params: \{ \.\.\.rebookParams\(trip, Date\.now\(\)\) \} \}\)/,
  );
  // The booking screen fills them in.
  assert.match(booking(), /const rebook = parseRebookParams\(useLocalSearchParams\(\)\);/);
});

test("P4 copy: the no-driver notice names the booked class, never plain 'trike'", () => {
  const screen = tripScreen();
  assert.match(screen, /\{tripNoDriverMessage\(trip\.requestedClass\)\}/);
  assert.doesNotMatch(screen, /: "trike"/);
  assert.match(screen, /subtitle=\{trip \? tripClassLabel\(trip\) : undefined\}/);
});

test("P5: the close chevron always leaves the trip screen", () => {
  const screen = tripScreen();
  assert.match(screen, /onBack=\{closeTrip\}/);
  const close = screen.match(/const closeTrip = \(\) => \{([\s\S]*?)\};/)?.[1] ?? "";
  assert.match(close, /if \(router\.canGoBack\(\)\) router\.back\(\);/);
  assert.match(close, /else router\.replace\("\/"\);/);
  // A push for the trip already in front refreshes it instead of stacking a
  // second copy under the chevron.
  const push = read("../hooks/usePushNotifications.ts");
  assert.match(push, /if \(isRouteOnScreen\(route, pathnameRef\.current\)\) \{/);
});

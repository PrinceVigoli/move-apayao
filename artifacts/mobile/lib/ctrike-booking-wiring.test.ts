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
  assert.match(poll, /setInterval\(refresh, CTRIKE_POLL_MS\)/);
  assert.match(poll, /clearInterval\(timer\)/);
  assert.match(poll, /isForegroundAppState\(AppState\.currentState\)/);
  assert.match(poll, /refetchNearbyRef\.current\(\{ cancelRefetch: false \}\)/);
  // No second, React Query-driven poll on the same query.
  const query = screen.match(/useGetNearbyDrivers\([\s\S]*?\n {2}\);/)?.[0] ?? "";
  assert.doesNotMatch(query, /refetchInterval/);
});

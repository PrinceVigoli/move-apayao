import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Final whole-branch review fixes. Source checks: these screens need React
// Native, which these node tests cannot load.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the e-jeep screen shows the live card with its map", () => {
  const screen = read("../components/FixedLoopBookingScreen.tsx");
  const card = screen.match(/<FixedLoopVehicleCard[^>]*\/>/)?.[0] ?? "";
  assert.ok(card, "FixedLoopVehicleCard is rendered");
  assert.doesNotMatch(card, /map=\{false\}/);
});

test("Track the e-jeep opens this ticket's own map, not Home", () => {
  const screen = read("../app/reservation/[id].tsx");
  const track = screen.match(/title="Track the e-jeep"[\s\S]*?onPress=\{([\s\S]*?)\n/)?.[1] ?? "";
  assert.match(track, /router\.push\(`\/reservation\/\$\{id\}\/track`/);
});

test("the e-trike route screen preselects no other stop during a live wait", () => {
  const screen = read("../app/etrike/[id].tsx");
  // Waits for the first current-wait result before latching a default.
  assert.match(screen, /const waitPending = waitQuery\.isPending;/);
  assert.match(screen, /if \(!liveStops \|\| waitPending \|\| waiting \|\| defaultAppliedRef\.current\) return;/);
});

test("setting a point closes the c-trike pop-up", () => {
  const screen = read("../components/OnDemandBookingScreen.tsx");
  const apply = screen.match(/const applyPoint = useCallback\(([\s\S]*?)\n  \);/)?.[1] ?? "";
  assert.match(apply, /setPopupDriver\(null\)/);
  // P11: with both points set the c-trikes and the pop-up stay, with a price.
  assert.match(screen, /\{popupDriver && \(/);
  // The one whose pop-up is open has a ring.
  assert.match(
    screen,
    /vehicles=\{withSelected\(ctrikeVehiclePins\(nearbyLate \? \[\] : \(nearbyData\?\.drivers \?\? \[\]\)\), popupDriver\?\.userId\)\}/,
  );
});

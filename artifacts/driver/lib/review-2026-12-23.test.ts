/**
 * Driver app fixes from the 2026-12-23 phone review: home maps (D2, D3),
 * greeting (D5), the "Allow all the time" prompt (D6), the build's name
 * (D7), stat labels (D9) and embedded maps that took the page scroll (L1).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { driverGreeting } from "./greeting";
import { alwaysLocationPrompt } from "./location-gate";
import { regionFor, regionKey } from "./map-region";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("D5: a plain 'Hello' until the profile loads, never 'Hello, Driver'", () => {
  assert.deepEqual(driverGreeting(undefined), { text: "Hello", initial: null });
  assert.deepEqual(driverGreeting(null), { text: "Hello", initial: null });
  assert.deepEqual(driverGreeting("   "), { text: "Hello", initial: null });
  assert.deepEqual(driverGreeting("ctrike tester"), { text: "Hello, ctrike", initial: "C" });
  assert.deepEqual(driverGreeting("  Ana  Reyes "), { text: "Hello, Ana", initial: "A" });
  for (const f of ["../app/(tabs)/index.tsx", "../components/EtrikeRoutePanel.tsx", "../components/FixedLoopOperatorPanel.tsx"]) {
    const src = read(f);
    assert.doesNotMatch(src, /\|\| "Driver"/, f);
    assert.match(src, /driverGreeting\(/, f);
  }
});

test("D6: the 'Allow all the time' prompt names the choice and has Open settings", () => {
  const trike = alwaysLocationPrompt("trike", "android");
  assert.equal(trike.title, 'Set location to "Allow all the time"');
  assert.match(trike.body, /ride requests stop when the app is closed/);
  assert.match(trike.body, /Tap Open settings, then Location, then "Allow all the time"\./);
  assert.equal(trike.action, "Open settings");
  assert.match(alwaysLocationPrompt("etrike", "android").body, /passengers stop seeing your e-trike/);
  assert.doesNotMatch(alwaysLocationPrompt("etrike", "android").body, /ride|trip/i);
  assert.match(alwaysLocationPrompt("ejeep", "android").body, /e-jeep/);
  assert.equal(alwaysLocationPrompt("trike", "ios").title, 'Set location to "Always"');
});

test("D6 wiring: going online without 'Always' sets the prompt, not an error line", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  assert.match(ctx, /setNoAlwaysLocation\(bg\.status !== "granted"\)/);
  assert.match(ctx, /needsAlwaysLocation: isOnline && noAlwaysLocation/);
  assert.doesNotMatch(ctx, /backgroundLocationTip/);
  const notice = read("../components/AlwaysLocationNotice.tsx");
  assert.match(notice, /Linking\.openSettings\(\)/);
  for (const f of ["../app/(tabs)/index.tsx", "../components/EtrikeRoutePanel.tsx", "../components/FixedLoopOperatorPanel.tsx"]) {
    assert.match(read(f), /<AlwaysLocationNotice/, f);
  }
});

test("D7: the location notification uses the build's name, not 'MOVE Apayao Driver'", () => {
  const task = read("./location-task.ts");
  assert.doesNotMatch(task, /MOVE Apayao Driver/);
  // Then the shift in the build's words: "Online" or "On duty".
  assert.match(task, /title: `\$\{APP_DISPLAY_NAME\} — \$\{shiftOn\}`/);
});

test("D2/D3: the request screen frames the offer's pickup and drop-off, Home the driver", () => {
  const offer = read("../app/trip/[id].tsx");
  assert.match(offer, /pickup=\{\{ latitude: trip\.pickupLat, longitude: trip\.pickupLon \}\}/);
  assert.match(offer, /dropoff=\{\{ latitude: trip\.dropoffLat, longitude: trip\.dropoffLon \}\}/);
  assert.match(offer, /routePolyline=\{trip\.routePolyline\}/);
  assert.match(read("../app/(tabs)/index.tsx"), /driver=\{position\.point\}\s*driverIcon=\{vehicleIcon\}/);
  // RouteMap re-frames once ready and when the frame moves.
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /animateToRegion\(frame,/);
  assert.match(map, /\[mapReady, frameKey\]/);
});

test("regionKey: changes only when the frame really moves", () => {
  const a = regionFor([{ latitude: 18.123456, longitude: 121.123456 }]);
  const b = regionFor([{ latitude: 18.1234561, longitude: 121.1234561 }]);
  const c = regionFor([{ latitude: 18.124, longitude: 121.123456 }]);
  assert.equal(regionKey(a), regionKey(b));
  assert.notEqual(regionKey(a), regionKey(c));
});

test("D9: offer stat tiles are wide enough, and labels move under the icon instead of breaking", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.doesNotMatch(screen, /flexBasis: 96/);
  const tile = read("../components/ui/StatTile.tsx");
  assert.match(tile, /labelRow: \{ flexDirection: "row", flexWrap: "wrap"/);
});

test("L1: maps inside scrolling pages do not take the scroll gesture", () => {
  const home = read("../app/(tabs)/index.tsx");
  assert.doesNotMatch(home, /^\s*interactive\s*$/m);
  // The e-trike and e-jeep maps fill the screen now, so they move under the finger.
  for (const f of ["../components/EtrikeRoutePanel.tsx", "../components/FixedLoopOperatorPanel.tsx"]) {
    assert.match(read(f), /<DriverMapHome\s+map=\{\(padding\) => \(\s*<LguRouteMap/, f);
  }
  const charging = read("../app/(tabs)/charging.tsx");
  assert.match(charging, /scrollEnabled=\{false\}/);
  assert.match(charging, /zoomEnabled=\{false\}/);
  // Full-screen maps stay interactive.
  assert.match(read("../app/trip/[id].tsx"), /^\s*interactive\s*$/m);
});

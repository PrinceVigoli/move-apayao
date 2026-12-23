import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GO_ONLINE_LOCATION_ERROR,
  LOCATION_DEFERRED_UNKNOWN,
  LOCATION_GATE_BODY,
  LOCATION_GATE_TITLE,
  LOCATION_RECHECK_MS,
  backgroundLocationTip,
  deferredBannerGate,
  goOnlineLocationError,
  locationDeferredWorkCopy,
  locationGateBody,
  locationGateState,
  locationOffFrom,
  locationSettingsTarget,
  shouldAskLocationPermission,
  shouldRestoreShift,
} from "./location-gate";
import { NO_ACTIVE_WORK, resolveDriverGate, type DriverGateState } from "./driver-gates";

test("Part 16 copy and re-check period are verbatim", () => {
  assert.equal(LOCATION_GATE_TITLE, "Turn on location");
  assert.equal(
    LOCATION_GATE_BODY,
    "MOVE needs your location to show you to passengers, record your trips and keep you safe. Turn on location to continue.",
  );
  // B2 verbatim for Trike; E-Jeep says "run" (controller ruling M8).
  assert.equal(locationDeferredWorkCopy("trike"), "Location is off — turn it on to finish this trip");
  assert.equal(locationDeferredWorkCopy("ejeep"), "Location is off — turn it on to finish this run");
  assert.ok(!/trip|run/i.test(LOCATION_DEFERRED_UNKNOWN), "unknown copy must not mention a trip or run");
  assert.equal(LOCATION_RECHECK_MS, 30_000);
});

test("locationGateState: permission first, then services", () => {
  const cases: [string, boolean | null, string][] = [
    ["granted", true, "ok"],
    ["granted", null, "ok"],
    ["granted", false, "services_off"],
    ["denied", true, "no_permission"],
    ["denied", false, "no_permission"],
    ["undetermined", true, "no_permission"],
  ];
  for (const [permission, servicesEnabled, want] of cases) {
    assert.equal(locationGateState({ permission, servicesEnabled }), want, `${permission}/${servicesEnabled}`);
  }
});

test("locationOffFrom: no check yet this session never gates", () => {
  assert.equal(locationOffFrom(null), false);
  assert.equal(locationOffFrom({ permission: "granted", servicesEnabled: true }), false);
  assert.equal(locationOffFrom({ permission: "granted", servicesEnabled: false }), true);
  assert.equal(locationOffFrom({ permission: "denied", servicesEnabled: true }), true);
});

test("locationSettingsTarget: services off on Android opens the location page", () => {
  assert.equal(locationSettingsTarget("services_off", "android"), "location_source_settings");
  assert.equal(locationSettingsTarget("services_off", "ios"), "app_settings");
  assert.equal(locationSettingsTarget("no_permission", "android"), "app_settings");
  assert.equal(locationSettingsTarget("no_permission", "ios"), "app_settings");
});

test("shouldAskLocationPermission: automatic checks prompt only once undetermined", () => {
  assert.equal(shouldAskLocationPermission({ status: "undetermined", canAskAgain: true, userAction: false }), true);
  assert.equal(shouldAskLocationPermission({ status: "denied", canAskAgain: true, userAction: false }), false);
  assert.equal(shouldAskLocationPermission({ status: "granted", canAskAgain: true, userAction: false }), false);
  // "Try again" asks again while the OS still allows it.
  assert.equal(shouldAskLocationPermission({ status: "denied", canAskAgain: true, userAction: true }), true);
  assert.equal(shouldAskLocationPermission({ status: "denied", canAskAgain: false, userAction: true }), false);
  assert.equal(shouldAskLocationPermission({ status: "granted", canAskAgain: true, userAction: true }), false);
});

test("goOnlineLocationError: going online needs permission and services", () => {
  assert.equal(goOnlineLocationError({ permission: "granted", servicesEnabled: true }), null);
  assert.equal(goOnlineLocationError({ permission: "granted", servicesEnabled: null }), null);
  assert.equal(goOnlineLocationError({ permission: "granted", servicesEnabled: false }), GO_ONLINE_LOCATION_ERROR);
  assert.equal(goOnlineLocationError({ permission: "denied", servicesEnabled: true }), GO_ONLINE_LOCATION_ERROR);
});

test("deferredBannerGate: location off is the banner shown during active work", () => {
  assert.equal(deferredBannerGate({ gate: null, deferred: false, locationOff: false }), null);
  assert.equal(deferredBannerGate({ gate: "location", deferred: false, locationOff: true }), null);
  assert.equal(deferredBannerGate({ gate: "location", deferred: true, locationOff: true }), "location");
  assert.equal(deferredBannerGate({ gate: "reconsent", deferred: true, locationOff: true }), "location");
  assert.equal(deferredBannerGate({ gate: "reconsent", deferred: true, locationOff: false }), "reconsent");
  assert.equal(deferredBannerGate({ gate: "municipality", deferred: true, locationOff: false }), "municipality");
});

test("shouldRestoreShift: waits for location instead of dropping the saved shift (B2)", () => {
  assert.equal(shouldRestoreShift({ locationOff: false }), true);
  assert.equal(shouldRestoreShift({ locationOff: true }), false);
});

const base: DriverGateState = { wrongApp: false, needsReconsent: false, activeWork: NO_ACTIVE_WORK };
const off = { permission: "granted", servicesEnabled: false } as const;

test("location lost mid-shift: idle -> full screen and offline; active work -> banner, keep broadcasting", () => {
  const idle = resolveDriverGate({ ...base, locationOff: locationOffFrom(off) });
  assert.deepEqual(idle, { gate: "location", deferred: false, blocksNewWork: true, stopsBroadcasting: true });
  for (const work of ["trip", "run", "walkUp", "sos"] as const) {
    const busy = resolveDriverGate({
      ...base,
      locationOff: locationOffFrom(off),
      activeWork: { ...NO_ACTIVE_WORK, [work]: true },
    });
    assert.deepEqual(busy, { gate: "location", deferred: true, blocksNewWork: true, stopsBroadcasting: false }, work);
  }
  const unknown = resolveDriverGate({ ...base, locationOff: true, activeWork: "unknown" });
  assert.equal(unknown.deferred, true);
  assert.equal(unknown.stopsBroadcasting, false);
});

test("location is the last gate: earlier gates win, and it clears when location returns", () => {
  assert.equal(resolveDriverGate({ ...base, wrongApp: true, locationOff: true }).gate, "wrong_app");
  assert.equal(resolveDriverGate({ ...base, needsReconsent: true, locationOff: true }).gate, "reconsent");
  assert.equal(resolveDriverGate({ ...base, needsMunicipality: true, locationOff: true }).gate, "municipality");
  const back = resolveDriverGate({
    ...base,
    locationOff: locationOffFrom({ permission: "granted", servicesEnabled: true }),
  });
  assert.equal(back.gate, null);
  assert.equal(back.stopsBroadcasting, false);
});

test("e-trike location copy says route, never trip or ride", () => {
  assert.equal(locationDeferredWorkCopy("etrike"), LOCATION_DEFERRED_UNKNOWN);
  assert.equal(locationGateBody("etrike"), "MOVE needs your location to show your e-trike to passengers on your route and keep you safe. Turn on location to continue.");
  assert.equal(locationGateBody("trike"), LOCATION_GATE_BODY);
  assert.equal(locationGateBody("ejeep"), LOCATION_GATE_BODY);
  assert.equal(backgroundLocationTip("etrike"), 'Tip: allow location "Always" so passengers keep seeing you on your route when the app is in the background.');
  const old = 'Tip: allow location "Always" so you keep receiving rides when the app is in the background.';
  assert.equal(backgroundLocationTip("trike"), old);
  assert.equal(backgroundLocationTip("ejeep"), old); // e-jeep copy unchanged (spec §5.4)
});

test("wiring: screens pass the mode's work variant", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../contexts/DriverStatusContext.tsx"), /setError\(backgroundLocationTip\(workVariantRef\.current\)\)/);
  assert.match(read("../components/LocationGate.tsx"), /locationGateBody\(workVariantFor\(/);
  assert.match(read("../components/DeferredGateBanner.tsx"), /locationDeferredWorkCopy\(workVariantFor\(/);
  const sc = read("../app/shift-check.tsx");
  assert.match(sc, /const variant = workVariantFor\(gate\.mode, APP_VARIANT\);/);
  assert.match(sc, /failOutcomeLine\(failOutcome\(\{[^}]*\}\), variant\)/);
  assert.equal(sc.match(/afterPassAction\(\{[^}]*\bvariant,/g)?.length, 2);
  assert.doesNotMatch(sc, /variant: APP_VARIANT/);
});

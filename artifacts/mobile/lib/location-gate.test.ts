import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRIKE_LOCATION_GATE_BODY,
  TRIKE_LOCATION_GATE_TITLE,
  locationGateState,
  locationSettingsTarget,
  shouldRefixAfterRecheck,
  trikeLocationView,
} from "./location-gate";

test("gate copy is the c-trike passenger copy, verbatim", () => {
  assert.equal(TRIKE_LOCATION_GATE_TITLE, "Turn on location");
  assert.equal(
    TRIKE_LOCATION_GATE_BODY,
    "Turn on location to book a c-trike. MOVE uses it to set your pickup and show your c-trike arriving.",
  );
});

test("locationGateState table", () => {
  const cases = [
    { permission: "granted", servicesEnabled: true, want: "ok" },
    // An unknown services state (check failed, e.g. web) does not block.
    { permission: "granted", servicesEnabled: null, want: "ok" },
    { permission: "granted", servicesEnabled: false, want: "services_off" },
    { permission: "denied", servicesEnabled: true, want: "no_permission" },
    // Permission is the first thing to fix: settings for the app.
    { permission: "denied", servicesEnabled: false, want: "no_permission" },
    { permission: "undetermined", servicesEnabled: true, want: "no_permission" },
    { permission: "undetermined", servicesEnabled: null, want: "no_permission" },
  ] as const;
  for (const c of cases) {
    assert.equal(locationGateState(c), c.want, JSON.stringify(c));
  }
});

const base = {
  permission: "granted",
  servicesEnabled: true,
  loading: false,
  isFallback: false,
  error: null,
} as const;

test("trikeLocationView: no gate before the first permission answer", () => {
  // useLocation starts at "undetermined" while the request is in flight; the
  // gate must not flash before the passenger has answered.
  assert.equal(
    trikeLocationView({ ...base, permission: "undetermined", loading: true, isFallback: true }),
    "checking",
  );
  // Once the request has finished without a grant (it failed, or the OS
  // reported "undetermined"), the passenger needs the gate's Try again.
  assert.equal(
    trikeLocationView({ ...base, permission: "undetermined", loading: false, isFallback: true }),
    "no_permission",
  );
});

test("trikeLocationView: permission denied and services off are the gate", () => {
  assert.equal(
    trikeLocationView({ ...base, permission: "denied", isFallback: true, error: "denied" }),
    "no_permission",
  );
  assert.equal(
    trikeLocationView({ ...base, servicesEnabled: false, isFallback: true, error: "off" }),
    "services_off",
  );
  // The gate wins over a fix still on screen from before location was lost.
  assert.equal(trikeLocationView({ ...base, servicesEnabled: false }), "services_off");
  assert.equal(trikeLocationView({ ...base, permission: "denied" }), "no_permission");
});

test("trikeLocationView: no fix is Task 62's Retry banner, not the gate", () => {
  assert.equal(trikeLocationView({ ...base, loading: true, isFallback: true }), "locating");
  assert.equal(
    trikeLocationView({ ...base, isFallback: true, error: "timeout" }),
    "no_fix",
  );
  assert.equal(
    trikeLocationView({ ...base, servicesEnabled: null, isFallback: true, error: "x" }),
    "no_fix",
  );
  assert.equal(trikeLocationView(base), "ok");
  // A later refresh while a fix is shown is still "ok" (the pin stays).
  assert.equal(trikeLocationView({ ...base, loading: true }), "ok");
});

test("locationSettingsTarget", () => {
  assert.equal(locationSettingsTarget("no_permission", "android"), "app_settings");
  assert.equal(locationSettingsTarget("no_permission", "ios"), "app_settings");
  assert.equal(locationSettingsTarget("services_off", "android"), "location_source_settings");
  // iOS cannot deep-link to the system location switch.
  assert.equal(locationSettingsTarget("services_off", "ios"), "app_settings");
  assert.equal(locationSettingsTarget("services_off", "web"), "app_settings");
});

test("shouldRefixAfterRecheck", () => {
  const ok = { permission: "granted", servicesEnabled: true } as const;
  // Location came back: get a fix so the gate clears without a restart.
  assert.equal(
    shouldRefixAfterRecheck({ before: { permission: "denied", servicesEnabled: true }, after: ok }),
    true,
  );
  assert.equal(
    shouldRefixAfterRecheck({ before: { permission: "granted", servicesEnabled: false }, after: ok }),
    true,
  );
  // Still fine: leave the watch and the pin alone (with no fix, Task 62's
  // Retry banner owns that; no automatic retry).
  assert.equal(shouldRefixAfterRecheck({ before: ok, after: ok }), false);
  // Still blocked, or newly blocked: nothing to fix.
  assert.equal(
    shouldRefixAfterRecheck({
      before: { permission: "denied", servicesEnabled: true },
      after: { permission: "denied", servicesEnabled: true },
    }),
    false,
  );
  assert.equal(
    shouldRefixAfterRecheck({ before: ok, after: { permission: "granted", servicesEnabled: false } }),
    false,
  );
});

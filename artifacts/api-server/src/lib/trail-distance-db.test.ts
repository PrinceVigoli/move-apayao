import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fallbackSource, runDriverForStart } from "./trail-distance-db";

test("a driver who presses Start is the run's driver", () => {
  assert.equal(runDriverForStart({ id: "d1", role: "driver" }, "d2"), "d1");
});

test("an admin starting the run falls back to the vehicle's current driver", () => {
  assert.equal(runDriverForStart({ id: "a1", role: "admin" }, "d2"), "d2");
});

test("an admin starting a run on a vehicle with no driver gives no driver", () => {
  assert.equal(runDriverForStart({ id: "a1", role: "admin" }, null), null);
});

test("a guessed-driver trail is never reported as full gps", () => {
  assert.equal(fallbackSource("gps"), "gps_partial");
  assert.equal(fallbackSource("gps_partial"), "gps_partial");
  assert.equal(fallbackSource("no_gps"), "no_gps");
});

test("a guessed-driver trail is never reported as a full road match", () => {
  assert.equal(fallbackSource("osrm_match"), "osrm_partial");
  assert.equal(fallbackSource("osrm_partial"), "osrm_partial");
});

// Rule 23: the matched route is personal location data.
test("account deletion clears the travelled polyline and fences in-flight measurements", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  assert.match(src, /update trips set travelled_polyline=null,travelled_km_computed_at=clock_timestamp\(\) where \(passenger_id=\$\{uid\} or driver_id=\$\{uid\}\)/);
});

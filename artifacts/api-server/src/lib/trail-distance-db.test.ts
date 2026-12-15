import assert from "node:assert/strict";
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

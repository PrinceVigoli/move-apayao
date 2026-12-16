import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISPATCH_LOCATION_FRESH_MS,
  LIVE_POSITION_MAX_AGE_MS,
  QUEUE_JOIN_LOCATION_FRESH_MS,
  QUEUE_STALE_DROP_MS,
} from "./freshness";
import { DRIVER_LOCATION_FRESHNESS_MS } from "./driver-eligibility";

test("C4: queue thresholds are ordered join <= dispatch == queue drop", () => {
  assert.ok(QUEUE_JOIN_LOCATION_FRESH_MS <= DISPATCH_LOCATION_FRESH_MS);
  assert.equal(QUEUE_STALE_DROP_MS, DISPATCH_LOCATION_FRESH_MS);
});

test("C4: the values are 2 min to join, 3 min for dispatch and the queue drop", () => {
  assert.equal(QUEUE_JOIN_LOCATION_FRESH_MS, 2 * 60_000);
  assert.equal(DISPATCH_LOCATION_FRESH_MS, 3 * 60_000);
  assert.equal(LIVE_POSITION_MAX_AGE_MS, 2 * 60_000);
});

test("dispatch eligibility reads the shared constant", () => {
  assert.equal(DRIVER_LOCATION_FRESHNESS_MS, DISPATCH_LOCATION_FRESH_MS);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { mapTap } from "./booking-panel";

const tap = (over: Partial<Parameters<typeof mapTap>[0]>) =>
  mapTap({ chosen: "dropoff", typed: null, pickup: true, dropoff: true, ...over });

test("the green bar is there for a missing place, and for the one that is being changed", () => {
  assert.deepEqual(tap({ dropoff: false }), { sets: "dropoff", hint: true });
  assert.deepEqual(tap({ dropoff: false, pickup: false }), { sets: "dropoff", hint: true });
  // Its field was tapped: until the place is set again.
  assert.deepEqual(tap({ typed: "dropoff" }), { sets: "dropoff", hint: true });
  // Its field, its cross or "Adjust pin".
  assert.deepEqual(tap({ chosen: "pickup", typed: "pickup" }), { sets: "pickup", hint: true });
  assert.deepEqual(tap({ chosen: "pickup", pickup: false }), { sets: "pickup", hint: true });
  assert.deepEqual(tap({ chosen: "pickup" }), { sets: "pickup", hint: true });
});

test("both places set and nothing being changed: no bar, and a tap still moves the destination", () => {
  assert.deepEqual(tap({}), { sets: "dropoff", hint: false });
  // The pickup field was only looked at.
  assert.deepEqual(tap({ typed: "pickup" }), { sets: "dropoff", hint: false });
});

test("only the pickup is missing: a tap sets that one, as the texts on the page say", () => {
  assert.deepEqual(tap({ pickup: false }), { sets: "pickup", hint: true });
  // The destination is being changed: that first.
  assert.deepEqual(tap({ pickup: false, typed: "dropoff" }), { sets: "dropoff", hint: true });
});

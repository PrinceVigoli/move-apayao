import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFramePoints, tripLine } from "./map-trip";

const A = { latitude: 18.3, longitude: 121.3 };
const B = { latitude: 18.4, longitude: 121.5 };
const C = { latitude: 18.1, longitude: 121.1 };

test("tripLine: a road only when the server sent one; otherwise a straight, dotted direction", () => {
  assert.deepEqual(tripLine(A, B, [A, C, B]), { road: [A, C, B], straight: null });
  // No route yet, or one that decodes to nothing: never drawn as a road.
  for (const none of [null, [], [A]]) assert.deepEqual(tripLine(A, B, none), { road: [], straight: [A, B] });
  assert.deepEqual(tripLine(A, undefined, null), { road: [], straight: null });
  assert.deepEqual(tripLine(undefined, undefined, [A, B]), { road: [], straight: null });
});

test("mapFramePoints: the trip frames alone, but a dotted line's ends always join", () => {
  assert.deepEqual(mapFramePoints({ pickup: A, dropoff: B, others: [C] }), [A, B]);
  assert.deepEqual(mapFramePoints({ pickup: A, dropoff: B, straightLine: [C, A], others: [] }), [A, B, C, A]);
  assert.deepEqual(mapFramePoints({ pickup: A, others: [C] }), [A, C]);
  assert.deepEqual(mapFramePoints({ others: [C], straightLine: [A, B] }), [C, A, B]);
});

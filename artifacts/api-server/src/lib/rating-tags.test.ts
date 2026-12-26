import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPLAINT_TAGS, DRIVER_FEEDBACK_TAGS, PASSENGER_FEEDBACK_TAGS } from "./rating-tags";

test("a passenger's words about a driver: the six of older apps stay, three complaints are new", () => {
  assert.deepEqual(
    [...DRIVER_FEEDBACK_TAGS],
    [
      "Safe driving",
      "Polite",
      "Clean vehicle",
      "Easy pickup",
      "Good route",
      "Unsafe driving",
      "Asked for more than the fare",
      "Not polite",
      "Left me at the wrong place",
    ],
  );
});

test("every complaint word can be given, by a passenger or by a driver", () => {
  assert.deepEqual(COMPLAINT_TAGS, [
    "Unsafe driving",
    "Asked for more than the fare",
    "Not polite",
    "Left me at the wrong place",
    "Unsafe behavior",
  ]);
  for (const tag of COMPLAINT_TAGS) assert.ok(DRIVER_FEEDBACK_TAGS.has(tag) || PASSENGER_FEEDBACK_TAGS.has(tag), tag);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { PASSENGER_GATE_ORDER, resolvePassengerGate } from "./passenger-gates";

test("gate order is fixed: reconsent, then rating", () => {
  assert.deepEqual(PASSENGER_GATE_ORDER, ["reconsent", "rating"]);
});

test("resolvePassengerGate table", () => {
  const cases = [
    { needsReconsent: false, hasPendingRating: false, want: null },
    { needsReconsent: true, hasPendingRating: false, want: "reconsent" },
    { needsReconsent: false, hasPendingRating: true, want: "rating" },
    // Both full screen: consent always comes first, the rating waits.
    { needsReconsent: true, hasPendingRating: true, want: "reconsent" },
  ] as const;
  for (const c of cases) {
    assert.equal(resolvePassengerGate(c), c.want, JSON.stringify(c));
  }
});

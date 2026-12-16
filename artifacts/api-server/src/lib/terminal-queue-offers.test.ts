import assert from "node:assert/strict";
import { test } from "node:test";
import { QUEUE_RULES, queueAfterOfferOutcome, type QueueRules } from "./terminal-queue";

const DEFAULT = QUEUE_RULES.ctrike;

test("an expired offer keeps the place and counts toward the limit (C11)", () => {
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 0 }, "expired", DEFAULT), {
    action: "keep",
    consecutiveExpired: 1,
  });
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 1 }, "expired", DEFAULT), {
    action: "keep",
    consecutiveExpired: 2,
  });
});

test("the third consecutive expired offer removes the driver with offer_timeout", () => {
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 2 }, "expired", DEFAULT), {
    action: "leave",
    reason: "offer_timeout",
    consecutiveExpired: 3,
  });
});

test("a decline keeps the place, does not count, and ends the run of expiries", () => {
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 2 }, "declined", DEFAULT), {
    action: "keep",
    consecutiveExpired: 0,
  });
  // expired, expired, declined, expired, expired: still queued.
  let state = { consecutiveExpired: 0 };
  for (const outcome of ["expired", "expired", "declined", "expired", "expired"] as const) {
    const next = queueAfterOfferOutcome(state, outcome, DEFAULT);
    assert.equal(next.action, "keep");
    state = { consecutiveExpired: next.consecutiveExpired };
  }
  assert.equal(state.consecutiveExpired, 2);
});

test("both lines use the defaults until the LGU decides", () => {
  assert.deepEqual(QUEUE_RULES.etrike, { keepPlaceOnMissedOffer: true, maxConsecutiveExpiredOffers: 3 });
  assert.deepEqual(QUEUE_RULES.ctrike, { keepPlaceOnMissedOffer: true, maxConsecutiveExpiredOffers: 3 });
});

test("a line that does not keep places drops the driver on any missed or declined offer", () => {
  const strict: QueueRules = { keepPlaceOnMissedOffer: false, maxConsecutiveExpiredOffers: 3 };
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 0 }, "expired", strict), {
    action: "leave",
    reason: "offer_timeout",
    consecutiveExpired: 1,
  });
  assert.deepEqual(queueAfterOfferOutcome({ consecutiveExpired: 0 }, "declined", strict), {
    action: "leave",
    reason: "left",
    consecutiveExpired: 0,
  });
});

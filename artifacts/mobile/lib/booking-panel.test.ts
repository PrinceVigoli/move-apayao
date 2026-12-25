import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mapTap, showPriceEnd } from "./booking-panel";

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

/** The list of a small phone: how often it was brought to its end since the last look. */
const list = (run: (at: { end: ReturnType<typeof showPriceEnd>; went: () => number; wait: (ms: number) => void }) => void) => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    let times = 0;
    const end = showPriceEnd(() => void times++);
    run({ end, went: () => [times, (times = 0)][0]!, wait: (ms) => mock.timers.tick(ms) });
  } finally {
    mock.timers.reset();
  }
};

test("the end of the price card comes into view when the price for two places is there", () => {
  list(({ end, went }) => {
    end.price(null);
    end.resized();
    assert.equal(went(), 0, "no price yet");
    end.price("A|B");
    assert.equal(went(), 1);
    // It got its height later, or a notice came above it: still the end.
    end.resized();
    assert.equal(went(), 1);
    // A new price after a change of passengers: the same two places.
    end.price("A|B");
    assert.equal(went(), 0);
    // Another destination: no price, then its price.
    end.price(null);
    assert.equal(went(), 0);
    end.price("A|C");
    assert.equal(went(), 1);
  });
});

test("who moves the list keeps it", () => {
  list(({ end, went, wait }) => {
    end.price("A|B");
    went();
    end.moved();
    end.resized();
    end.price("A|B");
    assert.equal(went(), 0, "it stays where they put it");
    // The price comes right after they moved it.
    end.price(null);
    end.moved();
    wait(1_000);
    end.price("A|C");
    end.resized();
    assert.equal(went(), 0, "they have just moved it");
    // That was a while ago.
    end.price(null);
    wait(10_000);
    end.price("A|D");
    assert.equal(went(), 1);
  });
});

test("only the pickup is missing: a tap sets that one, as the texts on the page say", () => {
  assert.deepEqual(tap({ pickup: false }), { sets: "pickup", hint: true });
  // The destination is being changed: that first.
  assert.deepEqual(tap({ pickup: false, typed: "dropoff" }), { sets: "dropoff", hint: true });
});

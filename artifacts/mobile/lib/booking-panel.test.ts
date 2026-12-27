import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { mapTap, showPriceEnd, typedIn } from "./booking-panel";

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

test("while the keyboard is open the panel shows only what is typed in", () => {
  const at = (over: Partial<Parameters<typeof typedIn>[0]>) => typedIn({ keyboard: true, searched: null, note: false, ...over });
  assert.equal(at({ searched: "pickup" }), "pickup");
  assert.equal(at({ searched: "dropoff" }), "dropoff");
  assert.equal(at({ note: true }), "note");
  // A place field that was tapped before stays the searched one, but the cursor is in the note.
  assert.equal(at({ note: true, searched: "dropoff" }), "note");
  assert.equal(at({}), null, "the keyboard of another page");
  assert.equal(at({ keyboard: false, note: true, searched: "pickup" }), null);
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
  list(({ end, went, wait }) => {
    end.price(null, false);
    end.resized();
    assert.equal(went(), 0, "no price yet");
    end.price("A|B", true);
    assert.equal(went(), 1);
    // The card gets its height a moment later: still the end.
    wait(200);
    end.resized();
    assert.equal(went(), 1);
    // A change of passengers: the card loads, then a new price for the same two places.
    end.price("A|B", false);
    end.price("A|B", true);
    assert.equal(went(), 0);
    // Another destination: no price, then its price.
    end.price(null, false);
    assert.equal(went(), 0);
    end.price("A|C", true);
    assert.equal(went(), 1);
  });
});

test("it comes once: a notice that comes or goes later does not move the list", () => {
  list(({ end, went, wait }) => {
    end.price("A|B", true);
    went();
    wait(2_000);
    end.resized();
    assert.equal(went(), 0);
  });
});

test("the first price after an answer without one comes into view too", () => {
  list(({ end, went, wait }) => {
    end.price("A|B", false);
    assert.equal(went(), 1, "why there is no price");
    wait(10_000);
    end.price("A|B", true);
    assert.equal(went(), 1);
    // Only the first.
    end.price("A|B", false);
    end.price("A|B", true);
    assert.equal(went(), 0);
  });
});

test("who moves the list keeps it: with the finger on it, while it glides, and 3 s after", () => {
  list(({ end, went, wait }) => {
    end.price("A|B", true);
    went();
    end.moved();
    end.resized();
    assert.equal(went(), 0, "it stays where they put it");
    end.price(null, false);
    wait(10_000);
    end.price("A|C", true);
    end.resized();
    assert.equal(went(), 0, "the finger is still on it");
    end.price(null, false);
    end.letGo();
    wait(1_500);
    end.price("A|D", true);
    end.resized();
    assert.equal(went(), 0, "it still glides");
    end.price(null, false);
    end.still();
    wait(2_900);
    end.price("A|E", true);
    end.resized();
    assert.equal(went(), 0, "it has just come to rest");
    // That was a while ago.
    end.price(null, false);
    wait(200);
    end.price("A|F", true);
    assert.equal(went(), 1);
  });
});

test("the list's own run to its end is not a move of the person", () => {
  list(({ end, went, wait }) => {
    end.price("A|B", true);
    went();
    // Android reports its end like the end of a glide.
    wait(250);
    end.still();
    end.price(null, false);
    wait(1_000);
    end.price("A|C", true);
    assert.equal(went(), 1);
    // A finger stops that run: its end is reported too, but the finger is still there.
    end.moved();
    end.still();
    end.price(null, false);
    wait(5_000);
    end.price("A|D", true);
    assert.equal(went(), 0);
    // A tap right after a drag: Android does not say that the list came to rest.
    end.letGo();
    end.price(null, false);
    wait(5_000);
    end.price("A|E", true);
    wait(250);
    end.still();
    end.price(null, false);
    wait(1_000);
    end.price("A|F", true);
    assert.equal(went(), 2);
  });
});

test("a drag of the search results, which are in the same list, does not keep the price away", () => {
  list(({ end, went, wait }) => {
    // The page does not say that they were moved, only what comes after it.
    end.letGo();
    wait(400);
    end.still();
    wait(400);
    end.price("A|B", true);
    assert.equal(went(), 1);
  });
});

test("a finger that the phone lost does not keep the list for good", () => {
  list(({ end, went, wait }) => {
    // A call came: Android never says that the finger let go.
    end.moved();
    wait(120_000);
    end.price("A|B", true);
    assert.equal(went(), 1);
  });
});

test("only the pickup is missing: a tap sets that one, as the texts on the page say", () => {
  assert.deepEqual(tap({ pickup: false }), { sets: "pickup", hint: true });
  // The destination is being changed: that first.
  assert.deepEqual(tap({ pickup: false, typed: "dropoff" }), { sets: "dropoff", hint: true });
});

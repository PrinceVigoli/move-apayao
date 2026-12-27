/** What the map of "Where will you get on?" shows, step by step, with the camera rules of lib/map-focus.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type LatLng, type MapFocus, NO_FOCUS, planFocus } from "./map-focus";
import { pickerFocus, type PickerFocusInput } from "./picker-focus";

/** About 100 m for each step. */
const at = (east: number, north: number): LatLng => ({ latitude: 18.2 + north / 1000, longitude: 121.3 + east / 1000 });
const ROUTE = [at(0, 0), at(0, 50)];
const NOTHING: PickerFocusInput = {
  askedForMe: null, user: null, route: ROUTE, place: null, dot: null, tap: null, walk: false, question: false, way: null,
};
/** Their own place, with its dot on the route. */
const here = (north: number, more: Partial<PickerFocusInput> = {}): PickerFocusInput => ({
  ...NOTHING, user: at(1, north), place: at(1, north), dot: at(0, north), ...more,
});
/** A place they tapped. */
const tapped = (north: number, more: Partial<PickerFocusInput> = {}): PickerFocusInput => ({
  ...NOTHING, user: at(1, 5), place: at(1, north), dot: at(0, north), tap: 1, ...more,
});

/** The page and its map. "stays", "moves" to the focus, or the place that is brought into view at the same zoom. */
function screen() {
  let memory = NO_FOCUS;
  const page = {
    shows(input: PickerFocusInput) {
      const focus = pickerFocus(input);
      const plan = planFocus(memory, focus, { top: 0, right: 0, bottom: 0, left: 0 });
      memory = plan.memory;
      if (plan.look) return plan.look;
      if (!plan.run) return "stays";
      return focus!.type === "fit" ? focus!.points : focus!.type === "center" && { close: focus!.point };
    },
    /** They moved the map, or tapped a place on it. */
    touched() {
      memory = { ...memory, touched: true };
      return page;
    },
  };
  return page;
}

test("the whole route first, then where they are together with the first dot", () => {
  const page = screen();
  assert.deepEqual(page.shows(NOTHING), ROUTE);
  assert.deepEqual(page.shows(here(20)), [at(1, 20), at(0, 20)]);
  assert.equal(page.shows(here(20)), "stays");
  const { type, maxZoom } = pickerFocus(here(20)) as Extract<MapFocus, { type: "fit" }>;
  assert.deepEqual({ type, maxZoom }, { type: "fit", maxZoom: 15 }, "not so close that no stop is in view");
});

test("their own place gets more exact: the map goes along until they move it", () => {
  const page = screen();
  page.shows(here(20));
  assert.deepEqual(page.shows(here(46)), [at(1, 46), at(0, 46)], "the first position was 2.6 km off");
  assert.equal(page.touched().shows(here(47)), "stays");
});

test("after the round button the map stays close to them, also when the position gets more exact", () => {
  const askedForMe = { at: 1, known: true };
  const page = screen();
  page.shows(here(20));
  // AppMap itself goes to them too; the button counts as a touch there.
  assert.deepEqual(page.touched().shows(here(20, { askedForMe })), { close: at(1, 20) });
  assert.deepEqual(page.shows(here(26, { askedForMe })), { close: at(1, 26) });
  // At the last stop, or between two roads: no dot.
  assert.deepEqual(page.shows(here(27, { askedForMe, dot: null })), { close: at(1, 27) });
  assert.deepEqual(page.shows(here(28, { askedForMe, dot: null, question: true })), { close: at(1, 28) });
  assert.equal(page.touched().shows(here(29, { askedForMe })), "stays");
  assert.deepEqual(page.shows(here(29, { askedForMe: { at: 2, known: true } })), { close: at(1, 29) }, "pressed again");
});

test("the round button after a tapped place", () => {
  const page = screen();
  page.touched().shows(tapped(40));
  const askedForMe = { at: 1, known: true };
  assert.deepEqual(page.touched().shows(tapped(40, { askedForMe })), { close: at(1, 5) });
  assert.deepEqual(page.shows(tapped(40, { askedForMe, user: at(1, 8) })), { close: at(1, 8) });
});

test("the round button before there is a position: shown when it comes, unless they moved the map by then", () => {
  const askedForMe = { at: 1, known: false };
  const first = screen();
  first.shows({ ...NOTHING, askedForMe });
  assert.deepEqual(first.shows(here(20, { askedForMe })), [at(1, 20), at(0, 20)], "with the dot, as without the button");
  assert.deepEqual(first.shows(here(26, { askedForMe, dot: null })), { close: at(1, 26) });
  assert.deepEqual(first.shows(here(27, { askedForMe })), [at(1, 27), at(0, 27)]);
  assert.deepEqual(first.shows(here(28, { askedForMe, dot: null })), { close: at(1, 28) }, "still goes along");
  const moved = screen();
  moved.shows(here(20, { askedForMe }));
  assert.equal(moved.touched().shows(here(26, { askedForMe, dot: null })), "stays");
  // After a tapped place: that dot is not theirs.
  const elsewhere = screen();
  elsewhere.shows(tapped(40, { askedForMe, user: null }));
  assert.deepEqual(elsewhere.shows(tapped(40, { askedForMe })), { close: at(1, 5) });
});

test("who says which way they are going sees the spot they get, also after they moved the map", () => {
  const page = screen();
  page.shows(here(20));
  const asks = { dot: null, question: true };
  assert.equal(page.touched().shows(here(15, asks)), "stays");
  assert.deepEqual(page.shows(here(15, { question: true, way: 1 })), [at(1, 15), at(0, 15)]);
  assert.deepEqual(page.touched().shows(here(15, { question: true, way: 3, dot: at(2, 15) })), [at(1, 15), at(2, 15)]);
  // At a stop a better position may ask again and then know the answer after all: they did nothing, so nothing moves.
  page.touched();
  assert.equal(page.shows(here(16, { ...asks, way: 3 })), "stays");
  assert.equal(page.shows(here(15, { question: true, way: 3, dot: at(2, 15) })), "stays");
});

test("the same at a place they tapped: nothing moves by itself, but the spot must be in view", () => {
  const page = screen();
  page.shows(here(20));
  const asks = { dot: null, question: true };
  assert.equal(page.touched().shows(tapped(15, asks)), "stays");
  // AppMap moves the map for this only when the place is not in view, and keeps the zoom.
  assert.deepEqual(page.touched().shows(tapped(15, { question: true, way: 0 })), at(0, 15));
  assert.equal(page.shows(tapped(15, { question: true, way: 0 })), "stays");
  assert.deepEqual(page.touched().shows(tapped(15, { question: true, way: 2, dot: at(2, 15) })), at(2, 15));
  assert.equal(page.touched().shows(tapped(15, { question: true, way: 2, dot: at(2, 15) })), "stays");
  // The next tap asks again: nothing to show yet.
  assert.equal(page.touched().shows(tapped(25, { ...asks, tap: 2 })), "stays");
  // After the round button took the map to where they are.
  page.shows(tapped(15, { question: true, way: 2, dot: at(2, 15), askedForMe: { at: 1, known: true } }));
  assert.deepEqual(page.touched().shows(tapped(15, { question: true, way: 0 })), [at(1, 15), at(0, 15)]);
});

test("a tap near the road moves nothing; one far from it shows the way to the dot", () => {
  const page = screen();
  page.shows(here(20));
  assert.equal(pickerFocus(tapped(30)), null);
  assert.equal(page.touched().shows(tapped(30)), "stays");
  assert.deepEqual(page.touched().shows(tapped(40, { tap: 2, walk: true })), [at(1, 40), at(0, 40)]);
  assert.equal(page.touched().shows(tapped(40, { tap: 2, walk: true })), "stays");
  assert.deepEqual(page.touched().shows(tapped(42, { tap: 3, walk: true })), [at(1, 42), at(0, 42)], "the next tap");
  // Far from both roads: each answer is another walk.
  const walks = { tap: 4, walk: true, question: true };
  page.touched().shows(tapped(45, { tap: 4, dot: null, question: true }));
  assert.deepEqual(page.touched().shows(tapped(45, { ...walks, way: 1 })), [at(1, 45), at(0, 45)]);
  assert.deepEqual(page.touched().shows(tapped(45, { ...walks, way: 3, dot: at(2, 45) })), [at(1, 45), at(2, 45)]);
});

test("the place it opened with again is shown like their own", () => {
  assert.deepEqual(screen().shows(tapped(30, { tap: 0 })), [at(1, 30), at(0, 30)]);
});

/** "Please tick every box": which box comes into view, and where the page has to go for it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstOpenBox, offsetToBox } from "./open-box";

test("the first box that is shown and not ticked", () => {
  const all = { terms: true, privacy: true, age: true };
  assert.equal(firstOpenBox({ terms: false, privacy: false, age: false }, true), "terms");
  assert.equal(firstOpenBox({ ...all, terms: false }, true), "terms");
  assert.equal(firstOpenBox({ ...all, privacy: false, age: false }, true), "privacy");
  assert.equal(firstOpenBox({ ...all, age: false }, true), "age");
  assert.equal(firstOpenBox({ ...all, age: false }, false), null, "the question about the age is not on the page");
  assert.equal(firstOpenBox(all, true), null);
});

test("the page moves only when a part of the box or its text is out of view", () => {
  // 632 dp of the page are on the screen, the box and its text stand from 738 to 762.
  const box = { visible: 632, covered: 0, top: 738, bottom: 762 };
  assert.equal(offsetToBox({ ...box, offset: 130 }), null, "in view, right at the lower edge");
  assert.equal(offsetToBox({ ...box, offset: 738 }), null, "and at the upper one");
  assert.equal(offsetToBox({ ...box, offset: 129 }), 722, "the last line is cut off");
  assert.equal(offsetToBox({ ...box, offset: 0 }), 722, "further down");
  assert.equal(offsetToBox({ ...box, offset: 800 }), 722, "scrolled past it");
  assert.equal(offsetToBox({ visible: 632, covered: 0, top: 10, bottom: 34, offset: 60 }), 0, "never above the top");
});

test("a text longer than the screen shows from its box on", () => {
  // 360 x 640 dp with text twice as large.
  const box = { visible: 260, covered: 0, top: 2444, bottom: 2928 };
  assert.equal(offsetToBox({ ...box, offset: 2692 }), 2428);
  assert.equal(offsetToBox({ ...box, offset: 0 }), 2428);
});

test("the offline bar lies over the top of the page: the box stands below it", () => {
  const box = { visible: 260, covered: 84, top: 2340, bottom: 2428 };
  assert.equal(offsetToBox({ ...box, offset: 0 }), 2240);
  assert.equal(offsetToBox({ ...box, offset: 2300 }), 2240, "it is behind the bar");
  assert.equal(offsetToBox({ ...box, offset: 2240 }), null, "it is under the bar, all of it in view");
});

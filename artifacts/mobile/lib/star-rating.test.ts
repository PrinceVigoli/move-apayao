import assert from "node:assert/strict";
import { test } from "node:test";
import { STAR_NEEDED, offsetToShow, starLine } from "./star-rating";

test("the line under the stars says what is chosen, and asks for a star when there is none", () => {
  assert.deepEqual(starLine(0, false), { text: "Tap a star to rate", tone: "muted" });
  assert.deepEqual(starLine(0, true), { text: "Please tap a star from 1 to 5.", tone: "destructive" });
  assert.equal(STAR_NEEDED, "Please tap a star from 1 to 5.");
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((star) => starLine(star, false).text),
    ["1 out of 5 · Poor", "2 out of 5 · Fair", "3 out of 5 · Good", "4 out of 5 · Very good", "5 out of 5 · Excellent"],
  );
  // A tapped star takes the red words away.
  assert.deepEqual(starLine(4, true), { text: "4 out of 5 · Very good", tone: "primary" });
});

test("the page scrolls to the stars only when a part of them is out of view", () => {
  // The rating page on a phone of 640 dp: 470 on the screen, the stars from 280 to 360.
  const stars = { top: 280, bottom: 360 };
  assert.equal(offsetToShow({ ...stars, offset: 0, visible: 470 }), null, "all of them are in view");
  assert.equal(offsetToShow({ ...stars, offset: 280, visible: 470 }), null, "right at the edge");
  assert.equal(offsetToShow({ ...stars, offset: 300, visible: 470 }), 264, "scrolled down to the comment");
  assert.equal(offsetToShow({ ...stars, offset: 400, visible: 200 }), 264, "with the keyboard open");
  assert.equal(offsetToShow({ ...stars, offset: 0, visible: 340 }), 264, "large text: the words under them are cut off");
  assert.equal(offsetToShow({ ...stars, offset: 0, visible: 200 }), 264, "still below");
  // The stars of the ride page stand near its top.
  assert.equal(offsetToShow({ top: 10, bottom: 90, offset: 60, visible: 300 }), 0, "never above the top");
});

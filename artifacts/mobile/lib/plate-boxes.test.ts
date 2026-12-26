/** Plate and colour of the c-trike that is here: the only check before getting in. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type } from "../constants/theme";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ride = read("app/trip/[id].tsx");
const map = read("app/trip/[id]/track.tsx");
const boxes = read("components/PlateBoxes.tsx");
/** One number of one style in a page's StyleSheet. */
const size = (source: string, style: string, name: string) => {
  const found = new RegExp(`\\n  ${style}: \\{[^}]*\\b${name}: (\\d+)`).exec(source)?.[1];
  assert.ok(found, `${style}.${name}`);
  return Number(found);
};

test("the ride page and the map page show the same two boxes, and no copy of them", () => {
  assert.match(ride, /\{view\.stage === "arrived" && <PlateBoxes driver=\{driver\} \/>\}/);
  assert.equal(map.match(/<PlateBoxes driver=\{driver\} compact \/>/g)?.length, 1);
  for (const page of [ride, map]) assert.doesNotMatch(page, /spokenPlate|plateBox|"Plate not set"/);
  // Read out letter by letter, and what is not known is said.
  assert.match(boxes, /accessibilityLabel=\{plate \? `Plate \$\{spokenPlate\(plate\)\}` : "Plate not set"\}/);
  assert.match(boxes, /accessibilityLabel=\{`Colour \$\{colour \?\? "not set"\}`\}/);
  assert.match(boxes, /<AppText variant="subtitle">Not set<\/AppText>/);
  assert.match(boxes, /\{colour \?\? "Not set"\}/);
  // A long plate gets smaller, never cut off.
  assert.match(boxes, /numberOfLines=\{1\} adjustsFontSizeToFit>\s*\{plate\}/);
});

test("on the map page they take the place of the progress line, with what to do about them", () => {
  assert.match(
    map,
    /\{view\.stage === "arrived" \? \(\s*<View style=\{styles\.check\}>\s*<PlateBoxes driver=\{driver\} compact \/>\s*<AppText variant="label" center>\s*\{view\.lines\[0\]\}\s*<\/AppText>\s*<\/View>\s*\) : \(\s*<View style=\{styles\.progress\}>/,
  );
});

test("the map stays where it is when the c-trike arrives: the panel and the green bar keep their height", () => {
  const line = size(map, "progress", "marginTop") + size(map, "progress", "minHeight");
  assert.equal(size(map, "check", "marginTop") + size(map, "check", "minHeight"), line);
  assert.ok(line <= 96, "more would cover the map");
  // What the boxes and the words under them need with text of 1.1.
  const box =
    2 * (size(boxes, "plateBox", "borderWidth") + size(boxes, "compactBox", "paddingVertical")) +
    (type.overline.lineHeight + size(boxes, "compactPlate", "lineHeight")) * 1.1;
  const needs =
    size(map, "check", "marginTop") + box + size(map, "check", "gap") + type.label.lineHeight * 1.1 + size(map, "check", "paddingBottom");
  assert.ok(needs <= line, `${needs} of ${line}`);
  // That is with the two boxes side by side, and the colour's no higher than the plate's.
  assert.match(boxes, /<View style=\{compact \? styles\.row : styles\.column\}>/);
  assert.match(boxes, /\n  row: \{ flexDirection: "row"/);
  const colour = 2 * size(boxes, "compactBox", "paddingVertical") + (type.overline.lineHeight + type.headline.lineHeight) * 1.1;
  assert.ok(colour <= box, `${colour} of ${box}`);
  // The bar is as high with one line of words as with two.
  assert.match(map, /styles\.top,\s*(\/\/[^\n]*\s+)?\{ minHeight: Math\.max\(105, insets\.top \+ 76\), paddingTop: insets\.top \+ 8,/);
});

test("a longer colour gets smaller beside its swatch instead of making the panel higher", () => {
  assert.match(boxes, /<View style=\{\[styles\.colourRow, compact && styles\.compactColourRow\]\}>/);
  assert.match(boxes, /\n  compactColourRow: \{ flexWrap: "nowrap" \}/);
  // Without this the word would push the swatch out of the box.
  assert.match(boxes, /\n  compactColour: \{ flexShrink: 1 \}/);
  assert.match(
    boxes,
    /style=\{compact && styles\.compactColour\}\s+numberOfLines=\{compact \? colourLines : undefined\}\s+adjustsFontSizeToFit=\{compact\}\s*>\s*\{colour \?\? "Not set"\}/,
  );
  // "Blue and yellow with white roof" would be 7 dp high on one line.
  assert.match(boxes, /const colourLines = \(colour \?\? ""\)\.length > 20 \? 2 : 1;/);
  // The ride page has room for all of it.
  assert.match(boxes, /\n  colourRow: \{[^}]*flexWrap: "wrap" \}/);
});

test("during the ride the title says where to, and under it how far that still is, when it is known", () => {
  assert.doesNotMatch(map, /In progress/);
  assert.match(
    map,
    /: view\.stage === "arrived"\s*\? "Meet at pickup"\s*: ride && ride\.left !== null\s*\? wayLeftText\(ride\.left\)\s*: null;/,
  );
  assert.match(map, /progressWords\(status\)\.map\(/);
});

/** A chosen star is filled: a coloured outline alone looked like nothing was chosen (F24). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (file: string) => readFileSync(join(import.meta.dirname, "..", file), "utf8").replace(/\r\n/g, "\n");

test("chosen stars are filled, the others are outlines", () => {
  const stars = read("components/ui/StarRating.tsx");
  // To choose, and to show what was chosen. Feather has only an outline.
  assert.match(stars, /name=\{on \? "star" : "star-outline"\}/);
  assert.match(stars, /name=\{star <= value \? "star" : "star-outline"\}/);
  assert.doesNotMatch(stars, /Feather/);
});

test("the c-trike and the e-jeep rating use these stars", () => {
  assert.match(read("app/trip/[id].tsx"), /<StarRating\n\s+value=\{rating\}/);
  assert.match(read("components/RequiredRatingPrompt.tsx"), /<StarRating\n\s+value=\{rating\}/);
});

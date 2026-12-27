/** A chosen star is filled: a coloured outline alone looked like nothing was chosen (F24). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("rating a passenger: chosen stars are filled, the others are outlines", () => {
  const trip = readFileSync(join(import.meta.dirname, "../app/trip/[id].tsx"), "utf8").replace(/\r\n/g, "\n");
  const row = trip.slice(trip.indexOf("style={styles.starsRow}"), trip.indexOf("style={styles.tagWrap}"));
  assert.match(row, /<MaterialCommunityIcons\n\s+name=\{star <= rating \? "star" : "star-outline"\}/);
  assert.doesNotMatch(row, /Feather/);
});

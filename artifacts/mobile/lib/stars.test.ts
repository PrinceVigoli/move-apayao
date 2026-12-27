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

test("without a star the reason stands under the stars, in the place of the line that is there", () => {
  const stars = read("components/ui/StarRating.tsx");
  assert.match(stars, /const line = starLine\(value, missing\);/);
  // The same text field with other words and another colour, so nothing moves.
  assert.match(stars, /<AppText\s+variant="label"\s+tone=\{line\.tone\}\s+center\s+(\/\/[^\n]*\s+)?accessibilityLiveRegion=\{missing \? "none" : "polite"\}\s*>\s*\{line\.text\}\s*<\/AppText>/);
  const hook = read("hooks/useStarNeeded.ts");
  const ask = hook.slice(hook.indexOf("ask: "), hook.indexOf("clear: "));
  assert.match(ask, /setMissing\(true\);[\s\S]*AccessibilityInfo\.announceForAccessibility\(STAR_NEEDED\);/);
  assert.match(ask, /const y = offsetToShow\(place\.current\);\s*if \(y !== null\) view\.current\?\.scrollTo\(\{ y, animated: true \}\);/);
  // A sheet that was scrolled down, closed and opened again starts at its top.
  assert.match(hook, /useCallback\(\(node: ScrollView \| null\) => \{\s*view\.current = node;\s*place\.current\.offset = 0;\s*\}, \[\]\)/);
  for (const file of ["app/trip/[id].tsx", "components/RequiredRatingPrompt.tsx"]) {
    const page = read(file);
    assert.match(page, /const starNeeded = useStarNeeded\(\);/, file);
    assert.match(page, /if \(rating < 1\) \{\s*starNeeded\.ask\(\);\s*return;\s*\}/, file);
    assert.match(page, /<ScrollView\s+\{\.\.\.starNeeded\.scroll\}(?:(?!<ScrollView)[\s\S])*<StarRating\s+value=\{rating\}\s+\{\.\.\.starNeeded\.stars\}/, file);
    // It goes with the first star, and does not wait for the next ride.
    assert.match(page.match(/<StarRating\s+value=\{rating\}[\s\S]*?\/>/)?.[0] ?? "", /setRating\(star\);[\s\S]*starNeeded\.clear\(\);/, file);
    assert.doesNotMatch(page, /Please tap a star|Select a rating/, file);
  }
  assert.match(read("components/RequiredRatingPrompt.tsx"), /useEffect\(\(\) => \{[^}]*starNeeded\.clear\(\);\s*\}, \[itemKey\]\);/);
  assert.match(read("app/trip/[id].tsx"), /title="Rate trip"[\s\S]*?onPress=\{\(\) => \{\s*starNeeded\.clear\(\);\s*setRateVisible\(true\);\s*\}\}/);
});

test("the c-trike and the e-jeep rating use these stars", () => {
  assert.match(read("app/trip/[id].tsx"), /<StarRating\n\s+value=\{rating\}/);
  assert.match(read("components/RequiredRatingPrompt.tsx"), /<StarRating\n\s+value=\{rating\}/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ratingWords, stillShown } from "./rating-words";

const WRONG = ["Asked for more than the fare", "Unsafe driving", "Not polite", "Left me at the wrong place"];
const GOOD = ["Safe driving", "Polite", "Clean vehicle", "Easy pickup", "Good route"];

describe("the words under the stars", () => {
  it("none before a star is chosen", () => {
    assert.equal(ratingWords(0), null);
    assert.equal(ratingWords(0, true), null);
  });

  it("1 to 3 stars ask what went wrong, 4 and 5 what was good", () => {
    for (const stars of [1, 2, 3]) assert.deepEqual(ratingWords(stars), { heading: "What went wrong?", words: WRONG }, String(stars));
    for (const stars of [4, 5]) assert.deepEqual(ratingWords(stars), { heading: "What was good?", words: GOOD }, String(stars));
  });

  it("an e-jeep ride is not asked about its fare: the app does not know it", () => {
    for (const stars of [1, 2, 3]) assert.deepEqual(ratingWords(stars, true), { heading: "What went wrong?", words: WRONG.slice(1) });
    assert.deepEqual(ratingWords(5, true), ratingWords(5));
  });

  it("other stars take away the chosen words that are no longer there", () => {
    assert.deepEqual(stillShown(["Not polite", "Unsafe driving"], 3), ["Not polite", "Unsafe driving"]);
    assert.deepEqual(stillShown(["Not polite", "Unsafe driving"], 4), []);
    assert.deepEqual(stillShown(["Polite"], 5), ["Polite"]);
    assert.deepEqual(stillShown(["Polite"], 1), []);
    assert.deepEqual(stillShown(["Asked for more than the fare", "Not polite"], 2, true), ["Not polite"]);
    assert.deepEqual(stillShown(["Polite"], 0), []);
  });

  it("the server takes five at the most, of 50 characters", () => {
    for (const stars of [1, 5]) {
      const { words } = ratingWords(stars)!;
      assert.ok(words.length <= 5, String(stars));
      for (const word of words) assert.ok(word.length <= 50, word);
    }
  });
});

describe("the rating page and the rating sheet of a ride", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const page = read("../components/RequiredRatingPrompt.tsx");
  const sheet = read("../app/trip/[id].tsx");

  it("show the same words under the stars and forget those that go away", () => {
    assert.match(
      page,
      /setRating\(star\);\s*setError\(null\);\s*setTags\(\(chosen\) => stillShown\(chosen, star, ejeep\)\);[\s\S]*?\/>\s*<RatingWords stars=\{rating\} ejeep=\{ejeep\} chosen=\{tags\} setChosen=\{setTags\} \/>/,
    );
    assert.match(page, /const ejeep = item\.kind === "reservation";/);
    // Its rides are tricycles.
    assert.match(
      sheet,
      /setRating\(star\);\s*setRatingTags\(\(chosen\) => stillShown\(chosen, star\)\);[\s\S]*?\/>\s*<RatingWords stars=\{rating\} chosen=\{ratingTags\} setChosen=\{setRatingTags\} \/>/,
    );
    for (const text of [page, sheet]) assert.doesNotMatch(text, /"Safe driving"|"Unsafe driving"/);
  });

  it("a screen reader hears the question and which words are chosen", () => {
    const words = read("../components/RatingWords.tsx");
    assert.match(words, /if \(!shown\) return null;/);
    assert.match(words, /<AppText variant="subtitle" accessibilityRole="header">\s*\{shown\.heading\}\s*<\/AppText>/);
    assert.match(words, /<ChoiceChip\s+key=\{word\}\s+role="checkbox"\s+label=\{word\}\s+selected=\{chosen\.includes\(word\)\}/);
  });

  it("no way past the stars on the page that comes by itself", () => {
    assert.doesNotMatch(page, /Later|Not now|Skip/);
    assert.match(page, /onRequestClose=\{\(\) => \{\}\}/);
  });

  it("both send the words so that an older server takes the rating too", () => {
    for (const [name, text] of Object.entries({ page, sheet })) {
      assert.match(
        text,
        /mutationFn: \(\{ id, data: body \}\) =>\s*orOldRatingWords\(body, \(data\) => answerWithin\(sendRateTrip\(id, data\), ANSWER_TIMEOUT_MS\)\)/,
        name,
      );
    }
    assert.match(
      page,
      /mutationFn: \(\{ id, data: body \}\) =>\s*orOldRatingWords\(body, \(data\) => answerWithin\(rateFixedLoopReservation\(id, data\), ANSWER_TIMEOUT_MS\)\)/,
    );
  });
});

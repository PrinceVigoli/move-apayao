/** A waiting ride says how long we search. The server counts; the phone adds the time since its answer. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hasSearchTime, searchTime } from "./search-time";

const words = (searchElapsedSeconds: number, sinceAnswerMs = 0, searchLimitSeconds = 300) =>
  searchTime({ searchElapsedSeconds, searchLimitSeconds }, sinceAnswerMs)?.text ?? null;

test("no number in the first minute, then the whole minutes", () => {
  assert.equal(words(0), "Searching. We stop after about 5 min.");
  assert.equal(words(59), "Searching. We stop after about 5 min.");
  assert.equal(words(60), "Searching for 1 min. We stop after about 5 min.");
  assert.equal(words(119), "Searching for 1 min. We stop after about 5 min.");
  assert.equal(words(120), "Searching for 2 min. We stop after about 5 min.");
  assert.equal(words(299), "Searching for 4 min. We stop after about 5 min.");
});

test("it goes on without a new answer, and a clock that was set back takes nothing away", () => {
  assert.equal(words(100, 19_999), "Searching for 1 min. We stop after about 5 min.");
  assert.equal(words(100, 20_000), "Searching for 2 min. We stop after about 5 min.");
  assert.equal(words(100, -90_000), "Searching for 1 min. We stop after about 5 min.");
});

test("when it stops is the server's word", () => {
  assert.equal(words(130, 0, 600), "Searching for 2 min. We stop after about 10 min.");
});

test("over the limit there are no words and no line: a last driver may still be asked", () => {
  assert.equal(words(300), null);
  assert.equal(words(290, 10_000), null);
  // A copy that the phone saved yesterday.
  assert.equal(words(20, 86_400_000), null);
});

test("the line fills with the time, second by second", () => {
  const share = (elapsed: number, since = 0) =>
    searchTime({ searchElapsedSeconds: elapsed, searchLimitSeconds: 300 }, since)?.share;
  assert.equal(share(0), 0);
  assert.equal(share(150), 0.5);
  assert.equal(share(149, 1_000), 0.5);
  assert.equal(share(297), 0.99);
});

test("an older server, and a ride that is not waiting, have no search time", () => {
  for (const trip of [
    {},
    { searchElapsedSeconds: null, searchLimitSeconds: null },
    { searchElapsedSeconds: 20 },
    { searchElapsedSeconds: 20, searchLimitSeconds: null },
    { searchLimitSeconds: 300 },
  ]) {
    assert.equal(hasSearchTime(trip), false);
    assert.equal(searchTime(trip, 0), null);
  }
  assert.equal(hasSearchTime({ searchElapsedSeconds: 0, searchLimitSeconds: 300 }), true);
});

test("on the ride page it stands under the words, where a screen reader does not read it by itself", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const page = read("../app/trip/[id].tsx");
  const spoken = page.match(/<View accessibilityLiveRegion="polite"[^>]*>[\s\S]*?<\/View>/)?.[0] ?? "";
  assert.match(spoken, /\{view\.title\}[\s\S]*\{view\.stage !== "accepted" && lines\}/);
  assert.doesNotMatch(spoken, /SearchTime/);
  assert.ok(page.includes(`${spoken}
                  {view.stage === "accepted" && lines}
                  {waiting && (
                    <SearchTime trip={trip} answeredAt={tripQuery.dataUpdatedAt} visible={tripScreenVisible} />
                  )}`));
  assert.equal(page.match(/accessibilityLiveRegion="polite"\n\s*style=\{\[\n\s*\(waiting/), null);
  const part = read("../components/SearchTime.tsx");
  assert.doesNotMatch(part, /accessibilityLiveRegion=/);
  assert.match(part, /searchTime\(trip, nowMs - answeredAt\)/);
});

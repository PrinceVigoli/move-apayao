import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { driverFaq, nextOpenFaq, type FaqItem } from "./faq-content";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const questions = (items: readonly FaqItem[]) => items.map((i) => i.q);
const LISTS = {
  ctrike: driverFaq("trike", null),
  ejeep: driverFaq("ejeep", "ejeep"),
  etrike: driverFaq("ejeep", "etrike"),
  both: driverFaq("ejeep", null),
};
const textOf = (items: readonly FaqItem[]) => items.map((i) => `${i.q}\n${i.a}`).join("\n");

test("no words the driver should never read, in any list", () => {
  for (const [name, items] of Object.entries(LISTS)) {
    assert.doesNotMatch(textOf(items), /\bPIN\b|pilot|Google Maps|map downloaded|downloaded map|shift check/i, name);
  }
});

test("the LGU lists speak of duty, not of being online, and promise no offline map", () => {
  for (const items of [LISTS.ejeep, LISTS.etrike, LISTS.both]) {
    assert.doesNotMatch(textOf(items), /\bonline\b|\boffline\b|ride request|fare/i);
  }
});

test("every list is short, with one full answer per question and no id twice", () => {
  for (const items of [LISTS.ctrike, LISTS.ejeep, LISTS.etrike]) assert.ok(items.length >= 5 && items.length <= 9);
  for (const items of Object.values(LISTS)) {
    assert.equal(new Set(items.map((i) => i.id)).size, items.length);
    for (const i of items) {
      assert.match(i.q, /[?.]$/, i.id);
      assert.match(i.a, /\.$/, i.id);
    }
  }
});

test("each driver gets the list for the own vehicle; an unknown LGU vehicle gets both", () => {
  assert.ok(questions(LISTS.ejeep).includes("Someone hops on between stops."));
  assert.ok(!questions(LISTS.ejeep).some((q) => /3 waiting|"Full"/.test(q)));
  assert.ok(questions(LISTS.etrike).includes('What does "3 waiting" mean?'));
  assert.ok(!questions(LISTS.etrike).some((q) => /hops on/.test(q)));
  assert.deepEqual(new Set(questions(LISTS.both)), new Set([...questions(LISTS.ejeep), ...questions(LISTS.etrike)]));
  assert.ok(questions(LISTS.ctrike).includes("How do I get ride requests?"));
  for (const items of Object.values(LISTS)) assert.ok(questions(items).includes("How do I use SOS?"));
});

test("the C-trike answers name buttons that are really in the app", () => {
  const app = ["../app/(tabs)/index.tsx", "../app/trip/[id].tsx", "../components/RouteNotLoadingCard.tsx"].map(read).join("\n");
  const answers = textOf(LISTS.ctrike);
  for (const label of [
    "Go online",
    "I've arrived at pickup",
    "Passenger on board · Start trip",
    "Passenger not here? Cancel – no-show",
    "Try again",
  ]) {
    assert.ok(answers.includes(`"${label}"`), `the answers name ${label}`);
    assert.ok(app.includes(`"${label}"`), `the app has ${label}`);
  }
});

test("one answer is open at a time; a second tap closes it", () => {
  assert.equal(nextOpenFaq(null, "sos"), "sos");
  assert.equal(nextOpenFaq("sos", "fare"), "fare");
  assert.equal(nextOpenFaq("fare", "fare"), null);
});

test("Common questions opens from the first row of Legal & support, and needs no signal", () => {
  const profile = read("../app/(tabs)/profile.tsx");
  const section = profile.slice(profile.indexOf('title="Legal & support"'));
  const firstRow = section.slice(section.indexOf("<ListRow"), section.indexOf("/>", section.indexOf("<ListRow")));
  assert.match(firstRow, /label="Common questions"/);
  assert.match(firstRow, /router\.push\("\/faq"/);
  const layout = read("../app/_layout.tsx");
  assert.match(layout, /name="account"[^\n]*\n\s*<Stack\.Screen name="faq"/);
  // The text is in the app: nothing to load, nothing to wait for.
  assert.doesNotMatch(read("../components/FaqList.tsx") + read("./faq-content.ts"), /fetch\(|useQuery|api-client/);
});

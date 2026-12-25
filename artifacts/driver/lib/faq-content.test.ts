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

test("SOS: the office gets the location only while Location is on", () => {
  for (const [name, items] of Object.entries(LISTS)) {
    assert.equal(
      items.find((i) => i.id === "sos")?.a,
      "Hold the SOS button for 3 seconds. The MOVE office is alerted, and gets your location if Location is on. You can also call 911.",
      name,
    );
  }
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

const answerTo = (items: readonly FaqItem[], id: string) => items.find((i) => i.id === id)?.a ?? "";

test("\"Arrived\" lets nobody off: \"− 1 got off\" and \"Not here\" free a place", () => {
  const arrived = answerTo(LISTS.ejeep, "arrived");
  assert.doesNotMatch(arrived, /seats are freed/);
  assert.match(arrived, /"− 1 got off" for each person who leaves, so their place is free again/);
  assert.match(arrived, /moves to the next stop, and ends at the last one\./);
  assert.match(answerTo(LISTS.ejeep, "not-here"), /"Not here", and the place is free again/);
  // What the app really sends: whoever is on board stays counted.
  assert.match(read("./run-taps.ts"), /keepBoarded: true/);
});

test("no signal: only the taps that are kept are promised to be sent later", () => {
  for (const items of [LISTS.ejeep, LISTS.etrike]) {
    const answer = answerTo(items, "no-signal");
    assert.doesNotMatch(answer, /what you tap is sent/);
    assert.match(answer, /On an e-jeep, hop on, got off, "Not here" and "Arrived" are saved and sent later\./);
    assert.match(answer, /"Open boarding", "Start trip", "End this trip" and "Full" need signal: tap again when the signal is back/);
    // The home says "No signal · Running" all that time: the driver would count everybody twice.
    assert.doesNotMatch(answer, /says "No signal"/);
    assert.match(answer, /You do not need to repeat them\./);
  }
  assert.match(read("./ejeep-home.ts"), /`No signal · \$\{text\}`/);
});

test("a mistake is put right in both directions", () => {
  const undo = answerTo(LISTS.ejeep, "undo");
  assert.ok(undo.includes('"＋ 1 hopped on" or "− 1 got off"'), undo);
});

test("a walk-up: the cash is entered when it is finished", () => {
  assert.match(answerTo(LISTS.ctrike, "walk-up"), /At the end, tap "Finish walk-up" and enter the cash you collected\./);
});

test("everything in quotes is on a screen, word for word", () => {
  const screens = {
    trike: [
      "../app/(tabs)/index.tsx",
      "../app/trip/[id].tsx",
      "../components/RouteNotLoadingCard.tsx",
      "../components/TrikeTerminalPanel.tsx",
      "./trip-stage.ts",
    ],
    ejeep: [
      "../components/NotAssignedView.tsx",
      "../components/ejeep/BookedPassengerCard.tsx",
      "../components/ejeep/EjeepBottomBar.tsx",
      "../components/ejeep/EjeepSheet.tsx",
      "../components/ejeep/UndoBar.tsx",
      "./ejeep-home.ts",
      "./etrike-route-view.ts",
      "./shift-words.ts",
    ],
  };
  /** How the screens write it, where that is not one plain text. */
  const written: Record<string, string> = {
    "＋ Walk-up": ">Walk-up</Text>", // with a plus icon over it
    Undo: ">Undo</Text>",
    Arrived: "`Arrived at ${",
    "3 waiting": " waiting`",
  };
  // The passenger app's button (components/EtrikeWaitPanel.tsx there).
  const elsewhere = ["I'm waiting here"];
  for (const [items, paths] of [[LISTS.ctrike, screens.trike], [LISTS.both, screens.ejeep]] as const) {
    const app = paths.map(read).join("\n");
    const quoted = [...textOf(items).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(quoted.length > 5);
    for (const label of quoted) {
      if (elsewhere.includes(label)) continue;
      assert.ok(app.includes(written[label] ?? `"${label}"`), `on a screen: ${label}`);
    }
  }
  assert.match(answerTo(LISTS.etrike, "waiting"), /tapped "I'm waiting here" at that stop/);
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

/** The C-trike Home says "No signal" when the server does not answer, and does not switch back and forth. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NO_ANSWER_MS } from "./lgu-signal";
import { SLOW_LINE_MS, signalInput, signalStep, waitMs, type AskedQuery, type SignalWatch } from "./trike-signal";

const T0 = 1_766_000_000_000;
const networkError = new TypeError("Network request failed");
const serverError = Object.assign(new Error("x"), { status: 502 });
const idle: AskedQuery = {
  data: undefined,
  isError: false,
  error: null,
  fetchStatus: "idle",
  failureReason: null,
  dataUpdatedAt: 0,
  errorUpdatedAt: 0,
};

/** The page with its two repeating requests on a clock of its own, in seconds. */
function page() {
  let now = T0;
  let offline = false;
  const queries = { offers: { ...idle }, walkUp: { ...idle } };
  let watch: SignalWatch | null = null;
  /** When "No signal" came (+) and went (-). */
  const flips: string[] = [];
  const seconds = () => (now - T0) / 1000;
  const look = () => {
    const before = watch?.lost ?? false;
    watch = signalStep(watch, signalInput([queries.offers, queries.walkUp], offline), now);
    if (watch.lost !== before) flips.push(`${watch.lost ? "+" : "-"}${seconds()}`);
  };
  look();
  const self = {
    flips,
    lost: () => watch!.lost,
    /** Time goes on; the page looks again by itself when it said it would. */
    until(second: number) {
      const end = T0 + second * 1000;
      for (let wait = waitMs(watch!, now); wait !== null && now + wait <= end; wait = waitMs(watch!, now)) {
        now += wait;
        look();
      }
      now = end;
      return self;
    },
    change(name: keyof typeof queries, change: Partial<AskedQuery>) {
      queries[name] = { ...queries[name], ...change };
      look();
      return self;
    },
    ask: (name: keyof typeof queries) => {
      // React Query forgets the last error on a new try, unless there is data.
      const forget = queries[name].data == null ? { isError: false, error: null } : {};
      return self.change(name, { fetchStatus: "fetching", failureReason: null, ...forget });
    },
    answer: (name: keyof typeof queries) =>
      self.change(name, { fetchStatus: "idle", data: {}, dataUpdatedAt: now, isError: false, error: null }),
    fail: (name: keyof typeof queries, error: unknown) =>
      self.change(name, { fetchStatus: "idle", isError: true, error, errorUpdatedAt: now, failureReason: error }),
    phone(isOffline: boolean) {
      offline = isOffline;
      look();
      return self;
    },
  };
  return self;
}

test("no answer for as long as in the LGU app is no signal; the next answer takes it away at once", () => {
  assert.equal(NO_ANSWER_MS, 12_000);
  const p = page().ask("offers").until(11.9);
  assert.equal(p.lost(), false);
  p.until(12);
  assert.equal(p.lost(), true);
  p.until(300);
  assert.equal(p.lost(), true);
  p.answer("offers");
  assert.deepEqual(p.flips, ["+12", "-300"]);
});

test("every answer starts the time again, and nothing asked is no reason", () => {
  const p = page();
  for (let s = 0; s < 120; s += 10) p.until(s).ask("offers").until(s + 7).answer("offers");
  p.until(600);
  assert.deepEqual(p.flips, []);
});

test("the phone without internet: at once, and until something was heard again", () => {
  const p = page().ask("offers").until(1).answer("offers").until(5).phone(true);
  assert.equal(p.lost(), true);
  p.until(60).phone(false).ask("offers");
  assert.equal(p.lost(), true, "the phone is back, the server is not yet");
  p.until(61).answer("offers");
  assert.deepEqual(p.flips, ["+5", "-61"]);
});

test("a request that did not reach the server counts at once, and the next tries do not flash", () => {
  const p = page().ask("offers").until(7).fail("offers", networkError);
  for (let s = 10; s < 100; s += 10) p.until(s).ask("offers").until(s + 7).fail("offers", networkError);
  p.until(100).ask("offers").until(101).answer("offers");
  assert.deepEqual(p.flips, ["+7", "-101"]);
  // The same with an older answer on the screen.
  p.until(104).ask("offers").until(111).fail("offers", networkError).until(114).ask("offers").until(115).answer("offers");
  assert.deepEqual(p.flips.slice(2), ["+111", "-115"]);
});

test("an answer to either request will do", () => {
  const p = page().ask("offers").ask("walkUp").until(20);
  assert.equal(p.lost(), true);
  p.answer("walkUp");
  assert.equal(p.lost(), false);
  // An old failure says nothing about now.
  const q = page().ask("walkUp").until(7).fail("walkUp", networkError).until(8).ask("offers").until(9).answer("offers");
  q.until(10).ask("offers").until(11).answer("offers");
  assert.deepEqual(q.flips, ["+7", "-9"]);
});

test("a server that answers with an error is there", () => {
  const p = page().ask("offers").until(5).change("offers", { failureReason: serverError }).until(60);
  assert.deepEqual(p.flips, [], "still trying, but it did answer");
  const back = page().ask("offers").until(20).fail("offers", serverError);
  assert.deepEqual(back.flips, ["+12", "-20"]);
});

test("a slow line that does answer does not switch between the two", () => {
  // On duty the offers are asked for 3 s after each answer, off duty the walk-up trip after 15 s.
  for (const [name, pause] of [["offers", 3], ["walkUp", 15]] as const) {
    for (const takes of [4, 11, 13, 14, 20, 35]) {
      const p = page();
      let s = 0;
      while (s < 600) {
        p.until(s).ask(name).until(s + takes).answer(name);
        s += takes + pause;
      }
      // The first time nobody can know that the answer will still come.
      assert.deepEqual(p.flips, takes < 12 ? [] : ["+12", `-${takes}`], `${name}, ${takes} s`);
    }
  }
  // Both requests on such a line: the second answer comes right after the first.
  const both = page().ask("offers").ask("walkUp").until(14).answer("offers").answer("walkUp");
  both.until(17).ask("offers").until(31).answer("offers");
  assert.deepEqual(both.flips, ["+12", "-14"]);
});

test("a slow line whose answers take now shorter, now longer does not switch either", () => {
  for (const [name, pause] of [["offers", 3], ["walkUp", 15]] as const) {
    // The seconds they take, again and again for an hour.
    for (const times of [[3, 8, 5, 11, 4, 7, 14], [2, 9, 6, 3, 13, 7, 5], [8, 16, 10, 12, 9, 15, 8, 11]]) {
      const p = page();
      let s = 0;
      for (let i = 0; s < 3_600; i += 1) {
        const takes = times[i % times.length]!;
        p.until(s).ask(name).until(s + takes).answer(name);
        s += takes + pause;
      }
      assert.deepEqual(p.flips, [], `${name}, ${times} s`);
    }
  }
});

test("a slow line that goes away is no signal within a minute", () => {
  const p = page().ask("offers").until(14).answer("offers").until(17).ask("offers").until(400);
  assert.deepEqual(p.flips, ["+12", "-14", `+${14 + SLOW_LINE_MS / 1000}`]);
  assert.equal(SLOW_LINE_MS, 60_000);
  // A good line again: the usual time.
  const good = page().ask("offers").until(14).answer("offers").until(100).ask("offers").until(200);
  assert.deepEqual(good.flips, ["+12", "-14", "+112"]);
  // An answer within half of that time is a good line, a later one is a slow line.
  const last = (takes: number) => page().ask("offers").until(takes).answer("offers").until(takes + 3).ask("offers").until(400);
  assert.deepEqual(last(5.9).flips, ["+20.9"]);
  assert.deepEqual(last(6).flips, ["+66"]);
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const home = read("../app/(tabs)/index.tsx");
const trike = home.slice(home.indexOf("function OnDemandDriveScreen"));

test("wiring: the requests that repeat, on and off duty, decide it", () => {
  // Read only here: RideOfferWatcher asks for the rides, hooks/useTrikeTerminal.ts for the walk-up.
  assert.match(trike, /const offers = useListTrips\(OFFER_TRIPS_PARAMS, \{\s*query: \{ queryKey: offerTripsQueryKey\(\), enabled: false \},?\s*\}\);/);
  assert.match(
    trike,
    /const walkUpPoll = useGetCurrentWalkUpTrip\(\{\s*query: \{ queryKey: getGetCurrentWalkUpTripQueryKey\(\), enabled: false \},?\s*\}\);/,
  );
  assert.match(trike, /const noSignal = useNoSignal\(offers, walkUpPoll\);/);
  const hook = read("../hooks/useTrikeSignal.ts");
  assert.match(hook, /const offline = useIsOffline\(\);/);
  assert.match(hook, /signalInput\(queries, offline\)/);
  assert.match(hook, /setTimeout\(look, wait\)/);
  assert.match(hook, /return \(\) => clearTimeout\(timer\);/);
  assert.match(hook, /return offline \|\| lost;/);
});

test("wiring: the pill, the terminal line, its details and the online button say it; nothing that can be tapped changes", () => {
  assert.match(trike, /const pillDuty = \{ online: on, checking: duty === "checking", noSignal \};/);
  assert.equal(trike.match(/\{ \.\.\.pillDuty, state: /g)?.length, 2);
  assert.match(trike, /tone: pill\.tone,/);
  assert.match(trike, /strips=\{terminalStrips\(terminal, noSignal, /);
  assert.match(trike, /<TrikeTerminalDetails terminal=\{terminal\} offline=\{noSignal\} \/>/);
  // Where it comes from, the pill, the line, the details, the button's words (not whether it can be tapped).
  assert.match(trike, /onlineButtonLine\(\{[^}]*\bnoSignal,\s*\}\)/);
  assert.equal(trike.match(/\bnoSignal\b/g)?.length, 5);
});

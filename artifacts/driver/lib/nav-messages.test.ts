/** The passenger's messages over the directions: at the opening, after each other, and each of them once. */
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChatMessage } from "./chat-core";
import { arrivalNotice, chatArrivals } from "./chat-driving";
import { forgetShownMessages, noteShown, turnsAtOpening, withArrivals, without, type MessageTurn } from "./nav-messages";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const t0 = Date.parse("2026-12-26T08:00:00.000Z");
const at = (seconds: number) => new Date(t0 + seconds * 1000).toISOString();

const msg = (id: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  tripId: 7,
  driverId: "driver-1",
  senderRole: "passenger",
  mine: false,
  kind: "text",
  body: `m${id}`,
  quickReplyCode: null,
  lat: null,
  lon: null,
  clientMessageId: null,
  createdAt: at(id),
  ...over,
});
const mine = (id: number) => msg(id, { mine: true, senderRole: "driver" });

beforeEach(forgetShownMessages);

type Ride = { id: number; status: string; startedAt?: string | null };
const ACCEPTED: Ride = { id: 7, status: "accepted" };

/** The directions, from their opening. With `tip` the safety tip lies over them until `tipIsGone()`. */
function directions(
  messages: ChatMessage[],
  { trip = ACCEPTED, readUpTo = 0, tip = false }: { trip?: Ride; readUpTo?: number; tip?: boolean } = {},
) {
  let turns: readonly MessageTurn[] = turnsAtOpening(trip, { messages, myLastReadId: readUpTo });
  let { pointer } = chatArrivals(null, messages);
  let begun: MessageTurn | null = null;
  const begin = () => {
    if (tip || !turns[0] || turns[0] === begun) return;
    begun = turns[0];
    noteShown(trip.id, begun);
  };
  begin();
  const banner = () => (turns[0] ? arrivalNotice(turns[0].messages)!.banner : null);
  return {
    banner,
    tipIsGone: () => {
      tip = false;
      begin();
    },
    arrive: (...news: ChatMessage[]) => {
      const r = chatArrivals(pointer, [...messages, ...news]);
      pointer = r.pointer;
      turns = withArrivals(turns, r.arrivals, begun);
      begin();
    },
    timeIsOver: () => {
      turns = without(turns, turns[0]);
      begin();
    },
    /** All that is still to come, one after the other. */
    rest() {
      const seen: (string | null)[] = [];
      while (turns.length > 0) {
        seen.push(banner());
        this.timeIsOver();
      }
      return seen;
    },
  };
}

test("the first and the newest unread message, one after the other", () => {
  assert.deepEqual(directions([msg(1), mine(2), msg(3), msg(4), msg(5), mine(6)]).rest(), ["Passenger: m1", "Passenger: m5"]);
  assert.deepEqual(directions([msg(9)]).rest(), ["Passenger: m9"]);
  assert.deepEqual(directions([mine(1)]).rest(), []);
  assert.deepEqual(directions([]).rest(), []);
});

test("read messages and deleted ones do not stand there", () => {
  assert.deepEqual(directions([msg(1), msg(3), msg(4), msg(5)], { readUpTo: 3 }).rest(), ["Passenger: m4", "Passenger: m5"]);
  assert.deepEqual(directions([msg(1), msg(3)], { readUpTo: 3 }).rest(), []);
  const gone = (id: number) => msg(id, { kind: "deleted", body: null });
  assert.deepEqual(directions([gone(11), msg(12), gone(13)]).rest(), ["Passenger: m12"]);
});

test("each message once: not again when the page is opened again", () => {
  const chat = [msg(1), msg(3), msg(5)];
  assert.deepEqual(directions(chat).rest(), ["Passenger: m1", "Passenger: m5"]);
  assert.deepEqual(directions(chat).rest(), []);
  // One that came since is new.
  assert.deepEqual(directions([...chat, msg(6)]).rest(), ["Passenger: m6"]);
  // Another ride has its own.
  assert.deepEqual(directions([msg(2)], { trip: { id: 8, status: "accepted" } }).rest(), ["Passenger: m2"]);
});

test("the page is left before the second one stood there: it comes at the next opening", () => {
  const chat = [msg(1), msg(5)];
  assert.equal(directions(chat).banner(), "Passenger: m1");
  assert.deepEqual(directions(chat).rest(), ["Passenger: m5"]);
});

test("a message that arrived while the page was open is not told again at the next opening", () => {
  const page = directions([]);
  page.arrive(msg(4));
  assert.equal(page.banner(), "Passenger: m4");
  assert.deepEqual(directions([msg(4)]).rest(), []);
});

test("in progress: only what was written after \"Start trip\"", () => {
  const trip = { id: 7, status: "in_progress", startedAt: at(100) };
  const chat = [msg(1), msg(2, { createdAt: at(99) }), msg(3, { createdAt: at(101) })];
  assert.deepEqual(directions(chat, { trip }).rest(), ["Passenger: m3"]);
  assert.deepEqual(directions(chat.slice(0, 2), { trip }).rest(), []);
  // A server that does not say when: nothing rather than words about the pickup.
  for (const startedAt of [undefined, null, "no date"]) {
    forgetShownMessages();
    assert.deepEqual(directions(chat, { trip: { ...trip, startedAt } }).rest(), []);
  }
});

test("at the pickup or after the ride the page only closes: nothing is told", () => {
  for (const status of ["arrived", "completed", "cancelled"]) {
    assert.deepEqual(directions([msg(1)], { trip: { id: 7, status, startedAt: at(0) } }).rest(), [], status);
  }
});

test("a new message takes the place of the one before it, as always", () => {
  const page = directions([]);
  page.arrive(msg(4));
  page.arrive(msg(4), msg(5));
  assert.deepEqual(page.rest(), ["Passenger: m5"]);
  // Some that come together are one line, not a storm.
  page.arrive(msg(4), msg(5), msg(6), msg(7), msg(8));
  assert.deepEqual(page.rest(), ["3 new messages from your passenger"]);
});

test("an unread one from before keeps its whole time: a new message waits behind it", () => {
  const page = directions([msg(1), msg(2)]);
  page.arrive(msg(3));
  assert.equal(page.banner(), "Passenger: m1");
  page.timeIsOver();
  assert.equal(page.banner(), "Passenger: m2");
  // A second one meanwhile: told together with the one that waits.
  page.arrive(msg(3), msg(4));
  assert.equal(page.banner(), "Passenger: m2");
  page.timeIsOver();
  assert.equal(page.banner(), "2 new messages from your passenger");
  // Its turn now: the next one takes its place.
  page.arrive(msg(3), msg(4), msg(5));
  assert.deepEqual(page.rest(), ["Passenger: m5"]);
});

test("nobody saw it yet, under the safety tip: the next message does not take its place", () => {
  const page = directions([], { tip: true });
  page.arrive(msg(4));
  page.arrive(msg(4), msg(5));
  page.tipIsGone();
  assert.deepEqual(page.rest(), ["2 new messages from your passenger"]);
  // Left under the tip: still to be told at the next opening.
  directions([msg(6)], { tip: true });
  assert.deepEqual(directions([msg(6)]).rest(), ["Passenger: m6"]);
});

test("the shown message stays the same one while others join behind it, so its time does not start again", () => {
  const turns = turnsAtOpening(ACCEPTED, { messages: [msg(1), msg(2)], myLastReadId: 0 });
  const more = withArrivals(turns, [msg(3)], turns[0]);
  assert.equal(more[0], turns[0]);
  assert.equal(withArrivals(turns, [], turns[0]), turns);
  // The time of one that is gone already takes nothing else away.
  assert.equal(without(more, turns[1]), more);
  assert.deepEqual(without(more, turns[0]), more.slice(1));
});

test("wiring: the opening waits until the driver sees the page, and nothing replays later", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  const chat = nav.slice(nav.indexOf("const chatPointer ="), nav.indexOf("const chatOpenedAt ="));
  const wait = chat.indexOf("if (opening && !screenVisible) return;");
  assert.ok(wait > 0 && wait < chat.indexOf("chatPointer.current = r.pointer;"));
  assert.match(
    chat,
    /const told = begun\.current;[\s\S]*if \(opening\) setTurns\(turnsAtOpening\(sessionTrip, chatSnapshot\)\);\s*else if \(screenVisible\) setTurns\(\(all\) => withArrivals\(all, r\.arrivals, told\)\);/,
  );
  // The chat has all of them.
  assert.match(nav, /const openChat = \(\) => \{[\s\S]*?setTurns\(\[\]\);\s*router\.push\(/);
});

test("wiring: a message is told and noted once, when its turn begins, and stands there for the time of every message", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  const turn = nav.slice(nav.indexOf("const canTell ="), nav.indexOf("const chatOpenedAt ="));
  // Not under another page or the safety tip, and not before it is known whether the voice is off.
  assert.match(nav, /const canTell = screenVisible && tipVisible === false && voice\.loaded;/);
  assert.match(nav, /if \(live\) setTipVisible\(v !== "1"\);/);
  assert.match(read("nav-voice.ts"), /setSettings\(s\);\s*setLoaded\(true\);/);
  assert.match(turn, /if \(begun\.current !== shown\) \{\s*(?:\/\/[^\n]*\n\s*)*if \(!canTell\) return;\s*begun\.current = shown;\s*noteShown\(tripId, shown\);/);
  assert.match(turn, /announceForAccessibilityWithOptions\(notice\.announcement, \{ queue: true \}\);/);
  assert.match(turn, /if \(notice\.speech\) sayMessage\(notice\.speech\);/);
  assert.match(turn, /setTimeout\(\(\) => setTurns\(\(all\) => without\(all, shown\)\), NAV_CHAT_BANNER_MS\);/);
  assert.match(turn, /\}, \[shown, canTell/);
});

test("wiring: the first direction does not cut off the passenger's words, and after a later one they are said again", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /\{ queue: v\.prompt\.kind === "start" \}/);
  const say = nav.slice(nav.indexOf("const sayMessage ="), nav.indexOf("// ── Passenger messages"));
  // The same voice settings as before: muted, or in the background, is silent.
  assert.match(say, /if \(!NAV_VOICE_ENGINE_AVAILABLE \|\| v\.muted \|\| AppState\.currentState !== "active"\) return;/);
  assert.match(say, /speakNavigation\(text, "en", \{\s*queue: true,/);
  // Once more only, and not when the page is left or the trip is over.
  assert.match(say, /if \(again && mountedRef\.current && desiredLegRef\.current\) sayMessage\(text, false\);/);
  const voice = read("nav-voice.ts");
  assert.match(voice, /onStopped: opts\.onCut/);
});

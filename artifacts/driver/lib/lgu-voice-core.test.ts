/** What the phone says while an e-jeep or e-trike driver drives, and how often. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import type { FixedLoopReservation, FixedLoopRun } from "@workspace/api-client-react";
import { CLOSED_CARD, askFor, bookedPlaces, cardStep } from "./booked-near";
import type { WaitingAhead } from "./etrike-route-view";
import {
  NOTHING_TOLD,
  SAID_MS,
  ejeepVoiceStep,
  englishVoice,
  etrikeVoiceStep,
  isFresh,
  speaker,
  voiceSwitch,
  type ToldPlace,
} from "./lgu-voice-core";
import { metersAhead, metresInFront } from "./lgu-map";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** `m` metres along a straight road to the north. */
const lat = (m: number) => 18.2 + m / 111_195;
const at = (m: number) => ({ latitude: lat(m), longitude: 121.3 });
const ROAD = [at(0), at(4000)];

// --- E-jeep ------------------------------------------------------------------------------------

/** Stops 1 km apart. */
const STOPS = ["Terminal", "Cabatacan", "Payanan", "ASC"].map((name, i) => ({ key: `s${i}`, name, lat: lat(i * 1000), lon: 121.3 }));
const RUN = { id: 2, status: "on_route", currentStopIndex: 0, stops: STOPS } as unknown as FixedLoopRun;

const booking = (id: number, over: Partial<FixedLoopReservation> = {}) =>
  ({ id, passengerName: "Ana Reyes", status: "confirmed", seats: [id], standing: [], pickupIndex: 1, dropoffIndex: 3, ...over }) as FixedLoopReservation;
const onRoad = (m: number, segment = 0) =>
  ({ pickupIndex: segment, pickup: { kind: "spot", lat: lat(m), lon: 121.3, label: "", segment } }) as Partial<FixedLoopReservation>;

/** An e-jeep that drives: the card opens by itself, and what was said is remembered. */
function ejeep(over: { rules?: { boardsAnywhere: boolean } } = {}) {
  let told = NOTHING_TOLD;
  let card = CLOSED_CARD;
  return {
    ask: (ids: number[]) => {
      card = askFor(card, ids);
    },
    drive: (
      m: number | null,
      reservations: FixedLoopReservation[],
      /** `phones`: where passengers share that they are. */
      i: { run?: Partial<FixedLoopRun>; ready?: boolean; line?: typeof ROAD | null; phones?: Record<number, number> } = {},
    ) => {
      const run = { ...RUN, ...i.run } as FixedLoopRun;
      const me = m === null ? null : at(m);
      const pins = Object.entries(i.phones ?? {}).map(([id, metres]) => ({
        reservationId: Number(id), lat: lat(metres), lon: 121.3, capturedAt: "", hasAvatar: false, avatarVersion: "",
      }));
      const places = bookedPlaces({ run, reservations, me, pins, rules: over.rules ?? { boardsAnywhere: true } });
      card = cardStep(card, places, false);
      const step = ejeepVoiceStep(told, { ready: i.ready ?? true, run, reservations, line: i.line === undefined ? ROAD : i.line, me, places, opened: card.open });
      told = step.told;
      return step.say;
    },
  };
}

test("e-jeep: 'Booked passenger ahead' from 300 m before the pickup, once", () => {
  const jeep = ejeep();
  const ana = [booking(1, { seats: [4], standing: [1] })];
  assert.equal(jeep.drive(690, ana), null);
  assert.equal(jeep.drive(705, ana), "Booked passenger ahead. 2 people.");
  assert.equal(jeep.drive(730, ana), null);
  // The server answers again: new objects, the same booking.
  assert.equal(jeep.drive(730, [booking(1, { seats: [4], standing: [1] })]), null);
  assert.equal(ejeep().drive(705, [booking(1)]), "Booked passenger ahead. 1 person.");
});

test("e-jeep: a place on the road counts like a stop", () => {
  assert.equal(ejeep().drive(150, [booking(1, onRoad(400))]), "Booked passenger ahead. 1 person.");
  assert.equal(ejeep().drive(50, [booking(1, onRoad(400))]), null);
});

test("e-jeep: several bookings at one place are one sentence", () => {
  assert.equal(ejeep().drive(750, [booking(1, { seats: [1, 2, 3] }), booking(2)]), "Booked passengers ahead. 4 people.");
  // 25 m apart, also one at the stop and one on the road before it.
  assert.equal(ejeep().drive(750, [booking(1), booking(2, onRoad(975))]), "Booked passengers ahead. 2 people.");
  assert.equal(ejeep().drive(750, [booking(1), booking(2, onRoad(960))]), "Booked passenger ahead. 1 person.");
  // Somebody else books there while the e-jeep comes.
  const jeep = ejeep();
  assert.equal(jeep.drive(750, [booking(1)]), "Booked passenger ahead. 1 person.");
  assert.equal(jeep.drive(780, [booking(1), booking(2)]), "Booked passengers ahead. 2 people.");
  assert.equal(jeep.drive(800, [booking(1), booking(2)]), null);
});

test("e-jeep: only the nearest pickup; the next one when that is answered or behind", () => {
  const both = [booking(1, onRoad(400)), booking(2, onRoad(600))];
  const jeep = ejeep();
  assert.equal(jeep.drive(310, both), "Booked passenger ahead. 1 person.");
  assert.equal(jeep.drive(330, both), "Booked passenger here. 1 person.");
  assert.equal(jeep.drive(390, both), null);
  // Still on the card, a few metres behind.
  assert.equal(jeep.drive(410, both), null);
  assert.equal(jeep.drive(410, [{ ...both[0], status: "boarded" }, both[1]]), "Booked passenger ahead. 1 person.");
});

test("e-jeep: never 'ahead' for a place that is behind", () => {
  // By the road, by the trip's stops, and just behind.
  assert.equal(ejeep().drive(1200, [booking(1)]), null);
  assert.equal(ejeep().drive(750, [booking(1)], { run: { currentStopIndex: 2 } }), null);
  const oldServer = { rules: { boardsAnywhere: false } };
  assert.equal(ejeep(oldServer).drive(1015, [booking(1)]), null);
  assert.equal(ejeep(oldServer).drive(985, [booking(1)]), "Booked passenger ahead. 1 person.", "the card waits for 'Arrived' there");
  // "Arrived" was forgotten: the stop after it still counts.
  assert.equal(ejeep().drive(1750, [booking(1, { pickupIndex: 2 })]), "Booked passenger ahead. 1 person.");
});

test("e-jeep: 'ahead' needs the road, a place on the map and a position", () => {
  assert.equal(ejeep().drive(750, [booking(1)], { line: null }), null);
  assert.equal(ejeep().drive(750, [booking(1)], { line: [{ latitude: 18.2, longitude: 121.4 }, { latitude: 18.24, longitude: 121.4 }] }), null);
  assert.equal(ejeep().drive(750, [booking(1)], { run: { stops: STOPS.map((s) => ({ ...s, lat: null, lon: null })) } as never }), null);
  assert.equal(ejeep().drive(null, [booking(1)]), null);
});

test("e-jeep: silent before the trip leaves and after it, and about bookings that were answered", () => {
  for (const status of ["scheduled", "boarding", "completed", "cancelled"] as const) {
    assert.equal(ejeep().drive(750, [booking(1)], { run: { status } }), null, status);
  }
  for (const status of ["boarded", "no_show", "cancelled", "completed"] as const) {
    assert.equal(ejeep().drive(750, [booking(1, { status })]), null, status);
  }
});

test("e-jeep: 'Booked passenger here' when the card opens by itself, once", () => {
  const jeep = ejeep();
  const one = [booking(1, { seats: [1, 2] })];
  assert.equal(jeep.drive(925, one), "Booked passenger here. 2 people.", "not also 'ahead'");
  assert.equal(jeep.drive(940, one), null);
  // Someone else books at this stop: the card has both.
  const two = [...one, booking(2, { seats: [7, 8] })];
  assert.equal(jeep.drive(990, two), "Booked passengers here. 4 people.");
  assert.equal(jeep.drive(990, two), null);
  // Away and back again: the card opens once more, without the voice.
  assert.equal(jeep.drive(1200, two), null);
  assert.equal(jeep.drive(960, two), null);
  assert.equal(jeep.drive(700, two), null);
});

test("e-jeep: 'here' counts who is here, not who is still on the card further back", () => {
  const both = [booking(1, onRoad(400)), booking(2, onRoad(600))];
  const jeep = ejeep();
  jeep.drive(330, both);
  // The first was not answered. It is 130 m behind and still on the card.
  assert.equal(jeep.drive(530, both), "Booked passenger here. 1 person.");
});

test("e-jeep: someone who hopped on and was not marked does not silence the next pickup", () => {
  const both = [booking(1, onRoad(400)), booking(2, onRoad(900))];
  const jeep = ejeep();
  assert.equal(jeep.drive(390, both), "Booked passenger here. 1 person.");
  // Her phone comes along in the e-jeep.
  assert.equal(jeep.drive(460, both, { phones: { 1: 460 } }), null);
  assert.equal(jeep.drive(620, both, { phones: { 1: 620 } }), "Booked passenger ahead. 1 person.");
  assert.equal(jeep.drive(840, both, { phones: { 1: 840 } }), "Booked passenger here. 1 person.", "she is not here a second time");
});

test("e-jeep: 'here' also when the passenger's own phone is near, before the place they booked", () => {
  const jeep = ejeep();
  const ana = [booking(1)];
  assert.equal(jeep.drive(600, ana, { phones: { 1: 660 } }), "Booked passenger here. 1 person.");
  assert.equal(jeep.drive(750, ana), null, "and not 'ahead' after it");
});

test("e-jeep: a card the driver opened says nothing until the passenger is here", () => {
  const jeep = ejeep();
  const ana = [booking(1)];
  jeep.drive(710, ana);
  jeep.ask([1]);
  assert.equal(jeep.drive(800, ana), null);
  assert.equal(jeep.drive(930, ana), "Booked passenger here. 1 person.");
});

test("e-jeep: a card that opened while the phone was silent is not said later", () => {
  const boarding = { run: { status: "boarding" as const } };
  const jeep = ejeep();
  const ana = [booking(1, { pickupIndex: 0 })];
  assert.equal(jeep.drive(10, ana, boarding), null);
  assert.equal(jeep.drive(10, ana), null, "the trip has left");
  const away = ejeep();
  assert.equal(away.drive(930, [booking(1)], { ready: false }), null);
  assert.equal(away.drive(940, [booking(1)]), null);
});

test("e-jeep: a passenger near the e-jeep while it still boards is told at the place they booked", () => {
  const stops = STOPS.map((stop, i) => (i === 1 ? { ...stop, lat: lat(1500) } : stop));
  const boarding = { run: { stops, status: "boarding" as const } };
  const run = { stops };
  const ana = [booking(1, { seats: [1, 2] })];
  const jeep = ejeep();
  // She stands at the first stop: the card opens by itself.
  assert.equal(jeep.drive(0, ana, { ...boarding, phones: { 1: 40 } }), null);
  assert.equal(jeep.drive(0, ana, { run, phones: { 1: 40 } }), null, "not said later, when the trip leaves");
  assert.equal(jeep.drive(400, ana, { run }), null);
  assert.equal(jeep.drive(1190, ana, { run }), null);
  assert.equal(jeep.drive(1210, ana, { run }), "Booked passenger ahead. 2 people.");
  assert.equal(jeep.drive(1300, ana, { run }), null);
  assert.equal(jeep.drive(1430, ana, { run }), "Booked passenger here. 2 people.");
  assert.equal(jeep.drive(1500, ana, { run }), null);
  // Not answered, away and back again.
  assert.equal(jeep.drive(1800, ana, { run }), null);
  assert.equal(jeep.drive(1450, ana, { run }), null);

  // Without the road there is no "ahead", but "here" comes.
  const noRoad = ejeep();
  assert.equal(noRoad.drive(0, ana, { ...boarding, phones: { 1: 40 } }), null);
  assert.equal(noRoad.drive(1210, ana, { run, line: null }), null);
  assert.equal(noRoad.drive(1430, ana, { run, line: null }), "Booked passenger here. 2 people.");

  // The card opened for her phone while the position was not one of now.
  const old = ejeep();
  assert.equal(old.drive(800, ana, { run, ready: false, phones: { 1: 840 } }), null);
  assert.equal(old.drive(1210, ana, { run }), "Booked passenger ahead. 2 people.");
  assert.equal(old.drive(1430, ana, { run, ready: false }), null);
  assert.equal(old.drive(1440, ana, { run }), null, "nothing is kept for later");
});

test("e-jeep: 'ahead' is about now: silent without a fresh position, said when it is back and still true", () => {
  const jeep = ejeep();
  assert.equal(jeep.drive(750, [booking(1)], { ready: false }), null);
  assert.equal(jeep.drive(760, [booking(1)]), "Booked passenger ahead. 1 person.");
});

// --- E-trike -----------------------------------------------------------------------------------

/** Two people wait here; `etrike` measures how far it is. */
const place = (m: number, over: Partial<WaitingAhead> = {}): WaitingAhead => ({
  stopId: 2,
  at: { lat: lat(m), lon: 121.3 },
  count: 2,
  m: 0,
  ...over,
});

/** An e-trike that drives north; `ahead`: where people wait. */
function etrike() {
  let told: readonly ToldPlace[] = [];
  return (m: number, ahead: WaitingAhead | null, i: { ready?: boolean; nextStopId?: number | null } = {}) => {
    const metres = ahead && metresInFront(metersAhead(ROAD, at(m), { latitude: ahead.at.lat, longitude: ahead.at.lon }));
    const inFront = ahead && metres !== null ? { ...ahead, m: metres } : null;
    const step = etrikeVoiceStep(told, { ready: i.ready ?? true, me: at(m), nextStopId: i.nextStopId === undefined ? 2 : i.nextStopId, ahead: inFront });
    told = step.told;
    return step.say;
  };
}

test("e-trike: '2 people waiting ahead' from 300 m, once for a place, also when more people come", () => {
  const drive = etrike();
  assert.equal(drive(690, place(1000)), null);
  assert.equal(drive(705, place(1000)), "2 people waiting ahead.");
  assert.equal(drive(730, place(1000, { count: 5 })), null);
  assert.equal(drive(900, place(1000, { count: 6 })), null);
  assert.equal(etrike()(705, place(1000, { count: 1 })), "1 person waiting ahead.");
  assert.equal(drive(900, null), null, "nobody waits any more");
});

test("e-trike: people on the road are a place of their own; within 30 m they are the same one", () => {
  const drive = etrike();
  const road = (m: number) => place(m, { count: 1 });
  assert.equal(drive(500, road(700)), "1 person waiting ahead.");
  assert.equal(drive(510, road(680)), null);
  assert.equal(drive(520, road(640)), "1 person waiting ahead.");
  assert.equal(drive(710, place(1000)), "2 people waiting ahead.", "then the stop");
  assert.equal(drive(720, place(1000)), null);
});

test("e-trike: again only after more than 600 m, or past the place", () => {
  const drive = etrike();
  assert.equal(drive(750, place(1000)), "2 people waiting ahead.");
  assert.equal(drive(420, place(1000)), null);
  assert.equal(drive(750, place(1000)), null, "580 m away is not enough");
  drive(380, place(1000));
  assert.equal(drive(750, place(1000)), "2 people waiting ahead.");
  // Past it, turned round, and there again.
  assert.equal(drive(990, place(1000)), null);
  assert.equal(drive(1050, place(1000)), null);
  assert.equal(drive(970, place(1000)), null, "still beside it");
  assert.equal(drive(1100, place(1000)), null);
  assert.equal(drive(950, place(1000)), "2 people waiting ahead.");
});

test("e-trike: a position that jumps back for a moment is not 'past it'", () => {
  const drive = etrike();
  assert.equal(drive(800, place(1000)), "2 people waiting ahead.");
  // On a road used both ways it looks as if the e-trike drives home: nobody is ahead then.
  assert.equal(drive(765, null), null);
  assert.equal(drive(800, place(1000)), null);
});

test("e-trike: the next lap says it again, also on a route shorter than 600 m", () => {
  const drive = etrike();
  assert.equal(drive(300, place(500)), "2 people waiting ahead.");
  // The stop was reached: another one is next.
  assert.equal(drive(480, null, { nextStopId: 3 }), null);
  assert.equal(drive(300, place(500)), "2 people waiting ahead.");
  // No stop known for a while is not another lap.
  assert.equal(drive(310, null, { nextStopId: null }), null);
  assert.equal(drive(320, place(500)), null);
});

test("e-trike: without a fresh position nothing is said and nothing forgotten", () => {
  const drive = etrike();
  assert.equal(drive(750, place(1000), { ready: false }), null);
  assert.equal(drive(750, place(1000)), "2 people waiting ahead.");
  drive(100, place(1000), { ready: false });
  assert.equal(drive(750, place(1000)), null);
});

// --- When the phone may speak -------------------------------------------------------------------

test("isFresh: a position of the last 15 seconds that came while the app was in front", () => {
  const now = 1_000_000;
  const fresh = (fixAtMs: number | null, taskAtMs: number | null) => isFresh({ fixAtMs, taskAtMs, nowMs: now });
  assert.equal(fresh(now - 15_000, null), true);
  assert.equal(fresh(now - 16_000, null), false);
  // Standing still, only the background task still gets positions.
  assert.equal(fresh(now - 200_000, now - 5_000), true);
  assert.equal(fresh(now - 200_000, now - 60_000), false);
  // It drove behind another app: the place on the map is an old one.
  assert.equal(fresh(null, now - 1_000), false);
  // The phone's clock was put back.
  assert.equal(fresh(now + 60_000, null), false);
});

/** A phone that writes down what it says. */
function phone(over: { inFront?: () => boolean; canSpeak?: () => Promise<boolean> } = {}) {
  const heard: string[] = [];
  return {
    heard,
    ...speaker({
      canSpeak: async () => true,
      inFront: () => true,
      speak: (text) => void heard.push(text),
      stop: () => void heard.push("(stop)"),
      ...over,
    }),
  };
}

test("speaker: silent with the switch off or behind another app, and nothing is kept for later", async () => {
  const off = phone({ canSpeak: async () => false });
  await off.say("a");
  assert.deepEqual(off.heard, []);
  let front = false;
  const behind = phone({ inFront: () => front });
  await behind.say("a");
  front = true;
  await behind.say("b");
  assert.deepEqual(behind.heard, ["b"]);
});

test("speaker: while the phone still looks for its voice, only the newest sentence waits, and leaving the app drops it", async () => {
  let found = (_: boolean) => {};
  const slow = phone({ canSpeak: () => new Promise((resolve) => (found = resolve)) });
  const first = slow.say("a");
  const foundFirst = found;
  const second = slow.say("b");
  foundFirst(true);
  found(true);
  await Promise.all([first, second]);
  assert.deepEqual(slow.heard, ["b"]);
  const third = slow.say("c");
  slow.hush();
  found(true);
  await third;
  assert.deepEqual(slow.heard, ["b", "(stop)"]);
});

test("voiceSwitch: on at first, and kept on the phone", async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => kept.get(key) ?? null,
    setItem: async (key: string, value: string) => void kept.set(key, value),
  };
  const first = voiceSwitch(storage);
  await first.load();
  assert.equal(first.isOn(), true);
  let told = 0;
  const stop = first.subscribe(() => (told += 1));
  first.set(false);
  assert.deepEqual([first.isOn(), told], [false, 1]);
  stop();
  // After a restart.
  const next = voiceSwitch(storage);
  await next.load();
  assert.equal(next.isOn(), false);
  next.set(true);
  const last = voiceSwitch(storage);
  await last.load();
  assert.equal(last.isOn(), true);
  assert.equal(kept.size, 1);
});

test("voiceSwitch: a tap wins over what is still being read, and a phone that cannot read stays on", async () => {
  let answer = (_: string | null) => {};
  const slow = voiceSwitch({ getItem: () => new Promise((resolve) => (answer = resolve)), setItem: async () => {} });
  const loading = slow.load();
  slow.set(false);
  answer("1");
  await loading;
  assert.equal(slow.isOn(), false);
  const broken = voiceSwitch({ getItem: () => Promise.reject(new Error("full")), setItem: () => Promise.reject(new Error("full")) });
  await broken.load();
  broken.set(true);
  assert.equal(broken.isOn(), true);
});

test("englishVoice: asked again while the phone's speech is still starting; without one there is none", async () => {
  const voice = (language: string) => ({ identifier: language, language });
  const asked = (answers: (string[] | null)[]) => {
    let times = 0;
    const list = async () => {
      const answer = answers[Math.min(times, answers.length - 1)];
      times += 1;
      if (!answer) throw new Error("no speech");
      return answer.map(voice);
    };
    return { ...englishVoice(list, async () => {}), times: () => times };
  };
  const late = asked([[], null, ["fil-PH", "en-US"]]);
  assert.equal(late.isKnown(), false);
  assert.deepEqual(await Promise.all([late.has(), late.has()]), [true, true]);
  assert.equal(late.isKnown(), true);
  assert.equal(await late.has(), true);
  assert.equal(late.times(), 3, "found once is enough");
  for (const none of [["fil-PH", "es-ES"], [], null]) {
    const phone = asked([none]);
    assert.equal(await phone.has(), false);
    assert.equal(phone.times(), 3);
  }
  for (const tag of ["en", "en_GB", "EN-ph", "eng-USA"]) assert.equal(await asked([[tag]]).has(), true, tag);
});

// --- Wiring -------------------------------------------------------------------------------------

test("wiring: both panels speak, and write the sentence only where no other notice is", () => {
  const ejeepPanel = read("../components/FixedLoopOperatorPanel.tsx");
  const etrikePanel = read("../components/EtrikeRoutePanel.tsx");
  for (const panel of [ejeepPanel, etrikePanel]) {
    assert.match(panel, /\{notice === null && said && \(\s*<View style=\{ground\}>\s*<Notice tone="info" icon="volume-2" announce=\{!said\.aloud\}>\s*\{said\.text\}/);
  }
  assert.match(ejeepPanel, /const said = useEjeepVoice\(\{ run, reservations: tickets, \.\.\.way, places, opened: card\.opened \}\);/);
  // Full, off duty, or without the server's answer of now: nobody is told about. After another app the last answer is an old one.
  assert.match(etrikePanel, /const answeredNow = live && Date\.now\(\) - routeQuery\.dataUpdatedAt <= 3 \* ETRIKE_ROUTE_POLL_MS;/);
  assert.match(etrikePanel, /shown && answeredNow && driver\.duty === "on" && !fullShown\s*\?\s*waitingAhead\(/);
  assert.match(etrikePanel, /const said = useEtrikeVoice\(\{ me, nextStopId: nextId, ahead \}\);/);
  assert.match(read("../hooks/useBookedCard.ts"), /opened: next\.open,/);
  // Before the first page is chosen: a hook runs on every page.
  assert.ok(etrikePanel.indexOf("useEtrikeVoice(") < etrikePanel.indexOf('if (state === "unassigned") {'));
});

test("wiring: the voice looks at the app in front, not at the tab, and stops with it", () => {
  const hook = read("../hooks/useLguVoice.ts");
  assert.match(hook, /const inFront = AppState\.currentState === "active";/);
  assert.match(hook, /if \(state === "active"\) return;[^}]*fixAtMs\.current = null;[^}]*hushLguVoice\(\);/);
  // A position that came behind another app does not count as new.
  assert.match(hook, /fixAtMs\.current = inFront \? nowMs : null;/);
  assert.match(hook, /step\(inFront && isFresh\(\{ fixAtMs: fixAtMs\.current, taskAtMs: lastBackgroundFixAtMs\(\), nowMs \}\)\)/);
  assert.doesNotMatch(hook, /useFocusEffect|useScreenVisible|useIsFocused/, "another tab does not silence it");
  // What was said outlives the page.
  assert.match(hook, /^let ejeepTold = NOTHING_TOLD;$/m);
  assert.match(hook, /^let etrikeTold: readonly ToldPlace\[\] = \[\];$/m);
  assert.match(hook, /setTimeout\(\(\) => setSaid\(null\), SAID_MS\)/);
  assert.equal(SAID_MS, 8_000);
});

test("wiring: the phone's own English voice, only while the switch is on", () => {
  const voice = read("./lgu-voice.ts");
  assert.match(voice, /canSpeak: async \(\) => \(await prepareLguVoice\(\)\) && lguVoiceSwitch\.isOn\(\),/);
  assert.match(voice, /inFront: \(\) => AppState\.currentState === "active",/);
  assert.match(voice, /speak: \(text\) => speakNavigation\(text, "en"\),\s*stop: stopNavigationSpeech,/);
  assert.match(voice, /lguVoiceSwitch\.set\(on\);\s*if \(!on\) hushLguVoice\(\);/);
});

test("wiring: 'Voice' in Profile is a switch, in the LGU app only, and only when the phone can speak", () => {
  const profile = read("../app/(tabs)/profile.tsx");
  assert.match(profile, /\{APP_VARIANT !== "trike" && <LguVoiceRow \/>\}/);
  const row = read("../components/LguVoiceRow.tsx");
  assert.match(row, /if \(!ready\) return null;/);
  assert.match(row, /accessibilityRole="switch"\s*accessibilityLabel="Voice"\s*accessibilityHint="Says when passengers are ahead"\s*accessibilityState=\{\{ checked: on \}\}/);
  assert.match(row, /label="Voice"\s*subtitle="Says when passengers are ahead"/);
});

test("the voice never gets a name, and nothing about it is written to a log", () => {
  for (const file of ["./lgu-voice-core.ts", "./lgu-voice.ts", "../hooks/useLguVoice.ts", "../components/LguVoiceRow.tsx"]) {
    assert.equal(existsSync(new URL(file, import.meta.url)), true, file);
    assert.doesNotMatch(read(file), /passengerName|firstName|console\./, file);
  }
});

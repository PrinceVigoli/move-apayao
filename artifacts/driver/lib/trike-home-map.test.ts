/** The C-trike's map-first Home: strip, main button, the one notice (release 2, D12). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  offlineBlockedMessage,
  queueCardState,
  terminalStrip,
  trikeHomeMain,
  trikeHomeNotice,
  type QueueCardState,
} from "./trike-home";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const terminal = { id: 1, name: "Pudtol Market", distanceM: 1240, insideRadius: false, waitingCount: 2 };
const online = { online: true, terminals: [terminal], queue: { queue: null }, walkUpOpen: false, hasActiveTrip: false };

test("the strip for each state of the terminal card", () => {
  assert.equal(terminalStrip(queueCardState({ ...online, online: false }), false), null);
  assert.deepEqual(terminalStrip(queueCardState(online), false), {
    label: "NEAREST TERMINAL",
    value: "Pudtol Market · 1.2 km",
  });
  // Under 1 km in metres, as in the details.
  assert.equal(
    terminalStrip(queueCardState({ ...online, terminals: [{ ...terminal, distanceM: 610 }] }), false)?.value,
    "Pudtol Market · 610 m",
  );
  assert.deepEqual(
    terminalStrip(
      queueCardState({ ...online, queue: { queue: { terminal, place: 2, waitingCount: 5 } } }),
      false,
    ),
    { label: "IN QUEUE", value: "Pudtol Market · #2 of 5" },
  );
  assert.deepEqual(terminalStrip(queueCardState({ ...online, terminals: [] }), false), {
    label: "NEAREST TERMINAL",
    value: "None open right now",
  });
  // The phone does not know where it is: no distance is made up.
  assert.equal(
    terminalStrip(queueCardState({ ...online, terminals: [{ ...terminal, distanceM: null }] }), false)?.value,
    "Pudtol Market",
  );
  const loading: QueueCardState = { kind: "loading" };
  assert.equal(terminalStrip(loading, false)?.value, "Loading…");
  assert.equal(terminalStrip(loading, true)?.value, "No signal", "nothing is loading without signal");
});

test("the main button: the open trip, then the walk-up, else the online switch", () => {
  assert.equal(trikeHomeMain({ tripId: 7, walkUp: false }), "trip");
  assert.equal(trikeHomeMain({ tripId: 7, walkUp: true }), "trip");
  assert.equal(trikeHomeMain({ tripId: undefined, walkUp: true }), "walk_up");
  assert.equal(trikeHomeMain({ tripId: undefined, walkUp: false }), "switch");
});

test("going offline is blocked with a trip or a walk-up, and the reason shows", () => {
  const quiet = {
    offer: false,
    error: false,
    locationOff: false,
    needsAlwaysLocation: false,
    offlineBlocked: false,
    queueDropped: false,
    isOnline: true,
    positionKnown: true,
  };
  assert.equal(trikeHomeNotice({ ...quiet, offlineBlocked: true }), "offline_blocked");
  assert.match(offlineBlockedMessage({ trip: true, walkUp: false }), /trip before going offline/);
  assert.match(offlineBlockedMessage({ trip: false, walkUp: true }), /walk-up trip before going offline/);

  // One at a time: a ride request first, it lasts 30 seconds.
  const all = {
    offer: true,
    error: true,
    locationOff: true,
    needsAlwaysLocation: true,
    offlineBlocked: true,
    queueDropped: true,
    isOnline: true,
    positionKnown: false,
  };
  assert.equal(trikeHomeNotice(all), "offer");
  assert.equal(trikeHomeNotice({ ...all, offer: false }), "error");
  assert.equal(trikeHomeNotice({ ...all, offer: false, error: false }), "location_off");
  // The settings prompt stays until fixed: it must not hide these.
  assert.equal(trikeHomeNotice({ ...quiet, needsAlwaysLocation: true, offlineBlocked: true }), "offline_blocked");
  assert.equal(trikeHomeNotice({ ...quiet, needsAlwaysLocation: true, queueDropped: true }), "queue_dropped");
  assert.equal(trikeHomeNotice({ ...quiet, needsAlwaysLocation: true }), "always_location");
  // Nothing else to say: whether the phone can ring.
  assert.equal(trikeHomeNotice(quiet), "ring_off");
  // Offline: only a map without the driver on it needs a word.
  assert.equal(trikeHomeNotice({ ...quiet, isOnline: false, positionKnown: false }), "no_position");
  assert.equal(trikeHomeNotice({ ...quiet, isOnline: false }), null);
});

const home = read("../app/(tabs)/index.tsx");
const trike = home.slice(home.indexOf("function OnDemandDriveScreen"));

test("wiring: the C-trike Home is the map-first shell, with its own position and no SOS of its own", () => {
  assert.match(trike, /<DriverMapHome/);
  assert.match(trike, /useHomePosition\(\)/);
  assert.match(trike, /mapPadding=\{padding\}/);
  assert.match(trike, /HOME_NO_POSITION_HINT/);
  assert.doesNotMatch(trike, /<SosButton|<ScrollView/);
  // The chip would cover the buttons here: it is one of the notices.
  assert.match(home, /APP_VARIANT !== "trike" && \(/);
  assert.match(trike, /<LocationSettingsChip/);
});

test("wiring: the pill opens Earnings, or loads again after a failure", () => {
  assert.match(trike, /earningsPill\(/);
  assert.match(trike, /pill\.retry \? \(\) => void refetchEarnings\(\) : openEarnings/);
  // Loading after a tap on "Couldn't load" is not still "Couldn't load".
  assert.match(trike, /isError && !earningsFetching/);
});

test("wiring: continue, finish walk-up and walk-up are one tap from Home", () => {
  assert.match(trike, /title="Continue active trip"/);
  assert.match(trike, /title="Finish walk-up"/);
  assert.match(trike, /"Go online"/);
  assert.match(trike, /"Start receiving ride requests"/);
  assert.match(trike, /<WalkUpButton/);
  assert.match(trike, /New ride request · \$\{offerSeconds\} s/);
  assert.match(trike, /title="View"/);
  // The switch itself stays in reach in the details while other work has the main button.
  assert.match(trike, /main !== "switch" && onlineButton/);
  assert.match(trike, /offerPath\(incoming\.id\)/);
});

test("wiring: both phone-settings prompts can be found in the details", () => {
  const details = trike.slice(trike.indexOf("const details = ("), trike.indexOf("return ("));
  assert.match(details, /<AlwaysLocationNotice/);
  assert.match(details, /\{isOnline && <RingOffNotice /);
});

test("wiring: the queue and walk-up rules moved into the hook unchanged", () => {
  const hook = read("../hooks/useTrikeTerminal.ts");
  for (const key of ["join", "leave", "walkup-start", "walkup-finish", "walkup-cancel"]) {
    assert.match(hook, new RegExp(`flight\\.run\\("${key}"`), key);
  }
  assert.match(hook, /walkUpRequestKey\(startKey\.current, passengers\)/);
  assert.match(hook, /refetchInterval: isOnline \? QUEUE_POLL_MS : false/);
  assert.match(hook, /useSessionData\(walkUpQuery, true\)/);
  assert.match(hook, /getGetMyEarningsQueryKey\(\)/);
  const views = read("../components/TrikeTerminalPanel.tsx");
  assert.doesNotMatch(views, /useQueryClient|mutateAsync/);
  assert.match(views, /title="Join queue"/);
  assert.match(views, /onPress=\{terminal\.leaveQueue\}/);
});

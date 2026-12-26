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
  walkUpEnded,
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

test("at a terminal and free to join, the card says so with the line there", () => {
  const here = { ...terminal, distanceM: 40, insideRadius: true };
  assert.deepEqual(terminalStrip(queueCardState({ ...online, terminals: [here] }), false), {
    label: "NEAREST TERMINAL",
    value: "You are at Pudtol Market · 2 drivers in line",
  });
  assert.equal(
    terminalStrip(queueCardState({ ...online, terminals: [{ ...here, waitingCount: 0 }] }), false)?.value,
    "You are at Pudtol Market · No drivers in line",
  );
  // There, but not free to join: as everywhere else.
  for (const busy of [{ walkUpOpen: true }, { walkUpOpen: undefined }, { hasActiveTrip: true }]) {
    assert.equal(
      terminalStrip(queueCardState({ ...online, terminals: [here], ...busy }), false)?.value,
      "Pudtol Market · 40 m",
    );
  }
});

test("wiring: Join queue on the card is the one from the details; a tap beside it still opens them", () => {
  const views = read("../components/TrikeTerminalPanel.tsx");
  const strips = views.slice(views.indexOf("export function terminalStrips"), views.indexOf("/** Beside the online switch"));
  // Only where it can be used.
  assert.match(strips, /card\.kind === "nearest" && card\.canJoin\s*\? \{\s*title: "Join queue",\s*onPress: \(\) => void terminal\.joinQueue\(card\.terminal\.id\),\s*loading: terminal\.joining,/);
  assert.match(strips, /\[\{ key: "terminal", \.\.\.strip, onPress, action \}\]/);

  const shell = read("../components/home/DriverMapHome.tsx");
  const strip = shell.slice(shell.indexOf("function Strip("), shell.indexOf("const floating = {"));
  // Not one inside the other: a screen reader would find only the outer one.
  assert.match(strip, /action \? styles\.stripUnder : styles\.strip,/);
  assert.match(strip, /\{action \? null : words\}\s*<\/Pressable>\s*\);\s*if \(!action\) return card;/);
  assert.match(
    strip,
    /\{card\}\s*<View\s+pointerEvents="none"\s+accessibilityElementsHidden\s+importantForAccessibility="no-hide-descendants"[^>]*>\s*\{words\}\s*<\/View>\s*<Button \{\.\.\.action\} wrap style=\{styles\.stripButton\} \/>/,
  );
});

test("wiring: the details list the other terminals under the nearest one, or nothing", () => {
  assert.match(trike, /<TrikeTerminalDetails terminal=\{terminal\} offline=\{noSignal\} \/>\s*<OtherTerminals terminal=\{terminal\} \/>/);
  const views = read("../components/TrikeTerminalPanel.tsx");
  const others = views.slice(views.indexOf("function OtherTerminals"), views.indexOf("/** The passenger count picker"));
  assert.match(others, /if \(card\.kind !== "nearest" \|\| card\.others\.length === 0\) return null;/);
  assert.match(others, /accessibilityRole="header"[^>]*>Other terminals<\/Text>/);
  assert.match(others, /\{terminalLine\(terminal\)\}/);
  assert.match(others, /accessible\s+accessibilityLabel=/);
  assert.doesNotMatch(views, / waiting\b`?\}?\s*<\/Text>/);
  assert.match(views, /· \{driversInLine\(card\.terminal\.waitingCount\)\}/);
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
    paid: false,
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
    paid: true,
    error: true,
    locationOff: true,
    needsAlwaysLocation: true,
    offlineBlocked: true,
    queueDropped: true,
    isOnline: true,
    positionKnown: false,
  };
  assert.equal(trikeHomeNotice(all), "offer");
  // The fare just received, for some seconds.
  assert.equal(trikeHomeNotice({ ...all, offer: false }), "paid");
  assert.equal(trikeHomeNotice({ ...all, offer: false, paid: false }), "error");
  assert.equal(trikeHomeNotice({ ...all, offer: false, paid: false, error: false }), "location_off");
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
  assert.doesNotMatch(trike, /<WithLocationChip/);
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
  assert.match(trike, /<WalkUpButton/);
  assert.match(trike, /New ride request · \$\{offerSeconds\} s/);
  assert.match(trike, /title="View"/);
  // The switch itself stays in reach in the details while other work has the main button.
  assert.match(trike, /main !== "switch" && onlineButton/);
});

test("wiring: the online button says what is happening, for the eye and for the screen reader", () => {
  const line = trike.slice(trike.indexOf("onlineButtonLine({"), trike.indexOf("const onlineButton ="));
  for (const input of [
    /busy: toggling,/,
    /\bon,/,
    /\bisOnline,/,
    /workOpen: tripOpen \|\| walkUpOpen,/,
    // Also while the page about Location waits for the end of a ride or an SOS.
    /locationOff: gate\.locationOff,/,
    /\bnoSignal,/,
  ]) {
    assert.match(line, input);
  }
  assert.match(trike, /subtitle=\{line \?\? undefined\}/);
  assert.match(trike, /a11yLabel=\{\["Online for ride requests", line\]\.filter\(Boolean\)\.join\("\. "\)\}/);
  assert.match(trike, /besideButton=\{terminal\.walkUpOffered\}/);
});

test("wiring: only a driver in a terminal line is asked before going offline, and never over a ride request", () => {
  const toggle = trike.slice(trike.indexOf("const toggle = () => {"), trike.indexOf("const main ="));
  assert.match(
    toggle,
    /if \(offlineBlocked\) return;\s*if \(!on\) void goOnline\(\);\s*else if \(terminal\.card\.kind === "queued"\) setAsked\(true\);\s*else void goOffline\(\);/,
  );
  assert.match(
    trike,
    /goOfflineQuestion\(\{\s*asked,\s*canEnd: on && !offlineBlocked,\s*request: notice === "offer",\s*inFront: useScreenVisible\(\),\s*card: terminal\.card,\s*\}\)/,
  );
  // What closed by itself stays closed, also when the request is over.
  assert.match(trike, /if \(asked && question === null\) setAsked\(false\);\s*\}, \[asked, question\]\);/);
  // It cannot be asked over a request, so then the switch waits.
  assert.match(trike, /disabled=\{toggling \|\| offlineBlocked \|\| \(terminal\.card\.kind === "queued" && notice === "offer"\)\}/);
  const sheet = trike.slice(trike.indexOf("<QuestionSheet"));
  assert.match(sheet, /visible=\{question !== null\}\s*title="Go offline\?"\s*body=\{question \?\? ""\}\s*keepTitle="Stay online"\s*endTitle="Go offline"/);
  // It comes where the switch is: the second half of a double tap must neither answer it nor ask it again.
  assert.match(trike, /const press = useTouchGuard\(String\(question !== null\)\);/);
  assert.match(trike, /onPress=\{press\(toggle\)\}/);
  assert.match(sheet, /onKeep=\{press\(\(\) => setAsked\(false\)\)\}\s*onEnd=\{press\(\(\) => \{\s*setAsked\(false\);\s*void goOffline\(\);\s*\}\)\}/);
});

test("wiring: both phone-settings prompts can be found in the details", () => {
  const details = trike.slice(trike.indexOf("const details = ("), trike.indexOf("return ("));
  assert.match(details, /<AlwaysLocationNotice/);
  assert.match(details, /\{isOnline && <RingOffNotice /);
});

test("a walk-up that ended, here or elsewhere, is noticed once", () => {
  assert.equal(walkUpEnded(null, null), false);
  assert.equal(walkUpEnded(null, 7), false, "just started");
  assert.equal(walkUpEnded(7, 7), false);
  assert.equal(walkUpEnded(7, undefined), false, "not known yet");
  assert.equal(walkUpEnded(7, null), true, "finished, cancelled, or closed by a request whose answer was lost");
  assert.equal(walkUpEnded(7, 8), true);
});

test("wiring: an ended walk-up drops its typed fare and loads the earnings again", () => {
  const hook = read("../hooks/useTrikeTerminal.ts");
  const effect = hook.slice(hook.indexOf("walkUpEnded(lastWalkUpId.current"), hook.indexOf("[openWalkUpId, queryClient]"));
  assert.match(effect, /setFareOpen\(false\)/);
  assert.match(effect, /setFareText\(""\)/);
  assert.match(effect, /getGetEarningsQueryKey\(\)/);
  assert.match(effect, /getGetMyEarningsQueryKey\(\)/);
});

test("wiring: the details say why the switch is blocked, and never load without signal", () => {
  const details = trike.slice(trike.indexOf("const details = ("), trike.indexOf("return ("));
  assert.match(details, /offlineBlocked && \([\s\S]*?\{blockedText\}/);
  assert.match(details, /<TrikeTerminalDetails terminal=\{terminal\} offline=\{noSignal\} \/>/);
  const views = read("../components/TrikeTerminalPanel.tsx");
  assert.match(views, /card\.kind === "loading" \? \(\s*offline \? \(/);
});

test("wiring: a double tap opens one trip screen", () => {
  const open = trike.slice(trike.indexOf("const openTrip ="), trike.indexOf("const myVehicle"));
  assert.match(open, /if \(now - tripOpenedAt\.current < 1500\) return;/);
  assert.match(trike, /openTrip\(incoming\.id\)/);
  assert.match(trike, /openTrip\(active\.id\)/);
  assert.equal(trike.split("offerPath(").length - 1, 1, "every way to a trip goes through the guard");
  assert.doesNotMatch(trike, /router\.push\(`\/trip/);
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

test("wiring: the terminals are read every 30 s, not at every turn of the wheel", () => {
  const hook = read("../hooks/useTrikeTerminal.ts");
  // One key wherever the phone is; the phone works the distances out itself.
  assert.match(
    hook,
    /useListDriverTerminals\(undefined, \{\s*query: \{\s*queryKey: getListDriverTerminalsQueryKey\(\),\s*enabled: isOnline && queue\?\.queue === null,\s*refetchInterval: TERMINALS_POLL_MS,\s*\},\s*\}\);/,
  );
  assert.match(hook, /terminals: terminalsFrom\(terminals, location\),/);
});

test("wiring: the walk-up is asked for every 60 s, off duty every 15 s, when Home comes in front and after every own action", () => {
  const hook = read("../hooks/useTrikeTerminal.ts");
  assert.match(hook, /queryKey: walkUpKey, refetchInterval: \(query\) => walkUpPollMs\(query\.state\.status, isOnline\)/);
  assert.match(hook, /useRefetchOnReturn\(\(\) => walkUpQuery\.refetch\(\{ cancelRefetch: false \}\)\);/);
  // The server's answer shows at once, and the next question stops one from before it.
  const keep = hook.slice(hook.indexOf("const keepWalkUp ="), hook.indexOf("// --- Actions"));
  assert.match(keep, /setQueryData<CurrentWalkUpTripResponse>\(walkUpKey, \{ walkUp \}\);\s*void walkUpQuery\.refetch\(\);/);
  assert.equal(hook.match(/setQueryData<CurrentWalkUpTripResponse>/g)?.length, 1);
  assert.equal(hook.match(/\bkeepWalkUp\(null\);/g)?.length, 2, "finished, cancelled");
  // No answer came: did the server take it?
  const start = hook.slice(hook.indexOf('flight.run("walkup-start"'), hook.indexOf("// Finish with fare entry"));
  assert.match(start, /walkUpKeyAfter\(key, "unknown"\);\s*void walkUpQuery\.refetch\(\);/);
  const failed = hook.slice(hook.indexOf("const afterClose ="), hook.indexOf("const finish ="));
  assert.match(failed, /=> \{\s*const asked = walkUpQuery\.refetch\(\);\s*if \(isConflict\(e\) \|\| httpStatus\(e\) === 404\) \{\s*const fresh = await asked;/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTIVE_WORK_MARKER_MAX_AGE_MS,
  KEEPALIVE_AFTER_MS,
  activeWorkLocationWanted,
  activeWorkMarkerLive,
  keepaliveFixMaySend,
  locationModeFor,
  locationOptionsFor,
  needsLocationRestart,
  positionIsLate,
  preciseLocationWanted,
  stationaryKeepaliveDue,
  taskTickAction,
} from "./location-mode";
import { NO_ACTIVE_WORK } from "./driver-gates";

// Final review B-I1: active work is its own location reason (rule 15).
test("activeWorkLocationWanted: a trip, run or walk-up holds the task; unknown keeps what is held", () => {
  const base = { signedIn: true, suspended: false };
  assert.equal(activeWorkLocationWanted({ ...base, work: NO_ACTIVE_WORK }), false);
  for (const kind of ["trip", "run", "walkUp"] as const) {
    assert.equal(activeWorkLocationWanted({ ...base, work: { ...NO_ACTIVE_WORK, [kind]: true } }), true, kind);
  }
  // An SOS has its own reason.
  assert.equal(activeWorkLocationWanted({ ...base, work: { ...NO_ACTIVE_WORK, sos: true } }), false);
  assert.equal(activeWorkLocationWanted({ ...base, work: "unknown" }), null);
  assert.equal(activeWorkLocationWanted({ signedIn: false, suspended: false, work: { ...NO_ACTIVE_WORK, trip: true } }), false);
  assert.equal(activeWorkLocationWanted({ signedIn: true, suspended: true, work: { ...NO_ACTIVE_WORK, trip: true } }), false);
});

test("taskTickAction: a saved or held active-work reason keeps the pings after going offline", () => {
  const off = { sosOpen: false, shiftSaved: false, shiftHeldHere: false };
  assert.equal(taskTickAction(off), "stop");
  assert.equal(taskTickAction({ ...off, activeWorkSaved: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, activeWorkHeldHere: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, sosOpen: true, activeWorkSaved: true }), "dispatch");
  assert.equal(taskTickAction({ ...off, sosOpen: true }), "sos_only");
});

test("activeWorkMarkerLive: honoured for 3 hours, never for junk or a future time", () => {
  const now = 1_800_000_000_000;
  assert.equal(activeWorkMarkerLive(null, now), false);
  assert.equal(activeWorkMarkerLive("abc", now), false);
  assert.equal(activeWorkMarkerLive(String(now - 1000), now), true);
  assert.equal(activeWorkMarkerLive(String(now - ACTIVE_WORK_MARKER_MAX_AGE_MS), now), true);
  assert.equal(activeWorkMarkerLive(String(now - ACTIVE_WORK_MARKER_MAX_AGE_MS - 1), now), false);
  assert.equal(activeWorkMarkerLive(String(now + 60_000), now), false);
});

test("wiring: go-offline keeps the trail for active work, the Home toggle is blocked, the foreground path queues", () => {
  const ctx = readFileSync(new URL("../contexts/DriverStatusContext.tsx", import.meta.url), "utf8");
  assert.match(ctx, /stopBroadcasting\(\{ keepForActiveWork: true \}\)/);
  assert.match(ctx, /setActiveWorkLocationReason\(activeWorkWanted\)/);
  // Race review B5: the foreground watch queues, sends, then flushes.
  assert.match(ctx, /enqueuePoints\(\[point\]\)[\s\S]{0,120}\.then\(\(\) => sendLivePosition\(point\)\)\s*\.then\(\(\) => flushLocationQueue\(\)\)/);
  const task = readFileSync(new URL("./location-task.ts", import.meta.url), "utf8");
  assert.match(task, /activeWorkSaved: await activeWorkSaved\(\)/);
  assert.match(task, /activeWorkHeldHere: reasons\.has\("activeWork"\)/);
  const home = readFileSync(new URL("../app/(tabs)/index.tsx", import.meta.url), "utf8");
  // More reasons may follow, never instead of these two.
  assert.match(home, /disabled=\{toggling \|\| offlineBlocked( \|\| [^}]+)?\}/);
});

test("wiring: updates that began with Location off ask for positions once it is on", () => {
  // expo-location then runs them without asking Google, and nobody asks later: after an SOS held with Location
  // off the office got no place from a locked phone, also when the driver had turned Location on.
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const task = read("./location-task.ts");
  const start = task.match(/async function startUpdates\(\)[\s\S]*?\n\}\n/)?.[0] ?? "";
  // Looked at before the start: Location coming on in between means asked twice, not never.
  assert.match(
    start,
    /^async function startUpdates\(\): Promise<void> \{\s*const locationOn = \(await Location\.hasServicesEnabledAsync\(\)\.catch\(\(\) => null\)\) !== false;/,
  );
  assert.match(start, /startedSosOnly = sosOnly;\s*startedUnasked = !locationOn;\s*if \(startedUnasked\) lookAgain\(\);\n\}\n$/);
  const again = task.match(/export function askForPositionsAgain\(\)[\s\S]*?\n\}\n/)?.[0] ?? "";
  assert.match(again, /if \(!startedUnasked\) return;[\s\S]*?if \(!running\) return;[\s\S]*?\n {4}await startUpdates\(\);/);
  // Never stopped first: a start that Android refuses (the app is not in front) must leave the updates as they are.
  assert.doesNotMatch(again, /stopLocationUpdatesAsync/);
  // At every check that finds Location on: at each return to the app, and every 30 s.
  assert.match(
    read("../hooks/useLocationGateCheck.ts"),
    /return null;\s*(\/\/[^\n]*\s*)?if \(locationGateState\(next\) === "ok"\) \{\s*askForPositionsAgain\(\)\.catch\(/,
  );
  // And by itself every second while Location is off: the quick panel pauses nothing, so nobody tells when it comes on,
  // and a driver who locks the phone seconds later must be found.
  assert.match(
    task,
    /function lookAgain\(\): void \{\s*clearTimeout\(look\);\s*look = setTimeout\(\(\) => void askForPositionsAgain\(\)\.catch\(\(\) => undefined\), 1_000\);\s*\}/,
  );
  // Still off: looked at again, nothing started.
  assert.match(
    again,
    /if \(!running\) return;\s*(\/\/[^\n]*\s*)?if \(\(await Location\.hasServicesEnabledAsync\(\)\.catch\(\(\) => null\)\) === false\) return lookAgain\(\);\s*await startUpdates\(\);/,
  );
});

test("locationOptionsFor: precise is BestForNavigation on the 5 s timer with no distance interval", () => {
  // Fix round 1 (I1): a distance interval would stop updates while a vehicle
  // stands still (e-jeep boarding, long stops, a trike waiting at pickup).
  assert.deepEqual(locationOptionsFor("precise"), {
    accuracy: "bestForNavigation",
    timeInterval: 5000,
    distanceInterval: 0,
  });
});

test("locationOptionsFor: every mode reports on a timer (stationary vehicles stay fresh)", () => {
  for (const mode of ["precise", "run", "idle"] as const) {
    assert.equal(locationOptionsFor(mode).distanceInterval, 0, mode);
  }
});

test("locationOptionsFor: normal cadences are unchanged (battery)", () => {
  assert.deepEqual(locationOptionsFor("run"), { accuracy: "high", timeInterval: 5000, distanceInterval: 0 });
  assert.deepEqual(locationOptionsFor("idle"), { accuracy: "high", timeInterval: 15000, distanceInterval: 0 });
});

test("locationModeFor: precise wins over the cadence, otherwise the cadence", () => {
  assert.equal(locationModeFor({ cadence: "run", precise: true }), "precise");
  assert.equal(locationModeFor({ cadence: "idle", precise: true }), "precise");
  assert.equal(locationModeFor({ cadence: "run", precise: false }), "run");
  assert.equal(locationModeFor({ cadence: "idle", precise: false }), "idle");
});

test("preciseLocationWanted: only signed in and online, with active work known from this session", () => {
  const on = { signedIn: true, online: true };
  const trip = { ...NO_ACTIVE_WORK, trip: true };
  assert.equal(preciseLocationWanted({ ...on, work: trip }), true, "trip accepted, arrived or in_progress");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, run: true } }), true, "run boarding/on_route");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, walkUp: true } }), true, "open walk-up");
  assert.equal(preciseLocationWanted({ ...on, work: { ...NO_ACTIVE_WORK, sos: true } }), false, "SOS alone keeps the normal cadence");
  assert.equal(preciseLocationWanted({ ...on, work: NO_ACTIVE_WORK }), false, "online without a trip");
  assert.equal(preciseLocationWanted({ ...on, work: "unknown" }), false, "never on a guess");
  assert.equal(preciseLocationWanted({ ...on, signedIn: false, work: trip }), false, "signed out");
  assert.equal(preciseLocationWanted({ ...on, online: false, work: trip }), false, "offline");
});

test("needsLocationRestart: only a running task in another mode restarts (idempotent)", () => {
  assert.equal(needsLocationRestart({ running: false, startedMode: null, desired: "precise" }), false, "never starts on its own");
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "precise" }), false);
  assert.equal(needsLocationRestart({ running: true, startedMode: "run", desired: "precise" }), true);
  assert.equal(needsLocationRestart({ running: true, startedMode: "precise", desired: "run" }), true);
  assert.equal(needsLocationRestart({ running: true, startedMode: "idle", desired: "run" }), true);
  // Running but started by an earlier process (mode unknown): restart once so
  // the options are known.
  assert.equal(needsLocationRestart({ running: true, startedMode: null, desired: "run" }), true);
});

test("stationaryKeepaliveDue: after 45 s without a fix", () => {
  const now = 1_000_000;
  assert.equal(KEEPALIVE_AFTER_MS, 45_000);
  const due = (...sentAtMs: (number | null)[]) => stationaryKeepaliveDue({ sentAtMs, nowMs: now });
  assert.equal(due(null, null), true);
  assert.equal(due(now - 45_001, null), true);
  assert.equal(due(null, now - 45_000), false);
  assert.equal(due(now - 60_000, now - 10_000), false, "the newer of the two counts");
  assert.equal(due(now - 10_000, now - 60_000), false);
  // The phone's clock was an hour ahead and was put right: what was sent before lies in the future.
  assert.equal(due(now + 3_600_000, now + 3_500_000), true, "not silent for an hour");
  assert.equal(due(now + 3_600_000, now - 10_000), false, "and then every 45 s again, not at every look");
});

test("wiring: a driver who stands and waits for a ride goes on sending, not only during one", () => {
  // Without "Allow all the time" the open app's own watch waits for 10 metres: after 3 minutes at the terminal
  // the server offered such a driver no ride any more, while the page said "Online".
  const ctx = readFileSync(new URL("../contexts/DriverStatusContext.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const backstop = ctx.match(/useEffect\(\(\) => \{\n {4}if \(!isOnline\) return;\n {4}let inFlight = false;[\s\S]*?\n {2}\}, \[isOnline, precise\]\);/)?.[0] ?? "";
  assert.match(backstop, /const sentAtMs = \[lastBackgroundFixAtMs\(\), lastForegroundSentAtRef\.current\];\s*if \(!stationaryKeepaliveDue\(\{ sentAtMs, nowMs: Date\.now\(\) \}\)\) return;/);
  assert.match(backstop, /if \(point\) void sendLivePosition\(point\);/);
  assert.match(backstop, /mayShowUserSettingsDialog: false/);
  assert.match(backstop, /\}, 15_000\);/);
});

test("positionIsLate: one that waited on the phone, not one of a clock that was put right", () => {
  const now = 10_000_000;
  const late = (takenAgo: number, newestAgo: number | null) =>
    positionIsLate({ takenAtMs: now - takenAgo, newestAtMs: newestAgo === null ? null : now - newestAgo, nowMs: now, lastWasLate: false });
  assert.equal(late(300_000, 2_000), true, "five minutes old, after one of just now");
  assert.equal(late(0, 5_000), false, "the next one");
  assert.equal(late(300_000, null), false, "the first one at all: better than none");
  assert.equal(late(300_000, 305_000), false, "old, but still the newest (the phone's clock is ahead of the satellites)");
  assert.equal(late(6_000, 2_000), false, "two that changed places on the way: no matter");
  // The clock was an hour ahead and was put right: every later one has an earlier time than the newest sent.
  assert.equal(late(0, -3_600_000), false);
  assert.equal(late(4_000, -3_600_000), false);
});

test("keepaliveFixMaySend: a fix landing after offline, sign-out or cleanup is dropped", () => {
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: true, online: true }), true);
  assert.equal(keepaliveFixMaySend({ cancelled: true, signedIn: true, online: true }), false, "asked again meanwhile, or unmounted");
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: false, online: true }), false, "signed out");
  assert.equal(keepaliveFixMaySend({ cancelled: false, signedIn: true, online: false }), false, "went offline");
});

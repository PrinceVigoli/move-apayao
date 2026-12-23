import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVE_RUN_STATUSES,
  DRIVER_GATE_ORDER,
  activeWorkFrom,
  deriveActiveWork,
  NO_ACTIVE_WORK,
  hasActiveWork,
  newWorkBlockedMessage,
  resolveDriverGate,
  withSosWork,
  type DriverGateState,
} from "./driver-gates";
import { readFileSync } from "node:fs";
import { nextSessionLatch, sessionData } from "./session-latch";
import { needsReconsent } from "./legal-versions";

// Task 36 / final review B minor 2: blocksNewWork is enforced.
test("newWorkBlockedMessage: a gate deferred by active work blocks new work; no gate allows it", () => {
  const trip = { ...NO_ACTIVE_WORK, trip: true };
  assert.equal(newWorkBlockedMessage(resolveDriverGate({ wrongApp: false, needsReconsent: false, activeWork: trip })), null);
  const reconsent = resolveDriverGate({ wrongApp: false, needsReconsent: true, activeWork: trip });
  assert.equal(reconsent.deferred, true);
  assert.match(newWorkBlockedMessage(reconsent) ?? "", /terms/);
  const town = resolveDriverGate({ wrongApp: false, needsReconsent: false, needsMunicipality: true, activeWork: trip });
  assert.match(newWorkBlockedMessage(town) ?? "", /municipality/);
});

test("wiring: go-online, offer accept and run start check newWorkBlockedMessage", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../contexts/DriverStatusContext.tsx"), /newWorkBlockedMessage\(decision\)/);
  assert.match(read("../app/trip/[id].tsx"), /const blocked = newWorkBlockedMessage\(gate\)/);
  assert.match(read("../components/FixedLoopOperatorPanel.tsx"), /if \(action === "boarding"\) \{\s*const blocked = newWorkBlockedMessage\(gate\)/);
});

const base: DriverGateState = {
  wrongApp: false,
  needsReconsent: false,
  activeWork: NO_ACTIVE_WORK,
};

const NONE = { gate: null, deferred: false, blocksNewWork: false, stopsBroadcasting: false };
const SCREEN = (gate: string) => ({ gate, deferred: false, blocksNewWork: true, stopsBroadcasting: true });
const BANNER = (gate: string) => ({ gate, deferred: true, blocksNewWork: true, stopsBroadcasting: false });

test("e-trike mode: active work is never unknown; gates are full screen unless an SOS is open", () => {
  const work = deriveActiveWork({ isDriver: true, variant: "etrike" });
  assert.deepEqual(work, NO_ACTIVE_WORK);
  assert.deepEqual(deriveActiveWork({ isDriver: true, variant: "etrike", runLists: [undefined] }), NO_ACTIVE_WORK);
  assert.deepEqual(resolveDriverGate({ ...base, needsReconsent: true, activeWork: work }), SCREEN("reconsent"));
  assert.deepEqual(resolveDriverGate({ ...base, locationOff: true, activeWork: work }), SCREEN("location"));
  assert.deepEqual(resolveDriverGate({ ...base, needsReconsent: true, activeWork: withSosWork(work, true) }), BANNER("reconsent"));
});

test("wiring: the gate context derives the mode and only the e-jeep mode reads runs", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const ctx = read("../contexts/DriverGateContext.tsx");
  assert.match(ctx, /driverModeFor\(APP_VARIANT, profileData\?\.driverProfile\?\.serviceClass\)/);
  assert.match(ctx, /const runsOn = enabled && isDriver && variant === "ejeep"/);
  // The mode's variant must reach deriveActiveWork, or e-trike stays "unknown" forever (Review Focus 5).
  assert.match(ctx, /useDriverActiveWork\([^)]*variant\)/);
  assert.match(ctx, /deriveActiveWork\(\{\s*isDriver,\s*variant,/);
  assert.doesNotMatch(ctx, /isTrike \? "trike" : "ejeep"/);
  assert.match(read("../app/_layout.tsx"), /FixedLoopLiveProvider enabled=\{isAuthenticated && APP_VARIANT === "ejeep" && gate\.mode !== "etrike"\}/);
  // null (profile not loaded yet, e.g. an offline cold start) keeps today's card and its saved data.
  assert.match(read("../components/WorkSummaryCard.tsx"), /if \(APP_VARIANT !== "ejeep" \|\| mode === "etrike"\) return null;/);
});

test("gate order is fixed: wrong_app, reconsent, municipality, location", () => {
  assert.deepEqual(DRIVER_GATE_ORDER, ["wrong_app", "reconsent", "municipality", "location"]);
});

test("resolveDriverGate table", () => {
  const cases: { name: string; state: DriverGateState; want: object }[] = [
    { name: "nothing pending", state: base, want: NONE },
    { name: "nothing pending with active work", state: { ...base, activeWork: { ...NO_ACTIVE_WORK, trip: true } }, want: NONE },
    { name: "wrong app, idle", state: { ...base, wrongApp: true }, want: SCREEN("wrong_app") },
    { name: "wrong app is never deferred, even mid-run", state: { ...base, wrongApp: true, activeWork: { ...NO_ACTIVE_WORK, run: true } }, want: SCREEN("wrong_app") },
    { name: "wrong app beats re-consent", state: { ...base, wrongApp: true, needsReconsent: true }, want: SCREEN("wrong_app") },
    { name: "re-consent, idle -> full screen, stops broadcasting", state: { ...base, needsReconsent: true }, want: SCREEN("reconsent") },
    { name: "re-consent + in_progress trip -> banner, keep broadcasting", state: { ...base, needsReconsent: true, activeWork: { ...NO_ACTIVE_WORK, trip: true } }, want: BANNER("reconsent") },
    { name: "re-consent + run on_route -> banner", state: { ...base, needsReconsent: true, activeWork: { ...NO_ACTIVE_WORK, run: true } }, want: BANNER("reconsent") },
    { name: "re-consent + open walk-up -> banner", state: { ...base, needsReconsent: true, activeWork: { ...NO_ACTIVE_WORK, walkUp: true } }, want: BANNER("reconsent") },
    { name: "re-consent + open SOS -> banner", state: { ...base, needsReconsent: true, activeWork: { ...NO_ACTIVE_WORK, sos: true } }, want: BANNER("reconsent") },
    { name: "re-consent + active work not yet known -> banner (never cut a trip on a guess)", state: { ...base, needsReconsent: true, activeWork: "unknown" }, want: BANNER("reconsent") },
    { name: "re-consent beats municipality", state: { ...base, needsReconsent: true, needsMunicipality: true }, want: SCREEN("reconsent") },
    { name: "municipality, idle", state: { ...base, needsMunicipality: true }, want: SCREEN("municipality") },
    { name: "municipality beats location", state: { ...base, needsMunicipality: true, locationOff: true }, want: SCREEN("municipality") },
    { name: "location lost, idle", state: { ...base, locationOff: true }, want: SCREEN("location") },
    { name: "location lost + SOS open -> banner", state: { ...base, locationOff: true, activeWork: { ...NO_ACTIVE_WORK, sos: true } }, want: BANNER("location") },
    { name: "location lost + trip -> banner", state: { ...base, locationOff: true, activeWork: { ...NO_ACTIVE_WORK, trip: true } }, want: BANNER("location") },
    { name: "deferred re-consent still reported before a later gate", state: { ...base, needsReconsent: true, locationOff: true, activeWork: { ...NO_ACTIVE_WORK, trip: true } }, want: BANNER("reconsent") },
  ];
  for (const c of cases) {
    assert.deepEqual(resolveDriverGate(c.state), c.want, c.name);
  }
});

test("the gate applies once the work ends", () => {
  const during = resolveDriverGate({ ...base, needsReconsent: true, activeWork: { ...NO_ACTIVE_WORK, trip: true } });
  const after = resolveDriverGate({ ...base, needsReconsent: true, activeWork: NO_ACTIVE_WORK });
  assert.equal(during.stopsBroadcasting, false);
  assert.equal(after.stopsBroadcasting, true);
  assert.equal(after.deferred, false);
});

test("activeWorkFrom: trips from accepted to in_progress, runs boarding or on_route", () => {
  const trips = (status: string) => ({ trips: [{ status: "completed" }, { status }] });
  for (const s of ["accepted", "arrived", "in_progress"]) assert.equal(activeWorkFrom(trips(s)).trip, true, s);
  for (const s of ["requested", "matched", "completing", "completed", "cancelled"]) {
    assert.equal(activeWorkFrom(trips(s)).trip, false, s);
  }
  for (const s of ["boarding", "on_route"]) assert.equal(activeWorkFrom({ runs: [{ status: s }] }).run, true, s);
  for (const s of ["scheduled", "completed", "cancelled"]) {
    assert.equal(activeWorkFrom({ runs: [{ status: s }] }).run, false, s);
  }
  assert.deepEqual(activeWorkFrom({}), NO_ACTIVE_WORK);
});

test("client run set mirrors the server RUN_ACTIVE", async () => {
  const { RUN_ACTIVE } = await import("../../api-server/src/lib/run-status");
  assert.deepEqual([...ACTIVE_RUN_STATUSES].sort(), [...RUN_ACTIVE].sort());
});

test("deriveActiveWork", () => {
  assert.deepEqual(deriveActiveWork({ isDriver: false, variant: "trike" }), NO_ACTIVE_WORK);
  assert.equal(deriveActiveWork({ isDriver: true, variant: "trike" }), "unknown");
  const trip = deriveActiveWork({
    isDriver: true,
    variant: "trike",
    trips: [{ status: "in_progress" }],
    walkUp: { walkUp: null },
  });
  assert.equal(trip !== "unknown" && trip.trip, true);
  assert.equal(deriveActiveWork({ isDriver: true, variant: "ejeep", runLists: [[], undefined] }), "unknown");
  // A run from yesterday's service date still on the road after midnight.
  const overnight = deriveActiveWork({
    isDriver: true,
    variant: "ejeep",
    runLists: [[{ status: "scheduled" }], [{ status: "on_route" }]],
  });
  assert.equal(overnight !== "unknown" && overnight.run, true);
});

// Q24 / final review B-I1: an open walk-up is active work for the trike app.
test("deriveActiveWork: the trike walk-up", () => {
  const trike = { isDriver: true, variant: "trike" as const };
  // Never a gate on a guess: both the trips and the walk-up must be known.
  assert.equal(deriveActiveWork({ ...trike, trips: [] }), "unknown");
  assert.equal(deriveActiveWork({ ...trike, walkUp: { walkUp: null } }), "unknown");
  assert.deepEqual(deriveActiveWork({ ...trike, trips: [], walkUp: { walkUp: null } }), NO_ACTIVE_WORK);
  const open = deriveActiveWork({ ...trike, trips: [], walkUp: { walkUp: { id: 7 } } });
  assert.equal(open !== "unknown" && open.walkUp, true);
  assert.equal(open !== "unknown" && open.trip, false);
  assert.equal(hasActiveWork(open), true);
  const both = deriveActiveWork({
    ...trike,
    trips: [{ status: "in_progress" }],
    walkUp: { walkUp: { id: 7 } },
  });
  assert.equal(both !== "unknown" && both.trip, true);
  assert.equal(both !== "unknown" && both.walkUp, true);
  // E-jeep has no walk-up: a value passed is ignored.
  const ejeep = deriveActiveWork({
    isDriver: true,
    variant: "ejeep",
    runLists: [[], []],
    walkUp: { walkUp: { id: 7 } },
  });
  assert.deepEqual(ejeep, NO_ACTIVE_WORK);
  assert.deepEqual(
    deriveActiveWork({ isDriver: false, variant: "trike", trips: [], walkUp: { walkUp: { id: 7 } } }),
    NO_ACTIVE_WORK,
  );
});

test("wiring: the gate provider feeds the current walk-up into the active work", () => {
  const src = readFileSync(new URL("../contexts/DriverGateContext.tsx", import.meta.url), "utf8");
  assert.match(src, /useGetCurrentWalkUpTrip/);
  assert.match(src, /getGetCurrentWalkUpTripQueryKey\(\)/);
  assert.match(src, /walkUp: walkUpData/);
});

test("a failed refetch after success keeps the re-consent gate up (latched inputs)", () => {
  const profile = { user: { termsVersion: "2026-10-30", privacyVersion: null } };
  const trips = { trips: [{ status: "completed" }] };
  const ok = { isFetchedAfterMount: true, isSuccess: true };
  const failed = { isFetchedAfterMount: true, isSuccess: false };
  let profileLatch = false;
  let tripsLatch = false;
  let walkUpLatch = false;
  const walkUp = { walkUp: null };
  const gateFor = (p: typeof ok, t: typeof ok) => {
    profileLatch = nextSessionLatch(profileLatch, { ...p, data: profile }, true);
    tripsLatch = nextSessionLatch(tripsLatch, { ...t, data: trips }, true);
    walkUpLatch = nextSessionLatch(walkUpLatch, { ...t, data: walkUp }, true);
    const user = sessionData(profileLatch, { ...p, data: profile })?.user;
    return resolveDriverGate({
      wrongApp: false,
      needsReconsent: !!user && needsReconsent(user),
      activeWork: deriveActiveWork({
        isDriver: true,
        variant: "trike",
        trips: sessionData(tripsLatch, { ...t, data: trips })?.trips,
        walkUp: sessionData(walkUpLatch, { ...t, data: walkUp }),
      }),
    });
  };
  assert.deepEqual(gateFor(ok, ok), SCREEN("reconsent"));
  assert.deepEqual(gateFor(failed, failed), SCREEN("reconsent"), "error refetch must not drop or defer the gate");
});

test("hasActiveWork", () => {
  assert.equal(hasActiveWork(NO_ACTIVE_WORK), false);
  assert.equal(hasActiveWork("unknown"), false);
  for (const key of ["trip", "run", "walkUp", "sos"] as const) {
    assert.equal(hasActiveWork({ ...NO_ACTIVE_WORK, [key]: true }), true, key);
  }
});

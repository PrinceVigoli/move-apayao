import { test } from "node:test";
import assert from "node:assert/strict";
import { OPEN_TRIP_STATUSES, PASSENGER_GATE_ORDER, deriveActiveRide, resolvePassengerGate } from "./passenger-gates";
import { readFileSync } from "node:fs";
import { nextSessionLatch, sessionData } from "./session-latch";
import { needsReconsent } from "./legal-versions";

const TODAY = "2026-12-24";

// Source checks: the hooks and screens need React Native.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("gate order is fixed: the new fare, then reconsent, then rating", () => {
  assert.deepEqual(PASSENGER_GATE_ORDER, ["fare_confirm", "reconsent", "rating"]);
});

test("the new fare comes first: it has a time limit", () => {
  for (const activeRide of [true, false, "unknown"] as const) {
    assert.deepEqual(
      resolvePassengerGate({ fareConfirmPending: true, needsReconsent: true, hasPendingRating: true, activeRide, openRide: true }),
      { gate: "fare_confirm", deferred: false },
    );
  }
});

test("resolvePassengerGate table", () => {
  const cases = [
    { needsReconsent: false, hasPendingRating: false, activeRide: false, want: { gate: null, deferred: false } },
    { needsReconsent: true, hasPendingRating: false, activeRide: false, want: { gate: "reconsent", deferred: false } },
    { needsReconsent: false, hasPendingRating: true, activeRide: false, want: { gate: "rating", deferred: false } },
    // Both full screen and no ride: consent always comes first.
    { needsReconsent: true, hasPendingRating: true, activeRide: false, want: { gate: "reconsent", deferred: false } },
    // Mid-ride: re-consent becomes a banner and the rating waits behind it.
    { needsReconsent: true, hasPendingRating: false, activeRide: true, want: { gate: "reconsent", deferred: true } },
    { needsReconsent: true, hasPendingRating: true, activeRide: true, want: { gate: "reconsent", deferred: true } },
    { needsReconsent: true, hasPendingRating: false, activeRide: "unknown", want: { gate: "reconsent", deferred: true } },
    // Mid-ride the rating of an earlier ride waits too: it would cover the map, Cancel and Emergency.
    { needsReconsent: false, hasPendingRating: true, activeRide: true, want: { gate: "rating", deferred: true } },
    // Not known yet (no signal, or still loading): it waits, and stays the next gate.
    { needsReconsent: false, hasPendingRating: true, activeRide: "unknown", want: { gate: "rating", deferred: true } },
  ] as const;
  for (const c of cases) {
    assert.deepEqual(resolvePassengerGate({ ...c, openRide: c.activeRide }), c.want, JSON.stringify(c));
  }
});

test("the rating also waits while a driver is being looked for: one can accept any moment", () => {
  const searching = { needsReconsent: false, hasPendingRating: true, activeRide: false, openRide: true } as const;
  assert.deepEqual(resolvePassengerGate(searching), { gate: "rating", deferred: true });
  // Re-consent keeps its own rule.
  assert.deepEqual(resolvePassengerGate({ ...searching, needsReconsent: true }), { gate: "reconsent", deferred: false });
  assert.deepEqual(OPEN_TRIP_STATUSES, ["requested", "matched", "accepted", "arrived", "in_progress"]);
  for (const status of OPEN_TRIP_STATUSES) {
    assert.equal(deriveActiveRide({ trips: [{ status }], reservations: [], today: TODAY }, OPEN_TRIP_STATUSES), true, status);
  }
  for (const status of ["completed", "cancelled"]) {
    assert.equal(deriveActiveRide({ trips: [{ status }], reservations: [], today: TODAY }, OPEN_TRIP_STATUSES), false, status);
  }
});

test("the rating comes when the ride is over, and an e-jeep trip that nobody ended does not hold it back for ever", () => {
  const ride = (serviceDate: string) => ({
    trips: [],
    reservations: [{ status: "boarded", run: { status: "on_route", serviceDate } }],
    today: TODAY,
  });
  assert.equal(deriveActiveRide(ride(TODAY)), true);
  assert.equal(deriveActiveRide(ride("2026-12-23")), false);
});

test("the app asks for the rides while a rating waits, and shows it only when none is on", () => {
  const layout = read("../app/_layout.tsx");
  assert.match(layout, /const reconsent = useReconsent\(pendingRating !== null\);/);
  assert.match(layout, /openRide: reconsent\.openRide,/);
  assert.match(layout, /\{decision\.gate === "rating" && !decision\.deferred && <RequiredRatingPrompt \/>\}/);
  const hook = read("../hooks/useReconsent.ts");
  assert.match(hook, /const watching = needed \|\| ratingWaiting;/);
  assert.equal(hook.split("enabled: watching").length - 1, 2);
  // Soon after the ride ends: the lists are asked again and again.
  assert.equal(hook.split("refetchInterval: ACTIVE_RIDE_POLL_MS").length - 1, 2);
  // A list from before the rating came can miss the ride that is on now.
  assert.equal(hook.split("answeredSince(").length - 1, 2);
  // The push that says a ride is over also asks for its rating.
  const push = read("../hooks/usePushNotifications.ts");
  assert.match(
    push,
    /if \(statusTripId !== null\) \{[\s\S]*?invalidateQueries\(\{ queryKey: getGetPendingRatingQueryKey\(\) \}\);\s*\}\s*\}\);/,
  );
});

test("the rating is asked for when the ride ends on the screen, also without a push and for an e-jeep", () => {
  const hook = read("../hooks/usePendingRating.ts");
  assert.match(
    hook,
    /export function useRatingOnceOver\(completed: boolean\)[\s\S]*?useEffect\(\(\) => \{\s*if \(completed\) void queryClient\.invalidateQueries\(\{ queryKey: getGetPendingRatingQueryKey\(\) \}\);\s*\}, \[completed, queryClient\]\);/,
  );
  assert.match(read("../app/trip/[id].tsx"), /useRatingOnceOver\(trip\?\.status === "completed"\);/);
  assert.match(read("../app/reservation/[id].tsx"), /useRatingOnceOver\(ticket\?\.status === "completed"\);/);
});

test("deriveActiveRide", () => {
  const today = TODAY;
  assert.equal(deriveActiveRide({ today }), "unknown");
  assert.equal(deriveActiveRide({ trips: [], today }), "unknown");
  assert.equal(deriveActiveRide({ trips: [], reservations: [], today }), false);
  for (const s of ["accepted", "arrived", "in_progress"]) {
    assert.equal(deriveActiveRide({ trips: [{ status: s }], reservations: [], today }), true, s);
  }
  for (const s of ["requested", "matched", "completed", "cancelled"]) {
    assert.equal(deriveActiveRide({ trips: [{ status: s }], reservations: [], today }), false, s);
  }
  const res = (status: string, run: string) => ({ trips: [], reservations: [{ status, run: { status: run, serviceDate: today } }], today });
  assert.equal(deriveActiveRide(res("boarded", "on_route")), true);
  assert.equal(deriveActiveRide(res("confirmed", "on_route")), true);
  assert.equal(deriveActiveRide(res("confirmed", "boarding")), true);
  assert.equal(deriveActiveRide(res("confirmed", "scheduled")), false);
  assert.equal(deriveActiveRide(res("completed", "completed")), false);
});

test("a failed refetch after success keeps the re-consent gate up (latched inputs)", () => {
  const profile = { user: { termsVersion: null, privacyVersion: null } };
  const lists = { trips: [], reservations: [] };
  const ok = { isFetchedAfterMount: true, isSuccess: true };
  const failed = { isFetchedAfterMount: true, isSuccess: false };
  let p = false;
  let l = false;
  const gateFor = (q: typeof ok) => {
    p = nextSessionLatch(p, { ...q, data: profile }, true);
    l = nextSessionLatch(l, { ...q, data: lists }, true);
    const user = sessionData(p, { ...q, data: profile })?.user;
    const data = sessionData(l, { ...q, data: lists });
    const activeRide = deriveActiveRide({ trips: data?.trips, reservations: data?.reservations, today: TODAY });
    return resolvePassengerGate({
      needsReconsent: !!user && needsReconsent(user),
      hasPendingRating: false,
      activeRide,
      openRide: activeRide,
    });
  };
  assert.deepEqual(gateFor(ok), { gate: "reconsent", deferred: false });
  assert.deepEqual(gateFor(failed), { gate: "reconsent", deferred: false });
});

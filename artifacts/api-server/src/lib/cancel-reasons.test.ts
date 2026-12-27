import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ADMIN_CANCEL_REASONS,
  CANCEL_ACTORS,
  DRIVER_CANCEL_REASONS,
  FARE_CANCEL_REASON,
  LEGACY_PASSENGER_REASONS,
  NO_SHOW_RADIUS_M,
  NO_SHOW_WAIT_MS,
  PASSENGER_CANCEL_REASONS,
  PASSENGER_POST_ACCEPT_REASONS,
  PASSENGER_PRE_ACCEPT_REASONS,
  RESERVATION_CANCEL_REASONS,
  SYSTEM_CANCEL_REASONS,
  backfillCancelMetadata,
  canCancelAsNoShow,
  cancelFieldsForViewer,
  cancelNotice,
  cancelSideEffects,
  reasonsFor,
  systemCancelReason,
  validateCancel,
  validateReservationCancel,
} from "./cancel-reasons";
import { NO_SHOW_LOCATION_FRESH_MS } from "./freshness";
import { TRIP_STATUSES } from "./trip-status";

/* ------------------------------------------------------------------ */
/* Reason sets by actor and stage                                      */
/* ------------------------------------------------------------------ */

test("passenger reason sets are the Part 23 lists, by stage", () => {
  assert.deepEqual([...PASSENGER_PRE_ACCEPT_REASONS], [
    "changed_mind",
    "wrong_pickup",
    "found_other_ride",
    "waited_too_long_for_match",
    "other",
  ]);
  assert.deepEqual([...PASSENGER_POST_ACCEPT_REASONS], [
    "changed_mind",
    "wrong_pickup",
    "found_other_ride",
    "driver_taking_too_long",
    "driver_not_moving",
    "cannot_contact_driver",
    "driver_asked_to_cancel",
    "safety_concern",
    "other",
  ]);
  for (const stage of ["requested", "matched"]) {
    assert.deepEqual(reasonsFor("passenger", stage), PASSENGER_PRE_ACCEPT_REASONS, stage);
  }
  for (const stage of ["accepted", "arrived"]) {
    assert.deepEqual(reasonsFor("passenger", stage), PASSENGER_POST_ACCEPT_REASONS, stage);
  }
  assert.equal(reasonsFor("passenger", "in_progress"), null);
  // The OpenAPI enum is the union, each code once.
  assert.deepEqual(
    [...PASSENGER_CANCEL_REASONS].sort(),
    [...new Set([...PASSENGER_PRE_ACCEPT_REASONS, ...PASSENGER_POST_ACCEPT_REASONS])].sort(),
  );
});

test("driver reasons exist only for accepted and arrived", () => {
  assert.deepEqual([...DRIVER_CANCEL_REASONS], [
    "passenger_no_show",
    "passenger_asked_to_cancel",
    "cannot_reach_pickup",
    "vehicle_problem",
    "unsafe_passenger",
    "wrong_pickup_location",
    "driver_emergency",
    "other",
  ]);
  assert.deepEqual(reasonsFor("driver", "accepted"), DRIVER_CANCEL_REASONS);
  assert.deepEqual(reasonsFor("driver", "arrived"), DRIVER_CANCEL_REASONS);
  for (const stage of ["requested", "matched", "in_progress", "completed", "cancelled"]) {
    assert.equal(reasonsFor("driver", stage), null, stage);
  }
});

test("admins cancel any live status with an admin_* reason; system never through the API", () => {
  assert.ok(ADMIN_CANCEL_REASONS.every((r) => r.startsWith("admin_")));
  for (const stage of ["requested", "matched", "accepted", "arrived", "in_progress"]) {
    assert.deepEqual(reasonsFor("admin", stage), ADMIN_CANCEL_REASONS, stage);
  }
  assert.equal(reasonsFor("admin", "completed"), null);
  assert.equal(reasonsFor("admin", "cancelled"), null);
  for (const stage of TRIP_STATUSES) assert.equal(reasonsFor("system", stage), null);
  assert.deepEqual([...SYSTEM_CANCEL_REASONS], ["no_driver_found", "offer_timeouts_exhausted"]);
  assert.deepEqual([...CANCEL_ACTORS], ["passenger", "driver", "admin", "system"]);
});

test("validateCancel: a reason outside the caller's actor set or stage is 400", () => {
  // A driver-only reason from a passenger.
  const a = validateCancel({ actor: "passenger", stage: "accepted", reason: "vehicle_problem", legacy: false });
  assert.equal(a.ok, false);
  assert.equal(!a.ok && a.status, 400);
  // A post-accept passenger reason before accept.
  const b = validateCancel({ actor: "passenger", stage: "requested", reason: "driver_not_moving", legacy: false });
  assert.equal(!b.ok && b.status, 400);
  // A passenger reason from a driver.
  const d = validateCancel({ actor: "driver", stage: "accepted", reason: "changed_mind", legacy: false });
  assert.equal(!d.ok && d.status, 400);
  // A non-admin reason from an admin.
  const e = validateCancel({ actor: "admin", stage: "accepted", reason: "changed_mind", details: "Called in", legacy: false });
  assert.equal(!e.ok && e.status, 400);
  // Valid ones.
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "matched", reason: "waited_too_long_for_match", legacy: false }), {
    ok: true,
    reasonCode: "waited_too_long_for_match",
    details: null,
  });
  assert.equal(validateCancel({ actor: "driver", stage: "arrived", reason: "vehicle_problem", legacy: false }).ok, true);
});

test("validateCancel: a stage the actor may not cancel from is 409, never 400", () => {
  const driverOffer = validateCancel({ actor: "driver", stage: "matched", reason: "vehicle_problem", legacy: false });
  assert.equal(!driverOffer.ok && driverOffer.status, 409);
  const started = validateCancel({ actor: "passenger", stage: "in_progress", reason: "changed_mind", legacy: false });
  assert.equal(!started.ok && started.status, 409);
  const driverStarted = validateCancel({ actor: "driver", stage: "in_progress", reason: "other", details: "Flat tyre now", legacy: false });
  assert.equal(!driverStarted.ok && driverStarted.status, 409);
  const done = validateCancel({ actor: "admin", stage: "completed", reason: "admin_other", details: "Too late", legacy: false });
  assert.equal(!done.ok && done.status, 409);
});

test("validateCancel: a pre-accept reason after accept lost a race with accept → 409 TRIP_CHANGED", () => {
  for (const stage of ["accepted", "arrived"]) {
    const r = validateCancel({ actor: "passenger", stage, reason: "waited_too_long_for_match", legacy: false });
    assert.equal(!r.ok && r.status, 409, stage);
    assert.equal(!r.ok && r.code, "TRIP_CHANGED", stage);
    assert.equal(!r.ok && r.error, "This trip already changed. Refresh and try again.", stage);
  }
});

test("validateCancel: `other` and every admin reason need details of 5-300 characters", () => {
  for (const [actor, stage, reason] of [
    ["passenger", "requested", "other"],
    ["driver", "accepted", "other"],
    ["admin", "in_progress", "admin_other"],
    ["admin", "requested", "admin_duplicate_booking"],
  ] as const) {
    assert.equal(validateCancel({ actor, stage, reason, legacy: false }).ok, false, `${actor} ${reason} no details`);
    assert.equal(validateCancel({ actor, stage, reason, details: "  abcd  ", legacy: false }).ok, false, "4 chars after trim");
    assert.equal(validateCancel({ actor, stage, reason, details: "x".repeat(301), legacy: false }).ok, false, "301 chars");
    const ok = validateCancel({ actor, stage, reason, details: "  abcde ", legacy: false });
    assert.deepEqual(ok, { ok: true, reasonCode: reason, details: "abcde" });
    assert.equal(validateCancel({ actor, stage, reason, details: "x".repeat(300), legacy: false }).ok, true);
  }
  // Optional details elsewhere, still capped at 300.
  assert.equal(validateCancel({ actor: "passenger", stage: "requested", reason: "changed_mind", details: "x".repeat(301), legacy: false }).ok, false);
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "requested", reason: "changed_mind", details: "   ", legacy: false }), {
    ok: true,
    reasonCode: "changed_mind",
    details: null,
  });
});

/* ------------------------------------------------------------------ */
/* Legacy codes (old passenger builds)                                 */
/* ------------------------------------------------------------------ */

test("legacy codes stay valid on input for old builds, at any passenger stage", () => {
  assert.deepEqual([...LEGACY_PASSENGER_REASONS], [
    "changed_mind",
    "wrong_pickup",
    "driver_taking_too_long",
    "cannot_contact_driver",
    "safety_concern",
    "driver_emergency",
    "other",
  ]);
  // Today's app offers every reason at every stage; stored unchanged.
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "requested", reason: "driver_taking_too_long", legacy: true }), {
    ok: true,
    reasonCode: "driver_taking_too_long",
    details: null,
  });
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "matched", reason: "safety_concern", legacy: true }), {
    ok: true,
    reasonCode: "safety_concern",
    details: null,
  });
  // Today's app sends `other` with no details.
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "accepted", reason: "other", legacy: true }), {
    ok: true,
    reasonCode: "other",
    details: null,
  });
});

test("legacy: driver_emergency sent by a passenger is stored as other", () => {
  assert.deepEqual(validateCancel({ actor: "passenger", stage: "arrived", reason: "driver_emergency", legacy: true }), {
    ok: true,
    reasonCode: "other",
    details: null,
  });
  // A current build never sends it; it is not a passenger reason.
  assert.equal(validateCancel({ actor: "passenger", stage: "arrived", reason: "driver_emergency", legacy: false }).ok, false);
});

test("legacy leniency never opens a stage or another actor's reasons", () => {
  const started = validateCancel({ actor: "passenger", stage: "in_progress", reason: "changed_mind", legacy: true });
  assert.equal(!started.ok && started.status, 409);
  assert.equal(validateCancel({ actor: "passenger", stage: "accepted", reason: "vehicle_problem", legacy: true }).ok, false);
  // A new code from an old-style request is still checked against its stage.
  assert.equal(validateCancel({ actor: "passenger", stage: "requested", reason: "driver_not_moving", legacy: true }).ok, false);
});

/* ------------------------------------------------------------------ */
/* Passenger no-show                                                   */
/* ------------------------------------------------------------------ */

const PICKUP = { lat: 18.2, lon: 121.1 };
const NOW = new Date("2026-12-17T08:00:00Z");
/** A point `meters` due north of the pickup. */
const northOf = (meters: number) => ({ lat: PICKUP.lat + meters / 111_195, lon: PICKUP.lon });
const arrivedTrip = (msAgo: number) => ({
  status: "arrived",
  arrivedAt: new Date(NOW.getTime() - msAgo),
  pickupLat: PICKUP.lat,
  pickupLon: PICKUP.lon,
});
const fix = (meters: number, ageMs = 10_000) => ({ ...northOf(meters), capturedAt: new Date(NOW.getTime() - ageMs) });

test("no-show: the wait is exactly 5 minutes and the radius 150 m", () => {
  assert.equal(NO_SHOW_WAIT_MS, 5 * 60_000);
  assert.equal(NO_SHOW_RADIUS_M, 150);
});

test("no-show at 4:59 is refused with the remaining wait; at 5:00 it is allowed", () => {
  const early = canCancelAsNoShow(arrivedTrip(4 * 60_000 + 59_000), fix(20), NOW);
  assert.equal(early.ok, false);
  assert.equal(!early.ok && early.code, "NO_SHOW_WAIT");
  assert.equal(!early.ok && early.remainingSeconds, 1);
  const onTime = canCancelAsNoShow(arrivedTrip(5 * 60_000), fix(20), NOW);
  assert.equal(onTime.ok, true);
});

test("no-show remaining wait rounds up to whole seconds", () => {
  const r = canCancelAsNoShow(arrivedTrip(60_000 + 500), fix(20), NOW);
  assert.equal(!r.ok && r.remainingSeconds, 240);
});

test("no-show at 149 m is allowed; at 151 m it is refused", () => {
  const near = canCancelAsNoShow(arrivedTrip(6 * 60_000), fix(149), NOW);
  assert.equal(near.ok, true);
  const far = canCancelAsNoShow(arrivedTrip(6 * 60_000), fix(151), NOW);
  assert.equal(far.ok, false);
  assert.equal(!far.ok && far.code, "NO_SHOW_TOO_FAR");
});

test("no-show with a stale or missing location is refused", () => {
  const stale = canCancelAsNoShow(arrivedTrip(6 * 60_000), fix(20, NO_SHOW_LOCATION_FRESH_MS + 1), NOW);
  assert.equal(!stale.ok && stale.code, "NO_SHOW_LOCATION_STALE");
  const edge = canCancelAsNoShow(arrivedTrip(6 * 60_000), fix(20, NO_SHOW_LOCATION_FRESH_MS), NOW);
  assert.equal(edge.ok, true, "exactly at the freshness limit is still fresh");
  const missing = canCancelAsNoShow(arrivedTrip(6 * 60_000), null, NOW);
  assert.equal(!missing.ok && missing.code, "NO_SHOW_LOCATION_REQUIRED");
});

test("no-show from a fake-GPS (mocked) phone position is refused, even at the pickup", () => {
  const mocked = canCancelAsNoShow(arrivedTrip(6 * 60_000), { ...fix(20), mocked: true }, NOW);
  assert.equal(mocked.ok, false);
  assert.equal(!mocked.ok && mocked.code, "NO_SHOW_LOCATION_MOCKED");
  const real = canCancelAsNoShow(arrivedTrip(6 * 60_000), { ...fix(20), mocked: false }, NOW);
  assert.equal(real.ok, true);
  const early = canCancelAsNoShow(arrivedTrip(60_000), { ...fix(20), mocked: true }, NOW);
  assert.equal(!early.ok && early.code, "NO_SHOW_WAIT", "the countdown still comes first");
});

test("no-show needs the trip arrived; the wait is reported before the location problem", () => {
  const accepted = canCancelAsNoShow({ ...arrivedTrip(10 * 60_000), status: "accepted" }, fix(20), NOW);
  assert.equal(!accepted.ok && accepted.code, "NO_SHOW_NOT_ARRIVED");
  const noArrival = canCancelAsNoShow({ ...arrivedTrip(0), arrivedAt: null }, fix(20), NOW);
  assert.equal(!noArrival.ok && noArrival.code, "NO_SHOW_NOT_ARRIVED");
  const both = canCancelAsNoShow(arrivedTrip(60_000), null, NOW);
  assert.equal(!both.ok && both.code, "NO_SHOW_WAIT", "the countdown comes first");
});

/* ------------------------------------------------------------------ */
/* Notifications: neutral, no details, no blame                        */
/* ------------------------------------------------------------------ */

test("the driver sees a short neutral label for the passenger's reason", () => {
  assert.equal(cancelNotice({ actor: "passenger", reasonCode: "changed_mind" }, "driver").body, "The passenger cancelled — changed their mind");
  assert.equal(cancelNotice({ actor: "passenger", reasonCode: "found_other_ride" }, "driver").body, "The passenger cancelled — found another ride");
});

test("driver-blaming passenger reasons show without the blame", () => {
  for (const reasonCode of [
    "driver_taking_too_long",
    "driver_not_moving",
    "cannot_contact_driver",
    "driver_asked_to_cancel",
    "safety_concern",
    "other",
    "waited_too_long_for_match",
  ]) {
    const notice = cancelNotice({ actor: "passenger", reasonCode }, "driver");
    assert.equal(notice.body, "The passenger cancelled the trip", reasonCode);
  }
});

test("the passenger sees the driver's reason, except unsafe_passenger and other", () => {
  assert.equal(cancelNotice({ actor: "driver", reasonCode: "vehicle_problem" }, "passenger").body, "Your driver cancelled — vehicle problem");
  assert.equal(
    cancelNotice({ actor: "driver", reasonCode: "passenger_no_show" }, "passenger").body,
    "Your driver waited 5 minutes at the pickup and cancelled the trip.",
  );
  assert.equal(cancelNotice({ actor: "driver", reasonCode: "unsafe_passenger" }, "passenger").body, "Your driver cancelled the trip");
  assert.equal(cancelNotice({ actor: "driver", reasonCode: "other" }, "passenger").body, "Your driver cancelled the trip");
});

test("no notice ever contains details, a raw code, or blame words", () => {
  const forbidden = /details|secret|_|slow|late|rude|unsafe|fault|blame/i;
  const cases: Array<[("passenger" | "driver" | "admin" | "system"), readonly string[]]> = [
    ["passenger", [...PASSENGER_CANCEL_REASONS, ...LEGACY_PASSENGER_REASONS]],
    ["driver", DRIVER_CANCEL_REASONS],
    ["admin", ADMIN_CANCEL_REASONS],
    ["system", SYSTEM_CANCEL_REASONS],
  ];
  for (const [actor, reasons] of cases) {
    for (const reasonCode of reasons) {
      for (const audience of ["passenger", "driver"] as const) {
        const { title, body } = cancelNotice({ actor, reasonCode }, audience);
        assert.ok(title.length > 0 && body.length > 0);
        assert.doesNotMatch(`${title} ${body}`, forbidden, `${actor}/${reasonCode} → ${audience}`);
      }
    }
  }
});

test("cancelFieldsForViewer hides details and blaming codes from the other party", () => {
  const trip = {
    cancelledByRole: "passenger",
    cancelReasonCode: "driver_not_moving",
    cancelReason: "driver_not_moving: he is asleep",
    cancelDetails: "he is asleep",
  };
  const forDriver = cancelFieldsForViewer(trip, "driver");
  assert.equal(forDriver.cancelDetails, null);
  assert.equal(forDriver.cancelReason, null);
  assert.equal(forDriver.cancelReasonCode, null);
  assert.equal(forDriver.cancelReasonLabel, "The passenger cancelled the trip");
  // The canceller and admins see everything.
  assert.equal(cancelFieldsForViewer(trip, "passenger").cancelDetails, "he is asleep");
  assert.equal(cancelFieldsForViewer(trip, "admin").cancelReasonCode, "driver_not_moving");
  // A neutral code stays visible, details never do.
  const neutral = cancelFieldsForViewer({ ...trip, cancelReasonCode: "changed_mind", cancelDetails: "x y z" }, "driver");
  assert.equal(neutral.cancelReasonCode, "changed_mind");
  assert.equal(neutral.cancelDetails, null);
  // unsafe_passenger never reaches the passenger.
  const unsafe = cancelFieldsForViewer(
    { cancelledByRole: "driver", cancelReasonCode: "unsafe_passenger", cancelReason: "unsafe_passenger", cancelDetails: null },
    "passenger",
  );
  assert.equal(unsafe.cancelReasonCode, null);
  assert.equal(unsafe.cancelReasonLabel, "Your driver cancelled the trip");
  // A system cancel is visible to both.
  const system = cancelFieldsForViewer(
    { cancelledByRole: "system", cancelReasonCode: "no_driver_found", cancelReason: "no_driver_found", cancelDetails: null },
    "passenger",
  );
  assert.equal(system.cancelReasonCode, "no_driver_found");
  // Not cancelled: nothing to label.
  const live = cancelFieldsForViewer({ cancelledByRole: null, cancelReasonCode: null, cancelReason: null, cancelDetails: null }, "driver");
  assert.equal(live.cancelReasonLabel, null);
});

/* ------------------------------------------------------------------ */
/* Side effects, system reasons, reservations                          */
/* ------------------------------------------------------------------ */

test("vehicle_problem and driver_emergency take the driver offline; unsafe_* reasons file a safety report", () => {
  assert.deepEqual(cancelSideEffects("driver", "vehicle_problem", "accepted"), { goOffline: true, safetyReport: false });
  assert.deepEqual(cancelSideEffects("driver", "driver_emergency", "arrived"), { goOffline: true, safetyReport: false });
  assert.deepEqual(cancelSideEffects("driver", "unsafe_passenger", "arrived"), { goOffline: false, safetyReport: true });
  assert.deepEqual(cancelSideEffects("passenger", "safety_concern", "accepted"), { goOffline: false, safetyReport: true });
  assert.deepEqual(cancelSideEffects("driver", "passenger_no_show", "arrived"), { goOffline: false, safetyReport: false });
  // A passenger's legacy `driver_emergency` is stored as other: no side effect on the driver.
  assert.deepEqual(cancelSideEffects("passenger", "other", "accepted"), { goOffline: false, safetyReport: false });
});

test("a safety cancel files an incident only once a driver is assigned (review m3)", () => {
  // An old build may send safety_concern before accept: the reason is kept, no incident, no admin push.
  for (const stage of ["requested", "matched"]) {
    assert.equal(validateCancel({ actor: "passenger", stage, reason: "safety_concern", legacy: true }).ok, true, stage);
    assert.equal(cancelSideEffects("passenger", "safety_concern", stage).safetyReport, false, stage);
  }
  for (const stage of ["accepted", "arrived", "in_progress"]) {
    assert.equal(cancelSideEffects("passenger", "safety_concern", stage).safetyReport, true, stage);
  }
});

test("systemCancelReason: offer_timeouts_exhausted once an offer expired, else no_driver_found (counts expired offers)", () => {
  assert.equal(systemCancelReason(0), "no_driver_found");
  assert.equal(systemCancelReason(1), "offer_timeouts_exhausted");
  assert.equal(systemCancelReason(4), "offer_timeouts_exhausted");
});

test("e-jeep reservation cancel: optional reason from its own set", () => {
  assert.deepEqual([...RESERVATION_CANCEL_REASONS], ["changed_mind", "schedule_changed", "found_other_ride", "other"]);
  assert.deepEqual(validateReservationCancel({}), { ok: true, reasonCode: null, details: null });
  assert.deepEqual(validateReservationCancel({ reason: "schedule_changed" }), { ok: true, reasonCode: "schedule_changed", details: null });
  assert.equal(validateReservationCancel({ reason: "vehicle_problem" }).ok, false);
  assert.equal(validateReservationCancel({ reason: "changed_mind", details: "x".repeat(301) }).ok, false);
  assert.deepEqual(validateReservationCancel({ reason: "other", details: " Rain " }), { ok: true, reasonCode: "other", details: "Rain" });
  assert.equal(validateReservationCancel({ details: "no reason" }).ok, false, "details need a reason");
});

test("the OpenAPI reason enums are exactly the lists in cancel-reasons.ts", () => {
  // Normalize CRLF: a Windows checkout with core.autocrlf rewrites the spec's line endings.
  const spec = readFileSync(new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const enumOf = (schema: string): string[] => {
    const start = spec.indexOf(`\n    ${schema}:\n`);
    assert.ok(start >= 0, `${schema} missing`);
    const match = /enum: \[([^\]]*)\]/.exec(spec.slice(start, start + 2000));
    assert.ok(match, `${schema} has no enum`);
    return match![1]!.split(",").map((s) => s.trim());
  };
  assert.deepEqual(enumOf("PassengerCancelReason"), [...PASSENGER_CANCEL_REASONS]);
  assert.deepEqual(enumOf("DriverCancelReason"), [...DRIVER_CANCEL_REASONS]);
  assert.deepEqual(enumOf("AdminCancelReason"), [...ADMIN_CANCEL_REASONS]);
  assert.deepEqual(enumOf("SystemCancelReason"), [...SYSTEM_CANCEL_REASONS]);
  assert.deepEqual(enumOf("CancelledByRole"), [...CANCEL_ACTORS]);
  assert.deepEqual(enumOf("ReservationCancelReason"), [...RESERVATION_CANCEL_REASONS]);
});

/* ------------------------------------------------------------------ */
/* Migration backfill                                                  */
/* ------------------------------------------------------------------ */

const P = "11111111-1111-1111-1111-111111111111";
const D = "22222222-2222-2222-2222-222222222222";
const A = "33333333-3333-3333-3333-333333333333";
const base = { passengerId: P, driverId: D as string | null, startedAt: null, arrivedAt: null, acceptedAt: null } as const;

test("backfill: cancelled_by_role from cancelled_by and the users' role", () => {
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: null, cancellerRole: null }).role, "system");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: P, cancellerRole: "passenger" }).role, "passenger");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: D, cancellerRole: "driver" }).role, "driver");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: A, cancellerRole: "admin" }).role, "admin");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: A, cancellerRole: "superadmin" }).role, "admin");
  // A participant whose role later changed is still counted on their side.
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: D, cancellerRole: "passenger" }).role, "driver");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: A, cancellerRole: "driver_applicant" }).role, "driver");
});

test("backfill: cancel_stage from the latest lifecycle timestamp", () => {
  const at = new Date();
  assert.equal(backfillCancelMetadata({ ...base, driverId: null, cancelledBy: P, cancellerRole: "passenger" }).stage, "requested");
  assert.equal(backfillCancelMetadata({ ...base, cancelledBy: P, cancellerRole: "passenger" }).stage, "matched");
  assert.equal(backfillCancelMetadata({ ...base, acceptedAt: at, cancelledBy: P, cancellerRole: "passenger" }).stage, "accepted");
  assert.equal(backfillCancelMetadata({ ...base, acceptedAt: at, arrivedAt: at, cancelledBy: P, cancellerRole: "passenger" }).stage, "arrived");
  assert.equal(
    backfillCancelMetadata({ ...base, acceptedAt: at, arrivedAt: at, startedAt: at, cancelledBy: A, cancellerRole: "admin" }).stage,
    "in_progress",
  );
});

test("the migration's backfill SQL mirrors backfillCancelMetadata", () => {
  const sqlText = readFileSync(new URL("../../../../lib/db/drizzle/0012_trip_cancel_reasons.sql", import.meta.url), "utf8");
  const update = sqlText.slice(sqlText.indexOf("UPDATE \"trips\""));
  // Order matters: participants first, then the role, then the stage timestamps.
  const order = [
    "cancelled_by\" IS NULL THEN 'system'",
    "= t.\"passenger_id\" THEN 'passenger'",
    "= t.\"driver_id\" THEN 'driver'",
    "IN ('passenger') THEN 'passenger'",
    "IN ('driver', 'driver_applicant') THEN 'driver'",
    "ELSE 'admin'",
    "started_at\" IS NOT NULL THEN 'in_progress'",
    "arrived_at\" IS NOT NULL THEN 'arrived'",
    "accepted_at\" IS NOT NULL THEN 'accepted'",
    "driver_id\" IS NOT NULL THEN 'matched'",
    "ELSE 'requested'",
  ];
  let from = 0;
  for (const fragment of order) {
    const at = update.indexOf(fragment, from);
    assert.ok(at >= 0, `missing or out of order: ${fragment}`);
    from = at;
  }
  assert.match(update, /WHERE t\."status" = 'cancelled'/);
});

test("fare_change_declined: only the server writes it, and both sides read that it is free", () => {
  for (const actor of ["passenger", "driver", "admin"] as const) {
    for (const stage of ["requested", "matched", "accepted", "arrived"]) {
      assert.ok(!reasonsFor(actor, stage)?.includes(FARE_CANCEL_REASON), `${actor} ${stage}`);
    }
  }
  for (const legacy of [true, false]) {
    const refused = validateCancel({ actor: "passenger", stage: "accepted", reason: FARE_CANCEL_REASON, legacy });
    assert.equal(!refused.ok && refused.code, "CANCEL_REASON_INVALID");
  }
  const cancelled = { actor: "passenger" as const, reasonCode: FARE_CANCEL_REASON };
  assert.deepEqual(cancelNotice(cancelled, "driver"), {
    title: "Ride cancelled",
    body: "The passenger did not OK the new fare. This does not count against you.",
  });
  assert.equal(cancelNotice(cancelled, "passenger").body, "You did not take the new fare.");
  const row = { cancelledByRole: "passenger", cancelReasonCode: FARE_CANCEL_REASON, cancelReason: FARE_CANCEL_REASON, cancelDetails: null };
  assert.equal(cancelFieldsForViewer(row, "driver").cancelReasonCode, FARE_CANCEL_REASON);
});

test("a normal cancel while the fare question was open tells the driver that it is free; the passenger's words stay", () => {
  const free = "This does not count against you.";
  const notice = (reasonCode: string, fareConfirmStatus: string | null, audience: "driver" | "passenger" = "driver") =>
    cancelNotice({ actor: "passenger", reasonCode, fareConfirmStatus }, audience);
  assert.deepEqual(notice("changed_mind", "declined"), {
    title: "Trip cancelled", body: `The passenger cancelled — changed their mind. ${free}`,
  });
  // The reason itself stays hidden from the driver.
  assert.equal(notice("safety_concern", "declined").body, `The passenger cancelled the trip. ${free}`);
  assert.equal(notice("changed_mind", "declined", "passenger").body, "You cancelled the trip.");
  for (const status of [null, "kept", "pending"]) assert.doesNotMatch(notice("changed_mind", status).body, /count/, String(status));
  // Said once, not twice, when the new fare itself was the reason.
  assert.equal(notice(FARE_CANCEL_REASON, "declined").body, `The passenger did not OK the new fare. ${free}`);
  const row = { cancelledByRole: "passenger", cancelReasonCode: "changed_mind", cancelReason: "changed_mind", cancelDetails: null, fareConfirmStatus: "declined" };
  assert.equal(cancelFieldsForViewer(row, "driver").cancelReasonLabel, notice("changed_mind", "declined").body);
});

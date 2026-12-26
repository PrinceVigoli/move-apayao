/**
 * Trip cancellation reasons (Part 23): the single source of the reason sets
 * per actor and stage, the passenger no-show rule, the neutral notification
 * copy, and what each reason does besides cancelling. The OpenAPI enums
 * (`PassengerCancelReason`, `DriverCancelReason`, `AdminCancelReason`,
 * `ReservationCancelReason`) mirror these lists.
 *
 * A passenger's reason that blames the driver is the passenger's statement,
 * never proof: the driver is told only "The passenger cancelled the trip",
 * and cancellation counts are split by who cancelled (`cancelled_by_role`).
 * There are no automatic penalties.
 */
import { NO_SHOW_LOCATION_FRESH_MS } from "./freshness";
import { haversineMeters } from "./trail-distance";
import {
  ADMIN_CANCELLABLE,
  DRIVER_CANCELLABLE,
  FORCE_COMPLETABLE,
  PASSENGER_CANCELLABLE,
  PRE_ACCEPT,
  type TripStatus,
} from "./trip-status";

export const CANCEL_ACTORS = ["passenger", "driver", "admin", "system"] as const;
export type CancelActor = (typeof CANCEL_ACTORS)[number];

/** Passenger, before a driver accepts (requested or matched). */
export const PASSENGER_PRE_ACCEPT_REASONS = [
  "changed_mind",
  "wrong_pickup",
  "found_other_ride",
  "waited_too_long_for_match",
  "other",
] as const;

/** Passenger, after accept (accepted or arrived). */
export const PASSENGER_POST_ACCEPT_REASONS = [
  "changed_mind",
  "wrong_pickup",
  "found_other_ride",
  "driver_taking_too_long",
  "driver_not_moving",
  "cannot_contact_driver",
  "driver_asked_to_cancel",
  "safety_concern",
  "other",
] as const;

/** Every passenger reason, each once (the OpenAPI enum). */
export const PASSENGER_CANCEL_REASONS = [
  "changed_mind",
  "wrong_pickup",
  "found_other_ride",
  "waited_too_long_for_match",
  "driver_taking_too_long",
  "driver_not_moving",
  "cannot_contact_driver",
  "driver_asked_to_cancel",
  "safety_concern",
  "other",
] as const;
export type PassengerCancelReason = (typeof PASSENGER_CANCEL_REASONS)[number];

/** Driver, accepted or arrived only. `passenger_no_show` is restricted (canCancelAsNoShow). */
export const DRIVER_CANCEL_REASONS = [
  "passenger_no_show",
  "passenger_asked_to_cancel",
  "cannot_reach_pickup",
  "vehicle_problem",
  "unsafe_passenger",
  "wrong_pickup_location",
  "driver_emergency",
  "other",
] as const;
export type DriverCancelReason = (typeof DRIVER_CANCEL_REASONS)[number];

/** Admin, any live status; details always required. */
export const ADMIN_CANCEL_REASONS = [
  "admin_passenger_request",
  "admin_driver_request",
  "admin_safety",
  "admin_duplicate_booking",
  "admin_other",
] as const;
export type AdminCancelReason = (typeof ADMIN_CANCEL_REASONS)[number];

/** The code `POST /admin/trips/:id/force-close` writes (D3); not accepted on /cancel. */
export const ADMIN_FORCE_CLOSE_REASON = "admin_force_close";

/**
 * Written only by `POST /trips/:id/fare-confirm`: the passenger did not take the
 * higher fare. Free, and counted against nobody; not accepted on /cancel.
 */
export const FARE_CANCEL_REASON = "fare_change_declined";

/** Written only by the trip sweeper. */
export const SYSTEM_CANCEL_REASONS = ["no_driver_found", "offer_timeouts_exhausted"] as const;
export type SystemCancelReason = (typeof SYSTEM_CANCEL_REASONS)[number];

/** What the sweeper of older servers wrote; the first one wrote it to `cancel_reason` only, with no code. */
export const LEGACY_NO_DRIVER_REASON = "no_driver_available";

/** A request the system ended because no driver was found. */
export const NO_DRIVER_REASONS: readonly string[] = [...SYSTEM_CANCEL_REASONS, LEGACY_NO_DRIVER_REASON];

/**
 * The single reason list of builds before Part 23, offered at every stage.
 * Requests without a `clientRequestId` (only those builds omit it) may still
 * send these at any passenger stage, `other` without details. They are
 * stored unchanged, except a passenger's `driver_emergency`, stored as
 * `other` (it was never the passenger's emergency).
 */
export const LEGACY_PASSENGER_REASONS = [
  "changed_mind",
  "wrong_pickup",
  "driver_taking_too_long",
  "cannot_contact_driver",
  "safety_concern",
  "driver_emergency",
  "other",
] as const;

/** E-jeep reservation cancel: an optional passenger reason. */
export const RESERVATION_CANCEL_REASONS = ["changed_mind", "schedule_changed", "found_other_ride", "other"] as const;
export type ReservationCancelReason = (typeof RESERVATION_CANCEL_REASONS)[number];

export const CANCEL_DETAILS_MIN = 5;
export const CANCEL_DETAILS_MAX = 300;

/** Part 23 no-show rule: arrived this long ago (server time), within this radius of the pickup. */
export const NO_SHOW_WAIT_MS = 5 * 60_000;
export const NO_SHOW_RADIUS_M = 150;

const includes = (list: readonly string[], value: string | null | undefined): boolean =>
  value != null && list.includes(value);

/** The reasons `actor` may give at `stage`, or null when it may not cancel then. */
export function reasonsFor(actor: CancelActor, stage: string): readonly string[] | null {
  switch (actor) {
    case "passenger":
      if (!includes(PASSENGER_CANCELLABLE, stage)) return null;
      return includes(PRE_ACCEPT, stage) ? PASSENGER_PRE_ACCEPT_REASONS : PASSENGER_POST_ACCEPT_REASONS;
    case "driver":
      return includes(DRIVER_CANCELLABLE, stage) ? DRIVER_CANCEL_REASONS : null;
    case "admin":
      return includes(ADMIN_CANCELLABLE, stage) ? ADMIN_CANCEL_REASONS : null;
    case "system":
      return null;
  }
}

/** The statuses `actor` may cancel from (the conditional update's WHERE). */
export function cancellableStages(actor: Exclude<CancelActor, "system">): readonly TripStatus[] {
  if (actor === "passenger") return PASSENGER_CANCELLABLE;
  if (actor === "driver") return DRIVER_CANCELLABLE;
  return ADMIN_CANCELLABLE;
}

function requiresDetails(actor: CancelActor, reason: string): boolean {
  return actor === "admin" || reason === "other";
}

export type CancelValidation =
  | { ok: true; reasonCode: string; details: string | null }
  | { ok: false; status: 400 | 409; code: string; error: string };

/**
 * Checks a cancel request against the caller's actor set and the trip's
 * current status. A stage the actor can't cancel from is 409 (the trip
 * changed, or it is past cancelling); a wrong reason or bad details is 400.
 */
export function validateCancel(input: {
  actor: CancelActor;
  stage: string;
  reason: string;
  details?: string | null;
  legacy: boolean;
}): CancelValidation {
  const { actor, stage, reason, legacy } = input;
  const allowed = reasonsFor(actor, stage);
  if (!allowed) {
    return {
      ok: false,
      status: 409,
      code: "CANCEL_NOT_ALLOWED",
      error:
        actor === "driver" && stage === "matched"
          ? "Decline the offer instead of cancelling."
          : "This trip can no longer be cancelled in the app.",
    };
  }
  const details = input.details?.trim() ? input.details.trim() : null;
  if (details && details.length > CANCEL_DETAILS_MAX) {
    return { ok: false, status: 400, code: "CANCEL_DETAILS_INVALID", error: `Keep the details under ${CANCEL_DETAILS_MAX} characters.` };
  }

  if (actor === "passenger" && legacy && !includes(allowed, reason) && includes(LEGACY_PASSENGER_REASONS, reason)) {
    return { ok: true, reasonCode: reason === "driver_emergency" ? "other" : reason, details };
  }
  if (!includes(allowed, reason)) {
    // A pre-accept reason after accept: the driver accepted while the
    // passenger chose it. That is a lost race (409), not a bad request.
    if (actor === "passenger" && !includes(PRE_ACCEPT, stage) && includes(PASSENGER_PRE_ACCEPT_REASONS, reason)) {
      return { ok: false, status: 409, code: "TRIP_CHANGED", error: "This trip already changed. Refresh and try again." };
    }
    return { ok: false, status: 400, code: "CANCEL_REASON_INVALID", error: "Choose one of the listed reasons for this stage." };
  }
  const legacyOther = actor === "passenger" && legacy && reason === "other";
  if (requiresDetails(actor, reason) && !legacyOther && (!details || details.length < CANCEL_DETAILS_MIN)) {
    return {
      ok: false,
      status: 400,
      code: "CANCEL_DETAILS_REQUIRED",
      error: `Describe the reason in ${CANCEL_DETAILS_MIN}–${CANCEL_DETAILS_MAX} characters.`,
    };
  }
  return { ok: true, reasonCode: reason, details };
}

/* ------------------------------------------------------------------ */
/* Passenger no-show                                                   */
/* ------------------------------------------------------------------ */

export type NoShowCheck =
  | { ok: true; distanceM: number }
  | {
      ok: false;
      code:
        | "NO_SHOW_NOT_ARRIVED"
        | "NO_SHOW_WAIT"
        | "NO_SHOW_LOCATION_REQUIRED"
        | "NO_SHOW_LOCATION_STALE"
        | "NO_SHOW_LOCATION_MOCKED"
        | "NO_SHOW_TOO_FAR";
      error: string;
      remainingSeconds?: number;
      distanceM?: number;
    };

/**
 * `passenger_no_show` is allowed only when the trip is `arrived`, at least
 * NO_SHOW_WAIT_MS passed since `arrived_at` by server time `now`, and the
 * driver's fresh position is within NO_SHOW_RADIUS_M of the pickup. A
 * position the phone reported as mocked (a fake-GPS app) never counts. The
 * wait is reported first, so the app can show its countdown.
 */
export function canCancelAsNoShow(
  trip: { status: string; arrivedAt: Date | null; pickupLat: number; pickupLon: number },
  driverPos: { lat: number; lon: number; capturedAt: Date; mocked?: boolean } | null,
  now: Date,
): NoShowCheck {
  if (trip.status !== "arrived" || !trip.arrivedAt) {
    return { ok: false, code: "NO_SHOW_NOT_ARRIVED", error: "Mark yourself arrived at the pickup first." };
  }
  const waitedMs = now.getTime() - trip.arrivedAt.getTime();
  if (waitedMs < NO_SHOW_WAIT_MS) {
    const remainingSeconds = Math.ceil((NO_SHOW_WAIT_MS - waitedMs) / 1000);
    return {
      ok: false,
      code: "NO_SHOW_WAIT",
      error: "Wait 5 minutes at the pickup before cancelling for a no-show.",
      remainingSeconds,
    };
  }
  if (!driverPos) {
    return { ok: false, code: "NO_SHOW_LOCATION_REQUIRED", error: "A current GPS position is required. Turn on location and try again." };
  }
  if (now.getTime() - driverPos.capturedAt.getTime() > NO_SHOW_LOCATION_FRESH_MS) {
    return { ok: false, code: "NO_SHOW_LOCATION_STALE", error: "Your GPS position is out of date. Wait for a location update and try again." };
  }
  if (driverPos.mocked) {
    return {
      ok: false,
      code: "NO_SHOW_LOCATION_MOCKED",
      error: "Your phone is reporting a fake (mock) location. Turn off any fake-GPS app, wait for a real location and try again.",
    };
  }
  const distanceM = haversineMeters(driverPos, { lat: trip.pickupLat, lon: trip.pickupLon });
  if (distanceM > NO_SHOW_RADIUS_M) {
    return {
      ok: false,
      code: "NO_SHOW_TOO_FAR",
      error: `You are about ${Math.round(distanceM)} m from the pickup. Wait at the pickup point to cancel for a no-show.`,
      distanceM,
    };
  }
  return { ok: true, distanceM };
}

/* ------------------------------------------------------------------ */
/* Notifications and what the other party sees                         */
/* ------------------------------------------------------------------ */

/** Passenger reasons the driver may see, as a short neutral label. Anything else is shown without a reason. */
const PASSENGER_REASON_LABEL_FOR_DRIVER: Record<string, string> = {
  changed_mind: "changed their mind",
  found_other_ride: "found another ride",
  wrong_pickup: "wrong pickup point",
};

/** Driver reasons the passenger may see. `unsafe_passenger` and `other` are shown without a reason. */
const DRIVER_REASON_LABEL_FOR_PASSENGER: Record<string, string> = {
  passenger_asked_to_cancel: "cancelled at your request",
  cannot_reach_pickup: "can't reach the pickup point",
  vehicle_problem: "vehicle problem",
  wrong_pickup_location: "pickup location problem",
  driver_emergency: "driver emergency",
};

const NO_SHOW_NOTICE = "Your driver waited 5 minutes at the pickup and cancelled the trip.";
const NOT_COUNTED = "This does not count against you.";

export type CancelAudience = "passenger" | "driver";

/**
 * The push copy for `audience` when `actor` cancelled with `reasonCode`.
 * Neutral: a short label at most, never the free-text details, never the
 * passenger's blame. A passenger's cancel while the fare question was open
 * (`fareConfirmStatus` declined) is free for the driver too, and says so.
 */
export function cancelNotice(
  cancel: { actor: CancelActor; reasonCode: string | null; fareConfirmStatus?: string | null },
  audience: CancelAudience,
): { title: string; body: string } {
  const title = "Trip cancelled";
  const { actor, reasonCode } = cancel;
  if (reasonCode === FARE_CANCEL_REASON) {
    return {
      title: "Ride cancelled",
      body:
        audience === "passenger"
          ? "You did not take the new fare."
          : `The passenger did not OK the new fare. ${NOT_COUNTED}`,
    };
  }
  if (actor === "passenger") {
    const label = reasonCode ? PASSENGER_REASON_LABEL_FOR_DRIVER[reasonCode] : undefined;
    if (audience === "passenger") return { title, body: "You cancelled the trip." };
    const body = label ? `The passenger cancelled — ${label}` : "The passenger cancelled the trip";
    return { title, body: cancel.fareConfirmStatus === "declined" ? `${body}. ${NOT_COUNTED}` : body };
  }
  if (actor === "driver") {
    if (audience === "driver") return { title, body: "You cancelled the trip." };
    if (reasonCode === "passenger_no_show") return { title, body: NO_SHOW_NOTICE };
    if (reasonCode === "passenger_asked_to_cancel") return { title, body: "Your driver cancelled the trip at your request" };
    const label = reasonCode ? DRIVER_REASON_LABEL_FOR_PASSENGER[reasonCode] : undefined;
    return { title, body: label ? `Your driver cancelled — ${label}` : "Your driver cancelled the trip" };
  }
  if (actor === "admin") return { title, body: "MOVE operations cancelled the trip." };
  return {
    title,
    body: audience === "passenger" ? "No driver was available. Please try booking again." : "The trip was cancelled.",
  };
}

type CancelFields = {
  cancelledByRole: string | null;
  cancelReasonCode: string | null;
  cancelReason: string | null;
  cancelDetails: string | null;
  fareConfirmStatus?: string | null;
};

/**
 * What `viewer` sees of a trip's cancel fields. Admins and the party who
 * cancelled see everything. The other party never sees the free-text
 * details, and sees the reason code only when it is neutral for them (a
 * label exists, or the system cancelled). `cancelReasonLabel` is the same
 * copy as the push.
 */
export function cancelFieldsForViewer<T extends CancelFields>(
  trip: T,
  viewer: "passenger" | "driver" | "admin",
): T & { cancelReasonLabel: string | null } {
  const actor = trip.cancelledByRole as CancelActor | null;
  if (!actor) return { ...trip, cancelReasonLabel: null };
  const audience: CancelAudience = viewer === "driver" ? "driver" : "passenger";
  const cancelReasonLabel = cancelNotice({ actor, reasonCode: trip.cancelReasonCode, fareConfirmStatus: trip.fareConfirmStatus }, audience).body;
  if (viewer === "admin" || viewer === actor) return { ...trip, cancelReasonLabel };
  const code = trip.cancelReasonCode;
  const neutral =
    actor === "system" ||
    code === FARE_CANCEL_REASON ||
    (actor === "passenger" && code != null && code in PASSENGER_REASON_LABEL_FOR_DRIVER) ||
    (actor === "driver" && code != null && (code in DRIVER_REASON_LABEL_FOR_PASSENGER || code === "passenger_no_show"));
  return {
    ...trip,
    cancelReasonCode: neutral ? code : null,
    cancelReason: null,
    cancelDetails: null,
    cancelReasonLabel,
  };
}

/* ------------------------------------------------------------------ */
/* Side effects and system reasons                                     */
/* ------------------------------------------------------------------ */

/**
 * What a cancel does besides cancelling: `vehicle_problem` and
 * `driver_emergency` (driver) end the driver's shift; `unsafe_passenger`
 * and `safety_concern` file a `safety_report` incident for the office, but
 * only once a driver is assigned (accepted, arrived, in_progress). Before
 * accept (an old build's `safety_concern` at requested/matched) only the
 * reason is recorded: no incident, no admin push (review m3).
 */
export function cancelSideEffects(
  actor: CancelActor,
  reasonCode: string,
  stage: string,
): { goOffline: boolean; safetyReport: boolean } {
  return {
    goOffline: actor === "driver" && (reasonCode === "vehicle_problem" || reasonCode === "driver_emergency"),
    safetyReport:
      includes(SAFETY_REPORT_STAGES, stage) &&
      ((actor === "driver" && reasonCode === "unsafe_passenger") ||
        (actor === "passenger" && reasonCode === "safety_concern")),
  };
}

/** A safety report needs an assigned driver (review m3). */
export const SAFETY_REPORT_STAGES = FORCE_COMPLETABLE;

export const SAFETY_REPORT_INCIDENT_TYPE = "safety_report";
export const SAFETY_REPORT_SEVERITY = "high";
export const DRIVER_OFFLINE_NOTICE = "You're offline. Go online when you're ready.";

/**
 * The sweeper's reason: at least one offer ran out unanswered, or no offer
 * timed out (nobody offered, or every offer was declined) (review m7).
 */
export function systemCancelReason(expiredOffers: number): SystemCancelReason {
  return expiredOffers > 0 ? "offer_timeouts_exhausted" : "no_driver_found";
}

/* ------------------------------------------------------------------ */
/* E-jeep reservations                                                 */
/* ------------------------------------------------------------------ */

export function validateReservationCancel(body: { reason?: string | null; details?: string | null }):
  | { ok: true; reasonCode: ReservationCancelReason | null; details: string | null }
  | { ok: false; error: string } {
  const details = body.details?.trim() ? body.details.trim() : null;
  if (body.reason == null) {
    return details ? { ok: false, error: "Choose a reason to add details." } : { ok: true, reasonCode: null, details: null };
  }
  if (!includes(RESERVATION_CANCEL_REASONS, body.reason)) return { ok: false, error: "Choose one of the listed reasons." };
  if (details && details.length > CANCEL_DETAILS_MAX) return { ok: false, error: `Keep the details under ${CANCEL_DETAILS_MAX} characters.` };
  return { ok: true, reasonCode: body.reason as ReservationCancelReason, details };
}

/* ------------------------------------------------------------------ */
/* Migration backfill (0012), mirrored by its SQL                       */
/* ------------------------------------------------------------------ */

/**
 * `cancelled_by_role` and `cancel_stage` for a trip cancelled before Part 23.
 * Role: no canceller → system; the trip's own passenger or driver → that
 * side; otherwise the canceller's user role. Stage: the latest lifecycle
 * timestamp set.
 */
export function backfillCancelMetadata(row: {
  cancelledBy: string | null;
  cancellerRole: string | null;
  passengerId: string;
  driverId: string | null;
  startedAt: Date | null;
  arrivedAt: Date | null;
  acceptedAt: Date | null;
}): { role: CancelActor; stage: TripStatus } {
  let role: CancelActor;
  if (row.cancelledBy == null) role = "system";
  else if (row.cancelledBy === row.passengerId) role = "passenger";
  else if (row.cancelledBy === row.driverId) role = "driver";
  else if (row.cancellerRole === "passenger") role = "passenger";
  else if (row.cancellerRole === "driver" || row.cancellerRole === "driver_applicant") role = "driver";
  else role = "admin";

  let stage: TripStatus;
  if (row.startedAt) stage = "in_progress";
  else if (row.arrivedAt) stage = "arrived";
  else if (row.acceptedAt) stage = "accepted";
  else if (row.driverId) stage = "matched";
  else stage = "requested";
  return { role, stage };
}

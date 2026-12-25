/**
 * Driver cancellation reasons and the passenger no-show display (Part 23):
 * the one place the driver apps keep the reason list, its labels and the
 * rules the cancel sheets use.
 *
 * Plain TypeScript with no React Native imports so it can be unit tested
 * with node:test. The codes and their order are Part 23's, verbatim, and a
 * test ties them to the server's `lib/cancel-reasons.ts`. The type imports
 * tie them to the generated OpenAPI enums at typecheck.
 *
 * The server decides everything here. The no-show countdown and distance
 * hint are display only (rule 9): the server checks the 5-minute wait from
 * `arrived_at`, a fresh fix and the 150 m radius when the request arrives,
 * and answers 409 with `remainingSeconds` while the wait is not over.
 */
import type {
  DriverCancelReason,
  ReservationCancelReason,
} from "@workspace/api-client-react";

export interface DriverReasonOption {
  code: DriverCancelReason;
  label: string;
  /** What else this reason does, shown under the label. */
  hint?: string;
}

/** Accepted or arrived only. On `matched` the driver declines instead. */
export const DRIVER_CANCEL_REASONS = [
  { code: "passenger_no_show", label: "Passenger didn't show" },
  { code: "passenger_asked_to_cancel", label: "Passenger asked me to cancel" },
  { code: "cannot_reach_pickup", label: "Can't reach the pickup (road, flood or unsafe)" },
  { code: "vehicle_problem", label: "Vehicle problem", hint: "You'll go offline." },
  { code: "unsafe_passenger", label: "Safety concern about the passenger", hint: "The MOVE office will review this." },
  { code: "wrong_pickup_location", label: "Wrong pickup location" },
  { code: "driver_emergency", label: "Personal emergency", hint: "You'll go offline." },
  { code: "other", label: "Other reason" },
] as const satisfies readonly DriverReasonOption[];

export const CANCEL_DETAILS_MIN = 5;
export const CANCEL_DETAILS_MAX = 300;

/** Part 23: arrived this long before a no-show cancel, within this radius. */
export const NO_SHOW_WAIT_MS = 5 * 60_000;
export const NO_SHOW_RADIUS_M = 150;

/** Drivers cancel from accepted or arrived only; matched is a decline. */
export function driverCanCancel(status: string | null | undefined): boolean {
  return status === "accepted" || status === "arrived";
}

/** The reasons the driver may pick at `status`, or null when there is no cancel. */
export function driverCancelReasons(
  status: string | null | undefined,
): readonly DriverReasonOption[] | null {
  return driverCanCancel(status) ? DRIVER_CANCEL_REASONS : null;
}

/** Whether the driver's cancel can be sent, and the message to show when not. */
export function driverCancelReady(
  status: string | null | undefined,
  reason: string | null,
  details: string,
  noShow: NoShowDisplay,
): { ok: true } | { ok: false; message: string | null } {
  if (!driverCanCancel(status)) {
    return { ok: false, message: "This trip can no longer be cancelled in the app." };
  }
  if (!reason || !DRIVER_CANCEL_REASONS.some((r) => r.code === reason)) {
    return { ok: false, message: null };
  }
  if (reason === "passenger_no_show" && noShow.kind !== "ready") {
    return { ok: false, message: noShow.hint };
  }
  if (reason !== "other") return { ok: true };
  const length = details.trim().length;
  if (length < CANCEL_DETAILS_MIN) {
    return { ok: false, message: `Describe the reason (at least ${CANCEL_DETAILS_MIN} characters).` };
  }
  if (length > CANCEL_DETAILS_MAX) {
    return { ok: false, message: `Keep it under ${CANCEL_DETAILS_MAX} characters.` };
  }
  return { ok: true };
}

export function driverCancelBody(
  reason: DriverCancelReason,
  details: string,
  clientRequestId: string,
): { reason: DriverCancelReason; details?: string; clientRequestId: string } {
  const trimmed = details.trim();
  return reason === "other" && trimmed
    ? { reason, details: trimmed, clientRequestId }
    : { reason, clientRequestId };
}

/* ------------------------------------------------------------------ */
/* Passenger no-show display                                           */
/* ------------------------------------------------------------------ */

export type NoShowDisplay =
  | { kind: "not_arrived"; hint: string }
  | { kind: "waiting"; remainingSeconds: number; countdown: string; hint: string }
  | { kind: "ready"; hint: string };

/** "4:05" for 245 seconds. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * When the no-show option becomes available, for display. The wait counts
 * from the server's `arrivedAt`. `serverAvailableAtMs` is the local time the
 * server last said it opens (now + its `remainingSeconds`, from a 409
 * NO_SHOW_WAIT): when known it wins, since the device clock may be off.
 */
export function noShowDisplay(
  trip: { status: string; arrivedAt?: string | null },
  nowMs: number,
  serverAvailableAtMs: number | null = null,
  arrivedSeenAtMs: number | null = null,
): NoShowDisplay {
  const arrived = trip.arrivedAt ? Date.parse(trip.arrivedAt) : NaN;
  if (trip.status !== "arrived" || !Number.isFinite(arrived)) {
    return {
      kind: "not_arrived",
      hint: "Available after you arrive and wait 5 minutes at the pickup.",
    };
  }
  // `arrivedSeenAtMs` is the local time this session first saw the trip
  // arrived. A slow device clock would otherwise keep the option shut past
  // the real 5:00 with no request able to correct it (review M1); the
  // earlier of the two bounds that delay. The server still decides.
  const fromServerTime = arrived + NO_SHOW_WAIT_MS;
  const availableAt =
    serverAvailableAtMs ??
    (arrivedSeenAtMs != null
      ? Math.min(fromServerTime, arrivedSeenAtMs + NO_SHOW_WAIT_MS)
      : fromServerTime);
  // Never more than the whole wait: a clock can run behind, and `nowMs` can be from before the arrival.
  const remainingSeconds = Math.ceil(Math.min(availableAt - nowMs, NO_SHOW_WAIT_MS) / 1000);
  if (remainingSeconds > 0) {
    const countdown = formatCountdown(remainingSeconds);
    return {
      kind: "waiting",
      remainingSeconds,
      countdown,
      hint: `Available in ${countdown}. Wait at the pickup.`,
    };
  }
  return {
    kind: "ready",
    hint: `Stay within ${NO_SHOW_RADIUS_M} m of the pickup.`,
  };
}

/** Great-circle distance in metres (the server's haversine, for the hint only). */
export function distanceMeters(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * A warning when the phone's own fix is clearly outside the no-show radius.
 * Display only: the server uses its own freshest position, so the option is
 * never disabled for this.
 */
export function noShowDistanceHint(
  driver: { lat: number; lon: number } | null,
  pickup: { lat: number; lon: number },
): string | null {
  if (!driver) return null;
  const m = distanceMeters(driver, pickup);
  if (m <= NO_SHOW_RADIUS_M) return null;
  return `You're about ${Math.round(m)} m from the pickup. Move within ${NO_SHOW_RADIUS_M} m to cancel for a no-show.`;
}

/* ------------------------------------------------------------------ */
/* What the driver sees after a cancel                                 */
/* ------------------------------------------------------------------ */

/**
 * The notice for a cancelled trip: only the server's neutral
 * `cancelReasonLabel`. The driver app never shows a passenger's reason code
 * or details; the server already hides the ones that blame the driver.
 */
export function cancelledTripNotice(trip: {
  status: string;
  cancelReasonLabel?: string | null;
}): string | null {
  if (trip.status !== "cancelled") return null;
  return trip.cancelReasonLabel?.trim() || "This trip was cancelled.";
}

/** Driver reasons whose cancel also ends the driver's shift on the server. */
export const OFFLINE_CANCEL_REASONS = ["vehicle_problem", "driver_emergency"] as const;

/**
 * Whether this cancelled trip took its driver offline: the driver cancelled
 * it for `vehicle_problem` or `driver_emergency`. The driver is the
 * canceller, so the server shows them the full role and code. Used when the
 * response doesn't say so: a replay, or a lost outcome read back by refetch
 * (review I1).
 */
export function cancelTakesDriverOffline(trip: {
  status: string;
  cancelledByRole?: string | null;
  cancelReasonCode?: string | null;
}): boolean {
  return (
    trip.status === "cancelled" &&
    trip.cancelledByRole === "driver" &&
    trip.cancelReasonCode != null &&
    (OFFLINE_CANCEL_REASONS as readonly string[]).includes(trip.cancelReasonCode)
  );
}

/** What the server says about that (its DRIVER_OFFLINE_NOTICE). */
const SERVER_OFFLINE_NOTICE = "You're offline. Go online when you're ready.";

/**
 * What the driver reads when a cancel ended the shift. `answer`: the server's
 * answer to the driver's own cancel, or null when the app found out by itself.
 */
export function driverOfflineAlert(answer: { notice?: string } | null): { title: string; message: string } {
  if (!answer) return { title: "You're offline", message: SERVER_OFFLINE_NOTICE };
  return {
    title: "Trip cancelled",
    message:
      answer.notice && answer.notice !== SERVER_OFFLINE_NOTICE
        ? answer.notice
        : "You're offline now, so no new rides come. Go online when you're ready.",
  };
}

/** The e-jeep manifest's label for a passenger's optional reservation reason. */
export const RESERVATION_REASON_LABELS: Record<ReservationCancelReason, string> = {
  changed_mind: "changed plans",
  schedule_changed: "schedule changed",
  found_other_ride: "found another ride",
  other: "other reason",
};

export function reservationCancelNote(ticket: {
  status: string;
  cancelReasonCode?: string | null;
}): string | null {
  if (ticket.status !== "cancelled" || !ticket.cancelReasonCode) return null;
  const label = RESERVATION_REASON_LABELS[ticket.cancelReasonCode as ReservationCancelReason];
  return label ? `Passenger: ${label}` : null;
}

/* ------------------------------------------------------------------ */
/* Errors and the request key                                          */
/* ------------------------------------------------------------------ */

export type CancelFailureKind = "changed" | "invalid" | "unknown" | "rejected";

export interface CancelFailure {
  kind: CancelFailureKind;
  status: number | null;
  code: string | null;
  message: string | null;
  remainingSeconds: number | null;
}

/**
 * - "changed": 409. The trip moved on, or the no-show rule refused
 *   (NO_SHOW_* with `remainingSeconds` for the wait). Refetch.
 * - "invalid": 400, the reason or details were refused.
 * - "unknown": no server answer (offline, network, 5xx); keep the key.
 * - "rejected": any other answer (401, 403, 404).
 */
export function classifyCancelError(error: unknown): CancelFailure {
  const e = error as { status?: unknown; data?: unknown } | null;
  const status = typeof e?.status === "number" ? e.status : null;
  const data = (e?.data && typeof e.data === "object" ? e.data : {}) as {
    error?: unknown;
    code?: unknown;
    remainingSeconds?: unknown;
  };
  const code = typeof data.code === "string" ? data.code : null;
  const message = typeof data.error === "string" && data.error ? data.error : null;
  const remainingSeconds =
    typeof data.remainingSeconds === "number" && Number.isFinite(data.remainingSeconds)
      ? Math.max(0, Math.ceil(data.remainingSeconds))
      : null;
  const kind: CancelFailureKind =
    status === null || status >= 500
      ? "unknown"
      : status === 409
        ? "changed"
        : status === 400
          ? "invalid"
          : "rejected";
  return { kind, status, code, message, remainingSeconds };
}

/**
 * The clientRequestId to keep after an attempt (rule 6): kept only after an
 * unknown outcome, so the retry is the same request. The server does not
 * store it (Task 57 review m12); a replay answers 200 with the reason first
 * recorded, which is what the app then shows.
 */
export function cancelKeyAfter(
  current: string | null,
  outcome: "success" | CancelFailureKind,
): string | null {
  return outcome === "unknown" ? current : null;
}

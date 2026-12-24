/**
 * Passenger cancellation reasons (Part 23): the one place the passenger app
 * keeps the reason lists, their labels and the rules the cancel sheets use.
 *
 * Plain TypeScript with no React Native imports so it can be unit tested
 * with node:test. The codes and their order are Part 23's, verbatim, and a
 * test ties them to the server's `lib/cancel-reasons.ts`. The type imports
 * tie them to the generated OpenAPI enums at typecheck.
 *
 * The server decides: it checks the reason against the trip's stage when the
 * request arrives (400 for a reason that doesn't fit, 409 when the trip
 * changed meanwhile). The app only offers the list for the stage it last saw.
 */
import type {
  PassengerCancelReason,
  ReservationCancelReason,
} from "@workspace/api-client-react";

export interface ReasonOption<Code extends string> {
  code: Code;
  label: string;
}

/** Before a driver accepts (requested or matched). */
export const PASSENGER_PRE_ACCEPT_REASONS = [
  { code: "changed_mind", label: "I changed my mind" },
  { code: "wrong_pickup", label: "Wrong pickup point" },
  { code: "found_other_ride", label: "I found another ride" },
  { code: "waited_too_long_for_match", label: "Waited too long for a driver" },
  { code: "other", label: "Other reason" },
] as const satisfies readonly ReasonOption<PassengerCancelReason>[];

/** After a driver accepts (accepted or arrived). */
export const PASSENGER_POST_ACCEPT_REASONS = [
  { code: "changed_mind", label: "I changed my mind" },
  { code: "wrong_pickup", label: "Wrong pickup point" },
  { code: "found_other_ride", label: "I found another ride" },
  { code: "driver_taking_too_long", label: "Driver is taking too long" },
  { code: "driver_not_moving", label: "Driver isn't moving" },
  { code: "cannot_contact_driver", label: "I can't contact the driver" },
  { code: "driver_asked_to_cancel", label: "Driver asked me to cancel" },
  { code: "safety_concern", label: "Safety concern" },
  { code: "other", label: "Other reason" },
] as const satisfies readonly ReasonOption<PassengerCancelReason>[];

/** E-jeep reservation cancel: the reason is optional. */
export const RESERVATION_CANCEL_REASONS = [
  { code: "changed_mind", label: "I changed my mind" },
  { code: "schedule_changed", label: "My schedule changed" },
  { code: "found_other_ride", label: "I found another ride" },
  { code: "other", label: "Other reason" },
] as const satisfies readonly ReasonOption<ReservationCancelReason>[];

export const CANCEL_DETAILS_MIN = 5;
export const CANCEL_DETAILS_MAX = 300;

const PRE_ACCEPT_STAGES = ["requested", "matched"];
const POST_ACCEPT_STAGES = ["accepted", "arrived"];

/**
 * The reasons a passenger may pick at trip `status`, or null when the app
 * offers no cancel then (in_progress and the final states).
 */
export function passengerCancelReasons(
  status: string | null | undefined,
): readonly ReasonOption<PassengerCancelReason>[] | null {
  if (status && PRE_ACCEPT_STAGES.includes(status)) return PASSENGER_PRE_ACCEPT_REASONS;
  if (status && POST_ACCEPT_STAGES.includes(status)) return PASSENGER_POST_ACCEPT_REASONS;
  return null;
}

/**
 * Whether the passenger's cancel can still be sent: a reason from the list
 * for the current stage, and for "Other" details of 5–300 characters after
 * trimming. Returns the message to show under the field when it can't.
 */
export function passengerCancelReady(
  status: string | null | undefined,
  reason: string | null,
  details: string,
): { ok: true } | { ok: false; message: string | null } {
  const reasons = passengerCancelReasons(status);
  if (!reasons) return { ok: false, message: "This trip can no longer be cancelled in the app." };
  if (!reason || !reasons.some((r) => r.code === reason)) return { ok: false, message: null };
  if (reason !== "other") return { ok: true };
  const length = details.trim().length;
  if (length < CANCEL_DETAILS_MIN) {
    return { ok: false, message: `Tell us a little more (at least ${CANCEL_DETAILS_MIN} characters).` };
  }
  if (length > CANCEL_DETAILS_MAX) {
    return { ok: false, message: `Keep it under ${CANCEL_DETAILS_MAX} characters.` };
  }
  return { ok: true };
}

/**
 * The body to send. Details go only with "Other"; a reason that isn't in the
 * list for the stage is never sent.
 */
export function passengerCancelBody(
  reason: PassengerCancelReason,
  details: string,
  clientRequestId: string,
): { reason: PassengerCancelReason; details?: string; clientRequestId: string } {
  const trimmed = details.trim();
  return reason === "other" && trimmed
    ? { reason, details: trimmed, clientRequestId }
    : { reason, clientRequestId };
}

/**
 * Codes for "no driver was found". The sweeper writes `no_driver_found` or
 * `offer_timeouts_exhausted` (Part 22 / C1); trips cancelled before that carry
 * the legacy `no_driver_available`.
 */
export const NO_DRIVER_CANCEL_CODES = [
  "no_driver_found",
  "offer_timeouts_exhausted",
  "no_driver_available",
] as const;

export function isNoDriverCancel(trip: {
  status: string;
  cancelReasonCode?: string | null;
  cancelReason?: string | null;
}): boolean {
  if (trip.status !== "cancelled") return false;
  const code = trip.cancelReasonCode ?? trip.cancelReason ?? null;
  return code != null && (NO_DRIVER_CANCEL_CODES as readonly string[]).includes(code);
}

/** Set by the server only: the passenger did not take the higher fare. */
export const FARE_DECLINED_CODE = "fare_change_declined";
export const FARE_DECLINED_NOTICE = "You did not take the new fare.";

/**
 * The one-line notice for a cancelled trip. It is the server's neutral
 * `cancelReasonLabel` (the same copy as the push); the app never builds one
 * from codes or details, except for a new fare that was not taken.
 */
export function cancelledTripNotice(trip: {
  status: string;
  cancelReasonCode?: string | null;
  cancelReasonLabel?: string | null;
}): string | null {
  if (trip.status !== "cancelled") return null;
  if (trip.cancelReasonCode === FARE_DECLINED_CODE) return FARE_DECLINED_NOTICE;
  return trip.cancelReasonLabel?.trim() || "This trip was cancelled.";
}

/* ------------------------------------------------------------------ */
/* Request keys and errors                                             */
/* ------------------------------------------------------------------ */

/** RFC 4122 version 4 UUID. `random` returns [0, 1); injectable for tests. */
export function uuidV4(random: () => number = Math.random): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(random() * 256) & 0xff);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * How a failed cancel ends:
 * - "changed": 409, the trip moved on (a driver accepted, it started, it was
 *   already cancelled by someone else). Refetch and show the current state.
 * - "invalid": 400, the reason or details were refused. Keep the sheet open.
 * - "unknown": no server answer (offline, network, 5xx). The request may
 *   have landed, so a retry keeps the same clientRequestId.
 * - "rejected": any other server answer (401, 403, 404).
 */
export type CancelFailureKind = "changed" | "invalid" | "unknown" | "rejected";

export interface CancelFailure {
  kind: CancelFailureKind;
  status: number | null;
  code: string | null;
  message: string | null;
  remainingSeconds: number | null;
}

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
 * The clientRequestId to keep after an attempt (rule 6): made when the user
 * acts and kept until the cancel succeeds. Only an unknown outcome keeps it,
 * so the retry is the same request. A definitive answer drops it.
 *
 * The server does not store the key (Task 57 review m12): its idempotency is
 * the same-actor replay of an already cancelled trip, which answers 200 with
 * the reason first recorded. So after a replay the app shows the reason the
 * server returns, never the one picked on the retry.
 */
export function cancelKeyAfter(
  current: string | null,
  outcome: "success" | CancelFailureKind,
): string | null {
  return outcome === "unknown" ? current : null;
}

import { z } from "zod";

/**
 * Part 17 driver SOS: the pure rules. Database work is in lib/sos-db.ts and
 * the routes in routes/sos.ts.
 *
 * An SOS is an `incident_reports` row of type `sos`, severity `critical`.
 * Its status goes open -> reviewing (an admin acknowledged) -> resolved (the
 * office resolved it, the driver cancelled, or the account was deleted).
 * Resolved is final. One open (open or reviewing) SOS per driver, held by the
 * partial unique index `incident_reports_one_open_sos` (rule 3).
 */

/** The SOS status set (rule 2): the predicate of `incident_reports_one_open_sos`. */
export const SOS_OPEN = ["open", "reviewing"] as const;
export type SosStatus = "open" | "reviewing" | "resolved";

export function isSosOpen(status: string): boolean {
  return (SOS_OPEN as readonly string[]).includes(status);
}

/**
 * I3 (controller ruling): at most this many created-SOS push waves per
 * driver in SOS_PUSH_WINDOW_MS. The SOS itself is always created and shows
 * on the dashboard; only the push and the email are skipped (and audited).
 * The first SOS is never suppressed.
 */
export const SOS_PUSH_MAX_PER_WINDOW = 3;
export const SOS_PUSH_WINDOW_MS = 10 * 60_000;

/**
 * I2: a trail point captured more than this before the SOS was created is
 * not part of the emergency and is ignored. Part 17 sets no limit on how
 * long points may wait offline, so the bound is the incident's creation,
 * not server time: a backlog sent after a long no-signal stretch is kept.
 */
export const SOS_POINT_LOOKBACK_MS = 10 * 60_000;

/**
 * I2: a point posted to a closed SOS id is moved to the driver's open SOS
 * only when it was captured no earlier than this before that SOS existed.
 */
export const SOS_REDIRECT_GRACE_MS = 60_000;

/** `sos.location` audit rows: at most one a minute per incident (Part 17, A9). */
export const SOS_AUDIT_THROTTLE_MS = 60_000;

/**
 * Trail sampling. The apps send every 30 s (Part 17); a stored point needs
 * at least this gap (by capture time) to every other point of the incident,
 * so a burst of queued points or a client stuck in a loop cannot fill the
 * table. The cap is 24 hours at 30 s. The incident's latest position still
 * moves for every newer point, stored in the trail or not.
 */
export const SOS_TRAIL_MIN_SPACING_MS = 10_000;
export const SOS_TRAIL_MAX_POINTS = 2_880;

/** Error codes the driver apps and the dashboard act on. */
export const SOS_CLOSED = "SOS_CLOSED";
export const SOS_NOT_FOUND = "SOS_NOT_FOUND";
export const SOS_ALREADY_ACKNOWLEDGED = "SOS_ALREADY_ACKNOWLEDGED";
export const SOS_DRIVER_PROFILE_REQUIRED = "SOS_DRIVER_PROFILE_REQUIRED";
export const SOS_EMAIL_NOT_SET_UP = "SOS_EMAIL_NOT_SET_UP";
export const SOS_EMAIL_FAILED = "SOS_EMAIL_FAILED";

type SosLike = { status: string; createdAt: Date };

/**
 * Whether the driver's SOS stands in for a new raise: only an open or
 * reviewing one, at any age (A8). I1 (controller ruling): a resolved SOS is
 * never reused, whatever its age; a missed emergency costs more than a
 * duplicate incident.
 */
export function shouldReuseOpenSos(existing: SosLike | null, _now: Date): boolean {
  return existing != null && isSosOpen(existing.status);
}

/**
 * A8: what `POST /drivers/me/sos` does.
 *  - replay: this sosRequestId was already used; return that incident.
 *  - reuse: the driver has an open SOS (any age); return it.
 *  - create: insert a new SOS (keyless included).
 */
export function sosCreateOutcome(input: {
  sameRequestIdSeen: boolean;
  openSos: SosLike | null;
  now: Date;
}): "replay" | "reuse" | "create" {
  if (input.sameRequestIdSeen) return "replay";
  if (shouldReuseOpenSos(input.openSos, input.now)) return "reuse";
  return "create";
}

/**
 * I3: push for a newly created SOS only while the driver created at most
 * SOS_PUSH_MAX_PER_WINDOW in the window. `createdInWindow` counts the new one
 * too, so the first is always pushed.
 */
export function sosPushAllowed(createdInWindow: number): boolean {
  return createdInWindow <= SOS_PUSH_MAX_PER_WINDOW;
}

/**
 * I2: whether a location point may be stored on `target`. `redirected` is
 * true when it was posted to another (closed) SOS id of the driver.
 *  - accept: append it.
 *  - stale_redirect: captured before the open SOS existed; answer 409
 *    SOS_CLOSED for the named id so the app stops sending for it.
 *  - too_old: captured long before this SOS; ignored (200, stored false).
 */
export function sosPointAcceptance(
  target: { createdAt: Date },
  capturedAt: Date,
  redirected: boolean,
): "accept" | "stale_redirect" | "too_old" {
  if (redirected && capturedAt.getTime() < target.createdAt.getTime() - SOS_REDIRECT_GRACE_MS) return "stale_redirect";
  if (capturedAt.getTime() < target.createdAt.getTime() - SOS_POINT_LOOKBACK_MS) return "too_old";
  return "accept";
}

/**
 * How an SOS ended is written once. The same admin can send it again when the
 * first answer got lost: the same words, or none, get a yes; other words were
 * not saved, and the admin must learn that.
 */
export function closingIsSaved(
  sent: { result: string; note: string | null } | null,
  saved: { closingResult: string | null; closingNote: string | null },
): boolean {
  return sent === null || (sent.result === saved.closingResult && sent.note === saved.closingNote);
}

/** "/admin/sos/12" from "/api/admin/sos/12/?x=1". */
function routePath(url: string): string {
  return url.split("?")[0]!.replace(/\/+$/, "").replace(/^\/api(?=\/)/, "");
}

/** I4: the SOS driver routes that skip the API-wide per-IP limiter. */
export function isSosLimiterExempt(method: string, url: string): boolean {
  return method === "POST" && /^\/drivers\/me\/sos(\/\d+\/(location|cancel))?$/.test(routePath(url));
}

const OFFICE_SOS_ROUTES: Record<string, RegExp | undefined> = {
  GET: /^\/admin\/(sos\/(active|\d+(\/trail)?)|(emergency|office)-phones)$/,
  POST: /^\/admin\/sos\/\d+\/acknowledge$/,
  PATCH: /^\/incidents\/\d+$/,
};

/**
 * What an office needs to hear the alarm and to answer it. An office and many
 * phones can share one internet address, so these are counted apart from
 * everything else (officeSosLimiter). `staff`: the request carries the
 * sign-in cookie of the admin page; without a renewed sign-in the page can't
 * ask for SOS at all.
 */
export function isOfficeSosRequest(method: string, url: string, staff: boolean): boolean {
  const path = routePath(url);
  return OFFICE_SOS_ROUTES[method]?.test(path) === true || (staff && method === "POST" && path === "/auth/refresh");
}

/**
 * C16: who may raise an SOS. A driver or a driver_applicant (a revoked
 * driver becomes one) with a driver profile. No shift, consent,
 * municipality, location or app-variant condition: SOS always works.
 */
export function canRaiseSos(user: { role: string }, profile: { approvalStatus: string } | null): boolean {
  return (user.role === "driver" || user.role === "driver_applicant") && profile != null;
}

/**
 * Part 17 recipients of the push and the email: every admin and superadmin,
 * plus the municipal admins of the driver's town (Part 14). A driver with no
 * town reaches only the provincial admins. Users without a device are skipped
 * by the push layer.
 */
export function sosPushRecipients(
  admins: ReadonlyArray<{ id: string; role: string; municipality: string | null }>,
  driverMunicipality: string | null,
): string[] {
  const ids = admins
    .filter(
      (a) =>
        a.role === "admin" ||
        a.role === "superadmin" ||
        (a.role === "municipal_admin" && driverMunicipality != null && a.municipality === driverMunicipality),
    )
    .map((a) => a.id);
  return [...new Set(ids)];
}

/** Part 17 push copy: "SOS from <driver name>" / "<plate> · tap to open". */
export function sosPushMessage(input: { driverName: string | null; plate: string | null; incidentId: number }) {
  return {
    title: `SOS from ${input.driverName?.trim() || "a driver"}`,
    body: `${input.plate?.trim() || "No plate"} · tap to open`,
    data: { type: "sos", incidentId: input.incidentId },
    channelId: "rides",
  };
}

type LatestPosition = { lat: number | null; lon: number | null; lastLocationAt: Date | null };

/**
 * A9: a point moves the incident's latest position only when it was
 * captured after the current one. Offline-queued points arrive late and out
 * of order; they still join the trail.
 */
export function applySosLocation(
  current: LatestPosition,
  point: { lat: number; lon: number; capturedAt: Date },
): LatestPosition & { moved: boolean } {
  if (current.lastLocationAt && point.capturedAt.getTime() <= current.lastLocationAt.getTime()) {
    return { moved: false, ...current };
  }
  return { moved: true, lat: point.lat, lon: point.lon, lastLocationAt: point.capturedAt };
}

export function shouldWriteLocationAudit(lastAuditAt: Date | null, now: Date): boolean {
  return lastAuditAt == null || now.getTime() - lastAuditAt.getTime() >= SOS_AUDIT_THROTTLE_MS;
}

/**
 * Whether a point joins the trail. `nearestGapMs` is the gap (by capture
 * time) to the closest stored point of the incident, null when none.
 */
export function trailPointDecision(input: { nearestGapMs: number | null; count: number }): "store" | "too_close" | "full" {
  if (input.count >= SOS_TRAIL_MAX_POINTS) return "full";
  if (input.nearestGapMs != null && input.nearestGapMs < SOS_TRAIL_MIN_SPACING_MS) return "too_close";
  return "store";
}

/** A capture after server time (after skew correction) is taken as now (rule 9). */
export function clampCapture(capturedAt: Date, serverNow: Date): Date {
  return capturedAt.getTime() > serverNow.getTime() ? serverNow : capturedAt;
}

/**
 * A9 / rule 1: what an action does to an SOS in its current state.
 *  - apply: the conditional UPDATE / append should run.
 *  - replay: already in the target state for this actor (200).
 *  - conflict: another admin acknowledged it (409 SOS_ALREADY_ACKNOWLEDGED).
 *  - closed: it is resolved (409 SOS_CLOSED; the apps stop sending).
 */
export function sosTransition(
  sos: { status: string; cancelledByReporter?: boolean },
  action: "acknowledge" | "cancel" | "resolve" | "location",
  ctx: { sameActor: boolean },
): "apply" | "replay" | "conflict" | "closed" {
  if (action === "acknowledge") {
    if (sos.status === "open") return "apply";
    if (sos.status === "reviewing") return ctx.sameActor ? "replay" : "conflict";
    return "closed";
  }
  if (isSosOpen(sos.status)) return "apply";
  if (action === "cancel" && sos.cancelledByReporter) return "replay";
  // M3: the same admin resolving again (ctx.sameActor = resolved_by is them).
  if (action === "resolve" && ctx.sameActor && !sos.cancelledByReporter) return "replay";
  return "closed";
}

/** Part 17 SOS columns of the Part 9 `safety` report (Tasks 18-20 build the sheet). */
export function sosReportColumns(row: {
  createdAt: Date;
  acknowledgedAt: Date | null;
  acknowledgedByName: string | null;
  cancelledByReporter: boolean;
}): { acknowledgedBy: string | null; timeToAcknowledgeSec: number | null; cancelledByDriver: boolean } {
  return {
    acknowledgedBy: row.acknowledgedByName,
    timeToAcknowledgeSec: row.acknowledgedAt
      ? Math.round((row.acknowledgedAt.getTime() - row.createdAt.getTime()) / 1000)
      : null,
    cancelledByDriver: row.cancelledByReporter,
  };
}

// --- Request bodies -------------------------------------------------------------

const lat = z.number().min(-90).max(90);
const lon = z.number().min(-180).max(180);
const accuracyM = z.number().min(0).max(100_000);
const isoTime = z.string().datetime({ offset: true });

/**
 * `POST /drivers/me/sos`. `sosRequestId` is made when the hold completes and
 * resent on every retry (A8). It is optional so an SOS is never refused for
 * a missing key; without it the driver's open SOS (any age) is reused, as
 * for a keyed raise (ruling I1; lib/sos-db.ts).
 */
export const RaiseSosBody = z
  .object({
    sosRequestId: z.string().trim().min(8).max(120).optional(),
    lat: lat.optional(),
    lon: lon.optional(),
    accuracyM: accuracyM.optional(),
    capturedAt: isoTime.optional(),
    sentAt: isoTime.optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((b) => (b.lat === undefined) === (b.lon === undefined), {
    message: "Send lat and lon together, or neither.",
    path: ["lat"],
  });

/** `POST /drivers/me/sos/:id/location`. `sentAt` enables skew correction (C5). */
export const SosLocationBody = z.object({
  lat,
  lon,
  accuracyM: accuracyM.optional(),
  capturedAt: isoTime,
  sentAt: isoTime.optional(),
});

export const CancelSosBody = z.object({ note: z.string().trim().max(500).optional() });

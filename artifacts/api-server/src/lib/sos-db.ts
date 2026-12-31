import { and, desc, eq, gt, gte, inArray, isNull, lte, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  auditLogsTable,
  db,
  driverProfilesTable,
  fixedLoopRunsTable,
  incidentLocationUpdatesTable,
  incidentReportsTable,
  loopVehiclesTable,
  tripsTable,
  usersTable,
  walkUpTripsTable,
  type IncidentReport,
  type SosClosingResult,
} from "@workspace/db";
import { withDriverLock, type Transaction } from "./driver-lock";
import { canActOnDriver, driverScopeCondition, scopeForAudit, type AdminScope } from "./admin-scope";
import { adminSiteUrl } from "./admin-site";
import { correctCapture } from "./clock-skew";
import { LIVE_POSITION_MAX_AGE_MS } from "./freshness";
import { logger } from "./logger";
import { isMailConfigured, mailErrorCode, sendOfficeEmail } from "./mailer";
import { shownPlaces } from "./places-db";
import type { StoredPlace } from "./places";
import { sendPushToUser } from "./push";
import { SOS_RIDE } from "./trip-status";
import { RUN_ACTIVE } from "./run-status";
import {
  SOS_OPEN,
  applySosLocation,
  canRaiseSos,
  clampCapture,
  closingIsSaved,
  isSosOpen,
  SOS_PUSH_WINDOW_MS,
  shouldWriteLocationAudit,
  sosCreateOutcome,
  sosPointAcceptance,
  sosPushAllowed,
  sosPushMessage,
  sosPushRecipients,
  sosTransition,
  trailPointDecision,
} from "./sos";
import { sosEmail } from "./sos-email";
import { emailEach } from "./sos-notify";
import { sosPeople } from "./sos-people";
import { nearestPlace } from "./sos-place";

/**
 * Part 17 driver SOS: database work (rules in lib/sos.ts, routes in
 * routes/sos.ts). Every state change is one conditional UPDATE under a row
 * lock (rule 1); pushes and emails go out after commit, only from the request
 * that inserted the SOS (rule 22). Nothing here touches a trip, run or walk-up
 * (rule 13): an SOS during work leaves that work exactly as it was.
 */

export type SosRow = IncidentReport;
type Point = { lat: number; lon: number; accuracyM?: number | null; capturedAt: Date };

const isSos = eq(incidentReportsTable.type, "sos");
const openStatus = inArray(incidentReportsTable.status, [...SOS_OPEN]);

/** The SOS as the driver apps see it. */
export function driverSosView(row: SosRow) {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    acknowledged: row.acknowledgedAt != null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    cancelledByReporter: row.cancelledByReporter,
    tripId: row.tripId,
    fixedLoopRunId: row.fixedLoopRunId,
    lat: row.lat,
    lon: row.lon,
    lastLocationAt: row.lastLocationAt?.toISOString() ?? null,
  };
}
export type DriverSosView = ReturnType<typeof driverSosView>;

/** Skew-corrected (C5) and clamped (rule 9) capture time of a posted point. */
export function serverCaptureTime(capturedAt: string | undefined, sentAt: string | undefined, now: Date): Date {
  if (!capturedAt) return now;
  const corrected = correctCapture(new Date(capturedAt), sentAt ? new Date(sentAt) : null, now);
  if (corrected.corrected) logger.info({ skewMs: corrected.skewMs }, "SOS location: corrected device clock skew");
  return clampCapture(corrected.capturedAt, now);
}

/**
 * Appends a point to an open SOS: into the trail when the sampling rules
 * allow it (lib/sos.ts), and into the incident's latest position when it is
 * newer (A9). Writes the throttled `sos.location` audit row. The caller
 * holds the incident row lock, so the throttle and spacing reads are exact.
 */
async function appendSosPoint(trx: Transaction, sos: SosRow, point: Point, actorId: string) {
  const { rows: [near] } = await trx.execute<{ count: number; gap_ms: number | null }>(sql`
    select count(*)::int as count,
           min(abs(extract(epoch from (captured_at - ${point.capturedAt.toISOString()}::timestamptz))) * 1000)::float8 as gap_ms
      from incident_location_updates where incident_id = ${sos.id}`);
  const decision = trailPointDecision({ nearestGapMs: near?.gap_ms ?? null, count: near?.count ?? 0 });
  let stored = false;
  if (decision === "store") {
    const inserted = await trx
      .insert(incidentLocationUpdatesTable)
      .values({
        incidentId: sos.id,
        capturedAt: point.capturedAt,
        position: { x: point.lon, y: point.lat },
        accuracyM: point.accuracyM ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: incidentLocationUpdatesTable.id });
    stored = inserted.length > 0;
  }

  let current = sos;
  if (applySosLocation(sos, point).moved) {
    // Conditional on the stored capture time (A9): never moves backwards.
    const [moved] = await trx
      .update(incidentReportsTable)
      .set({ lat: point.lat, lon: point.lon, lastLocationAt: point.capturedAt })
      .where(
        and(
          eq(incidentReportsTable.id, sos.id),
          sql`(${incidentReportsTable.lastLocationAt} is null or ${incidentReportsTable.lastLocationAt} < ${point.capturedAt.toISOString()}::timestamptz)`,
        ),
      )
      .returning();
    if (moved) current = moved;
  }

  const { rows: [last] } = await trx.execute<{ last: string | null; now: string }>(sql`
    select max(created_at)::text as last, now()::text as now from audit_logs
     where actor_user_id = ${actorId} and action = 'sos.location' and metadata->>'incidentId' = ${String(sos.id)}`);
  if (shouldWriteLocationAudit(last?.last ? new Date(last.last) : null, new Date(last!.now))) {
    await trx.insert(auditLogsTable).values({
      actorUserId: actorId,
      targetUserId: sos.reporterId,
      action: "sos.location",
      metadata: { incidentId: sos.id, stored, trail: decision },
    });
  }
  return { sos: current, stored, trail: decision };
}

type DriverContext = { id: string; role: string };

/** What the staff are told of a new SOS. The email takes only the time from it. */
export interface SosNotice {
  driverId: string;
  driverName: string | null;
  plate: string | null;
  municipality: string | null;
  raisedAt: Date;
}

export type RaiseResult =
  | { kind: "forbidden" }
  | { kind: "inactive" }
  | {
      kind: "created";
      sos: SosRow;
      /** I3: null when the per-driver push throttle skipped the push and the email. */
      notify: SosNotice | null;
    }
  | { kind: "reused" | "replay"; sos: SosRow; currentOpen: SosRow | null };

/** After a breakdown the people stay with the e-jeep for a while. */
const AFTER_BREAKDOWN_MS = 2 * 60 * 60_000;

/**
 * The e-jeep trip that an SOS belongs to: the one under way. Without one it is
 * the trip that this driver drove last, when it could not go on: somebody may
 * have ended it before the driver needs help, and the rescue team must still
 * read how many people are there.
 */
async function ejeepTripOf(trx: Transaction, driverId: string, now: Date): Promise<{ id: number; unitLabel: string } | undefined> {
  const shape = { id: fixedLoopRunsTable.id, unitLabel: fixedLoopRunsTable.unitLabel };
  const [underWay] = await trx
    .select(shape)
    .from(fixedLoopRunsTable)
    .innerJoin(loopVehiclesTable, eq(loopVehiclesTable.id, fixedLoopRunsTable.vehicleId))
    .where(and(eq(loopVehiclesTable.driverId, driverId), inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE])))
    .limit(1);
  if (underWay) return underWay;
  const [last] = await trx
    .select({ ...shape, cancelledBy: fixedLoopRunsTable.cancelledBy })
    .from(fixedLoopRunsTable)
    .where(
      and(
        eq(fixedLoopRunsTable.driverId, driverId),
        eq(fixedLoopRunsTable.status, "completed"),
        gt(fixedLoopRunsTable.endedAt, new Date(now.getTime() - AFTER_BREAKDOWN_MS)),
      ),
    )
    .orderBy(desc(fixedLoopRunsTable.endedAt))
    .limit(1);
  // One that arrived has nobody on board any more.
  return last?.cancelledBy ? last : undefined;
}

/**
 * POST /drivers/me/sos (A8). Under the driver lock (rule 4): a replay of the
 * same sosRequestId returns that SOS; an open SOS (any age) is reused and
 * gets the posted point; otherwise a new SOS is inserted with
 * `ON CONFLICT DO NOTHING` against the one-open-SOS and request-id indexes.
 */
export async function raiseSos(
  driver: DriverContext,
  body: { sosRequestId?: string; lat?: number; lon?: number; accuracyM?: number; capturedAt?: string; sentAt?: string; note?: string },
  ctx: { app: string | null; now?: Date },
): Promise<RaiseResult> {
  const now = ctx.now ?? new Date();
  const requestId = body.sosRequestId ?? null;
  return db.transaction(async (trx) => {
    await withDriverLock(trx, driver.id);
    const [profile] = await trx
      .select({
        approvalStatus: driverProfilesTable.approvalStatus,
        plateNumber: driverProfilesTable.plateNumber,
        currentLat: driverProfilesTable.currentLat,
        currentLon: driverProfilesTable.currentLon,
        lastLocationAt: driverProfilesTable.lastLocationAt,
        municipality: driverProfilesTable.municipality,
        fullName: usersTable.fullName,
        isActive: usersTable.isActive,
        deletedAt: usersTable.deletedAt,
      })
      .from(driverProfilesTable)
      .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
      .where(eq(driverProfilesTable.userId, driver.id));
    // M1: re-checked under the driver lock, so a raise that waited behind an
    // account deletion or deactivation never creates an SOS for it.
    if (profile && (!profile.isActive || profile.deletedAt != null)) return { kind: "inactive" as const };
    if (!canRaiseSos(driver, profile ?? null)) return { kind: "forbidden" as const };

    const posted: Point | null =
      body.lat !== undefined && body.lon !== undefined
        ? { lat: body.lat, lon: body.lon, accuracyM: body.accuracyM ?? null, capturedAt: serverCaptureTime(body.capturedAt, body.sentAt, now) }
        : null;

    // Every SOS of this driver that could decide the outcome, locked at once.
    const candidates = await trx
      .select()
      .from(incidentReportsTable)
      .where(
        and(
          eq(incidentReportsTable.reporterId, driver.id),
          isSos,
          or(openStatus, requestId ? eq(incidentReportsTable.clientRequestId, requestId) : sql`false`),
        ),
      )
      .for("update");
    const byRequest = requestId ? candidates.find((c) => c.clientRequestId === requestId) ?? null : null;
    const open = candidates.find((c) => isSosOpen(c.status)) ?? null;

    // I1: a keyless raise with no open SOS always creates.
    const outcome = sosCreateOutcome({ sameRequestIdSeen: byRequest != null, openSos: open, now });
    if (outcome !== "create") {
      const target = outcome === "replay" ? byRequest! : open!;
      // A late retry adds its point only while the SOS is still open, and
      // only if it was captured for this SOS (I2).
      const sos =
        posted && isSosOpen(target.status) && sosPointAcceptance(target, posted.capturedAt, false) === "accept"
          ? (await appendSosPoint(trx, target, posted, driver.id)).sos
          : target;
      // M2: a replay of an old key also names the driver's open SOS, so the
      // app never clears a live SOS because an old one is resolved.
      return outcome === "replay"
        ? { kind: "replay" as const, sos, currentOpen: open && open.id !== sos.id ? open : null }
        : { kind: "reused" as const, sos, currentOpen: null };
    }

    const [trip] = await trx
      .select({ id: tripsTable.id })
      .from(tripsTable)
      .where(and(eq(tripsTable.driverId, driver.id), inArray(tripsTable.status, [...SOS_RIDE])))
      .limit(1);
    const run = await ejeepTripOf(trx, driver.id, now);

    // Part 17: no position sent -> the driver's last known one; none -> null.
    const fromProfile =
      !posted && profile!.currentLat != null && profile!.currentLon != null
        ? { lat: profile!.currentLat, lon: profile!.currentLon, capturedAt: profile!.lastLocationAt ?? now }
        : null;
    const start = posted ?? fromProfile;
    const plate = profile!.plateNumber?.trim() || run?.unitLabel || null;

    const [created] = await trx
      .insert(incidentReportsTable)
      .values({
        reporterId: driver.id,
        type: "sos",
        severity: "critical",
        status: "open",
        lat: start?.lat ?? null,
        lon: start?.lon ?? null,
        lastLocationAt: start?.capturedAt ?? null,
        description: body.note?.trim() || null,
        tripId: trip?.id ?? null,
        fixedLoopRunId: run?.id ?? null,
        vehiclePlate: plate,
        clientRequestId: requestId,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      // Another request won the one-open-SOS or request-id index (rule 3).
      // Unreachable under the driver lock, kept as the invariant's fallback
      // (M5): prefer the same request id, then the open SOS; never undefined.
      const winners = await trx
        .select()
        .from(incidentReportsTable)
        .where(and(eq(incidentReportsTable.reporterId, driver.id), isSos, or(openStatus, requestId ? eq(incidentReportsTable.clientRequestId, requestId) : sql`false`)));
      const sameKey = requestId ? winners.find((w) => w.clientRequestId === requestId) : undefined;
      const winner = sameKey ?? winners.find((w) => isSosOpen(w.status));
      if (!winner) throw new Error(`SOS insert for ${driver.id} conflicted but no conflicting SOS was found`);
      return sameKey
        ? { kind: "replay" as const, sos: winner, currentOpen: null }
        : { kind: "reused" as const, sos: winner, currentOpen: null };
    }
    if (start) {
      await trx
        .insert(incidentLocationUpdatesTable)
        .values({
          incidentId: created.id,
          capturedAt: start.capturedAt,
          position: { x: start.lon, y: start.lat },
          accuracyM: posted?.accuracyM ?? null,
        })
        .onConflictDoNothing();
    }
    await trx.insert(auditLogsTable).values({
      actorUserId: driver.id,
      targetUserId: driver.id,
      action: "sos.raised",
      metadata: {
        incidentId: created.id,
        tripId: created.tripId,
        fixedLoopRunId: created.fixedLoopRunId,
        location: posted ? "sent" : fromProfile ? "profile" : "none",
        app: ctx.app,
      },
    });

    // I3: per-driver push throttle, counted under the driver lock and
    // including this SOS, so the first press always pages staff.
    const { rows: [recent] } = await trx.execute<{ count: number }>(sql`
      select count(*)::int as count from incident_reports
       where reporter_id = ${driver.id} and type = 'sos'
         and created_at > now() - make_interval(secs => ${SOS_PUSH_WINDOW_MS / 1000})`);
    const createdInWindow = recent?.count ?? 1;
    const push = sosPushAllowed(createdInWindow);
    if (!push) {
      await trx.insert(auditLogsTable).values({
        actorUserId: driver.id,
        targetUserId: driver.id,
        action: "sos.push_throttled",
        metadata: { incidentId: created.id, createdInWindow, windowMinutes: SOS_PUSH_WINDOW_MS / 60_000 },
      });
    }
    return {
      kind: "created" as const,
      sos: created,
      notify: push
        ? { driverId: driver.id, driverName: profile!.fullName, plate, municipality: profile!.municipality, raisedAt: created.createdAt }
        : null,
    };
  });
}

/** Does not keep the process alive: when the server stops, a second try that still waits is given up. */
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/** The waits grow by 3 seconds each time, so 100 tries take about four hours. */
const DATABASE_TRIES = 100;
const DATABASE_RETRY_MS = 3_000;

/** Nobody at all is told about an SOS without an answer of the database, so its trouble is waited out. */
async function keepAsking<T>(ask: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await ask();
    } catch (err) {
      if (tries === DATABASE_TRIES) throw err;
      logger.warn({ err, tries }, "The database does not answer: the office can't be told about an SOS yet");
      await wait(tries * DATABASE_RETRY_MS);
    }
  }
}

const officeStaff = () =>
  db
    .select({ id: usersTable.id, role: usersTable.role, municipality: usersTable.municipality, email: usersTable.email })
    .from(usersTable)
    .where(and(inArray(usersTable.role, ["admin", "superadmin", "municipal_admin"]), eq(usersTable.isActive, true)));

async function isStillOpen(sosId: number): Promise<boolean> {
  const [row] = await db.select({ status: incidentReportsTable.status }).from(incidentReportsTable).where(eq(incidentReportsTable.id, sosId));
  return row != null && isSosOpen(row.status);
}

/**
 * Part 17 push and email to staff, after the SOS committed (rule 22), only
 * from the request that created it, or once more after a restart that came in
 * between (notifyStaffOfMissedSos). Every admin and superadmin plus the
 * municipal admins of the driver's town. The push and the email do not wait
 * for each other. Never throws: a failure here never fails the SOS.
 */
export async function notifyStaffOfSos(sosId: number, notify: SosNotice, wait: (ms: number) => Promise<void> = pause): Promise<void> {
  try {
    let late = false;
    const staff = await keepAsking(officeStaff, (ms) => ((late = true), wait(ms)));
    if (late && !(await keepAsking(() => isStillOpen(sosId), wait))) return;
    const recipients = sosPushRecipients(staff, notify.municipality);
    const message = sosPushMessage({ driverName: notify.driverName, plate: notify.plate, incidentId: sosId });
    await Promise.all([
      Promise.allSettled(recipients.map((id) => sendPushToUser(id, message))),
      emailStaffOfSos(sosId, notify, staff.filter(({ id }) => recipients.includes(id)).map(({ email }) => email), wait),
    ]);
  } catch (err) {
    logger.error({ err, sosId }, "Telling the staff about an SOS failed (non-fatal)");
  }
}

/**
 * An SOS without a line about its emails is one after which the server was
 * away, and then the admin page could not ring for it either. After this time
 * it is too late to send help.
 */
const MISSED_SOS_MS = 12 * 60 * 60_000;

/**
 * Once, when the server has started. An update or a crash can hit after an SOS
 * was saved and before the office was told, and the driver's app does not send
 * it again: the server has it. Such an SOS has no line in the audit log about
 * its emails. One that came after `startedAt` is told by its own request.
 * After a crash of the whole computer the database starts later than this
 * server: it is waited for. Never throws.
 */
export async function notifyStaffOfMissedSos(startedAt = new Date(), wait: (ms: number) => Promise<void> = pause): Promise<void> {
  try {
    const told = db
      .select({ id: auditLogsTable.id })
      .from(auditLogsTable)
      .where(
        and(
          eq(auditLogsTable.actorUserId, incidentReportsTable.reporterId),
          inArray(auditLogsTable.action, ["sos.emailed", "sos.push_throttled"]),
          sql`${auditLogsTable.metadata}->>'incidentId' = ${incidentReportsTable.id}::text`,
        ),
      );
    const findMissed = () =>
      db
        .select({
          id: incidentReportsTable.id,
          driverId: incidentReportsTable.reporterId,
          driverName: usersTable.fullName,
          plate: incidentReportsTable.vehiclePlate,
          municipality: driverProfilesTable.municipality,
          raisedAt: incidentReportsTable.createdAt,
        })
        .from(incidentReportsTable)
        .innerJoin(usersTable, eq(usersTable.id, incidentReportsTable.reporterId))
        .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, incidentReportsTable.reporterId))
        .where(
          and(
            isSos,
            eq(incidentReportsTable.status, "open"),
            gte(incidentReportsTable.createdAt, new Date(startedAt.getTime() - MISSED_SOS_MS)),
            lte(incidentReportsTable.createdAt, startedAt),
            notExists(told),
          ),
        );
    const missed = await keepAsking(findMissed, wait);
    await Promise.all(
      missed.map(({ id, ...notice }) => {
        logger.warn({ sosId: id }, "The office was not told about this SOS before the restart: telling it now");
        return notifyStaffOfSos(id, notice, wait);
      }),
    );
  } catch (err) {
    logger.error({ err }, "Looking for an SOS that the office was not told about failed (non-fatal)");
  }
}

/** The email says only when it was and where to look: it goes through another company (lib/sos-email.ts). */
async function emailStaffOfSos(sosId: number, notify: SosNotice, addresses: string[], wait: (ms: number) => Promise<void>): Promise<void> {
  if (!addresses.length) return;
  if (!isMailConfigured()) {
    logger.warn({ sosId }, "SMTP not configured - no email about this SOS");
    return;
  }
  const email = sosEmail({ raisedAt: notify.raisedAt, url: adminSiteUrl(`/sos/${sosId}`) });
  const codes: string[] = [];
  const result = await emailEach(addresses, {
    send: (to) =>
      sendOfficeEmail(to, email).catch((err: unknown) => {
        codes.push(mailErrorCode(err));
        throw err;
      }),
    stillOpen: () => isStillOpen(sosId),
    wait,
  });
  if (codes.length) logger.warn({ sosId, ...result, codes }, "An email about an SOS failed");
  await db.insert(auditLogsTable).values({
    actorUserId: notify.driverId,
    targetUserId: notify.driverId,
    action: "sos.emailed",
    metadata: { incidentId: sosId, ...result },
  });
}

/**
 * Locks the SOS rows a driver call may act on: the one named by `id` (if it
 * is the driver's) and the driver's open SOS. A8: a location call with a
 * stale id (an SOS that is no longer open) is applied to the current open
 * SOS (`redirected`), subject to sosPointAcceptance (I2). Cancel never uses
 * the redirect (C1): it reads `named` only.
 */
async function lockDriverTarget(trx: Transaction, driverId: string, id: number) {
  // Lock order (as raise and account deletion): driver lock, then the
  // incident rows, then (via the audit FKs) the users row. Deletion holds the
  // users row FOR UPDATE while it closes the SOS, so taking the incident
  // first here could deadlock with it.
  await withDriverLock(trx, driverId);
  const rows = await trx
    .select()
    .from(incidentReportsTable)
    .where(and(eq(incidentReportsTable.reporterId, driverId), isSos, or(eq(incidentReportsTable.id, id), openStatus)))
    .for("update");
  const named = rows.find((r) => r.id === id) ?? null;
  const open = rows.find((r) => isSosOpen(r.status)) ?? null;
  if (named && isSosOpen(named.status)) return { target: named, named, redirected: false };
  return { target: open ?? named, named, redirected: open != null && named != null };
}

export type DriverActionResult =
  | { kind: "not_found" }
  | { kind: "closed"; sos: SosRow }
  | { kind: "ok"; sos: SosRow; stored?: boolean; replay?: boolean };

/** POST /drivers/me/sos/:id/location (A9): only while open or reviewing. */
export async function recordSosLocation(
  driverId: string,
  id: number,
  body: { lat: number; lon: number; accuracyM?: number; capturedAt: string; sentAt?: string },
  now = new Date(),
): Promise<DriverActionResult> {
  return db.transaction(async (trx) => {
    const { target, named, redirected } = await lockDriverTarget(trx, driverId, id);
    // A redirect needs the named id to be the driver's (unknown id -> 404).
    if (!target || !named) return { kind: "not_found" as const };
    if (sosTransition(target, "location", { sameActor: true }) !== "apply") return { kind: "closed" as const, sos: target };
    const point = {
      lat: body.lat,
      lon: body.lon,
      accuracyM: body.accuracyM ?? null,
      capturedAt: serverCaptureTime(body.capturedAt, body.sentAt, now),
    };
    const acceptance = sosPointAcceptance(target, point.capturedAt, redirected);
    // I2: an old point for a closed SOS stays out of the new one's trail.
    if (acceptance === "stale_redirect") return { kind: "closed" as const, sos: named };
    if (acceptance === "too_old") return { kind: "ok" as const, sos: target, stored: false };
    const result = await appendSosPoint(trx, target, point, driverId);
    return { kind: "ok" as const, sos: result.sos, stored: result.stored };
  });
}

/**
 * POST /drivers/me/sos/:id/cancel: "I'm safe". Resolved with
 * cancelled_by_reporter. C1: acts only on the SOS it names, never on a newer
 * open one: already cancelled by the driver -> replay; closed any other way
 * -> SOS_CLOSED; not the driver's -> not found.
 */
export async function cancelSos(driverId: string, id: number, note: string | undefined): Promise<DriverActionResult> {
  return db.transaction(async (trx) => {
    const { named: target } = await lockDriverTarget(trx, driverId, id);
    if (!target) return { kind: "not_found" as const };
    const transition = sosTransition(target, "cancel", { sameActor: true });
    if (transition === "replay") return { kind: "ok" as const, sos: target, replay: true };
    if (transition !== "apply") return { kind: "closed" as const, sos: target };
    const cleanNote = note?.trim() || null;
    const [updated] = await trx
      .update(incidentReportsTable)
      .set({
        status: "resolved",
        cancelledByReporter: true,
        resolvedAt: sql`now()`,
        resolvedBy: driverId,
        ...(cleanNote
          ? { description: sql`concat_ws(E'\n', ${incidentReportsTable.description}, ${`Driver cancelled: ${cleanNote}`}::text)` }
          : {}),
      })
      .where(and(eq(incidentReportsTable.id, target.id), openStatus))
      .returning();
    await trx.insert(auditLogsTable).values({
      actorUserId: driverId,
      targetUserId: driverId,
      action: "sos.cancelled",
      metadata: { incidentId: target.id, note: cleanNote },
    });
    return { kind: "ok" as const, sos: updated! };
  });
}

/** GET /drivers/me/sos/active: the driver's open SOS, or null once resolved. */
export async function activeDriverSos(driverId: string): Promise<SosRow | null> {
  const [row] = await db
    .select()
    .from(incidentReportsTable)
    .where(and(eq(incidentReportsTable.reporterId, driverId), isSos, openStatus))
    .limit(1);
  return row ?? null;
}

// --- Admin -------------------------------------------------------------------------

const acknowledger = alias(usersTable, "sos_acknowledger");
const resolver = alias(usersTable, "sos_resolver");
const passenger = alias(usersTable, "sos_passenger");

/**
 * How many people the driver has marked as on board of the e-jeep, the number
 * on the driver's phone (lib/fixed-loop-hops.ts): one booking can hold several
 * places, and its people can get off one by one. Once the trip is over nobody is
 * on board, but the rescue team must still read how many people there are: then
 * it is everybody who was on board at some time while the SOS was open. Not only
 * who was marked before it came: the driver's phone sends the SOS before the taps
 * that wait for the signal, and when a cancelled trip is brought back its people
 * are marked again. That can be too many, but too few would be worse. Who gets on
 * after the SOS was closed does not count: after a mistake the trip goes on. Who
 * stayed on board to the end was there, even when that end is before the SOS: a
 * trip that is ended only hours later gets the end it should have had (closeRun
 * in lib/fixed-loop-boarding.ts).
 *
 * By the trip of the booking: places that were given back have no index by trip.
 */
const boardedOnRun = sql<number>`(
  select count(distinct (p.reservation_id, p.place_type, p.place_number))::int
    from fixed_loop_places p join fixed_loop_reservations r on r.id = p.reservation_id
   where r.run_id = ${incidentReportsTable.fixedLoopRunId}
     and case when ${inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE])}
       then r.status = 'boarded' and p.released_at is null
       else (r.status = 'completed' or r.boarded_at is not null)
         and coalesce(r.boarded_at < ${incidentReportsTable.resolvedAt}, true)
         and (p.released_at is null or p.released_at > ${incidentReportsTable.createdAt} or p.released_at = ${fixedLoopRunsTable.endedAt})
     end)`;

type AdminRow = Awaited<ReturnType<typeof adminQuery>>[number];

/**
 * The SOS as the dashboard sees it: explicit fields only (no password hash,
 * no email). A municipal admin gets positions too: Part 17 scopes the SOS
 * endpoints to their own town's drivers, and responding needs the location.
 * A passenger's name is only for the province.
 */
export function adminSosView(row: AdminRow, now: Date, { scope, places }: { scope: AdminScope; places: readonly StoredPlace[] }) {
  const s = row.sos;
  const ageMs = s.lastLocationAt ? Math.max(0, now.getTime() - s.lastLocationAt.getTime()) : null;
  // A driver can give a ride back; its passengers are with somebody else then.
  const sameDriver = row.tripDriverId === s.reporterId;
  return {
    id: s.id,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
    note: s.description,
    driver: { id: s.reporterId, name: row.driverName, phone: row.driverPhone, municipality: row.municipality },
    service: row.service,
    plate: s.vehiclePlate,
    trip: s.tripId != null ? { id: s.tripId, status: row.tripStatus } : null,
    run: s.fixedLoopRunId != null ? { id: s.fixedLoopRunId, unitLabel: row.runUnitLabel, status: row.runStatus } : null,
    walkUp: row.walkUpId != null ? { id: row.walkUpId, status: row.walkUpStatus! } : null,
    people: sosPeople({
      trip: s.tripId != null ? { status: row.tripStatus!, passengerCount: row.tripPassengers!, startedAt: row.tripStartedAt, sameDriver } : null,
      walkUp: row.walkUpId != null ? { status: row.walkUpStatus!, passengerCount: row.walkUpPassengers! } : null,
      run: s.fixedLoopRunId != null ? { status: row.runStatus!, boarded: row.boarded } : null,
    }),
    orderedBy: scope.kind === "province" && sameDriver ? row.passengerName : null,
    latestLocation:
      s.lat != null && s.lon != null
        ? {
            lat: s.lat,
            lon: s.lon,
            capturedAt: s.lastLocationAt?.toISOString() ?? null,
            ageSeconds: ageMs != null ? Math.round(ageMs / 1000) : null,
            stale: ageMs == null || ageMs > LIVE_POSITION_MAX_AGE_MS,
            near: nearestPlace(places, { lat: s.lat, lon: s.lon }),
          }
        : null,
    acknowledgedBy: s.acknowledgedBy ? { id: s.acknowledgedBy, name: row.acknowledgedByName } : null,
    acknowledgedAt: s.acknowledgedAt?.toISOString() ?? null,
    resolvedAt: s.resolvedAt?.toISOString() ?? null,
    resolvedBy: s.resolvedBy ? { id: s.resolvedBy, name: row.resolvedByName } : null,
    cancelledByReporter: s.cancelledByReporter,
    closingResult: s.closingResult,
    closingNote: s.closingNote,
  };
}
export type AdminSosView = ReturnType<typeof adminSosView>;

function adminQuery(scope: AdminScope, where: SQL | undefined) {
  // The ride from the road that was going on when the SOS came. No column
  // links it, and more than one row here would double the SOS in the list.
  const walkUp = db
    .select({ id: walkUpTripsTable.id, status: walkUpTripsTable.status, passengerCount: walkUpTripsTable.passengerCount })
    .from(walkUpTripsTable)
    .where(
      and(
        eq(walkUpTripsTable.driverId, incidentReportsTable.reporterId),
        lte(walkUpTripsTable.startedAt, incidentReportsTable.createdAt),
        or(isNull(walkUpTripsTable.endedAt), gte(walkUpTripsTable.endedAt, incidentReportsTable.createdAt)),
      ),
    )
    .orderBy(desc(walkUpTripsTable.startedAt), desc(walkUpTripsTable.id))
    .limit(1)
    .as("sos_walk_up");
  return db
    .select({
      sos: incidentReportsTable,
      driverName: usersTable.fullName,
      driverPhone: usersTable.phone,
      municipality: driverProfilesTable.municipality,
      service: driverProfilesTable.serviceClass,
      acknowledgedByName: acknowledger.fullName,
      resolvedByName: resolver.fullName,
      tripStatus: tripsTable.status,
      tripDriverId: tripsTable.driverId,
      tripPassengers: tripsTable.passengerCount,
      tripStartedAt: tripsTable.startedAt,
      passengerName: passenger.fullName,
      runStatus: fixedLoopRunsTable.status,
      runUnitLabel: fixedLoopRunsTable.unitLabel,
      boarded: boardedOnRun,
      walkUpId: walkUp.id,
      walkUpStatus: walkUp.status,
      walkUpPassengers: walkUp.passengerCount,
    })
    .from(incidentReportsTable)
    .innerJoin(usersTable, eq(usersTable.id, incidentReportsTable.reporterId))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, incidentReportsTable.reporterId))
    .leftJoin(acknowledger, eq(acknowledger.id, incidentReportsTable.acknowledgedBy))
    .leftJoin(resolver, eq(resolver.id, incidentReportsTable.resolvedBy))
    .leftJoin(tripsTable, eq(tripsTable.id, incidentReportsTable.tripId))
    .leftJoin(passenger, eq(passenger.id, tripsTable.passengerId))
    .leftJoin(fixedLoopRunsTable, eq(fixedLoopRunsTable.id, incidentReportsTable.fixedLoopRunId))
    .leftJoinLateral(walkUp, sql`true`)
    .where(and(isSos, where, driverScopeCondition(scope, driverProfilesTable.municipality)));
}

/** The places are read once, and only when a phone has sent its position. Tests swap `readPlaces`. */
export async function adminViews(scope: AdminScope, rows: AdminRow[], now: Date, readPlaces = shownPlaces): Promise<AdminSosView[]> {
  const places = rows.some(({ sos }) => sos.lat != null)
    ? await readPlaces().catch((err: unknown) => {
        // Never a reason to hide an SOS: it still shows, with the numbers of its position.
        logger.warn({ err }, "The places could not be read for an SOS");
        return [];
      })
    : [];
  return rows.map((row) => adminSosView(row, now, { scope, places }));
}

/** GET /admin/sos/active: open and reviewing, newest first, in scope. */
export async function adminActiveSos(scope: AdminScope, now = new Date()): Promise<AdminSosView[]> {
  return adminViews(scope, await adminQuery(scope, openStatus).orderBy(desc(incidentReportsTable.createdAt)).limit(200), now);
}

/** GET /admin/sos/:id: one SOS in any status; null when missing or out of scope. */
export async function adminSosById(scope: AdminScope, id: number, now = new Date()): Promise<AdminSosView | null> {
  const [sos] = await adminViews(scope, await adminQuery(scope, eq(incidentReportsTable.id, id)), now);
  return sos ?? null;
}

/** GET /admin/sos/:id/trail: the points by capture time; null when out of scope. */
export async function adminSosTrail(scope: AdminScope, id: number) {
  const [visible] = await adminQuery(scope, eq(incidentReportsTable.id, id));
  if (!visible) return null;
  const points = await db
    .select({
      capturedAt: incidentLocationUpdatesTable.capturedAt,
      position: incidentLocationUpdatesTable.position,
      accuracyM: incidentLocationUpdatesTable.accuracyM,
    })
    .from(incidentLocationUpdatesTable)
    .where(eq(incidentLocationUpdatesTable.incidentId, id))
    .orderBy(incidentLocationUpdatesTable.capturedAt);
  return {
    incidentId: id,
    points: points.map((p) => ({
      capturedAt: p.capturedAt.toISOString(),
      lat: p.position.y,
      lon: p.position.x,
      accuracyM: p.accuracyM,
    })),
  };
}

export type AdminActionResult =
  | { kind: "not_found" }
  | { kind: "closed"; sos: SosRow }
  | { kind: "conflict"; sos: SosRow }
  | { kind: "ok"; sos: SosRow; replay: boolean };

/** How an SOS ended. Written once, together with the change to resolved. */
export type SosClosing = { result: SosClosingResult; note: string | null };

/**
 * Acknowledge (open -> reviewing) and resolve (open | reviewing -> resolved)
 * by an admin. The incident row is locked and the scope checked inside the
 * transaction (rule 21); out of scope is 404. One conditional UPDATE each
 * (A9). `via` names the route for the audit row; `closing` goes with a
 * resolve, and the text of its note stays out of the audit row. The same
 * admin closing it again with other words gets "closed": the first words stay.
 */
export async function adminSosAction(
  trx: Transaction,
  input: { scope: AdminScope; actorId: string; id: number; via: "sos" | "incident_patch" } & (
    | { action: "acknowledge" }
    | { action: "resolve"; closing: SosClosing | null }
  ),
): Promise<AdminActionResult> {
  // Driver lock first, then the incident (the order of raise and account
  // deletion; see lockDriverTarget). reporter_id never changes, so the
  // unlocked read that finds it is safe.
  const [peek] = await trx
    .select({ reporterId: incidentReportsTable.reporterId })
    .from(incidentReportsTable)
    .where(and(eq(incidentReportsTable.id, input.id), isSos));
  if (!peek) return { kind: "not_found" };
  await withDriverLock(trx, peek.reporterId);
  const [row] = await trx
    .select({ sos: incidentReportsTable, municipality: driverProfilesTable.municipality })
    .from(incidentReportsTable)
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, incidentReportsTable.reporterId))
    .where(and(eq(incidentReportsTable.id, input.id), isSos))
    .for("update", { of: incidentReportsTable });
  if (!row || !canActOnDriver(input.scope, row.municipality)) return { kind: "not_found" };
  const transition = sosTransition(row.sos, input.action, {
    sameActor: (input.action === "resolve" ? row.sos.resolvedBy : row.sos.acknowledgedBy) === input.actorId,
  });
  if (transition === "closed" || (transition === "replay" && input.action === "resolve" && !closingIsSaved(input.closing, row.sos))) {
    return { kind: "closed", sos: row.sos };
  }
  if (transition === "replay") return { kind: "ok", sos: row.sos, replay: true };
  if (transition === "conflict") return { kind: "conflict", sos: row.sos };

  const [updated] =
    input.action === "acknowledge"
      ? await trx
          .update(incidentReportsTable)
          .set({ status: "reviewing", acknowledgedBy: input.actorId, acknowledgedAt: sql`now()` })
          .where(and(eq(incidentReportsTable.id, input.id), eq(incidentReportsTable.status, "open")))
          .returning()
      : await trx
          .update(incidentReportsTable)
          .set({
            status: "resolved",
            resolvedAt: sql`now()`,
            resolvedBy: input.actorId,
            closingResult: input.closing?.result ?? null,
            closingNote: input.closing?.note ?? null,
          })
          .where(and(eq(incidentReportsTable.id, input.id), openStatus))
          .returning();
  await trx.insert(auditLogsTable).values({
    actorUserId: input.actorId,
    targetUserId: row.sos.reporterId,
    action: input.action === "acknowledge" ? "sos.acknowledged" : "sos.resolved",
    metadata: {
      incidentId: input.id,
      previousStatus: row.sos.status,
      scope: scopeForAudit(input.scope),
      via: input.via,
      ...(input.action === "resolve"
        ? { closingResult: input.closing?.result ?? null, hasNote: input.closing?.note != null }
        : {}),
    },
  });
  return { kind: "ok", sos: updated!, replay: false };
}

/**
 * Account deletion (C17, rule 23): the user's open SOS is closed as
 * "resolved (account deleted)" by the admin completing the deletion. The
 * incident and its trail stay as safety evidence, like every other incident
 * report of the user (they count as retained history, which needs a
 * documented retention reason). Called inside the deletion transaction,
 * after the users row lock, so a concurrent location post (which locks the
 * incident) either commits first or finds the SOS resolved.
 */
export async function closeSosForDeletedAccount(tx: Transaction, userId: string, actorId: string): Promise<number[]> {
  const closed = await tx
    .update(incidentReportsTable)
    .set({ status: "resolved", resolvedAt: sql`now()`, resolvedBy: actorId })
    .where(and(eq(incidentReportsTable.reporterId, userId), isSos, openStatus))
    .returning({ id: incidentReportsTable.id });
  for (const { id } of closed) {
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      targetUserId: userId,
      action: "sos.resolved",
      metadata: { incidentId: id, reason: "account_deleted" },
    });
  }
  return closed.map((c) => c.id);
}

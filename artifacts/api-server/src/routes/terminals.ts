import { Router, type IRouter } from "express";
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogsTable,
  db,
  driverProfilesTable,
  tripsTable,
  trikeTerminalQueueTable,
  trikeTerminalsTable,
  walkUpTripsTable,
  TERMINAL_RADIUS_MAX_M,
  TERMINAL_RADIUS_MIN_M,
  TERMINAL_STATUSES,
  type TerminalQueueClass,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireDriverApp } from "../lib/app-variant";
import { readIntensiveLimiter } from "../lib/rate-limit";
import { parseIdParam } from "../lib/http";
import { logger } from "../lib/logger";
import { sendPushToUser } from "../lib/push";
import { OUTSIDE_APAYAO_MESSAGE, isInsideApayao } from "../lib/charging-stations";
import { DRIVER_BUSY_TRIP_STATUSES, getEligibleDriverProfiles, shiftCheckStillValid } from "../lib/driver-eligibility";
import { withDriverLock } from "../lib/driver-lock";
import { QUEUE_JOIN_LOCATION_FRESH_MS } from "../lib/freshness";
import { shiftCheckRequiredBody } from "../lib/shift-check";
import { isInsideTerminal, sortTerminalsByDistance } from "../lib/terminal-queue";
import {
  TERMINAL_STATS_DEFAULT_DAYS,
  TERMINAL_STATS_MAX_DAYS,
  terminalDailyStats,
} from "../lib/terminal-stats";
import { isOnDemandClass } from "../lib/service-class";
import { WALK_UP_OPEN } from "../lib/walk-up";
import {
  clearQueueOutMarks,
  closeOpenQueueEntry,
  closeTerminalQueue,
  loadDriverQueueState,
  terminalColumns,
  waitingCountsByTerminal,
  type ClosedEntry,
  type TerminalRow,
  type WaitingByClass,
} from "../lib/terminal-queue-db";

/**
 * Trike terminals and their queues (Part 11, Part 22, race review A4).
 * Dispatch from the queue is lib/dispatch.ts; walk-up trips are routes/walk-up-trips.ts.
 */
const router: IRouter = Router();

export const OUTSIDE_TERMINAL_MESSAGE = "Move inside the terminal area to join the queue.";

const NOBODY_WAITING: WaitingByClass = { ctrike: 0, etrike: 0 };

function totalWaiting(byClass: WaitingByClass): number {
  return byClass.ctrike + byClass.etrike;
}

/** Only c-trikes queue now; the table still accepts etrike for old rows. */
function isQueueClass(value: string): value is TerminalQueueClass {
  return isOnDemandClass(value);
}

function toAdminJson(row: TerminalRow, waiting: WaitingByClass) {
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lon: row.lon,
    radiusM: row.radiusM,
    status: row.status,
    notes: row.notes,
    waitingCount: totalWaiting(waiting),
    waitingByClass: waiting,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid request";
  return issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

/** Trimmed text of at most 500 characters; an empty string becomes null. */
const optionalNotes = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .transform((v) => (v === null || v === "" ? null : v));

const fields = {
  name: z.string().trim().min(1).max(120),
  lat: z.number().finite(),
  lon: z.number().finite(),
  radiusM: z.number().int().min(TERMINAL_RADIUS_MIN_M).max(TERMINAL_RADIUS_MAX_M),
  status: z.enum(TERMINAL_STATUSES),
  notes: optionalNotes,
};

const CreateBody = z.object({
  name: fields.name,
  lat: fields.lat,
  lon: fields.lon,
  radiusM: fields.radiusM.optional(),
  status: fields.status.optional(),
  notes: fields.notes.optional(),
});

const UpdateBody = z.object({
  name: fields.name.optional(),
  lat: fields.lat.optional(),
  lon: fields.lon.optional(),
  radiusM: fields.radiusM.optional(),
  status: fields.status.optional(),
  notes: fields.notes.optional(),
});

const pointSql = (lat: number, lon: number) => sql`ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)`;

/** Fields recorded in audit rows (before/after values). */
const AUDITED = ["name", "lat", "lon", "radiusM", "status", "notes"] as const;

function pick(row: TerminalRow, keys: readonly (typeof AUDITED)[number][]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = row[key];
  return out;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ */
/* Admin CRUD (no DELETE: closing a terminal is the replacement)        */
/* ------------------------------------------------------------------ */

router.get(
  "/admin/terminals",
  requireAuth,
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const rows = await db.select(terminalColumns).from(trikeTerminalsTable).orderBy(asc(trikeTerminalsTable.name));
    const counts = await waitingCountsByTerminal(rows.map((r) => r.id));
    res.json(rows.map((row) => toAdminJson(row, counts.get(row.id) ?? NOBODY_WAITING)));
  },
);

router.get(
  "/admin/terminals/stats",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const raw = req.query.days;
    const days = raw === undefined ? TERMINAL_STATS_DEFAULT_DAYS : Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > TERMINAL_STATS_MAX_DAYS) {
      res.status(400).json({ error: `days must be a whole number from 1 to ${TERMINAL_STATS_MAX_DAYS}` });
      return;
    }
    res.json(await terminalDailyStats(days));
  },
);

router.post(
  "/admin/terminals",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstIssue(parsed.error) });
      return;
    }
    const input = parsed.data;
    if (!isInsideApayao(input.lat, input.lon)) {
      res.status(400).json({ error: OUTSIDE_APAYAO_MESSAGE });
      return;
    }

    const created = await db.transaction(async (trx) => {
      const [inserted] = await trx
        .insert(trikeTerminalsTable)
        .values({
          name: input.name,
          position: pointSql(input.lat, input.lon),
          ...(input.radiusM !== undefined ? { radiusM: input.radiusM } : {}),
          status: input.status ?? "open",
          notes: input.notes ?? null,
        })
        .returning(terminalColumns);
      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        action: "terminal.created",
        metadata: { terminalId: inserted!.id, after: pick(inserted!, AUDITED) },
      });
      return inserted!;
    });

    res.status(201).json(toAdminJson(created, NOBODY_WAITING));
  },
);

router.patch(
  "/admin/terminals/:id",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const id = parseIdParam(req.params.id);
    if (id === null) {
      res.status(400).json({ error: "Invalid terminal ID" });
      return;
    }
    const parsed = UpdateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstIssue(parsed.error) });
      return;
    }
    const input = parsed.data;
    if ((input.lat === undefined) !== (input.lon === undefined)) {
      res.status(400).json({ error: "lat and lon must be sent together" });
      return;
    }
    if (input.lat !== undefined && input.lon !== undefined && !isInsideApayao(input.lat, input.lon)) {
      res.status(400).json({ error: OUTSIDE_APAYAO_MESSAGE });
      return;
    }

    const set: Partial<Omit<typeof trikeTerminalsTable.$inferInsert, "position">> & { position?: SQL } = {};
    if (input.name !== undefined) set.name = input.name;
    if (input.lat !== undefined && input.lon !== undefined) set.position = pointSql(input.lat, input.lon);
    if (input.radiusM !== undefined) set.radiusM = input.radiusM;
    if (input.status !== undefined) set.status = input.status;
    if (input.notes !== undefined) set.notes = input.notes;
    if (Object.keys(set).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const result = await db.transaction(async (trx) => {
      // Locking the terminal serialises this with queue joins, which read it
      // FOR SHARE (A4 a): a join either commits first and is closed below,
      // or runs after and sees the terminal closed.
      const [before] = await trx
        .select(terminalColumns)
        .from(trikeTerminalsTable)
        .where(eq(trikeTerminalsTable.id, id))
        .for("update");
      if (!before) return null;

      const [after] = await trx
        .update(trikeTerminalsTable)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(trikeTerminalsTable.id, id))
        .returning(terminalColumns);

      let closedEntries: ClosedEntry[] = [];
      if (before.status === "open" && after!.status === "closed") {
        closedEntries = await closeTerminalQueue(trx, id);
      }

      const changed = AUDITED.filter((key) => !sameValue(before[key], after![key]));
      // A PATCH that changes nothing records nothing.
      if (changed.length > 0) {
        await trx.insert(auditLogsTable).values({
          actorUserId: authReq.user.id,
          action: "terminal.updated",
          metadata: {
            terminalId: id,
            before: pick(before, changed),
            after: pick(after!, changed),
            ...(closedEntries.length > 0 ? { queueEntriesClosed: closedEntries.length } : {}),
          },
        });
      }
      // Drivers knew the terminal by its name before this change.
      return { after: after!, closedEntries, nameBefore: before.name };
    });

    if (!result) {
      res.status(404).json({ error: "Terminal not found" });
      return;
    }

    // After commit, and only for the entries this request closed (rule 22).
    const driverIds = result.closedEntries.map((e) => e.driverId);
    await clearQueueOutMarks(driverIds);
    for (const driverId of driverIds) {
      void sendPushToUser(driverId, {
        title: `Terminal ${result.nameBefore} closed`,
        body: "You have left its queue.",
        data: { type: "terminal_closed", terminalId: id },
      });
    }

    const counts = await waitingCountsByTerminal([id]);
    res.json(toAdminJson(result.after, counts.get(id) ?? NOBODY_WAITING));
  },
);

/* ------------------------------------------------------------------ */
/* Passenger view: open terminals with counts only, no driver details   */
/* ------------------------------------------------------------------ */

router.get("/terminals", requireAuth, readIntensiveLimiter, async (_req, res): Promise<void> => {
  const rows = await db
    .select(terminalColumns)
    .from(trikeTerminalsTable)
    .where(eq(trikeTerminalsTable.status, "open"))
    .orderBy(asc(trikeTerminalsTable.name));
  const counts = await waitingCountsByTerminal(rows.map((r) => r.id));
  res.json(
    rows.map((row) => {
      const waiting = counts.get(row.id) ?? NOBODY_WAITING;
      return {
        id: row.id,
        name: row.name,
        lat: row.lat,
        lon: row.lon,
        radiusM: row.radiusM,
        waitingCount: totalWaiting(waiting),
        waitingByClass: waiting,
      };
    }),
  );
});

/* ------------------------------------------------------------------ */
/* Driver queue (trike app only)                                       */
/* ------------------------------------------------------------------ */

const NOT_A_TRIKE_DRIVER = { error: "Terminal queues are for c-trike drivers." };

async function loadDriverPosition(driverId: string) {
  const [profile] = await db
    .select({
      serviceClass: driverProfilesTable.serviceClass,
      currentLat: driverProfilesTable.currentLat,
      currentLon: driverProfilesTable.currentLon,
    })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId))
    .limit(1);
  return profile ?? null;
}

/** A usable origin only when both lat and lon are valid coordinates. */
function parseOrigin(query: Record<string, unknown>): { lat: number; lon: number } | null {
  const parse = (v: unknown, limit: number): number | null => {
    if (typeof v !== "string" || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  };
  const lat = parse(query.lat, 90);
  const lon = parse(query.lon, 180);
  return lat === null || lon === null ? null : { lat, lon };
}

router.get(
  "/drivers/terminals",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  readIntensiveLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const profile = await loadDriverPosition(authReq.user.id);
    if (!profile || !isQueueClass(profile.serviceClass)) {
      res.status(403).json(NOT_A_TRIKE_DRIVER);
      return;
    }
    const origin =
      parseOrigin(req.query) ??
      (profile.currentLat != null && profile.currentLon != null
        ? { lat: profile.currentLat, lon: profile.currentLon }
        : null);

    const rows = await db.select(terminalColumns).from(trikeTerminalsTable).where(eq(trikeTerminalsTable.status, "open"));
    const counts = await waitingCountsByTerminal(rows.map((r) => r.id));
    const cls = profile.serviceClass;
    res.json(
      sortTerminalsByDistance(rows, origin).map((t) => ({
        id: t.id,
        name: t.name,
        lat: t.lat,
        lon: t.lon,
        radiusM: t.radiusM,
        distanceM: t.distanceM,
        insideRadius: t.insideRadius,
        // The driver's own line (Part 22: one line per class).
        waitingCount: (counts.get(t.id) ?? NOBODY_WAITING)[cls],
      })),
    );
  },
);

router.get(
  "/drivers/me/queue",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    res.setHeader("Cache-Control", "no-store");
    res.json({ queue: await loadDriverQueueState(authReq.user.id) });
  },
);

type JoinOutcome =
  | { kind: "joined" }
  | { kind: "not_found" }
  | { kind: "closed" }
  | { kind: "not_trike" }
  | { kind: "offline" }
  | { kind: "shift_check_required" }
  | { kind: "active_trip" }
  | { kind: "ineligible" }
  | { kind: "already_queued" }
  | { kind: "outside" };

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const value = err as { code?: string; cause?: { code?: string } };
  return value.code === "23505" || value.cause?.code === "23505";
}

router.post(
  "/terminals/:id/queue/join",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const driverId = authReq.user.id;
    const terminalId = parseIdParam(req.params.id);
    if (terminalId === null) {
      res.status(400).json({ error: "Invalid terminal ID" });
      return;
    }

    let outcome: JoinOutcome;
    try {
      outcome = await db.transaction(async (trx): Promise<JoinOutcome> => {
        await withDriverLock(trx, driverId);

        const [profile] = await trx
          .select({
            serviceClass: driverProfilesTable.serviceClass,
            isOnShift: driverProfilesTable.isOnShift,
            // C2 / M3, judged on the DB clock like dispatch (M1).
            checkValid: shiftCheckStillValid,
            currentLat: driverProfilesTable.currentLat,
            currentLon: driverProfilesTable.currentLon,
            lastLocationAt: driverProfilesTable.lastLocationAt,
          })
          .from(driverProfilesTable)
          .where(eq(driverProfilesTable.userId, driverId));
        if (!profile || !isQueueClass(profile.serviceClass)) return { kind: "not_trike" };
        // A shift whose check is from an earlier Manila day, or whose latest
        // attempt today failed, gets no offers, so it can't take a queue place
        // until the driver checks again.
        if (profile.isOnShift && !profile.checkValid) return { kind: "shift_check_required" };

        const [terminal] = await trx
          .select(terminalColumns)
          .from(trikeTerminalsTable)
          .where(eq(trikeTerminalsTable.id, terminalId));
        if (!terminal) return { kind: "not_found" };
        if (terminal.status !== "open") return { kind: "closed" };

        if (!profile.isOnShift) return { kind: "offline" };

        const [busy] = await trx
          .select({ id: tripsTable.id })
          .from(tripsTable)
          .where(and(eq(tripsTable.driverId, driverId), inArray(tripsTable.status, [...DRIVER_BUSY_TRIP_STATUSES])))
          .limit(1);
        if (busy) return { kind: "active_trip" };

        // Carrying walk-up passengers counts as an active trip (A5).
        const [walkUp] = await trx
          .select({ id: walkUpTripsTable.id })
          .from(walkUpTripsTable)
          .where(and(eq(walkUpTripsTable.driverId, driverId), inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])))
          .limit(1);
        if (walkUp) return { kind: "active_trip" };

        const [open] = await trx
          .select({ id: trikeTerminalQueueTable.id })
          .from(trikeTerminalQueueTable)
          .where(and(eq(trikeTerminalQueueTable.driverId, driverId), isNull(trikeTerminalQueueTable.leftAt)))
          .limit(1);
        if (open) return { kind: "already_queued" };

        // Approval, active account, subscription, not an e-jeep operator.
        const eligible = await getEligibleDriverProfiles([driverId], {
          requireAvailable: false,
          requireFreshLocation: false,
        });
        if (eligible.length === 0) return { kind: "ineligible" };

        const fresh =
          profile.lastLocationAt !== null &&
          Date.now() - profile.lastLocationAt.getTime() < QUEUE_JOIN_LOCATION_FRESH_MS;
        if (
          !fresh ||
          profile.currentLat === null ||
          profile.currentLon === null ||
          !isInsideTerminal({ lat: profile.currentLat, lon: profile.currentLon }, terminal)
        ) {
          return { kind: "outside" };
        }

        // Re-checks "open" under a share lock (A4 a): a concurrent close
        // either finished first (no row, so no insert) or waits for us and
        // then closes this entry with the rest of the queue.
        const inserted = await trx.execute<{ id: number }>(sql`
          insert into trike_terminal_queue (terminal_id, driver_id, service_class)
          select t.id, ${driverId}, ${profile.serviceClass}
          from trike_terminals t
          where t.id = ${terminalId} and t.status = 'open'
          for share
          returning id`);
        if (inserted.rows.length === 0) return { kind: "closed" };
        return { kind: "joined" };
      });
    } catch (err) {
      // The one-open-entry-per-driver index: another join won (rule 3).
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: "You are already in a terminal queue." });
        return;
      }
      throw err;
    }

    switch (outcome.kind) {
      case "not_found":
        res.status(404).json({ error: "Terminal not found" });
        return;
      case "closed":
        res.status(409).json({ error: "This terminal is closed." });
        return;
      case "not_trike":
        res.status(403).json(NOT_A_TRIKE_DRIVER);
        return;
      case "offline":
        res.status(409).json({ error: "Go online before joining a terminal queue." });
        return;
      case "shift_check_required":
        res.status(409).json(shiftCheckRequiredBody());
        return;
      case "active_trip":
        res.status(409).json({ error: "Finish your active trip before joining a terminal queue." });
        return;
      case "ineligible":
        res.status(403).json({ error: "Your account can't take trips right now." });
        return;
      case "already_queued":
        res.status(409).json({ error: "You are already in a terminal queue." });
        return;
      case "outside":
        res.status(400).json({ error: OUTSIDE_TERMINAL_MESSAGE });
        return;
      case "joined":
        break;
    }

    // A fresh entry starts with no out-of-radius mark.
    await clearQueueOutMarks([driverId]);
    const queue = await loadDriverQueueState(driverId);
    if (!queue) logger.warn({ driverId, terminalId }, "Queue entry closed right after joining");
    res.status(201).json({ queue });
  },
);

router.post(
  "/terminals/queue/leave",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const driverId = authReq.user.id;
    const closed = await db.transaction(async (trx) => {
      await withDriverLock(trx, driverId);
      return closeOpenQueueEntry(trx, driverId, "left");
    });
    if (closed) await clearQueueOutMarks([driverId]);
    // Not queued is already the target state: a replay is 200 (rule 1).
    res.json({ left: closed !== null });
  },
);

export default router;

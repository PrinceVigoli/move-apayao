import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, desc, ne } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, incidentReportsTable, SOS_CLOSING_NOTE_MAX, SOS_CLOSING_RESULTS, tripsTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import type { AdminScope, ScopedRequest } from "../lib/admin-scope";
import { incidentVisibilityFor, townSosTypeMatches, withoutOfficeNotes } from "../lib/incident-access";
import { listTownSos, townSosById } from "../lib/incidents-read-db";
import { auditMunicipalView } from "./drivers";
import { parseIdParam, parsePagination } from "../lib/http";
import { insertIncidentReport, notifyStaffOfIncident } from "../lib/incidents";
import { blankPendingChatMessages } from "../lib/chat-db";
import { adminSosAction } from "../lib/sos-db";
import { SOS_ALREADY_ACKNOWLEDGED, SOS_CLOSED } from "../lib/sos";
import { z } from "zod";

const router: IRouter = Router();

/** Every incident type. `sos` is raised only through POST /drivers/me/sos (Part 17). */
const INCIDENT_TYPES = ["accident", "flood", "fleet_issue", "safety_report", "chat_report", "sos"] as const;
const IncidentTypeFilter = z.enum(INCIDENT_TYPES).optional();
const INCIDENT_STATUSES = ["open", "reviewing", "resolved"] as const;
const IncidentStatusFilter = z.enum(INCIDENT_STATUSES).optional();
/** The word itself is read: `z.coerce.boolean()` takes "false" for true. */
const WithoutSosFilter = z.enum(["true", "false"]).optional();

const CreateIncidentBody = z.object({
  type: z.enum(["accident", "flood", "fleet_issue"]),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  severity: z.enum(["low", "medium", "high", "critical"]),
  description: z.string().trim().max(2000).optional(),
  photoUrl: z.string().url().optional(),
  tripId: z.number().int().positive().optional(),
});

/**
 * POST /api/incidents
 */
router.post("/incidents", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = CreateIncidentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (parsed.data.tripId) {
    const [trip] = await db
      .select({ passengerId: tripsTable.passengerId, driverId: tripsTable.driverId })
      .from(tripsTable)
      .where(eq(tripsTable.id, parsed.data.tripId));
    if (
      !trip ||
      (trip.passengerId !== authReq.user.id &&
        trip.driverId !== authReq.user.id &&
        authReq.user.role !== "admin" &&
        authReq.user.role !== "superadmin")
    ) {
      res.status(403).json({ error: "This incident cannot be linked to that trip" });
      return;
    }
  }

  const report = await db.transaction((trx) =>
    insertIncidentReport(trx, { reporterId: authReq.user.id, ...parsed.data }),
  );
  await notifyStaffOfIncident(report);

  req.log.info({ reportId: report.id, type: report.type, severity: report.severity }, "Incident reported");
  res.status(201).json({ report });
});

type IncidentRow = typeof incidentReportsTable.$inferSelect;
type IncidentType = (typeof INCIDENT_TYPES)[number];
type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** What a list is narrowed to. */
export interface IncidentFilter {
  type: IncidentType | undefined;
  status: IncidentStatus | undefined;
  withoutSos: boolean;
}

/** The reads behind GET /incidents and GET /incidents/:id; tests swap them. */
export interface IncidentReadDeps {
  listAll(filter: IncidentFilter, limit: number, offset: number): Promise<IncidentRow[]>;
  listOwn(userId: string, filter: IncidentFilter, limit: number, offset: number): Promise<IncidentRow[]>;
  listTownSos(scope: AdminScope, status: IncidentStatus | undefined, limit: number, offset: number): Promise<IncidentRow[]>;
  byId(id: number): Promise<IncidentRow | null>;
  townSosById(scope: AdminScope, id: number): Promise<IncidentRow | null>;
  /** Records a municipal admin's view (no-op for anyone else). */
  audit(req: ScopedRequest): Promise<void>;
}

const matches = ({ type, status, withoutSos }: IncidentFilter) =>
  and(
    type ? eq(incidentReportsTable.type, type) : undefined,
    status ? eq(incidentReportsTable.status, status) : undefined,
    withoutSos ? ne(incidentReportsTable.type, "sos") : undefined,
  );

const appReadDeps: IncidentReadDeps = {
  async listAll(filter, limit, offset) {
    return db
      .select()
      .from(incidentReportsTable)
      .where(matches(filter))
      .orderBy(desc(incidentReportsTable.createdAt))
      .limit(limit)
      .offset(offset);
  },
  async listOwn(userId, filter, limit, offset) {
    return db
      .select()
      .from(incidentReportsTable)
      .where(and(eq(incidentReportsTable.reporterId, userId), matches(filter)))
      .orderBy(desc(incidentReportsTable.createdAt))
      .limit(limit)
      .offset(offset);
  },
  listTownSos,
  async byId(id) {
    const [report] = await db.select().from(incidentReportsTable).where(eq(incidentReportsTable.id, id));
    return report ?? null;
  },
  townSosById,
  audit: (req) => auditMunicipalView(req, { kind: "list", list: "incidents" }),
};

/**
 * GET /api/incidents
 *
 * Province: every report. Municipal admin: only SOS in their own town (see
 * lib/incident-access.ts), audited. Anyone else: their own reports, without
 * what the office wrote when it closed them. `type`, `status` and
 * `withoutSos` narrow a view, never widen it; the town comes from the
 * account, never from the query.
 */
export function listIncidentsHandler(deps: IncidentReadDeps = appReadDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    // Part 17: the Incidents page filters by type, SOS included.
    const type = IncidentTypeFilter.safeParse(req.query.type === "" ? undefined : req.query.type);
    if (!type.success) {
      res.status(400).json({ error: `type must be one of ${INCIDENT_TYPES.join(", ")}` });
      return;
    }
    const status = IncidentStatusFilter.safeParse(req.query.status === "" ? undefined : req.query.status);
    if (!status.success) {
      res.status(400).json({ error: `status must be one of ${INCIDENT_STATUSES.join(", ")}` });
      return;
    }
    const withoutSos = WithoutSosFilter.safeParse(req.query.withoutSos);
    if (!withoutSos.success) {
      res.status(400).json({ error: "withoutSos must be true or false" });
      return;
    }
    const filter: IncidentFilter = { type: type.data, status: status.data, withoutSos: withoutSos.data === "true" };

    const view = incidentVisibilityFor(authReq.user);
    let reports: IncidentRow[];
    switch (view.kind) {
      case "all":
        reports = await deps.listAll(filter, limit, offset);
        break;
      case "own":
        reports = (await deps.listOwn(authReq.user.id, filter, limit, offset)).map(withoutOfficeNotes);
        break;
      case "town_sos": {
        const scopedReq = authReq as ScopedRequest;
        scopedReq.adminScope = view.scope;
        // Any other type is an empty list, never another type's rows; so is a list without SOS.
        reports =
          townSosTypeMatches(filter.type) && !filter.withoutSos ? await deps.listTownSos(view.scope, filter.status, limit, offset) : [];
        await deps.audit(scopedReq);
        break;
      }
      case "none":
        reports = [];
        break;
    }

    res.json({ reports, limit, offset });
  };
}

/**
 * GET /api/incidents/:id
 *
 * A municipal admin gets an SOS in their own town; anything else (another
 * town, no town, a non-SOS type, a missing row) is 404, never 403, so they
 * can't probe which ids exist (same as the SOS routes).
 */
export function getIncidentHandler(deps: IncidentReadDeps = appReadDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const incidentId = parseIdParam(req.params.id);
    if (incidentId === null) {
      res.status(400).json({ error: "Invalid incident ID" });
      return;
    }

    const view = incidentVisibilityFor(authReq.user);
    if (view.kind === "town_sos") {
      const report = await deps.townSosById(view.scope, incidentId);
      if (!report) {
        res.status(404).json({ error: "This report was not found." });
        return;
      }
      const scopedReq = authReq as ScopedRequest;
      scopedReq.adminScope = view.scope;
      await deps.audit(scopedReq);
      res.json({ report });
      return;
    }
    if (view.kind === "none") {
      res.status(404).json({ error: "This report was not found." });
      return;
    }

    const report = await deps.byId(incidentId);
    if (!report) {
      res.status(404).json({ error: "This report was not found." });
      return;
    }

    if (view.kind === "own" && report.reporterId !== authReq.user.id) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    res.json({ report: view.kind === "own" ? withoutOfficeNotes(report) : report });
  };
}

router.get("/incidents", requireAuth, listIncidentsHandler());
router.get("/incidents/:id", requireAuth, getIncidentHandler());

const CHOOSE_RESULT = "Choose how the SOS ended.";

/**
 * PATCH /api/incidents/:id  (admin only)
 *
 * An SOS can say how it ended, together with `resolved`; a page that knows
 * nothing of it sends only the status. An empty note is none.
 */
export const UpdateIncidentBody = z
  .object({
    status: z.enum(["reviewing", "resolved"]),
    closingResult: z.enum(SOS_CLOSING_RESULTS, { errorMap: () => ({ message: CHOOSE_RESULT }) }).optional(),
    closingNote: z.string().trim().max(SOS_CLOSING_NOTE_MAX, `Write at most ${SOS_CLOSING_NOTE_MAX} letters.`).optional(),
  })
  .refine((body) => body.status === "resolved" || !(body.closingResult || body.closingNote), "Say how the SOS ended when you close it.")
  .refine((body) => body.closingResult || !body.closingNote, CHOOSE_RESULT)
  .transform(({ status, closingResult, closingNote }) => ({
    status,
    closing: closingResult ? { result: closingResult, note: closingNote || null } : null,
  }));

router.patch(
  "/incidents/:id",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const incidentId = parseIdParam(req.params.id);
    if (incidentId === null) {
      res.status(400).json({ error: "Invalid incident ID" });
      return;
    }

    const parsed = UpdateIncidentBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid incident update." });
      return;
    }
    const { status, closing } = parsed.data;

    type Outcome =
      | { kind: "ok"; report: typeof incidentReportsTable.$inferSelect }
      | { kind: "not_found" }
      | { kind: "not_an_sos" }
      | { kind: "sos_closed" | "sos_conflict"; report: typeof incidentReportsTable.$inferSelect };
    const outcome = await db.transaction(async (trx): Promise<Outcome> => {
      // The type never changes, so it is read before any lock: an SOS takes
      // the driver lock before its row (lib/sos-db.ts lock order).
      const [kind] = await trx
        .select({ type: incidentReportsTable.type, tripId: incidentReportsTable.tripId })
        .from(incidentReportsTable)
        .where(eq(incidentReportsTable.id, incidentId));
      if (!kind) return { kind: "not_found" };
      if (kind.type === "sos") {
        // Part 17 / A9: an SOS moves only forward, by conditional UPDATE.
        // `reviewing` is an acknowledge; `resolved` resolves an open or
        // reviewing SOS; a resolved SOS never reopens (409 SOS_CLOSED).
        const result = await adminSosAction(trx, {
          scope: { kind: "province" },
          actorId: authReq.user.id,
          id: incidentId,
          via: "incident_patch",
          ...(status === "resolved" ? { action: "resolve", closing } : { action: "acknowledge" }),
        });
        if (result.kind === "not_found") return { kind: "not_found" };
        if (result.kind === "closed") return { kind: "sos_closed", report: result.sos };
        if (result.kind === "conflict") return { kind: "sos_conflict", report: result.sos };
        if (!result.replay && status === "resolved" && kind.tripId != null) {
          await blankPendingChatMessages(trx, kind.tripId);
        }
        return { kind: "ok", report: result.sos };
      }
      if (closing) return { kind: "not_an_sos" };
      const [existing] = await trx
        .select()
        .from(incidentReportsTable)
        .where(eq(incidentReportsTable.id, incidentId))
        .for("update");
      if (!existing) return { kind: "not_found" };
      // Two admins choose the same: the first one stays the one who closed it, and when.
      if (existing.status === status) return { kind: "ok", report: existing };
      const [updated] = await trx
        .update(incidentReportsTable)
        .set({
          status,
          resolvedAt: status === "resolved" ? new Date() : null,
          resolvedBy: status === "resolved" ? authReq.user.id : null,
        })
        .where(eq(incidentReportsTable.id, incidentId))
        .returning();
      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        targetUserId: existing.reporterId,
        action: "incident.status_changed",
        metadata: {
          incidentId,
          previousStatus: existing.status,
          newStatus: status,
        },
      });
      // Part 26 (review m12): a deleted account's chat kept as evidence for
      // this trip is blanked once its last open incident is resolved.
      if (status === "resolved" && existing.tripId != null) {
        await blankPendingChatMessages(trx, existing.tripId);
      }
      return { kind: "ok", report: updated! };
    });

    if (outcome.kind === "not_found") {
      res.status(404).json({ error: "This report was not found." });
      return;
    }
    if (outcome.kind === "not_an_sos") {
      res.status(400).json({ error: "Only an SOS can say how it ended." });
      return;
    }
    if (outcome.kind === "sos_closed") {
      res.status(409).json({ error: "This SOS is already closed.", code: SOS_CLOSED, report: outcome.report });
      return;
    }
    if (outcome.kind === "sos_conflict") {
      res.status(409).json({ error: "Another admin has already taken this SOS.", code: SOS_ALREADY_ACKNOWLEDGED, report: outcome.report });
      return;
    }

    res.json({ report: outcome.report });
  },
);

export default router;

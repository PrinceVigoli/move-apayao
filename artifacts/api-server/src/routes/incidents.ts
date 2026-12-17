import { Router, type IRouter } from "express";
import { and, eq, desc } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, incidentReportsTable, tripsTable } from "@workspace/db";
import { hasProvincialAdminAccess, requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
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

/**
 * GET /api/incidents
 */
router.get("/incidents", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  // Part 17: the Incidents page filters by type, SOS included.
  const type = IncidentTypeFilter.safeParse(req.query.type === "" ? undefined : req.query.type);
  if (!type.success) {
    res.status(400).json({ error: `type must be one of ${INCIDENT_TYPES.join(", ")}` });
    return;
  }
  const byType = type.data ? eq(incidentReportsTable.type, type.data) : undefined;

  const isAdmin = hasProvincialAdminAccess(authReq.user.role);

  const reports = isAdmin
    ? await db
        .select()
        .from(incidentReportsTable)
        .where(byType)
        .orderBy(desc(incidentReportsTable.createdAt))
        .limit(limit)
        .offset(offset)
    : await db
        .select()
        .from(incidentReportsTable)
        .where(and(eq(incidentReportsTable.reporterId, authReq.user.id), byType))
        .orderBy(desc(incidentReportsTable.createdAt))
        .limit(limit)
        .offset(offset);

  res.json({ reports, limit, offset });
});

/**
 * GET /api/incidents/:id
 */
router.get("/incidents/:id", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const incidentId = parseIdParam(req.params.id);
  if (incidentId === null) {
    res.status(400).json({ error: "Invalid incident ID" });
    return;
  }

  const [report] = await db
    .select()
    .from(incidentReportsTable)
    .where(eq(incidentReportsTable.id, incidentId));

  if (!report) {
    res.status(404).json({ error: "Incident not found" });
    return;
  }

  const isOwner = report.reporterId === authReq.user.id;
  if (!isOwner && !hasProvincialAdminAccess(authReq.user.role)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  res.json({ report });
});

/**
 * PATCH /api/incidents/:id  (admin only)
 */
const UpdateIncidentBody = z.object({
  status: z.enum(["reviewing", "resolved"]),
});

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
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    type Outcome =
      | { kind: "ok"; report: typeof incidentReportsTable.$inferSelect }
      | { kind: "not_found" }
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
          action: parsed.data.status === "resolved" ? "resolve" : "acknowledge",
          via: "incident_patch",
        });
        if (result.kind === "not_found") return { kind: "not_found" };
        if (result.kind === "closed") return { kind: "sos_closed", report: result.sos };
        if (result.kind === "conflict") return { kind: "sos_conflict", report: result.sos };
        if (!result.replay && parsed.data.status === "resolved" && kind.tripId != null) {
          await blankPendingChatMessages(trx, kind.tripId);
        }
        return { kind: "ok", report: result.sos };
      }
      const [existing] = await trx
        .select()
        .from(incidentReportsTable)
        .where(eq(incidentReportsTable.id, incidentId))
        .for("update");
      if (!existing) return { kind: "not_found" };
      const [updated] = await trx
        .update(incidentReportsTable)
        .set({
          status: parsed.data.status,
          resolvedAt: parsed.data.status === "resolved" ? new Date() : null,
          resolvedBy: parsed.data.status === "resolved" ? authReq.user.id : null,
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
          newStatus: parsed.data.status,
        },
      });
      // Part 26 (review m12): a deleted account's chat kept as evidence for
      // this trip is blanked once its last open incident is resolved.
      if (parsed.data.status === "resolved" && existing.tripId != null) {
        await blankPendingChatMessages(trx, existing.tripId);
      }
      return { kind: "ok", report: updated! };
    });

    if (outcome.kind === "not_found") {
      res.status(404).json({ error: "Incident not found" });
      return;
    }
    if (outcome.kind === "sos_closed") {
      res.status(409).json({ error: "This SOS is already resolved.", code: SOS_CLOSED, report: outcome.report });
      return;
    }
    if (outcome.kind === "sos_conflict") {
      res.status(409).json({ error: "Another admin already acknowledged this SOS.", code: SOS_ALREADY_ACKNOWLEDGED, report: outcome.report });
      return;
    }

    res.json({ report: outcome.report });
  },
);

export default router;

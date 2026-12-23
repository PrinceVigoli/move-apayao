import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { CreateEtrikeRouteBody, ReplaceEtrikeStopsBody, UpdateEtrikeRouteBody } from "../lib/etrike";
import {
  assignEtrikeDriver,
  createEtrikeRoute,
  listAdminEtrikeRoutes,
  loadEtrikeRouteRow,
  replaceEtrikeStops,
  unassignEtrikeDriver,
  updateEtrikeRoute,
} from "../lib/etrike-routes-db";
import { EtrikeError, etrikeWaitStats } from "../lib/etrike-waits-db";
import { parseIdParam } from "../lib/http";
import { isIsoDate } from "../lib/iso-date";
import { manilaDate } from "../lib/manila-time";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { noStore, safe } from "./etrike";

/**
 * E-trike routes for provincial admins (contract §3): routes, stops, driver
 * assignments and waiting counts. `requireRole("admin")` lets admin and
 * superadmin through; a municipal admin gets 403. Every response is
 * `Cache-Control: no-store`.
 */
const router: IRouter = Router();

const admin = [noStore, requireAuth, requireRole("admin")];

const actorId = (req: Request) => (req as AuthenticatedRequest).user.id;

/** Parses the body, or answers 400 with the first zod issue message and returns null. */
function parseBody<T extends z.ZodTypeAny>(schema: T, req: Request, res: Response): z.output<T> | null {
  const parsed = schema.safeParse(req.body);
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request body." });
  return null;
}

/** The `:id` route parameter, or answers 400 and returns null. */
function routeIdParam(req: Request, res: Response): number | null {
  const routeId = parseIdParam(req.params.id);
  if (routeId === null) res.status(400).json({ error: "Invalid route ID" });
  return routeId;
}

const AssignEtrikeDriverBody = z.object({ driverId: z.string() }).strict();

/** GET /api/admin/etrike/routes — every e-trike route, active and inactive, never route 1 (adminListEtrikeRoutes). */
router.get("/admin/etrike/routes", ...admin, safe(async (_req, res) => {
  res.json({ routes: await listAdminEtrikeRoutes() });
}));

/** POST /api/admin/etrike/routes — a new active route with its stops (adminCreateEtrikeRoute). */
router.post("/admin/etrike/routes", ...admin, safe(async (req, res) => {
  const body = parseBody(CreateEtrikeRouteBody, req, res);
  if (!body) return;
  res.status(201).json(await createEtrikeRoute(actorId(req), body));
}));

/** PATCH /api/admin/etrike/routes/:id — edits the keys sent; null clears description or municipality (adminUpdateEtrikeRoute). */
router.patch("/admin/etrike/routes/:id", ...admin, safe(async (req, res) => {
  const routeId = routeIdParam(req, res);
  if (routeId === null) return;
  const body = parseBody(UpdateEtrikeRouteBody, req, res);
  if (!body) return;
  res.json(await updateEtrikeRoute(actorId(req), routeId, body));
}));

/** PUT /api/admin/etrike/routes/:id/stops — replaces the stop list; 409 STOPS_VERSION_CONFLICT (adminReplaceEtrikeStops). */
router.put("/admin/etrike/routes/:id/stops", ...admin, safe(async (req, res) => {
  const routeId = routeIdParam(req, res);
  if (routeId === null) return;
  const body = parseBody(ReplaceEtrikeStopsBody, req, res);
  if (!body) return;
  res.json(await replaceEtrikeStops(actorId(req), routeId, body));
}));

/** POST /api/admin/etrike/routes/:id/drivers — assigns an e-trike driver; 409 ALREADY_ASSIGNED (adminAssignEtrikeDriver). */
router.post("/admin/etrike/routes/:id/drivers", ...admin, safe(async (req, res) => {
  const routeId = routeIdParam(req, res);
  if (routeId === null) return;
  const body = parseBody(AssignEtrikeDriverBody, req, res);
  if (!body) return;
  res.status(201).json(await assignEtrikeDriver(actorId(req), routeId, body.driverId));
}));

/** DELETE /api/admin/etrike/routes/:id/drivers/:vehicleId — removes an assignment; 409 EJEEP_VEHICLE (adminUnassignEtrikeDriver). */
router.delete("/admin/etrike/routes/:id/drivers/:vehicleId", ...admin, safe(async (req, res) => {
  const routeId = routeIdParam(req, res);
  if (routeId === null) return;
  const vehicleId = parseIdParam(req.params.vehicleId);
  if (vehicleId === null) {
    res.status(400).json({ error: "Invalid vehicle ID" });
    return;
  }
  res.json(await unassignEtrikeDriver(actorId(req), routeId, vehicleId));
}));

/** GET /api/admin/etrike/routes/:id/waits?date= — waits per stop for one Manila day, today by default (adminGetEtrikeWaitStats). */
router.get("/admin/etrike/routes/:id/waits", ...admin, safe(async (req, res) => {
  const routeId = routeIdParam(req, res);
  if (routeId === null) return;
  const raw = req.query.date;
  const date = raw === undefined ? manilaDate() : raw;
  if (typeof date !== "string" || !isIsoDate(date)) {
    res.status(400).json({ error: "Use a date like 2026-12-22." });
    return;
  }
  // Only e-trike routes: route 1 and legacy routes are hidden from every e-trike list.
  if (!(await loadEtrikeRouteRow(routeId, { activeOnly: false }))) throw new EtrikeError(404, "Route not found");
  res.json(await etrikeWaitStats(routeId, date));
}));

export default router;

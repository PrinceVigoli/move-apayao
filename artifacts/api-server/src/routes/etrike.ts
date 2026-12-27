import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, driverProfilesTable } from "@workspace/db";
import { requireDriverApp } from "../lib/app-variant";
import { CreateEtrikeWaitBody, type DriverEtrikeRoute, type EtrikeRouteDetail } from "../lib/etrike";
import { getEtrikeLiveStore, loadLiveEtrikeVehicles, readLiveState } from "../lib/etrike-live";
import { logger } from "../lib/logger";
import {
  listEtrikeRouteSummaries,
  liveVehicleCounts,
  loadDriverEtrikeAssignment,
  loadEtrikeRouteRow,
  loadRouteStops,
  toEtrikeRouteSummary,
  toEtrikeStops,
} from "../lib/etrike-routes-db";
import {
  EtrikeError,
  cancelEtrikeWait,
  createEtrikeWait,
  currentEtrikeWait,
  liveSpotWaits,
  waitingCountsByStop,
} from "../lib/etrike-waits-db";
import { parseIdParam } from "../lib/http";
import { loadPublicServiceMap } from "../lib/public-service-map";
import { readIntensiveLimiter, sensitiveActionLimiter } from "../lib/rate-limit";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";

/**
 * E-trike hop-on routes for passengers and for the driver on the route
 * (spec §5, contract §3). Every route carries its own guards (Task 13 mounts
 * a public endpoint here), and every response is `Cache-Control: no-store`:
 * the apps poll these every 10 s.
 */
const router: IRouter = Router();

type Handler = (req: Request, res: Response) => Promise<void>;

/** Sends an EtrikeError as `{ error, code?, ...extra }` with its status. */
export function sendEtrikeError(res: Response, err: EtrikeError): void {
  res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}), ...err.extra });
}

/** Wraps a handler so an EtrikeError becomes its response; anything else goes to the error handler. */
export function safe(handler: Handler) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof EtrikeError) sendEtrikeError(res, err);
      else next(err);
    }
  };
}

/** First in each chain, so refusals (401, 403) are not cached either. */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  next();
}

const userId = (req: Request) => (req as AuthenticatedRequest).user.id;

const passenger = [noStore, requireAuth, requireRole("passenger")];

/**
 * 403 NOT_ETRIKE_DRIVER unless the driver's class is etrike. Called in the
 * handler, not as a guard: the route-deny sweep (admin-scope.test.ts) runs
 * every guard chain without a database.
 */
async function assertEtrikeDriver(driverId: string): Promise<void> {
  const [profile] = await db
    .select({ serviceClass: driverProfilesTable.serviceClass })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  if (profile?.serviceClass !== "etrike") {
    throw new EtrikeError(403, "This account is not an e-trike driver.", "NOT_ETRIKE_DRIVER");
  }
}

const etrikeDriver = [noStore, requireAuth, requireRole("driver"), requireDriverApp("ejeep-driver")];

// ---- Public ----

/** GET /api/public/service-map — the e-jeep's stops and the active e-trike routes; no account, no positions (getPublicServiceMap). */
router.get("/public/service-map", readIntensiveLimiter, safe(async (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json(await loadPublicServiceMap());
}));

// ---- Passenger ----

/** GET /api/etrike/routes — active e-trike routes (listEtrikeRoutes). */
router.get("/etrike/routes", ...passenger, safe(async (_req, res) => {
  res.json({ routes: await listEtrikeRouteSummaries() });
}));

/** GET /api/etrike/routes/:id — stops, live vehicles and my wait on an active e-trike route (getEtrikeRoute). */
router.get("/etrike/routes/:id", ...passenger, safe(async (req, res) => {
  const routeId = parseIdParam(req.params.id);
  if (routeId === null) {
    res.status(400).json({ error: "Invalid route ID" });
    return;
  }
  const route = await loadEtrikeRouteRow(routeId, { activeOnly: true });
  if (!route) throw new EtrikeError(404, "Route not found");
  const stops = await loadRouteStops(db, routeId);
  const wait = await currentEtrikeWait(userId(req));
  const [waiting, vehicles] = await Promise.all([waitingCountsByStop([routeId]), loadLiveEtrikeVehicles(route, stops, wait)]);
  const detail: EtrikeRouteDetail = {
    ...toEtrikeRouteSummary(route, stops.length, vehicles.length),
    description: route.description,
    polyline: route.routePolyline,
    stops: toEtrikeStops(stops, waiting),
    vehicles,
    myWait: wait?.routeId === routeId ? wait : null,
  };
  res.json(detail);
}));

/** POST /api/etrike/waits — "I'm waiting" at a stop or a spot on the road: 201 new, 200 replay of the same clientRequestId (createEtrikeWait). */
router.post("/etrike/waits", ...passenger, sensitiveActionLimiter, safe(async (req, res) => {
  const parsed = CreateEtrikeWaitBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Send the wait as { routeId, clientRequestId } with a stopId or a spot { lat, lon }." });
    return;
  }
  const { created, wait } = await createEtrikeWait(userId(req), parsed.data);
  res.status(created ? 201 : 200).json({ wait });
}));

/** GET /api/etrike/waits/current — my live wait, or one ended in the last 2 minutes (getCurrentEtrikeWait). */
router.get("/etrike/waits/current", ...passenger, safe(async (req, res) => {
  res.json({ wait: await currentEtrikeWait(userId(req)) });
}));

/** POST /api/etrike/waits/:id/cancel — cancels my wait; an ended wait comes back unchanged (cancelEtrikeWait). */
router.post("/etrike/waits/:id/cancel", ...passenger, safe(async (req, res) => {
  const waitId = parseIdParam(req.params.id);
  if (waitId === null) {
    res.status(400).json({ error: "Invalid wait ID" });
    return;
  }
  res.json({ wait: await cancelEtrikeWait(userId(req), waitId) });
}));

// ---- Driver (LGU Driver app) ----

/**
 * GET /api/drivers/me/etrike-route — the driver's active e-trike route, or
 * `{ assignment: null }` (getMyEtrikeRoute). The last stop shows only when
 * the stored progress is for this route and stops version.
 */
router.get("/drivers/me/etrike-route", ...etrikeDriver, safe(async (req, res) => {
  const driverId = userId(req);
  await assertEtrikeDriver(driverId);
  const assignment = await loadDriverEtrikeAssignment(driverId);
  const route = assignment ? await loadEtrikeRouteRow(assignment.routeId, { activeOnly: true }) : null;
  if (!assignment || !route) {
    res.json({ assignment: null });
    return;
  }
  const stops = await loadRouteStops(db, route.id);
  const [waiting, spotWaits, live, { progress, full }] = await Promise.all([
    waitingCountsByStop([route.id]),
    liveSpotWaits(route.id, stops),
    liveVehicleCounts([route.id]),
    readLiveState(driverId),
  ]);
  const current = progress?.routeId === route.id && progress.stopsVersion === route.stopsVersion ? progress : null;
  const body: DriverEtrikeRoute = {
    route: toEtrikeRouteSummary(route, stops.length, live.get(route.id) ?? 0),
    stops: toEtrikeStops(stops, waiting),
    lastStopId: current?.lastStopId ?? null,
    full,
    online: assignment.onShift,
    stopsVersion: route.stopsVersion,
    spotWaits,
  };
  res.json({ assignment: body });
}));

const SetFullBody = z.object({ full: z.boolean() });

/** PUT /api/drivers/me/etrike-full — `{ full }` (setMyEtrikeFull); 503 when the flag could not be saved. */
router.put("/drivers/me/etrike-full", ...etrikeDriver, safe(async (req, res) => {
  const driverId = userId(req);
  await assertEtrikeDriver(driverId);
  const parsed = SetFullBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Send { full: true } or { full: false }." });
    return;
  }
  try {
    await getEtrikeLiveStore().setFull(driverId, parsed.data.full);
  } catch (err) {
    logger.warn({ err, driverId }, "E-trike Full flag save failed");
    res.status(503).json({ error: "Could not save. Try again." });
    return;
  }
  res.json({ full: parsed.data.full });
}));

export default router;

import { Router, type IRouter } from "express";
import { and, eq } from "drizzle-orm";
import { db, tripsTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireDriverApp } from "../lib/app-variant";
import { navigationRouteLimiter } from "../lib/rate-limit";
import { getBestDriverLocations } from "../lib/vehicles";
import {
  fetchNavigationRoute,
  navigationTarget,
  parseNavigationQuery,
  pickOrigin,
} from "../lib/navigation";

const router: IRouter = Router();

/**
 * Part 25: the route for the current leg of the driver's own trip, from
 * OSRM with English step instructions. The destination comes from the trip
 * (pickup while accepted, drop-off while in progress), never from the
 * client. 503 NAV_UNAVAILABLE when OSRM is not configured or fails; the app
 * then offers Google Maps. No audit row: it is called once per leg and on
 * reroutes.
 */
router.get(
  "/drivers/me/navigation/route",
  // First, so 401/403/429 from the middleware below are no-store too.
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  },
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  navigationRouteLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const driverId = authReq.user.id;

    const query = parseNavigationQuery(req.query as Record<string, unknown>);
    if (!query.ok) {
      res.status(400).json({ error: query.error });
      return;
    }

    const [trip] = await db
      .select({
        status: tripsTable.status,
        pickupLat: tripsTable.pickupLat,
        pickupLon: tripsTable.pickupLon,
        pickupAddress: tripsTable.pickupAddress,
        dropoffLat: tripsTable.dropoffLat,
        dropoffLon: tripsTable.dropoffLon,
        dropoffAddress: tripsTable.dropoffAddress,
      })
      .from(tripsTable)
      .where(and(eq(tripsTable.id, query.tripId), eq(tripsTable.driverId, driverId)))
      .limit(1);
    if (!trip) {
      res.status(404).json({ error: "Trip not found" });
      return;
    }

    const target = navigationTarget(trip);
    if (!target) {
      res.status(409).json({
        error: "Navigation is available only on the way to the pickup or the drop-off.",
        code: "TRIP_NOT_NAVIGABLE",
        status: trip.status,
      });
      return;
    }

    const serverFix = query.from ? null : ((await getBestDriverLocations([driverId])).get(driverId) ?? null);
    const origin = pickOrigin(query.from, serverFix, new Date());
    if (!origin) {
      res.status(409).json({
        error: "A current GPS position is required. Turn on driver location and try again.",
        code: "DRIVER_LOCATION_REQUIRED",
      });
      return;
    }

    const result = await fetchNavigationRoute(origin, target);
    if (!result.ok) {
      res.status(503).json({ error: "Navigation unavailable", code: "NAV_UNAVAILABLE" });
      return;
    }
    res.json(result.route);
  },
);

export default router;

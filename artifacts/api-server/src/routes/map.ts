import { Router, type IRouter } from "express";
import { z } from "zod";
import { currentMapLive, loadMapCtrike } from "../lib/map-live";
import { loadMapRoutes } from "../lib/map-routes";
import { readIntensiveLimiter } from "../lib/rate-limit";
import { requireAuth, requireRole } from "../middlewares/auth";
import { noStore } from "./etrike";

/** What the passenger's and the driver's maps show (release 2, contract 4.2 and 4.3). */
const router: IRouter = Router();

/** Express itself answers 304 when the phone's copy has this ETag. */
router.get("/map/routes", requireAuth, requireRole("passenger", "driver"), async (_req, res) => {
  const routes = await loadMapRoutes();
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("ETag", `"${routes.version}"`);
  res.json(routes);
});

const passenger = [noStore, requireAuth, requireRole("passenger"), readIntensiveLimiter];

router.get("/map/live", ...passenger, async (_req, res) => {
  res.json(await currentMapLive());
});

const DriverId = z.string().uuid();

router.get("/map/live/c-trikes/:driverId", ...passenger, async (req, res) => {
  const driverId = DriverId.safeParse(req.params.driverId);
  if (!driverId.success) {
    res.status(400).json({ error: "Invalid driver id" });
    return;
  }
  const driver = await loadMapCtrike(driverId.data);
  if (driver) res.json({ driver });
  else res.status(404).json({ error: "This ride is no longer online.", code: "NOT_ONLINE" });
});

export default router;

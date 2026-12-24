import { Router, type IRouter } from "express";
import { loadMapRoutes } from "../lib/map-routes";
import { requireAuth, requireRole } from "../middlewares/auth";

/** What the passenger's and the driver's maps show (release 2, contract 4.2 and 4.3). */
const router: IRouter = Router();

/** Express itself answers 304 when the phone's copy has this ETag. */
router.get("/map/routes", requireAuth, requireRole("passenger", "driver"), async (_req, res) => {
  const routes = await loadMapRoutes();
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("ETag", `"${routes.version}"`);
  res.json(routes);
});

export default router;

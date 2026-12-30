import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { requireDriverApp } from "../lib/app-variant";
import { EARNINGS_TRIP_PAGE_MAX, resolveEarningsPeriod } from "../lib/earnings";
import { DriverNotFound, getDriverEarnings, getDriverWorkSummary } from "../lib/earnings-db";
import { readIntensiveLimiter } from "../lib/rate-limit";
import { auditLogsTable, db } from "@workspace/db";
import type { ManilaRange } from "../lib/manila-time";

/**
 * A municipal admin's earnings / work-summary open, audited under its own
 * action (not `municipal_admin.viewed_driver`, which means the detail page),
 * with the view and period. Provincial opens are not audited, as for the
 * other municipal views.
 */
async function auditEarningsView(
  req: ScopedRequest,
  driverId: string,
  view: "earnings" | "work_summary",
  range: ManilaRange,
): Promise<void> {
  const scope = req.adminScope;
  if (scope.kind !== "municipality") return;
  await db.insert(auditLogsTable).values({
    actorUserId: req.user.id,
    action: "admin.viewed_driver_earnings",
    targetUserId: driverId,
    metadata: { municipality: scope.municipality, view, from: range.startDate, to: range.endDate },
  });
}

/**
 * Part 18 (Task 46): Trike earnings breakdown and E-Jeep work summary.
 *
 * - GET /drivers/me/earnings: Trike drivers (both trike classes). Cash
 *   collected, broken down per trip with the trip's own fare policy.
 * - GET /drivers/me/work-summary: E-Jeep drivers. Runs, km, passengers and
 *   active minutes; no pesos (e-jeep reservations store no fare).
 * - GET /admin/drivers/:id/earnings and /work-summary: the same responses for
 *   the dashboard, scoped with requireAdminScope (a municipal admin sees only
 *   their own town's drivers, any other driver is 404, and never where a
 *   passenger got in or off: `pickupLabel` and `dropoffLabel` are null).
 *
 * Periods are Manila days (`?period=today|week|month|custom&from&to`).
 * The old GET /analytics/earnings stays for older app builds.
 */
const router: IRouter = Router();

const Page = z.object({
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(EARNINGS_TRIP_PAGE_MAX).optional(),
});

function parseQuery(req: Request, res: Response) {
  const period = resolveEarningsPeriod(req.query as Record<string, unknown>);
  if (!period.ok) {
    res.status(400).json({ error: period.error });
    return null;
  }
  const page = Page.safeParse({ offset: req.query.offset, limit: req.query.limit });
  if (!page.success) {
    res.status(400).json({ error: `offset must be 0 or more and limit 1 to ${EARNINGS_TRIP_PAGE_MAX}` });
    return null;
  }
  return { range: period.range, page: page.data };
}

function driverIdParam(req: Request, res: Response): string | null {
  const id = String(req.params.id ?? "");
  if (!z.string().uuid().safeParse(id).success) {
    res.status(400).json({ error: "Invalid driver ID" });
    return null;
  }
  return id;
}

router.get(
  "/drivers/me/earnings",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  readIntensiveLimiter,
  async (req, res): Promise<void> => {
    const query = parseQuery(req, res);
    if (!query) return;
    const driverId = (req as AuthenticatedRequest).user.id;
    res.json(await getDriverEarnings(driverId, query.range, query.page));
  },
);

router.get(
  "/drivers/me/work-summary",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("ejeep-driver"),
  readIntensiveLimiter,
  async (req, res): Promise<void> => {
    const query = parseQuery(req, res);
    if (!query) return;
    const driverId = (req as AuthenticatedRequest).user.id;
    res.json(await getDriverWorkSummary(driverId, query.range));
  },
);

router.get(
  "/admin/drivers/:id/earnings",
  requireAuth,
  requireAdminScope(),
  async (req, res): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    const driverId = driverIdParam(req, res);
    if (!driverId) return;
    const query = parseQuery(req, res);
    if (!query) return;
    try {
      const result = await getDriverEarnings(driverId, query.range, query.page, scopedReq.adminScope);
      await auditEarningsView(scopedReq, driverId, "earnings", query.range);
      res.json(result);
    } catch (err) {
      if (!(err instanceof DriverNotFound)) throw err;
      res.status(404).json({ error: "Driver not found" });
    }
  },
);

router.get(
  "/admin/drivers/:id/work-summary",
  requireAuth,
  requireAdminScope(),
  async (req, res): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    const driverId = driverIdParam(req, res);
    if (!driverId) return;
    const query = parseQuery(req, res);
    if (!query) return;
    try {
      const result = await getDriverWorkSummary(driverId, query.range, scopedReq.adminScope);
      await auditEarningsView(scopedReq, driverId, "work_summary", query.range);
      res.json(result);
    } catch (err) {
      if (!(err instanceof DriverNotFound)) throw err;
      res.status(404).json({ error: "Driver not found" });
    }
  },
);

export default router;

import { Router, type IRouter, type Request, type Response } from "express";
import type { Writable } from "node:stream";
import { z } from "zod";
import { auditLogsTable, db } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireAdminScope, scopeForAudit, type AdminScope, type ScopedRequest } from "../lib/admin-scope";
import type { ManilaRange } from "../lib/manila-time";
import { driverTripExportLimiter, reportDownloadLimiter } from "../lib/rate-limit";
import { REPORT_CONTENT_TYPES, type ReportFormat } from "../lib/reports/range";
import {
  resolveTripExportRequest,
  tripExportFilename,
  withoutDropoff,
  type TripExportDocument,
} from "../lib/trip-export";
import { DriverNotFound, loadTripExport } from "../lib/trip-export-db";
import { writeTripExport } from "../lib/trip-export-render";

/**
 * Part 19 (Task 49): a driver's trip history as a file.
 *
 * - GET /drivers/me/trips/export?from&to&format=pdf|xlsx: the signed-in
 *   driver's own trips (trike) or runs (e-jeep), picked by their service
 *   class. Used by both driver apps; no X-Move-App check, because the data is
 *   only ever the caller's own. 10 a hour per driver. Audited as
 *   `driver.trips_exported` with the period and format.
 * - GET /admin/drivers/:id/trips/export: the same file for the dashboard's
 *   driver Earnings tab, with the passengers' ratings (a driver's own file
 *   has none). requireAdminScope(): a municipal admin gets only their own
 *   town's drivers (any other is 404), and the file without the column
 *   "Drop-off". Audited as `admin.driver_trips_exported`.
 *
 * Dates are Manila days, at most 366, `from` not in the future (a later `to`
 * is cut back to today). The file never has a passenger name, phone or id.
 */
const router: IRouter = Router();

export type TripExportAudit = {
  actorUserId: string;
  action: "driver.trips_exported" | "admin.driver_trips_exported";
  targetUserId?: string;
  metadata: Record<string, unknown>;
};

/** What the handlers do besides HTTP, injectable for tests. */
export interface TripExportDeps {
  load(driverId: string, range: ManilaRange, now: Date, scope?: AdminScope): Promise<TripExportDocument>;
  audit(values: TripExportAudit): Promise<unknown>;
  /** `generatedBy`: the admin's name on the admin route; omitted on the driver's own export. */
  render(format: ReportFormat, doc: TripExportDocument, out: Writable, generatedBy?: string): Promise<void>;
}

const appDeps: TripExportDeps = {
  load: (driverId, range, now, scope) => loadTripExport(driverId, range, now, scope),
  audit: (values) => db.insert(auditLogsTable).values(values),
  render: (format, doc, out, generatedBy) => writeTripExport(format, doc, out, generatedBy),
};

/** The driver's own export: the audit row names the period and format. */
export function ownAudit(actorUserId: string, range: ManilaRange, format: ReportFormat): TripExportAudit {
  return {
    actorUserId,
    action: "driver.trips_exported",
    metadata: { from: range.startDate, to: range.endDate, format },
  };
}

/** An admin's export of one driver's trips. */
export function adminAudit(actorUserId: string, driverId: string, range: ManilaRange, format: ReportFormat, scope: AdminScope): TripExportAudit {
  return {
    actorUserId,
    action: "admin.driver_trips_exported",
    targetUserId: driverId,
    metadata: { from: range.startDate, to: range.endDate, format, scope: scopeForAudit(scope) },
  };
}

async function sendExport(
  req: Request,
  res: Response,
  deps: TripExportDeps,
  doc: TripExportDocument,
  format: ReportFormat,
  range: ManilaRange,
  generatedBy?: string,
): Promise<void> {
  res.status(200);
  res.setHeader("Content-Type", REPORT_CONTENT_TYPES[format]);
  res.setHeader("Content-Disposition", `attachment; filename="${tripExportFilename(range, format)}"`);
  // The apps and the dashboard save the file under the server's name.
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  res.setHeader("Cache-Control", "no-store");
  try {
    await deps.render(format, doc, res, generatedBy);
  } catch (err) {
    // Once bytes are out the error handler can't answer; cut the download.
    if (!res.headersSent) throw err;
    req.log?.error({ err }, "Trip export stream failed");
    res.destroy(err instanceof Error ? err : undefined);
  }
}

export function ownTripExportHandler(deps: TripExportDeps = appDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const request = resolveTripExportRequest(req.query, new Date());
    if (!request.ok) {
      res.status(400).json({ error: request.error });
      return;
    }
    const driverId = (req as AuthenticatedRequest).user.id;
    const now = new Date();
    let doc: TripExportDocument;
    try {
      doc = await deps.load(driverId, request.range, now);
    } catch (err) {
      if (!(err instanceof DriverNotFound)) throw err;
      res.status(404).json({ error: "Driver profile not found" });
      return;
    }
    await deps.audit(ownAudit(driverId, request.range, request.format));
    await sendExport(req, res, deps, doc, request.format, request.range);
  };
}

export function adminTripExportHandler(deps: TripExportDeps = appDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    // Set by requireAdminScope from the account; fail closed without it.
    const scope = scopedReq.adminScope;
    if (!scope) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    const driverId = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(driverId).success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }
    const request = resolveTripExportRequest(req.query, new Date());
    if (!request.ok) {
      res.status(400).json({ error: request.error });
      return;
    }
    let doc: TripExportDocument;
    try {
      doc = await deps.load(driverId, request.range, new Date(), scope);
      if (scope.kind === "municipality") doc = withoutDropoff(doc);
    } catch (err) {
      if (!(err instanceof DriverNotFound)) throw err;
      res.status(404).json({ error: "Driver not found" });
      return;
    }
    await deps.audit(adminAudit(scopedReq.user.id, driverId, request.range, request.format, scope));
    // The file names the admin who asked for it, like the audit row does.
    const generatedBy = scopedReq.user.fullName?.trim() || scopedReq.user.email;
    await sendExport(req, res, deps, doc, request.format, request.range, generatedBy);
  };
}

router.get("/drivers/me/trips/export", requireAuth, requireRole("driver"), driverTripExportLimiter, ownTripExportHandler());

router.get("/admin/drivers/:id/trips/export", requireAuth, requireAdminScope(), reportDownloadLimiter, adminTripExportHandler());

export default router;

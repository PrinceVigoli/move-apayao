import { Router, type IRouter } from "express";
import { auditLogsTable, db } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import type { ManilaRange } from "../lib/manila-time";
import { reportDownloadLimiter } from "../lib/rate-limit";
import { reportDefinition, type ReportDefinition } from "../lib/reports";
import {
  REPORT_CONTENT_TYPES,
  parseReportFormat,
  parseReportRange,
  reportFilename,
  type ReportFormat,
} from "../lib/reports/range";
import { writeReportPdf } from "../lib/reports/render-pdf";
import { writeReportXlsx } from "../lib/reports/render-xlsx";

/**
 * GET /admin/reports/:report?from=YYYY-MM-DD&to=YYYY-MM-DD&format=xlsx|pdf
 * (Part 9). Admin only. Streams the file as an attachment and writes an
 * audit row `report.downloaded` for every download. `xlsx` is the full
 * workbook; `pdf` is the printable A4 summary of the same document.
 */
const router: IRouter = Router();

export type ReportRequest =
  | { ok: true; definition: ReportDefinition; format: ReportFormat; range: ManilaRange }
  | { ok: false; status: 400 | 404; error: string };

/** Validates the request in the order the client can act on: report, format, dates. */
export function resolveReportRequest(
  report: unknown,
  query: { from?: unknown; to?: unknown; format?: unknown },
  now: Date = new Date(),
): ReportRequest {
  const definition = reportDefinition(report);
  if (!definition) return { ok: false, status: 404, error: "Unknown report" };
  const format = parseReportFormat(query.format);
  if (!format) return { ok: false, status: 400, error: "format must be xlsx or pdf" };
  const parsed = parseReportRange(query.from, query.to, now);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  return { ok: true, definition, format, range: parsed.range };
}

/** Provincial admins (and superadmins, who inherit admin). */
export const requireReportAdmin = requireRole("admin");

/** The audit row every download writes (Part 9). */
export function reportAuditValues(
  actorUserId: string,
  request: { definition: { key: string }; format: ReportFormat; range: ManilaRange },
) {
  return {
    actorUserId,
    action: "report.downloaded",
    metadata: {
      report: request.definition.key,
      from: request.range.startDate,
      to: request.range.endDate,
      format: request.format,
    },
  };
}

router.get(
  "/admin/reports/:report",
  requireAuth,
  requireReportAdmin,
  reportDownloadLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const now = new Date();
    const request = resolveReportRequest(req.params.report, req.query, now);
    if (!request.ok) {
      res.status(request.status).json({ error: request.error });
      return;
    }
    const { definition, format, range } = request;
    const doc = await definition.load(range, now);

    await db.insert(auditLogsTable).values(reportAuditValues(authReq.user.id, request));

    const filename = reportFilename(definition.key, range, format);
    res.status(200);
    res.setHeader("Content-Type", REPORT_CONTENT_TYPES[format]);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    // The dashboard saves the file under the server's name, also cross-origin.
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.setHeader("Cache-Control", "no-store");
    try {
      const meta = { generatedAt: now, generatedBy: authReq.user.fullName?.trim() || authReq.user.email };
      if (format === "pdf") await writeReportPdf(doc, meta, res);
      else await writeReportXlsx(doc, meta, res);
    } catch (err) {
      // Once bytes are out the error handler can't answer; cut the download
      // so the client sees a failure instead of a truncated file.
      if (!res.headersSent) throw err;
      req.log?.error({ err, report: definition.key }, "Report stream failed");
      res.destroy(err instanceof Error ? err : undefined);
    }
  },
);

export default router;

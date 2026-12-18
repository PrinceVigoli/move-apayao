import { Router, type IRouter, type Request, type Response } from "express";
import type { Writable } from "node:stream";
import { auditLogsTable, db } from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import { requireAdminScope, type AdminScope, type ScopedRequest } from "../lib/admin-scope";
import type { ManilaRange } from "../lib/manila-time";
import { reportDownloadLimiter } from "../lib/rate-limit";
import { canDownloadReport, reportDefinition, type ReportDefinition } from "../lib/reports";
import type { ReportDocument } from "../lib/reports/common";
import {
  REPORT_CONTENT_TYPES,
  parseReportFormat,
  parseReportRange,
  reportFilename,
  type ReportFormat,
} from "../lib/reports/range";
import { writeReportPdf } from "../lib/reports/render-pdf";
import { writeReportXlsx, type RenderMeta } from "../lib/reports/render-xlsx";
import { WELLNESS_ACCESS_REQUIRED } from "../lib/wellness";

/**
 * GET /admin/reports/:report?from=YYYY-MM-DD&to=YYYY-MM-DD&format=xlsx|pdf
 * (Part 9). Streams the file as an attachment and writes an audit row
 * `report.downloaded` for every download. `xlsx` is the full workbook; `pdf`
 * is the printable A4 summary of the same document.
 *
 * Part 14 (Task 35): open to provincial admins (admin, superadmin) and to a
 * municipal admin through requireAdminScope(). The scope comes only from the
 * signed-in account (`req.adminScope`), never from the request: no query
 * parameter can widen or change it. A municipal admin's report is filtered
 * in SQL to their town, says "Municipality: <name>" under the title, names
 * the town in the filename, and its audit row records the town.
 *
 * `wellness-stats` (anonymous wellness statistics) is only for superadmins
 * and admins with wellness access, province scope: anyone else gets 403
 * `WELLNESS_ACCESS_REQUIRED` before anything is loaded or audited.
 */
const router: IRouter = Router();

export type ReportRequest =
  | { ok: true; definition: ReportDefinition; format: ReportFormat; range: ManilaRange }
  | { ok: false; status: 400 | 404; error: string };

/**
 * Validates the request in the order the client can act on: report, format,
 * dates. It reads only `from`, `to` and `format`; anything else in the query
 * (e.g. a `municipality`) is ignored.
 */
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

/** Provincial admins, superadmins, and a municipal admin with a town (Part 14). */
export const requireReportScope = requireAdminScope();

/** The town a scope covers, or null for the whole province. */
export function scopeMunicipality(scope: AdminScope): string | null {
  return scope.kind === "municipality" ? scope.municipality : null;
}

/** The attachment name: Part 9's, plus the town for a municipal admin. */
export function reportFilenameFor(
  request: { definition: { key: string }; format: ReportFormat; range: ManilaRange },
  scope: AdminScope,
): string {
  return reportFilename(request.definition.key, request.range, request.format, scopeMunicipality(scope));
}

/** The audit row every download writes (Part 9), with the town (Part 14; null = province). */
export function reportAuditValues(
  actorUserId: string,
  request: { definition: { key: string }; format: ReportFormat; range: ManilaRange },
  scope: AdminScope,
) {
  return {
    actorUserId,
    action: "report.downloaded",
    metadata: {
      report: request.definition.key,
      from: request.range.startDate,
      to: request.range.endDate,
      format: request.format,
      municipality: scopeMunicipality(scope),
    },
  };
}

/** What the handler does besides HTTP, injectable for tests. */
export interface ReportDeps {
  load(definition: ReportDefinition, range: ManilaRange, now: Date, scope: AdminScope): Promise<ReportDocument>;
  audit(values: ReturnType<typeof reportAuditValues>): Promise<unknown>;
  render(format: ReportFormat, doc: ReportDocument, meta: RenderMeta, out: Writable): Promise<void>;
}

const appDeps: ReportDeps = {
  load: (definition, range, now, scope) => definition.load(range, now, scope),
  audit: (values) => db.insert(auditLogsTable).values(values),
  render: (format, doc, meta, out) => (format === "pdf" ? writeReportPdf(doc, meta, out) : writeReportXlsx(doc, meta, out)),
};

export function reportHandler(deps: ReportDeps = appDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    // Set by requireReportScope from the account; fail closed without it.
    const scope = scopedReq.adminScope;
    if (!scope) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    const now = new Date();
    const request = resolveReportRequest(req.params.report, req.query, now);
    if (!request.ok) {
      res.status(request.status).json({ error: request.error });
      return;
    }
    const { definition, format } = request;
    if (!canDownloadReport(definition.key, scopedReq.user, scope)) {
      res.status(403).json({ error: WELLNESS_ACCESS_REQUIRED });
      return;
    }
    const doc = await deps.load(definition, request.range, now, scope);

    await deps.audit(reportAuditValues(scopedReq.user.id, request, scope));

    const filename = reportFilenameFor(request, scope);
    res.status(200);
    res.setHeader("Content-Type", REPORT_CONTENT_TYPES[format]);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    // The dashboard saves the file under the server's name, also cross-origin.
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.setHeader("Cache-Control", "no-store");
    try {
      const meta = { generatedAt: now, generatedBy: scopedReq.user.fullName?.trim() || scopedReq.user.email };
      await deps.render(format, doc, meta, res);
    } catch (err) {
      // Once bytes are out the error handler can't answer; cut the download
      // so the client sees a failure instead of a truncated file.
      if (!res.headersSent) throw err;
      req.log?.error({ err, report: definition.key }, "Report stream failed");
      res.destroy(err instanceof Error ? err : undefined);
    }
  };
}

router.get("/admin/reports/:report", requireAuth, requireReportScope, reportDownloadLimiter, reportHandler());

export default router;

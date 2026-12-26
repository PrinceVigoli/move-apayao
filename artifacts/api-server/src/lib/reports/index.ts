import type { AdminScope } from "../admin-scope";
import { hasWellnessAccess } from "../wellness";
import type { ManilaRange } from "../manila-time";
import type { ReportDatabase, ReportDocument } from "./common";
import { DRIVERS_REPORT, DRIVERS_SCOPE_NOTE, driversDocument, loadDriversReport } from "./drivers";
import { EJEEP_RUNS_REPORT, EJEEP_RUNS_SCOPE_NOTE, ejeepRunsDocument, loadEjeepRunsReport } from "./ejeep-runs";
import { SAFETY_REPORT, SAFETY_SCOPE_NOTE, loadSafetyReport, safetyDocument } from "./safety";
import {
  SUSTAINABILITY_REPORT,
  SUSTAINABILITY_SCOPE_NOTE,
  loadSustainabilityReport,
  sustainabilityDocument,
} from "./sustainability";
import { TRIPS_REPORT, TRIPS_SCOPE_NOTE, loadTripsReport, tripsDocument } from "./trips";
import { WELLNESS_STATS_REPORT, loadWellnessStatsReport, wellnessStatsDocument } from "./wellness-stats";

/**
 * The downloadable admin reports (Part 9, plus Part 12's sustainability
 * report). Each loads its data in one read-only snapshot and maps it to the
 * format-independent ReportDocument the writers render.
 *
 * Part 14 (Task 35): every loader takes the admin's scope and filters its
 * queries in SQL. A municipal admin's document names the town
 * (`municipality`, "Municipality: <name>" under the title) and starts its
 * notes with what the town's report covers (`scopeNote`).
 *
 * Wellness statistics (spec 2026-12-18-wellness-statistics-design) are
 * anonymous, province-wide figures for superadmins and admins with wellness
 * access only: canDownloadReport says who may download a report, and the
 * loader refuses any scope but the province.
 */

export const REPORT_KEYS = ["trips", "drivers", "ejeep-runs", "safety", "sustainability", "wellness-stats"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export interface ReportDefinition {
  key: ReportKey;
  title: string;
  /** What a municipal admin's copy of the report covers (shown first in its notes). */
  scopeNote: string;
  /** `database` is for tests; the route always uses the app's db. */
  load(range: ManilaRange, now: Date, scope: AdminScope, database?: ReportDatabase): Promise<ReportDocument>;
}

/** Marks a document with its scope: a town's report names the town and says what it covers. */
export function scopedDocument(doc: ReportDocument, scope: AdminScope, scopeNote: string): ReportDocument {
  if (scope.kind === "province") return { ...doc, municipality: null };
  return { ...doc, municipality: scope.municipality, notes: [scopeNote, ...doc.notes] };
}

/** Wellness statistics are never scoped to a town; a municipal admin cannot download them. */
const WELLNESS_STATS_SCOPE_NOTE = "Province-wide only: not available for a municipality.";

type Build = (range: ManilaRange, now: Date, scope: AdminScope, database?: ReportDatabase) => Promise<ReportDocument>;

function define(report: { key: ReportKey; title: string }, scopeNote: string, build: Build): ReportDefinition {
  return {
    key: report.key,
    title: report.title,
    scopeNote,
    load: async (range, now, scope, database) => scopedDocument(await build(range, now, scope, database), scope, scopeNote),
  };
}

export const REPORTS: Record<ReportKey, ReportDefinition> = {
  trips: define(TRIPS_REPORT, TRIPS_SCOPE_NOTE, async (range, _now, scope, database) =>
    tripsDocument(await loadTripsReport(range, scope, database), scope),
  ),
  drivers: define(DRIVERS_REPORT, DRIVERS_SCOPE_NOTE, async (range, _now, scope, database) =>
    driversDocument(await loadDriversReport(range, scope, database)),
  ),
  "ejeep-runs": define(EJEEP_RUNS_REPORT, EJEEP_RUNS_SCOPE_NOTE, async (range, _now, scope, database) =>
    ejeepRunsDocument(await loadEjeepRunsReport(range, scope, database)),
  ),
  safety: define(SAFETY_REPORT, SAFETY_SCOPE_NOTE, async (range, now, scope, database) =>
    safetyDocument(await loadSafetyReport(range, now, scope, database)),
  ),
  sustainability: define(SUSTAINABILITY_REPORT, SUSTAINABILITY_SCOPE_NOTE, async (range, _now, scope, database) =>
    sustainabilityDocument(await loadSustainabilityReport(range, scope, database)),
  ),
  "wellness-stats": define(WELLNESS_STATS_REPORT, WELLNESS_STATS_SCOPE_NOTE, async (range, now, scope, database) => {
    // Fail closed: the route refuses a municipal admin first (canDownloadReport).
    if (scope.kind !== "province") throw new Error("The wellness statistics report is province-wide only");
    return wellnessStatsDocument(await loadWellnessStatsReport(range, now, database));
  }),
};

/**
 * Whether `user` may download report `key` in `scope`, checked by the route
 * after the scope guard and before anything is loaded or audited. Wellness
 * statistics: superadmins and admins with wellness access, province scope
 * only. Every other report: anyone the scope guard admitted.
 */
export function canDownloadReport(
  key: ReportKey,
  user: { role: string; canViewWellness?: boolean | null },
  scope: AdminScope,
): boolean {
  if (key === "wellness-stats") return scope.kind === "province" && hasWellnessAccess(user);
  return true;
}

export function reportDefinition(key: unknown): ReportDefinition | null {
  return typeof key === "string" && (REPORT_KEYS as readonly string[]).includes(key) ? REPORTS[key as ReportKey] : null;
}

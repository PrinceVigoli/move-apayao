import type { ManilaRange } from "../manila-time";
import type { ReportDocument } from "./common";
import { DRIVERS_REPORT, driversDocument, loadDriversReport } from "./drivers";
import { EJEEP_RUNS_REPORT, ejeepRunsDocument, loadEjeepRunsReport } from "./ejeep-runs";
import { SAFETY_REPORT, loadSafetyReport, safetyDocument } from "./safety";
import { SUSTAINABILITY_REPORT, loadSustainabilityReport, sustainabilityDocument } from "./sustainability";
import { TRIPS_REPORT, loadTripsReport, tripsDocument } from "./trips";

/**
 * The downloadable admin reports (Part 9, plus Part 12's sustainability
 * report). Each loads its data in one read-only snapshot and maps it to the
 * format-independent ReportDocument the writers render.
 *
 * Task 35 adds municipality scoping: the loaders take the range today and
 * will take a scope next to it.
 */

export const REPORT_KEYS = ["trips", "drivers", "ejeep-runs", "safety", "sustainability"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export interface ReportDefinition {
  key: ReportKey;
  title: string;
  load(range: ManilaRange, now: Date): Promise<ReportDocument>;
}

export const REPORTS: Record<ReportKey, ReportDefinition> = {
  trips: { ...TRIPS_REPORT, load: async (range) => tripsDocument(await loadTripsReport(range)) },
  drivers: { ...DRIVERS_REPORT, load: async (range) => driversDocument(await loadDriversReport(range)) },
  "ejeep-runs": { ...EJEEP_RUNS_REPORT, load: async (range) => ejeepRunsDocument(await loadEjeepRunsReport(range)) },
  safety: { ...SAFETY_REPORT, load: async (range, now) => safetyDocument(await loadSafetyReport(range, now)) },
  sustainability: {
    ...SUSTAINABILITY_REPORT,
    load: async (range) => sustainabilityDocument(await loadSustainabilityReport(range)),
  },
};

export function reportDefinition(key: unknown): ReportDefinition | null {
  return typeof key === "string" && (REPORT_KEYS as readonly string[]).includes(key) ? REPORTS[key as ReportKey] : null;
}

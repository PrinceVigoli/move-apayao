import {
  ESTIMATED_LABEL,
  calculateImpact,
  factorGapsForPeriod,
  factorSetsApplied,
  monthlyImpact,
  roundFigure,
  sumImpactRows,
  type AppliedFactorSet,
  type FactorSet,
  type ImpactDay,
  type ImpactFigures,
  type MonthlyImpactRow,
} from "../environment";
import { db } from "@workspace/db";
import type { AdminScope } from "../admin-scope";
import { loadImpactInputs } from "../environment-db";
import type { ManilaRange } from "../manila-time";
import { SERVICE_CLASSES, type ServiceClass } from "../service-class";
import { SERVICE_CLASS_LABELS, type KpiRow, type ReportColumn, type ReportDatabase, type ReportDocument } from "./common";

/**
 * Data for the `sustainability` report (Part 12), the fifth report in the
 * Part 9 framework. This module returns plain rows and KPIs, and
 * `sustainabilityDocument` maps them to the shared report shape for the
 * xlsx/pdf writers:
 *   - "Summary": `totals`, labelled `label`;
 *   - "By month": `monthly` (month × class);
 *   - "Factors used": `factorSets`, each with its source note, `createdAt`
 *     and its own `missing` gaps.
 * Every figure is an estimate. Figures are UNROUNDED so the Summary totals
 * equal the sum of the "By month" rows (A15); the renderer rounds for display
 * with `roundFigure`.
 */

export { ESTIMATED_LABEL };

export const SUSTAINABILITY_REPORT = {
  key: "sustainability",
  title: "Sustainability (estimated)",
} as const;

export interface SustainabilityReport {
  report: typeof SUSTAINABILITY_REPORT.key;
  title: typeof SUSTAINABILITY_REPORT.title;
  estimated: true;
  label: typeof ESTIMATED_LABEL;
  period: { from: string; to: string };
  totals: { byClass: Record<ServiceClass, ImpactFigures>; total: ImpactFigures };
  monthly: MonthlyImpactRow[];
  factorSets: AppliedFactorSet[];
  /** Gaps that actually nulled a figure. */
  missingFactors: string[];
  /** Gaps in the factors that apply to the period, all classes, independent of km. */
  factorGaps: string[];
  /** Completed trike trips with no class (legacy); not in any figure. */
  noClassCount: number;
  /** Manila date e-trike km became GPS km on duty, or null before the first session. */
  etrikeGpsKmFrom: string | null;
}

/** Pure: totals and the monthly table come from the same day rows (A15). */
export function buildSustainabilityReport(
  range: Pick<ManilaRange, "startDate" | "endDate">,
  sets: readonly FactorSet[],
  days: readonly ImpactDay[],
  noClassCount = 0,
  etrikeGpsKmFrom: string | null = null,
): SustainabilityReport {
  const inPeriod = days.filter((d) => d.date >= range.startDate && d.date <= range.endDate);
  const result = calculateImpact(inPeriod, sets);
  const factorSets = factorSetsApplied(sets, range.startDate, range.endDate);
  const monthly = monthlyImpact(inPeriod, sets, range.startDate, range.endDate);
  return {
    report: SUSTAINABILITY_REPORT.key,
    title: SUSTAINABILITY_REPORT.title,
    estimated: true,
    label: ESTIMATED_LABEL,
    period: { from: range.startDate, to: range.endDate },
    // The Summary is the sum of the "By month" rows, so they always agree (A15).
    totals: sumImpactRows(monthly),
    monthly,
    factorSets,
    missingFactors: result.missingFactors,
    factorGaps: factorGapsForPeriod(factorSets, range.startDate),
    noClassCount,
    etrikeGpsKmFrom,
  };
}

export const etrikeGpsKmNote = (date: string) =>
  `E-trike km from ${date} are GPS km driven while on duty on an LGU e-trike route; earlier e-trike km come from trips.`;

/** Part 14: what a municipal admin's sustainability report covers. */
export const SUSTAINABILITY_SCOPE_NOTE =
  "Only km of completed trike trips, walk-ups and e-jeep runs driven by drivers registered in this municipality. The emission factors are the province's.";

/**
 * Reads everything in one repeatable-read, read-only transaction (rule 19).
 * `scope` (Part 14) keeps only the km of a town's drivers.
 */
export async function loadSustainabilityReport(
  range: ManilaRange,
  scope: AdminScope,
  database: ReportDatabase = db,
): Promise<SustainabilityReport> {
  const { sets, days, noClassCount, etrikeGpsKmFrom } = await loadImpactInputs(range, scope, database);
  return buildSustainabilityReport(range, sets, days, noClassCount, etrikeGpsKmFrom);
}

// ---------------------------------------------------------------------------
// Document (pure): the Part 9 shape. Figures are rounded here, for display.

const shown = (value: number | null): number | null => (value == null ? null : roundFigure(value));

const FIGURE_COLUMNS: ReportColumn[] = [
  { header: "Km driven (measured)", key: "km", type: "number", width: 13 },
  { header: "Energy used, kWh (estimated)", key: "energyKwh", type: "number", width: 15 },
  { header: "Fuel avoided, L (estimated)", key: "fuelAvoidedL", type: "number", width: 15 },
  { header: "CO2 avoided, kg (estimated)", key: "co2AvoidedKg", type: "number", width: 15 },
  { header: "Unmeasured items", key: "unmeasuredCount", type: "int", width: 12 },
];

const FACTOR_COLUMNS: ReportColumn[] = [
  { header: "Set", key: "id", type: "int", width: 6 },
  { header: "Effective from", key: "effectiveFrom", type: "date", width: 12 },
  { header: "Applied from", key: "appliedFrom", type: "date", width: 12 },
  { header: "Applied to", key: "appliedTo", type: "date", width: 12 },
  { header: "Entered at", key: "createdAt", type: "datetime", width: 17 },
  { header: "Source note", key: "sourceNote", type: "text", width: 48 },
  ...SERVICE_CLASSES.flatMap((c): ReportColumn[] => [
    { header: `${SERVICE_CLASS_LABELS[c]} kWh/km`, key: `${c}KwhPerKm`, type: "number", width: 11 },
    { header: `${SERVICE_CLASS_LABELS[c]} baseline fuel`, key: `${c}BaselineFuel`, type: "text", width: 11 },
    { header: `${SERVICE_CLASS_LABELS[c]} baseline L/km`, key: `${c}BaselineLitresPerKm`, type: "number", width: 11 },
  ]),
  { header: "Gasoline kg CO2/L", key: "gasolineKgPerLitre", type: "number", width: 11 },
  { header: "Diesel kg CO2/L", key: "dieselKgPerLitre", type: "number", width: 11 },
  { header: "Grid kg CO2/kWh", key: "gridKgPerKwh", type: "number", width: 11 },
  { header: "Missing factors", key: "missing", type: "text", width: 30 },
];

export function sustainabilityDocument(report: SustainabilityReport): ReportDocument {
  const figures = [...SERVICE_CLASSES.map((c) => report.totals.byClass[c]), report.totals.total];
  const row = (label: string, type: KpiRow["type"], pick: (f: ImpactFigures) => number | null): KpiRow => ({
    label,
    type,
    values: figures.map((f) => (type === "int" ? pick(f) : shown(pick(f)))),
  });
  const headerOf = (key: keyof ImpactFigures) => FIGURE_COLUMNS.find((c) => c.key === key)!.header;
  return {
    key: report.report,
    title: report.title,
    period: report.period,
    notes: [
      report.label,
      ...(report.missingFactors.length
        ? [`Missing factors, so the figures that need them are blank (never 0): ${report.missingFactors.join(", ")}.`]
        : []),
      ...(report.factorGaps.length ? [`Gaps in the factor sets for this period: ${report.factorGaps.join(", ")}.`] : []),
      ...(report.noClassCount > 0
        ? [`${report.noClassCount} completed trike trips have no vehicle class and are not in any figure.`]
        : []),
      "Km are measured km of completed trike trips, walk-ups and e-jeep runs; unmeasured items add none and are counted.",
      ...(report.etrikeGpsKmFrom ? [etrikeGpsKmNote(report.etrikeGpsKmFrom)] : []),
    ],
    kpiTables: [
      {
        title: report.label,
        columns: [...SERVICE_CLASSES.map((c) => SERVICE_CLASS_LABELS[c]), "Total"],
        rows: [
          row(headerOf("km"), "number", (f) => f.km),
          row(headerOf("energyKwh"), "number", (f) => f.energyKwh),
          row(headerOf("fuelAvoidedL"), "number", (f) => f.fuelAvoidedL),
          row(headerOf("co2AvoidedKg"), "number", (f) => f.co2AvoidedKg),
          row(headerOf("unmeasuredCount"), "int", (f) => f.unmeasuredCount),
        ],
      },
    ],
    sheets: [
      {
        name: "By month",
        columns: [
          { header: "Month", key: "month", type: "text", width: 9 },
          { header: "Class", key: "classLabel", type: "text", width: 9 },
          ...FIGURE_COLUMNS,
        ],
        rows: report.monthly.map((m) => ({
          month: m.month,
          classLabel: SERVICE_CLASS_LABELS[m.serviceClass],
          km: shown(m.km),
          energyKwh: shown(m.energyKwh),
          fuelAvoidedL: shown(m.fuelAvoidedL),
          co2AvoidedKg: shown(m.co2AvoidedKg),
          unmeasuredCount: m.unmeasuredCount,
        })),
      },
      {
        name: "Factors used",
        columns: FACTOR_COLUMNS,
        rows: report.factorSets.map((s) => ({
          id: s.id,
          effectiveFrom: s.effectiveFrom,
          appliedFrom: s.appliedFrom,
          appliedTo: s.appliedTo,
          createdAt: new Date(s.createdAt),
          sourceNote: s.sourceNote,
          ...Object.fromEntries(
            SERVICE_CLASSES.flatMap((c) => [
              [`${c}KwhPerKm`, s.factors.classes[c].kwhPerKm],
              [`${c}BaselineFuel`, s.factors.classes[c].baselineFuel],
              [`${c}BaselineLitresPerKm`, s.factors.classes[c].baselineLitresPerKm],
            ]),
          ),
          gasolineKgPerLitre: s.factors.fuelEmissionKgPerLitre.gasoline,
          dieselKgPerLitre: s.factors.fuelEmissionKgPerLitre.diesel,
          gridKgPerKwh: s.factors.gridEmissionKgPerKwh,
          missing: s.missing.join(", ") || null,
        })),
      },
    ],
    tops: [],
  };
}

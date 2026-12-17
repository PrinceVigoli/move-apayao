import {
  ESTIMATED_LABEL,
  calculateImpact,
  factorGapsForPeriod,
  factorSetsApplied,
  monthlyImpact,
  sumImpactRows,
  type AppliedFactorSet,
  type FactorSet,
  type ImpactDay,
  type ImpactFigures,
  type MonthlyImpactRow,
} from "../environment";
import { loadImpactInputs } from "../environment-db";
import type { ManilaRange } from "../manila-time";
import type { ServiceClass } from "../service-class";

/**
 * Data for the `sustainability` report (Part 12), the fifth report in the
 * Part 9 framework. This module returns plain rows and KPIs only; the
 * xlsx/pdf rendering (Tasks 18–19) wires it in later:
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
}

/** Pure: totals and the monthly table come from the same day rows (A15). */
export function buildSustainabilityReport(
  range: Pick<ManilaRange, "startDate" | "endDate">,
  sets: readonly FactorSet[],
  days: readonly ImpactDay[],
  noClassCount = 0,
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
  };
}

/** Reads everything in one repeatable-read, read-only transaction (rule 19). */
export async function loadSustainabilityReport(range: ManilaRange): Promise<SustainabilityReport> {
  const { sets, days, noClassCount } = await loadImpactInputs(range);
  return buildSustainabilityReport(range, sets, days, noClassCount);
}

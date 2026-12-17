import { db } from "@workspace/db";
import {
  ESTIMATED_LABEL,
  calculateImpact,
  factorSetsApplied,
  monthlyImpact,
  type AppliedFactorSet,
  type FactorSet,
  type ImpactDay,
  type ImpactFigures,
  type MonthlyImpactRow,
} from "../environment";
import { loadFactorSets, loadImpactDays } from "../environment-db";
import type { ManilaRange } from "../manila-time";
import type { ServiceClass } from "../service-class";

/**
 * Data for the `sustainability` report (Part 12), the fifth report in the
 * Part 9 framework. This module returns plain rows and KPIs only; the
 * xlsx/pdf rendering (Tasks 18–19) wires it in later:
 *   - "Summary": `totals`, labelled `label`;
 *   - "By month": `monthly` (month × class);
 *   - "Factors used": `factorSets`, each with its source note.
 * Every figure is an estimate.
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
  missingFactors: string[];
}

/** Pure: totals and the monthly table come from the same day rows (A15). */
export function buildSustainabilityReport(
  range: Pick<ManilaRange, "startDate" | "endDate">,
  sets: readonly FactorSet[],
  days: readonly ImpactDay[],
): SustainabilityReport {
  const inPeriod = days.filter((d) => d.date >= range.startDate && d.date <= range.endDate);
  const result = calculateImpact(inPeriod, sets);
  return {
    report: SUSTAINABILITY_REPORT.key,
    title: SUSTAINABILITY_REPORT.title,
    estimated: true,
    label: ESTIMATED_LABEL,
    period: { from: range.startDate, to: range.endDate },
    totals: { byClass: result.byClass, total: result.total },
    monthly: monthlyImpact(inPeriod, sets, range.startDate, range.endDate),
    factorSets: factorSetsApplied(sets, range.startDate, range.endDate),
    missingFactors: result.missingFactors,
  };
}

/** Reads the factor sets and the day rows in one repeatable-read, read-only transaction (rule 19). */
export async function loadSustainabilityReport(range: ManilaRange): Promise<SustainabilityReport> {
  const { sets, days } = await db.transaction(
    async (trx) => ({ sets: await loadFactorSets(trx), days: await loadImpactDays(trx, range) }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return buildSustainabilityReport(range, sets, days);
}

import { isIsoDate } from "./iso-date";
import { addDays } from "./manila-time";
import { SERVICE_CLASSES, type ServiceClass } from "./service-class";

/**
 * Environmental impact estimates (Part 12). Pure: no DB access.
 *
 * For the km driven in a period, per service class:
 *   energyKwh    = km × kwhPerKm
 *   fuelAvoidedL = km × baselineLitresPerKm
 *   co2AvoidedKg = fuelAvoidedL × fuelEmission[baselineFuel] − energyKwh × gridEmission
 *
 * A missing factor makes the outputs that depend on it null and is listed in
 * `missingFactors`. Nothing is ever treated as 0. CO₂ may be negative (a dirty
 * grid) and is kept as is. Each day uses the factor set effective on that
 * day, so a past period keeps the factors that applied then.
 *
 * Every figure is an estimate; the API and the report label them so.
 */

export const FUELS = ["gasoline", "diesel"] as const;
export type Fuel = (typeof FUELS)[number];

export interface ClassFactors {
  kwhPerKm: number | null;
  baselineFuel: Fuel | null;
  baselineLitresPerKm: number | null;
}

export interface EnvironmentalFactors {
  classes: Record<ServiceClass, ClassFactors>;
  fuelEmissionKgPerLitre: Record<Fuel, number | null>;
  gridEmissionKgPerKwh: number | null;
}

export interface FactorSet {
  id: number;
  /** Manila date, `YYYY-MM-DD`. Unique across sets. */
  effectiveFrom: string;
  sourceNote: string;
  factors: EnvironmentalFactors;
  /** When the set was entered (ISO instant); shows a later correction of a past period. */
  createdAt: string;
}

/**
 * Distance sources whose stored km counts as measured. A partial trail
 * (gaps, or only part of it road-matched) is still a real distance, so it
 * counts. `no_gps`, or no source yet, is unmeasured.
 */
export const MEASURED_DISTANCE_SOURCES = ["gps", "gps_partial", "osrm_match", "osrm_partial"] as const;

export function isMeasuredSource(source: string | null | undefined): boolean {
  return (MEASURED_DISTANCE_SOURCES as readonly string[]).includes(source ?? "");
}

export const ESTIMATED_LABEL = "Estimated — based on the factors listed";

/** Listed in `missingFactors` when a day falls before the first factor set. */
export const NO_FACTOR_SET = "factorSet";

function emptyClass(): ClassFactors {
  return { kwhPerKm: null, baselineFuel: null, baselineLitresPerKm: null };
}

export function emptyFactors(): EnvironmentalFactors {
  return {
    classes: { ejeep: emptyClass(), ctrike: emptyClass(), etrike: emptyClass() },
    fuelEmissionKgPerLitre: { gasoline: null, diesel: null },
    gridEmissionKgPerKwh: null,
  };
}

/**
 * The seed set: published default factors, so the estimate shows numbers
 * before DOST or the LGU supply their own. Migration 0016 seeded only the fuel
 * emission factors; migration 0027 upgrades that row, if still untouched, to
 * exactly these values and SEED_SOURCE_NOTE. Keep them in step (a test checks).
 */
export const SEED_FACTORS: EnvironmentalFactors = {
  classes: {
    ejeep: { kwhPerKm: 0.296, baselineFuel: "diesel", baselineLitresPerKm: 0.1282 },
    ctrike: { kwhPerKm: 0.0875, baselineFuel: "gasoline", baselineLitresPerKm: 0.0427 },
    etrike: { kwhPerKm: 0.0875, baselineFuel: "gasoline", baselineLitresPerKm: 0.0427 },
  },
  fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 },
  gridEmissionKgPerKwh: 0.8173,
};

/** At most 2000 characters (the table's source_note check). */
export const SEED_SOURCE_NOTE =
  "Published defaults, not measured for this project; replace with DOST, LGU or supplier figures when available. Grid 0.8173 kg CO2/kWh: DOE 2019-2021 national grid combined margin (Philippine Energy Plan 2023-2050); DOE's newer 2022-2024 value of 0.7582 is to be confirmed. E-trike and C-trike (converted) 0.0875 kWh/km: ADB e-trike project (7 kWh per 80 km); C-trike uses the E-trike figure, as no published figure exists for converted trikes. Trike baseline: gasoline tricycle at 23.4 km/L = 0.0427 L/km (Tuguegarao City two-stroke tricycle study). E-jeep 0.296 kWh/km (Mercado and Quiros 2018). E-jeep baseline: diesel jeepney at 7.8 km/L = 0.1282 L/km (Clean Air Asia jeepney cost-benefit study, long routes; conservative). Fuel 2.31 kg CO2/L gasoline and 2.68 kg CO2/L diesel (IPCC-based).";

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Stored jsonb → factors. Absent or malformed values become null, never 0. */
export function normalizeFactors(raw: unknown): EnvironmentalFactors {
  const root = record(raw);
  const classes = record(root.classes);
  const fuel = record(root.fuelEmissionKgPerLitre);
  const out = emptyFactors();
  for (const cls of SERVICE_CLASSES) {
    const c = record(classes[cls]);
    out.classes[cls] = {
      kwhPerKm: finiteOrNull(c.kwhPerKm),
      baselineFuel: (FUELS as readonly unknown[]).includes(c.baselineFuel) ? (c.baselineFuel as Fuel) : null,
      baselineLitresPerKm: finiteOrNull(c.baselineLitresPerKm),
    };
  }
  for (const f of FUELS) out.fuelEmissionKgPerLitre[f] = finiteOrNull(fuel[f]);
  out.gridEmissionKgPerKwh = finiteOrNull(root.gridEmissionKgPerKwh);
  return out;
}

/**
 * Display rounding only: half away from zero to 2 decimals, never -0. The
 * calculation never rounds; renderers and the dashboard call this.
 */
export function roundFigure(value: number): number {
  const rounded = Math.round(Math.abs(value) * 100 * (1 + Number.EPSILON)) / 100;
  return rounded === 0 ? 0 : Math.sign(value) * rounded;
}

export interface ClassImpact {
  energyKwh: number | null;
  fuelAvoidedL: number | null;
  co2AvoidedKg: number | null;
  /** Factor names, e.g. `ejeep.kwhPerKm`, `gridEmissionKgPerKwh`. */
  missing: string[];
}

/** The three outputs for `km` of one class under one factor set. Unrounded. */
export function classImpact(km: number, serviceClass: ServiceClass, factors: EnvironmentalFactors): ClassImpact {
  const c = factors.classes[serviceClass];
  const missing: string[] = [];
  if (c.kwhPerKm === null) missing.push(`${serviceClass}.kwhPerKm`);
  if (c.baselineLitresPerKm === null) missing.push(`${serviceClass}.baselineLitresPerKm`);
  if (c.baselineFuel === null) missing.push(`${serviceClass}.baselineFuel`);
  const fuelEmission = c.baselineFuel === null ? null : factors.fuelEmissionKgPerLitre[c.baselineFuel];
  if (c.baselineFuel !== null && fuelEmission === null) missing.push(`fuelEmissionKgPerLitre.${c.baselineFuel}`);
  if (factors.gridEmissionKgPerKwh === null) missing.push("gridEmissionKgPerKwh");

  const energyKwh = c.kwhPerKm === null ? null : km * c.kwhPerKm;
  const fuelAvoidedL = c.baselineLitresPerKm === null ? null : km * c.baselineLitresPerKm;
  const co2AvoidedKg =
    fuelAvoidedL === null || fuelEmission === null || energyKwh === null || factors.gridEmissionKgPerKwh === null
      ? null
      : fuelAvoidedL * fuelEmission - energyKwh * factors.gridEmissionKgPerKwh;
  return { energyKwh, fuelAvoidedL, co2AvoidedKg, missing };
}

/** The set effective on `date`: the latest `effectiveFrom` on or before it. */
export function factorSetFor(sets: readonly FactorSet[], date: string): FactorSet | null {
  let best: FactorSet | null = null;
  for (const s of sets) {
    if (s.effectiveFrom <= date && (best === null || s.effectiveFrom > best.effectiveFrom)) best = s;
  }
  return best;
}

/**
 * Every factor a set lacks, for all three classes, whether or not any km
 * was driven: what an admin still has to enter. Sorted, unique.
 */
export function factorSetGaps(factors: EnvironmentalFactors): string[] {
  const gaps = new Set<string>();
  for (const cls of SERVICE_CLASSES) classImpact(0, cls, factors).missing.forEach((m) => gaps.add(m));
  return [...gaps].sort();
}

export interface AppliedFactorSet extends FactorSet {
  /** First and last Manila day of the period this set covers. */
  appliedFrom: string;
  appliedTo: string;
  /** `factorSetGaps` of this set (all classes, independent of km). */
  missing: string[];
}

/** Every set effective on some day of [from, to], oldest first, its window clipped to the period. */
export function factorSetsApplied(sets: readonly FactorSet[], from: string, to: string): AppliedFactorSet[] {
  const sorted = [...sets].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const out: AppliedFactorSet[] = [];
  sorted.forEach((s, i) => {
    const next = sorted[i + 1];
    const windowEnd = next ? addDays(next.effectiveFrom, -1) : to;
    const appliedFrom = s.effectiveFrom > from ? s.effectiveFrom : from;
    const appliedTo = windowEnd < to ? windowEnd : to;
    if (appliedFrom <= appliedTo) out.push({ ...s, appliedFrom, appliedTo, missing: factorSetGaps(s.factors) });
  });
  return out;
}

/**
 * Gaps in the factors that apply to [from, to], independent of km: the
 * union of every applied set's gaps, plus `factorSet` when part of the
 * period falls before the first set. Empty means every estimate for the
 * period can be computed.
 */
export function factorGapsForPeriod(applied: readonly AppliedFactorSet[], from: string): string[] {
  const gaps = new Set<string>();
  applied.forEach((s) => s.missing.forEach((m) => gaps.add(m)));
  if (applied.length === 0 || applied[0]!.appliedFrom > from) gaps.add(NO_FACTOR_SET);
  return [...gaps].sort();
}

/** Km for one class on one Manila day, already aggregated from trips, runs and walk-ups. */
export interface ImpactDay {
  date: string;
  serviceClass: ServiceClass;
  /** Sum of the measured km only. */
  km: number;
  measuredCount: number;
  /** Completed items with no measured distance; they add no km. */
  unmeasuredCount: number;
}

export interface ImpactFigures {
  km: number;
  energyKwh: number | null;
  fuelAvoidedL: number | null;
  co2AvoidedKg: number | null;
  unmeasuredCount: number;
}

export interface ImpactResult {
  byClass: Record<ServiceClass, ImpactFigures>;
  total: ImpactFigures;
  missingFactors: string[];
  factorSetIdsApplied: number[];
}

type Sum = { km: number; energyKwh: number | null; fuelAvoidedL: number | null; co2AvoidedKg: number | null; unmeasuredCount: number };

const zero = (): Sum => ({ km: 0, energyKwh: 0, fuelAvoidedL: 0, co2AvoidedKg: 0, unmeasuredCount: 0 });
const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

const figures = (sum: Sum): ImpactFigures => ({ ...sum });

/**
 * Per-class and total figures for a set of day rows. Days are grouped by
 * (factor set, class) and each group is computed once. Values are returned
 * UNROUNDED: rounding happens only when formatting for display
 * (`roundFigure`), so a report's totals always equal the
 * sum of its detail rows (A15). A class with no measured items needs no
 * factors (its outputs are 0); `factorGaps` still reports gaps for it. The
 * total is null for an output when any class's is.
 */
export function calculateImpact(days: readonly ImpactDay[], sets: readonly FactorSet[]): ImpactResult {
  const groups = new Map<string, { set: FactorSet | null; serviceClass: ServiceClass; km: number; measured: number }>();
  const unmeasured: Record<ServiceClass, number> = { ejeep: 0, ctrike: 0, etrike: 0 };
  for (const d of days) {
    unmeasured[d.serviceClass] += d.unmeasuredCount;
    if (d.measuredCount <= 0) continue;
    const set = factorSetFor(sets, d.date);
    const key = `${set?.id ?? "none"}:${d.serviceClass}`;
    const group = groups.get(key) ?? { set, serviceClass: d.serviceClass, km: 0, measured: 0 };
    group.km += d.km;
    group.measured += d.measuredCount;
    groups.set(key, group);
  }

  const sums: Record<ServiceClass, Sum> = { ejeep: zero(), ctrike: zero(), etrike: zero() };
  const missing = new Set<string>();
  const applied = new Set<number>();
  for (const g of groups.values()) {
    const s = sums[g.serviceClass];
    s.km += g.km;
    if (g.set === null) {
      missing.add(NO_FACTOR_SET);
      s.energyKwh = s.fuelAvoidedL = s.co2AvoidedKg = null;
      continue;
    }
    applied.add(g.set.id);
    const out = classImpact(g.km, g.serviceClass, g.set.factors);
    out.missing.forEach((m) => missing.add(m));
    s.energyKwh = add(s.energyKwh, out.energyKwh);
    s.fuelAvoidedL = add(s.fuelAvoidedL, out.fuelAvoidedL);
    s.co2AvoidedKg = add(s.co2AvoidedKg, out.co2AvoidedKg);
  }

  const total = zero();
  for (const cls of SERVICE_CLASSES) {
    sums[cls].unmeasuredCount = unmeasured[cls];
    total.km += sums[cls].km;
    total.energyKwh = add(total.energyKwh, sums[cls].energyKwh);
    total.fuelAvoidedL = add(total.fuelAvoidedL, sums[cls].fuelAvoidedL);
    total.co2AvoidedKg = add(total.co2AvoidedKg, sums[cls].co2AvoidedKg);
    total.unmeasuredCount += unmeasured[cls];
  }

  return {
    byClass: { ejeep: figures(sums.ejeep), ctrike: figures(sums.ctrike), etrike: figures(sums.etrike) },
    total: figures(total),
    missingFactors: [...missing].sort(),
    factorSetIdsApplied: [...applied].sort((a, b) => a - b),
  };
}

/**
 * Totals as the plain sum of detail rows, in row order (A15): per class,
 * then the total over the classes in SERVICE_CLASSES order. A null in any
 * row makes that output null. Used by the report so its Summary equals the
 * sum of its "By month" rows exactly.
 */
export function sumImpactRows(rows: readonly MonthlyImpactRow[]): { byClass: Record<ServiceClass, ImpactFigures>; total: ImpactFigures } {
  const byClass: Record<ServiceClass, Sum> = { ejeep: zero(), ctrike: zero(), etrike: zero() };
  for (const r of rows) {
    const s = byClass[r.serviceClass];
    s.km += r.km;
    s.energyKwh = add(s.energyKwh, r.energyKwh);
    s.fuelAvoidedL = add(s.fuelAvoidedL, r.fuelAvoidedL);
    s.co2AvoidedKg = add(s.co2AvoidedKg, r.co2AvoidedKg);
    s.unmeasuredCount += r.unmeasuredCount;
  }
  const total = zero();
  for (const cls of SERVICE_CLASSES) {
    total.km += byClass[cls].km;
    total.energyKwh = add(total.energyKwh, byClass[cls].energyKwh);
    total.fuelAvoidedL = add(total.fuelAvoidedL, byClass[cls].fuelAvoidedL);
    total.co2AvoidedKg = add(total.co2AvoidedKg, byClass[cls].co2AvoidedKg);
    total.unmeasuredCount += byClass[cls].unmeasuredCount;
  }
  return { byClass: { ejeep: figures(byClass.ejeep), ctrike: figures(byClass.ctrike), etrike: figures(byClass.etrike) }, total: figures(total) };
}

/** `YYYY-MM` for every calendar month that [from, to] touches. */
export function monthsInRange(from: string, to: string): string[] {
  const months: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    months.push(key);
    if (key >= last) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

export interface MonthlyImpactRow extends ImpactFigures {
  /** `YYYY-MM`, from the Manila date of each day row. */
  month: string;
  serviceClass: ServiceClass;
}

/** One row per month of [from, to] × class, each month computed like the period total. */
export function monthlyImpact(
  days: readonly ImpactDay[],
  sets: readonly FactorSet[],
  from: string,
  to: string,
): MonthlyImpactRow[] {
  const byMonth = new Map<string, ImpactDay[]>();
  for (const d of days) {
    const month = d.date.slice(0, 7);
    const list = byMonth.get(month) ?? [];
    list.push(d);
    byMonth.set(month, list);
  }
  const rows: MonthlyImpactRow[] = [];
  for (const month of monthsInRange(from, to)) {
    const result = calculateImpact(byMonth.get(month) ?? [], sets);
    for (const cls of SERVICE_CLASSES) rows.push({ month, serviceClass: cls, ...result.byClass[cls] });
  }
  return rows;
}

/** True only when a correction was requested and the date really is before today (Manila). */
export function isBackdatedCorrection({ effectiveFrom, today, correction }: { effectiveFrom: string; today: string; correction: boolean }): boolean {
  return correction && effectiveFrom < today;
}

export type FactorSetValidation ={ ok: true } | { ok: false; error: string };

/**
 * C14: a new set takes effect today (Manila) or later. An earlier date
 * rewrites past periods, so it is allowed only as an explicit correction
 * (the source note is always required by the body schema).
 */
export function validateFactorSet({
  effectiveFrom,
  today,
  correction,
}: {
  effectiveFrom: string;
  today: string;
  correction: boolean;
}): FactorSetValidation {
  if (!isIsoDate(effectiveFrom)) return { ok: false, error: "effectiveFrom must be a date written as YYYY-MM-DD" };
  if (effectiveFrom < today && !correction) {
    return {
      ok: false,
      error: "effectiveFrom must be today (Asia/Manila) or later. To change a past period, send correction: true with a source note.",
    };
  }
  return { ok: true };
}

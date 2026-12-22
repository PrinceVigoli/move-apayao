import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MEASURED_DISTANCE_SOURCES,
  SEED_FACTORS,
  SEED_SOURCE_NOTE,
  calculateImpact,
  classImpact,
  emptyFactors,
  factorGapsForPeriod,
  factorSetFor,
  factorSetGaps,
  factorSetsApplied,
  isBackdatedCorrection,
  isMeasuredSource,
  monthsInRange,
  monthlyImpact,
  normalizeFactors,
  roundFigure,
  validateFactorSet,
  type EnvironmentalFactors,
  type FactorSet,
  type ImpactDay,
} from "./environment";

/** Every factor entered, so each output can be checked by hand. */
function fullFactors(): EnvironmentalFactors {
  return {
    classes: {
      ejeep: { kwhPerKm: 0.5, baselineFuel: "diesel", baselineLitresPerKm: 0.2 },
      ctrike: { kwhPerKm: 0.1, baselineFuel: "gasoline", baselineLitresPerKm: 0.04 },
      etrike: { kwhPerKm: 0.08, baselineFuel: "gasoline", baselineLitresPerKm: 0.03 },
    },
    fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 },
    gridEmissionKgPerKwh: 0.7,
  };
}

function set(id: number, effectiveFrom: string, factors: EnvironmentalFactors = fullFactors()): FactorSet {
  return { id, effectiveFrom, sourceNote: `set ${id}`, factors, createdAt: `${effectiveFrom}T00:00:00.000Z` };
}

const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;

function day(date: string, serviceClass: ImpactDay["serviceClass"], km: number, measuredCount = 1, unmeasuredCount = 0): ImpactDay {
  return { date, serviceClass, km, measuredCount, unmeasuredCount };
}

// --- formulas ---------------------------------------------------------------

test("energyKwh = km × kwhPerKm", () => {
  const out = classImpact(100, "ejeep", fullFactors());
  assert.equal(out.energyKwh, 50);
});

test("fuelAvoidedL = km × baselineLitresPerKm", () => {
  const out = classImpact(100, "ejeep", fullFactors());
  assert.ok(Math.abs(out.fuelAvoidedL! - 20) < 1e-9);
});

test("co2AvoidedKg = fuelAvoidedL × fuelEmission[baselineFuel] − energyKwh × gridEmission", () => {
  // ejeep, diesel: 20 L × 2.68 − 50 kWh × 0.7 = 53.6 − 35 = 18.6
  const ejeep = classImpact(100, "ejeep", fullFactors());
  assert.ok(Math.abs(ejeep.co2AvoidedKg! - 18.6) < 1e-9);
  assert.deepEqual(ejeep.missing, []);
  // ctrike, gasoline: 4 L × 2.31 − 10 kWh × 0.7 = 9.24 − 7 = 2.24
  const ctrike = classImpact(100, "ctrike", fullFactors());
  assert.ok(Math.abs(ctrike.co2AvoidedKg! - 2.24) < 1e-9);
});

test("a negative CO2 result is allowed and kept when the grid factor is high", () => {
  const factors = fullFactors();
  factors.gridEmissionKgPerKwh = 2; // 50 kWh × 2 = 100 > 20 L × 2.68 = 53.6
  const out = classImpact(100, "ejeep", factors);
  assert.ok(Math.abs(out.co2AvoidedKg! - -46.4) < 1e-9);
  const summary = calculateImpact([day("2027-01-05", "ejeep", 100)], [set(1, "2027-01-01", factors)]);
  assert.ok(near(summary.byClass.ejeep.co2AvoidedKg, -46.4));
  assert.ok(near(summary.total.co2AvoidedKg, -46.4));
  assert.equal(roundFigure(summary.total.co2AvoidedKg!), -46.4);
});

// --- missing factors ----------------------------------------------------------

test("a missing kwhPerKm gives null energy and CO2 and is listed; fuel still computes", () => {
  const factors = fullFactors();
  factors.classes.ejeep.kwhPerKm = null;
  const out = classImpact(100, "ejeep", factors);
  assert.equal(out.energyKwh, null);
  assert.equal(out.co2AvoidedKg, null);
  assert.ok(Math.abs(out.fuelAvoidedL! - 20) < 1e-9);
  assert.deepEqual(out.missing, ["ejeep.kwhPerKm"]);
});

test("a missing grid factor nulls only CO2", () => {
  const factors = fullFactors();
  factors.gridEmissionKgPerKwh = null;
  const out = classImpact(100, "ctrike", factors);
  assert.equal(out.energyKwh, 10);
  assert.ok(out.fuelAvoidedL !== null);
  assert.equal(out.co2AvoidedKg, null);
  assert.deepEqual(out.missing, ["gridEmissionKgPerKwh"]);
});

test("a missing baseline fuel, litres or fuel emission factor is listed by name", () => {
  const noFuel = fullFactors();
  noFuel.classes.etrike.baselineFuel = null;
  assert.deepEqual(classImpact(10, "etrike", noFuel).missing, ["etrike.baselineFuel"]);

  const noLitres = fullFactors();
  noLitres.classes.etrike.baselineLitresPerKm = null;
  const litresOut = classImpact(10, "etrike", noLitres);
  assert.equal(litresOut.fuelAvoidedL, null);
  assert.equal(litresOut.co2AvoidedKg, null);
  assert.deepEqual(litresOut.missing, ["etrike.baselineLitresPerKm"]);

  const noEmission = fullFactors();
  noEmission.fuelEmissionKgPerLitre.diesel = null;
  const emissionOut = classImpact(10, "ejeep", noEmission);
  assert.equal(emissionOut.co2AvoidedKg, null);
  assert.deepEqual(emissionOut.missing, ["fuelEmissionKgPerLitre.diesel"]);
});

test("missing factors are never treated as 0: an empty set gives null estimates and lists every gap", () => {
  const empty = { ...emptyFactors(), fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 } };
  const summary = calculateImpact([day("2027-01-05", "ejeep", 12.5)], [set(1, "2020-01-01", empty)]);
  assert.equal(summary.byClass.ejeep.km, 12.5);
  assert.equal(summary.byClass.ejeep.energyKwh, null);
  assert.equal(summary.byClass.ejeep.fuelAvoidedL, null);
  assert.equal(summary.byClass.ejeep.co2AvoidedKg, null);
  assert.equal(summary.total.energyKwh, null);
  assert.equal(summary.total.km, 12.5);
  assert.deepEqual(summary.missingFactors, [
    "ejeep.baselineFuel",
    "ejeep.baselineLitresPerKm",
    "ejeep.kwhPerKm",
    "gridEmissionKgPerKwh",
  ]);
});

test("a class with no measured trips needs no factors; a class with trips does", () => {
  const factors = fullFactors();
  factors.classes.ctrike.kwhPerKm = null;
  const summary = calculateImpact(
    [day("2027-01-05", "ejeep", 10), day("2027-01-05", "ctrike", 0, 0, 3)],
    [set(1, "2027-01-01", factors)],
  );
  // ctrike has only unmeasured trips: zeros, its gap is not reported.
  assert.deepEqual(summary.missingFactors, []);
  assert.equal(summary.byClass.ctrike.energyKwh, 0);
  assert.equal(summary.byClass.ctrike.unmeasuredCount, 3);
  assert.equal(summary.total.energyKwh, 5);
});

test("one class's missing factor makes the total null, not a partial sum", () => {
  const factors = fullFactors();
  factors.classes.etrike.kwhPerKm = null;
  const summary = calculateImpact(
    [day("2027-01-05", "ejeep", 10), day("2027-01-05", "etrike", 10)],
    [set(1, "2027-01-01", factors)],
  );
  assert.equal(summary.byClass.ejeep.energyKwh, 5);
  assert.equal(summary.byClass.etrike.energyKwh, null);
  assert.equal(summary.total.energyKwh, null);
  assert.equal(summary.total.km, 20);
  assert.deepEqual(summary.missingFactors, ["etrike.kwhPerKm"]);
});

test("a day before the first factor set lists factorSet as missing", () => {
  const summary = calculateImpact([day("2026-12-31", "ejeep", 10)], [set(1, "2027-01-01")]);
  assert.equal(summary.byClass.ejeep.energyKwh, null);
  assert.deepEqual(summary.missingFactors, ["factorSet"]);
  assert.deepEqual(summary.factorSetIdsApplied, []);
});

// --- factor selection by date --------------------------------------------------

test("factorSetFor picks the set effective on the date, at the boundaries", () => {
  const sets = [set(2, "2027-02-01"), set(1, "2027-01-01"), set(3, "2027-03-15")];
  assert.equal(factorSetFor(sets, "2026-12-31"), null);
  assert.equal(factorSetFor(sets, "2027-01-01")?.id, 1);
  assert.equal(factorSetFor(sets, "2027-01-31")?.id, 1);
  assert.equal(factorSetFor(sets, "2027-02-01")?.id, 2);
  assert.equal(factorSetFor(sets, "2027-03-14")?.id, 2);
  assert.equal(factorSetFor(sets, "2027-03-15")?.id, 3);
  assert.equal(factorSetFor(sets, "2030-01-01")?.id, 3);
});

test("a period spanning two factor sets uses each day's own set", () => {
  const before = fullFactors();
  const after = fullFactors();
  after.classes.ejeep.kwhPerKm = 1; // doubled from 0.5
  const sets = [set(1, "2027-01-01", before), set(2, "2027-02-01", after)];
  const summary = calculateImpact(
    [day("2027-01-31", "ejeep", 10), day("2027-02-01", "ejeep", 10)],
    sets,
  );
  // 10 × 0.5 + 10 × 1
  assert.equal(summary.byClass.ejeep.energyKwh, 15);
  assert.equal(summary.byClass.ejeep.km, 20);
  assert.deepEqual(summary.factorSetIdsApplied, [1, 2]);
  // CO2 is per set too: (2 L × 2.68 − 5 × 0.7) + (2 L × 2.68 − 10 × 0.7)
  assert.ok(near(summary.byClass.ejeep.co2AvoidedKg, 5.36 - 3.5 + 5.36 - 7));
});

test("factorSetsApplied clips each set's window to the period", () => {
  const sets = [set(1, "2027-01-01"), set(2, "2027-02-01"), set(3, "2027-04-01")];
  assert.deepEqual(
    factorSetsApplied(sets, "2027-01-15", "2027-03-10").map((s) => [s.id, s.appliedFrom, s.appliedTo]),
    [
      [1, "2027-01-15", "2027-01-31"],
      [2, "2027-02-01", "2027-03-10"],
    ],
  );
  assert.deepEqual(
    factorSetsApplied(sets, "2026-12-01", "2027-01-05").map((s) => [s.id, s.appliedFrom, s.appliedTo]),
    [[1, "2027-01-01", "2027-01-05"]],
  );
  assert.deepEqual(factorSetsApplied(sets, "2026-01-01", "2026-02-01"), []);
});

// --- unmeasured items -------------------------------------------------------------

test("unmeasuredCount sums per class and in total, and unmeasured items add no km", () => {
  const summary = calculateImpact(
    [
      day("2027-01-05", "ejeep", 10, 2, 1),
      day("2027-01-06", "ejeep", 5, 1, 2),
      day("2027-01-06", "etrike", 3, 1, 4),
      day("2027-01-06", "ctrike", 0, 0, 1),
    ],
    [set(1, "2027-01-01")],
  );
  assert.equal(summary.byClass.ejeep.unmeasuredCount, 3);
  assert.equal(summary.byClass.etrike.unmeasuredCount, 4);
  assert.equal(summary.byClass.ctrike.unmeasuredCount, 1);
  assert.equal(summary.total.unmeasuredCount, 8);
  assert.equal(summary.total.km, 18);
});

test("measured sources: gps, gps_partial, osrm_match and osrm_partial; no_gps and none are not", () => {
  assert.deepEqual([...MEASURED_DISTANCE_SOURCES].sort(), ["gps", "gps_partial", "osrm_match", "osrm_partial"]);
  for (const source of MEASURED_DISTANCE_SOURCES) assert.equal(isMeasuredSource(source), true);
  assert.equal(isMeasuredSource("no_gps"), false);
  assert.equal(isMeasuredSource(null), false);
  assert.equal(isMeasuredSource("estimate"), false);
});

// --- rounding ------------------------------------------------------------------

test("roundFigure rounds half away from zero to 2 decimals and never returns -0", () => {
  assert.equal(roundFigure(1.005), 1.01);
  assert.equal(roundFigure(2.344), 2.34);
  assert.equal(roundFigure(-2.345), -2.35);
  assert.equal(roundFigure(0.1 + 0.2), 0.3);
  assert.ok(Object.is(roundFigure(-0.001), 0));
  assert.equal(roundFigure(1234567.891), 1234567.89);
});

test("the calculation never rounds; display rounding happens once on the raw sum", () => {
  // Three days of 0.333 km × 0.5 kWh/km: 0.1665 each. Rounding each day
  // first would give 0.17 × 3 = 0.51; the raw sum is 0.4995 → 0.5 on display.
  const summary = calculateImpact(
    [day("2027-01-05", "ejeep", 0.333), day("2027-01-06", "ejeep", 0.333), day("2027-01-07", "ejeep", 0.333)],
    [set(1, "2027-01-01")],
  );
  assert.ok(near(summary.byClass.ejeep.km, 0.999));
  assert.ok(near(summary.byClass.ejeep.energyKwh, 0.4995));
  assert.equal(roundFigure(summary.byClass.ejeep.km), 1);
  assert.equal(roundFigure(summary.byClass.ejeep.energyKwh!), 0.5);
});

// --- factor gaps, independent of km (review I1) ----------------------------------

test("factorSetGaps lists every class's gaps even with no km", () => {
  assert.deepEqual(factorSetGaps(fullFactors()), []);
  const partial = fullFactors();
  partial.classes.ctrike.kwhPerKm = null;
  partial.classes.etrike.baselineFuel = null;
  assert.deepEqual(factorSetGaps(partial), ["ctrike.kwhPerKm", "etrike.baselineFuel"]);
  const fuelOnly = { ...emptyFactors(), fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 } };
  assert.deepEqual(factorSetGaps(fuelOnly), [
    "ctrike.baselineFuel", "ctrike.baselineLitresPerKm", "ctrike.kwhPerKm",
    "ejeep.baselineFuel", "ejeep.baselineLitresPerKm", "ejeep.kwhPerKm",
    "etrike.baselineFuel", "etrike.baselineLitresPerKm", "etrike.kwhPerKm",
    "gridEmissionKgPerKwh",
  ]);
});

test("each applied set carries its own missing list and createdAt", () => {
  const partial = fullFactors();
  partial.gridEmissionKgPerKwh = null;
  const applied = factorSetsApplied([set(1, "2027-01-01"), set(2, "2027-02-01", partial)], "2027-01-10", "2027-02-10");
  assert.deepEqual(applied.map((s) => [s.id, s.missing, s.createdAt]), [
    [1, [], "2027-01-01T00:00:00.000Z"],
    [2, ["gridEmissionKgPerKwh"], "2027-02-01T00:00:00.000Z"],
  ]);
});

test("factorGapsForPeriod unions the applied sets and flags days before the first set", () => {
  const partial = fullFactors();
  partial.classes.ejeep.kwhPerKm = null;
  const sets = [set(1, "2027-01-01"), set(2, "2027-02-01", partial)];
  assert.deepEqual(factorGapsForPeriod(factorSetsApplied(sets, "2027-01-05", "2027-01-20"), "2027-01-05"), []);
  assert.deepEqual(factorGapsForPeriod(factorSetsApplied(sets, "2027-01-05", "2027-02-20"), "2027-01-05"), ["ejeep.kwhPerKm"]);
  assert.deepEqual(factorGapsForPeriod(factorSetsApplied(sets, "2026-12-20", "2027-01-20"), "2026-12-20"), ["factorSet"]);
  assert.deepEqual(factorGapsForPeriod([], "2026-01-01"), ["factorSet"]);
});

test("no km at all: zero figures, no missingFactors, but factorGaps still says what to enter", async () => {
  const { buildImpactSummary } = await import("./environment-db");
  const seed = { ...set(1, "2020-01-01", emptyFactors()) };
  const summary = buildImpactSummary(
    { startDate: "2027-01-01", endDate: "2027-01-31" },
    { sets: [seed], days: [day("2027-01-05", "ctrike", 0, 0, 4)], noClassCount: 2, etrikeGpsKmFrom: null },
  );
  assert.equal(summary.total.energyKwh, 0);
  assert.equal(summary.total.unmeasuredCount, 4);
  assert.deepEqual(summary.missingFactors, []);
  assert.equal(summary.factorGaps.length, 10);
  assert.ok(summary.factorGaps.includes("ejeep.kwhPerKm"));
  assert.equal(summary.noClassCount, 2);
  assert.deepEqual(summary.factorSets[0]!.missing, summary.factorGaps);
});

// --- audit flag (review M2) -----------------------------------------------------

test("isBackdatedCorrection is true only for a requested correction before today", () => {
  const today = "2027-03-10";
  assert.equal(isBackdatedCorrection({ effectiveFrom: "2027-03-09", today, correction: true }), true);
  assert.equal(isBackdatedCorrection({ effectiveFrom: "2027-03-10", today, correction: true }), false);
  assert.equal(isBackdatedCorrection({ effectiveFrom: "2027-04-01", today, correction: true }), false);
  assert.equal(isBackdatedCorrection({ effectiveFrom: "2027-03-09", today, correction: false }), false);
});

// --- monthly bucketing ------------------------------------------------------------

test("monthsInRange lists each calendar month the period touches", () => {
  assert.deepEqual(monthsInRange("2027-01-31", "2027-03-01"), ["2027-01", "2027-02", "2027-03"]);
  assert.deepEqual(monthsInRange("2027-12-15", "2028-01-02"), ["2027-12", "2028-01"]);
  assert.deepEqual(monthsInRange("2027-05-02", "2027-05-09"), ["2027-05"]);
});

test("monthly rows bucket by the Manila date of each day, one row per month and class", () => {
  // Day rows carry Manila dates (SQL `AT TIME ZONE 'Asia/Manila'`). A trip at
  // 2027-01-31T16:30Z is Manila 2027-02-01, so its row is dated 02-01.
  const rows = monthlyImpact(
    [
      day("2027-01-31", "ejeep", 10, 1, 1),
      day("2027-02-01", "ejeep", 4),
      day("2027-02-28", "etrike", 6),
    ],
    [set(1, "2027-01-01")],
    "2027-01-01",
    "2027-02-28",
  );
  assert.equal(rows.length, 6);
  const find = (month: string, cls: string) => rows.find((r) => r.month === month && r.serviceClass === cls)!;
  assert.equal(find("2027-01", "ejeep").km, 10);
  assert.equal(find("2027-01", "ejeep").unmeasuredCount, 1);
  assert.equal(find("2027-02", "ejeep").km, 4);
  assert.equal(find("2027-02", "etrike").km, 6);
  assert.equal(find("2027-01", "ctrike").km, 0);
  assert.equal(find("2027-01", "ejeep").energyKwh, 5);
  assert.equal(find("2027-02", "ejeep").energyKwh, 2);
});

// --- factor set validation (C14) -----------------------------------------------------

test("validateFactorSet: today or later is fine; earlier needs correction", () => {
  const today = "2027-03-10";
  assert.deepEqual(validateFactorSet({ effectiveFrom: "2027-03-10", today, correction: false }), { ok: true });
  assert.deepEqual(validateFactorSet({ effectiveFrom: "2027-04-01", today, correction: false }), { ok: true });
  const backdated = validateFactorSet({ effectiveFrom: "2027-03-09", today, correction: false });
  assert.equal(backdated.ok, false);
  assert.deepEqual(validateFactorSet({ effectiveFrom: "2027-03-09", today, correction: true }), { ok: true });
});

test("validateFactorSet rejects an impossible date", () => {
  assert.equal(validateFactorSet({ effectiveFrom: "2027-02-30", today: "2027-01-01", correction: false }).ok, false);
  assert.equal(validateFactorSet({ effectiveFrom: "next week", today: "2027-01-01", correction: true }).ok, false);
});

// --- stored factors ------------------------------------------------------------------

test("normalizeFactors fills absent or malformed values with null, never 0", () => {
  const out = normalizeFactors({
    classes: { ejeep: { kwhPerKm: 0.4, baselineFuel: "kerosene", baselineLitresPerKm: "0.2" } },
    fuelEmissionKgPerLitre: { gasoline: 2.31 },
  });
  assert.deepEqual(out.classes.ejeep, { kwhPerKm: 0.4, baselineFuel: null, baselineLitresPerKm: null });
  assert.deepEqual(out.classes.ctrike, { kwhPerKm: null, baselineFuel: null, baselineLitresPerKm: null });
  assert.deepEqual(out.fuelEmissionKgPerLitre, { gasoline: 2.31, diesel: null });
  assert.equal(out.gridEmissionKgPerKwh, null);
  assert.deepEqual(normalizeFactors(null), emptyFactors());
});

test("the summary response is labelled estimated and lists the sets applied to the period", async () => {
  const { buildImpactSummary } = await import("./environment-db");
  const summary = buildImpactSummary(
    { startDate: "2027-01-20", endDate: "2027-02-10" },
    { sets: [set(1, "2027-01-01"), set(2, "2027-02-01")], days: [day("2027-01-25", "ejeep", 10, 1, 2)], noClassCount: 0, etrikeGpsKmFrom: null },
  );
  assert.deepEqual(summary.factorGaps, []);
  assert.equal(summary.noClassCount, 0);
  assert.equal(summary.etrikeGpsKmFrom, null);
  assert.equal(summary.estimated, true);
  assert.equal(summary.label, "Estimated — based on the factors listed");
  assert.equal(summary.from, "2027-01-20");
  assert.equal(summary.to, "2027-02-10");
  assert.equal(summary.byClass.ejeep.energyKwh, 5);
  assert.equal(summary.total.unmeasuredCount, 2);
  assert.deepEqual(summary.factorSets.map((s) => [s.id, s.appliedFrom, s.appliedTo]), [
    [1, "2027-01-20", "2027-01-31"],
    [2, "2027-02-01", "2027-02-10"],
  ]);
});

/** The jsonb literals of the 0016 seed and the 0027 update, plus 0027's source note (unescaped). */
function migrationLiterals() {
  // Normalize CRLF: a Windows checkout with core.autocrlf rewrites the .sql line endings.
  const readSql = (name: string) =>
    readFileSync(new URL(`../../../../lib/db/drizzle/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const seedFile = readSql("0016_environmental_factor_sets.sql");
  const insert = seedFile.split("\n").find((line) => line.startsWith('INSERT INTO "environmental_factor_sets"'))!;
  const [, , seedJson] = insert.match(/VALUES \('2020-01-01', '([^']+)', NULL, '([^']+)'::jsonb\)/)!;
  const file = readSql("0027_environmental_factor_defaults.sql");
  const [, newJson] = file.match(/"factors" = '([^']+)'::jsonb/)!;
  const [, noteLiteral] = file.match(/"source_note" = '((?:[^']|'')*)'\n/)!;
  const [, guardJson] = file.match(/AND "factors" = '([^']+)'::jsonb/)!;
  return { file, seedJson: seedJson!, newJson: newJson!, guardJson: guardJson!, note: noteLiteral!.replace(/''/g, "'") };
}

test("migration 0027 sets exactly SEED_FACTORS and SEED_SOURCE_NOTE", () => {
  const { newJson, note } = migrationLiterals();
  assert.deepEqual(JSON.parse(newJson), SEED_FACTORS);
  assert.equal(note, SEED_SOURCE_NOTE);
});

test("migration 0027 only touches the untouched 0016 seed row", () => {
  const { file, seedJson, guardJson } = migrationLiterals();
  // The guard compares against the exact original 0016 jsonb.
  assert.deepEqual(JSON.parse(guardJson), JSON.parse(seedJson));
  assert.match(file, /WHERE "effective_from" = '2020-01-01'\s+AND "created_by" IS NULL\s+AND "factors" = /);
  assert.equal((file.match(/UPDATE /g) ?? []).length, 1);
  assert.doesNotMatch(file, /INSERT|DELETE|DROP|ALTER/i);
});

test("SEED_FACTORS has no gaps", () => {
  assert.deepEqual(factorSetGaps(SEED_FACTORS), []);
});

test("the seed factors are the published defaults", () => {
  assert.deepEqual(SEED_FACTORS.fuelEmissionKgPerLitre, { gasoline: 2.31, diesel: 2.68 });
  assert.equal(SEED_FACTORS.gridEmissionKgPerKwh, 0.8173);
  assert.deepEqual(SEED_FACTORS.classes.ejeep, { kwhPerKm: 0.296, baselineFuel: "diesel", baselineLitresPerKm: 0.1282 });
  assert.deepEqual(SEED_FACTORS.classes.etrike, { kwhPerKm: 0.0875, baselineFuel: "gasoline", baselineLitresPerKm: 0.0427 });
  assert.deepEqual(SEED_FACTORS.classes.ctrike, { kwhPerKm: 0.0875, baselineFuel: "gasoline", baselineLitresPerKm: 0.0427 });
});

test("SEED_FACTORS give a positive CO2 avoided per km for the e-jeep and the e-trike", () => {
  const perKm = (cls: "ejeep" | "etrike" | "ctrike") => {
    const out = classImpact(1, cls, SEED_FACTORS);
    assert.deepEqual(out.missing, []);
    return out.co2AvoidedKg!;
  };
  const ejeep = perKm("ejeep");
  assert.ok(Math.abs(ejeep - (0.1282 * 2.68 - 0.296 * 0.8173)) < 1e-12);
  assert.ok(ejeep > 0);
  const etrike = perKm("etrike");
  assert.ok(Math.abs(etrike - (0.0427 * 2.31 - 0.0875 * 0.8173)) < 1e-12);
  assert.ok(etrike > 0);
  assert.ok(perKm("ctrike") > 0);
});

test("SEED_SOURCE_NOTE is 1-2000 characters, as the table check requires", () => {
  assert.ok(SEED_SOURCE_NOTE.trim().length >= 1);
  assert.ok(SEED_SOURCE_NOTE.length <= 2000);
});

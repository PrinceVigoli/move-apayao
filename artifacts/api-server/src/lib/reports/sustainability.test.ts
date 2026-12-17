import assert from "node:assert/strict";
import test from "node:test";
import { manilaDateRange } from "../manila-time";
import type { EnvironmentalFactors, FactorSet, ImpactDay } from "../environment";
import { ESTIMATED_LABEL, SUSTAINABILITY_REPORT, buildSustainabilityReport } from "./sustainability";

function factors(kwhPerKm: number): EnvironmentalFactors {
  return {
    classes: {
      ejeep: { kwhPerKm, baselineFuel: "diesel", baselineLitresPerKm: 0.2 },
      ctrike: { kwhPerKm: 0.1, baselineFuel: "gasoline", baselineLitresPerKm: 0.04 },
      etrike: { kwhPerKm: 0.08, baselineFuel: "gasoline", baselineLitresPerKm: 0.03 },
    },
    fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 },
    gridEmissionKgPerKwh: 0.7,
  };
}

const sets: FactorSet[] = [
  { id: 1, effectiveFrom: "2027-01-01", sourceNote: "DOST memo 1", factors: factors(0.5) },
  { id: 2, effectiveFrom: "2027-02-15", sourceNote: "DOST memo 2", factors: factors(0.6) },
  { id: 3, effectiveFrom: "2027-06-01", sourceNote: "not in the period", factors: factors(0.7) },
];

const days: ImpactDay[] = [
  { date: "2027-01-10", serviceClass: "ejeep", km: 40.123, measuredCount: 3, unmeasuredCount: 1 },
  { date: "2027-01-31", serviceClass: "ctrike", km: 7.777, measuredCount: 2, unmeasuredCount: 0 },
  { date: "2027-02-14", serviceClass: "ejeep", km: 12.345, measuredCount: 1, unmeasuredCount: 0 },
  { date: "2027-02-15", serviceClass: "ejeep", km: 9.999, measuredCount: 1, unmeasuredCount: 2 },
  { date: "2027-03-01", serviceClass: "etrike", km: 3.333, measuredCount: 1, unmeasuredCount: 5 },
];

test("the report is the fifth Part 9 report, labelled estimated", () => {
  assert.equal(SUSTAINABILITY_REPORT.key, "sustainability");
  assert.equal(SUSTAINABILITY_REPORT.title, "Sustainability (estimated)");
  assert.equal(ESTIMATED_LABEL, "Estimated — based on the factors listed");
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-03-31"), sets, days);
  assert.equal(report.label, ESTIMATED_LABEL);
  assert.equal(report.estimated, true);
  assert.equal(report.period.from, "2027-01-01");
  assert.equal(report.period.to, "2027-03-31");
});

test("Summary totals equal the sum of the monthly detail rows (A15)", () => {
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-03-31"), sets, days);
  // 3 months × 3 classes.
  assert.equal(report.monthly.length, 9);
  const sum = (key: "km" | "energyKwh" | "fuelAvoidedL" | "co2AvoidedKg" | "unmeasuredCount") =>
    report.monthly.reduce((acc, row) => acc + (row[key] ?? 0), 0);
  const close = (a: number, b: number, rows: number) => Math.abs(a - b) <= 0.005 * rows + 1e-9;

  assert.ok(close(sum("km"), report.totals.total.km, report.monthly.length));
  assert.equal(sum("unmeasuredCount"), report.totals.total.unmeasuredCount);
  assert.equal(report.totals.total.unmeasuredCount, 8); // 1 + 2 + 5
  for (const key of ["energyKwh", "fuelAvoidedL", "co2AvoidedKg"] as const) {
    assert.ok(close(sum(key), report.totals.total[key]!, report.monthly.length), key);
  }
  // Per class too.
  for (const cls of ["ejeep", "ctrike", "etrike"] as const) {
    const rows = report.monthly.filter((r) => r.serviceClass === cls);
    const km = rows.reduce((acc, r) => acc + r.km, 0);
    assert.ok(close(km, report.totals.byClass[cls].km, rows.length), cls);
  }
});

test("each day uses its own set: Feb 14 with set 1, Feb 15 with set 2", () => {
  const report = buildSustainabilityReport(manilaDateRange("2027-02-01", "2027-02-28"), sets, days);
  const feb = report.monthly.find((r) => r.month === "2027-02" && r.serviceClass === "ejeep")!;
  // 12.345 × 0.5 + 9.999 × 0.6 = 6.1725 + 5.9994 = 12.1719
  assert.equal(feb.energyKwh, 12.17);
  assert.equal(feb.unmeasuredCount, 2);
});

test("Factors used lists every set applied to the period with its source note", () => {
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-03-31"), sets, days);
  assert.deepEqual(
    report.factorSets.map((s) => [s.id, s.sourceNote, s.appliedFrom, s.appliedTo]),
    [
      [1, "DOST memo 1", "2027-01-01", "2027-02-14"],
      [2, "DOST memo 2", "2027-02-15", "2027-03-31"],
    ],
  );
  assert.deepEqual(report.missingFactors, []);
});

test("missing factors carry through to the report as nulls and a list", () => {
  const gappy: FactorSet[] = [{ id: 9, effectiveFrom: "2027-01-01", sourceNote: "seed", factors: { ...factors(0.5), gridEmissionKgPerKwh: null } }];
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-01-31"), gappy, days);
  assert.equal(report.totals.total.co2AvoidedKg, null);
  assert.notEqual(report.totals.total.energyKwh, null);
  assert.deepEqual(report.missingFactors, ["gridEmissionKgPerKwh"]);
  const jan = report.monthly.find((r) => r.month === "2027-01" && r.serviceClass === "ejeep")!;
  assert.equal(jan.co2AvoidedKg, null);
});

import assert from "node:assert/strict";
import test from "node:test";
import { manilaDateRange } from "../manila-time";
import { calculateImpact, roundFigure, type EnvironmentalFactors, type FactorSet, type ImpactDay } from "../environment";
import { ESTIMATED_LABEL, SUSTAINABILITY_REPORT, buildSustainabilityReport, sustainabilityDocument } from "./sustainability";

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
  { id: 1, effectiveFrom: "2027-01-01", sourceNote: "DOST memo 1", factors: factors(0.5), createdAt: "2026-12-20T01:00:00.000Z" },
  { id: 2, effectiveFrom: "2027-02-15", sourceNote: "DOST memo 2", factors: factors(0.6), createdAt: "2027-04-02T03:00:00.000Z" },
  { id: 3, effectiveFrom: "2027-06-01", sourceNote: "not in the period", factors: factors(0.7), createdAt: "2027-05-01T00:00:00.000Z" },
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
  const keys = ["km", "energyKwh", "fuelAvoidedL", "co2AvoidedKg", "unmeasuredCount"] as const;
  // Exact equality of the raw (unrounded) sums: rows per class in row order,
  // then the classes in order.
  const classes = ["ejeep", "ctrike", "etrike"] as const;
  for (const key of keys) {
    let total = 0;
    for (const cls of classes) {
      const classSum = report.monthly.filter((r) => r.serviceClass === cls).reduce((acc, r) => acc + (r[key] as number), 0);
      assert.equal(report.totals.byClass[cls][key], classSum, `${cls}.${key}`);
      total += classSum;
    }
    assert.equal(report.totals.total[key], total, key);
  }
  assert.equal(report.totals.total.unmeasuredCount, 8); // 1 + 2 + 5
  // The raw totals also agree with the direct period calculation.
  const direct = calculateImpact(days.filter((d) => d.date <= "2027-03-31"), sets);
  for (const key of keys) assert.ok(Math.abs((direct.total[key] as number) - (report.totals.total[key] as number)) < 1e-9, key);
  // Nothing is pre-rounded: 40.123 km × 0.5 kWh/km survives to 3 decimals.
  assert.ok(Math.abs(report.monthly.find((r) => r.month === "2027-01" && r.serviceClass === "ejeep")!.energyKwh! - 20.0615) < 1e-9);
});

test("each day uses its own set: Feb 14 with set 1, Feb 15 with set 2", () => {
  const report = buildSustainabilityReport(manilaDateRange("2027-02-01", "2027-02-28"), sets, days);
  const feb = report.monthly.find((r) => r.month === "2027-02" && r.serviceClass === "ejeep")!;
  // 12.345 × 0.5 + 9.999 × 0.6 = 6.1725 + 5.9994 = 12.1719
  assert.ok(Math.abs(feb.energyKwh! - 12.1719) < 1e-9);
  assert.equal(roundFigure(feb.energyKwh!), 12.17);
  assert.equal(feb.unmeasuredCount, 2);
});

test("Factors used carries createdAt and each set's own gaps; factorGaps and noClassCount are exposed", () => {
  const partial: FactorSet = { ...sets[1]!, factors: { ...factors(0.6), gridEmissionKgPerKwh: null } };
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-03-31"), [sets[0]!, partial], days, 3);
  assert.deepEqual(report.factorSets.map((s) => [s.id, s.createdAt, s.missing]), [
    [1, "2026-12-20T01:00:00.000Z", []],
    [2, "2027-04-02T03:00:00.000Z", ["gridEmissionKgPerKwh"]],
  ]);
  assert.deepEqual(report.factorGaps, ["gridEmissionKgPerKwh"]);
  assert.equal(report.noClassCount, 3);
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
  const gappy: FactorSet[] = [
    { id: 9, effectiveFrom: "2027-01-01", sourceNote: "seed", factors: { ...factors(0.5), gridEmissionKgPerKwh: null }, createdAt: "2026-12-01T00:00:00.000Z" },
  ];
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-01-31"), gappy, days);
  assert.equal(report.totals.total.co2AvoidedKg, null);
  assert.notEqual(report.totals.total.energyKwh, null);
  assert.deepEqual(report.missingFactors, ["gridEmissionKgPerKwh"]);
  const jan = report.monthly.find((r) => r.month === "2027-01" && r.serviceClass === "ejeep")!;
  assert.equal(jan.co2AvoidedKg, null);
});

test("sustainabilityDocument: Summary totals by class, 'By month' and 'Factors used' sheets, estimated everywhere", () => {
  const report = buildSustainabilityReport(manilaDateRange("2027-01-01", "2027-03-31"), sets, days, 2);
  const doc = sustainabilityDocument(report);
  assert.equal(doc.key, "sustainability");
  assert.equal(doc.title, "Sustainability (estimated)");
  assert.deepEqual(doc.sheets.map((s) => s.name), ["By month", "Factors used"]);
  assert.equal(doc.notes[0], ESTIMATED_LABEL);
  assert.ok(doc.notes.some((n) => /2 completed trike trips/.test(n)));
  const table = doc.kpiTables[0]!;
  assert.equal(table.title, ESTIMATED_LABEL);
  assert.deepEqual(table.columns, ["E-Jeep", "C-Trike", "E-Trike", "Total"]);
  const energy = table.rows.find((r) => r.label === "Energy used, kWh (estimated)")!;
  // Displayed rounded; the Summary is the rounded raw total.
  assert.equal(energy.values[3], roundFigure(report.totals.total.energyKwh!));
  assert.equal(doc.sheets[0]!.rows.length, report.monthly.length);
  assert.deepEqual(doc.sheets[1]!.rows.map((r) => r.sourceNote), ["DOST memo 1", "DOST memo 2"]);
  // Every estimated figure says so in its header.
  const monthHeaders = doc.sheets[0]!.columns.map((c) => c.header);
  for (const h of ["Energy used, kWh (estimated)", "Fuel avoided, L (estimated)", "CO2 avoided, kg (estimated)"]) {
    assert.ok(monthHeaders.includes(h), h);
  }
});

test("the report names the date e-trike km became GPS km on duty", () => {
  const range = manilaDateRange("2027-01-01", "2027-03-31");
  const doc = sustainabilityDocument(buildSustainabilityReport(range, sets, days, 0, "2026-12-23"));
  assert.ok(
    doc.notes.includes(
      "E-trike km from 2026-12-23 are GPS km driven while on duty on an LGU e-trike route; earlier e-trike km come from trips.",
    ),
  );
  assert.ok(!sustainabilityDocument(buildSustainabilityReport(range, sets, days)).notes.some((n) => n.startsWith("E-trike km from")));
});

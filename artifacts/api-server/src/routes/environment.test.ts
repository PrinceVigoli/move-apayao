import assert from "node:assert/strict";
import test from "node:test";
import { FactorSetBody } from "./environment";
import { SEED_FACTORS } from "../lib/environment";

const valid = { effectiveFrom: "2027-03-10", sourceNote: "DOST memo 2027-01", factors: SEED_FACTORS };

test("a factor set body needs a source note and keeps nulls as null", () => {
  const parsed = FactorSetBody.parse(valid);
  assert.equal(parsed.correction, false);
  assert.deepEqual(parsed.factors, SEED_FACTORS);
  for (const sourceNote of ["", "   "]) {
    assert.equal(FactorSetBody.safeParse({ ...valid, sourceNote }).success, false);
  }
  const { sourceNote: _omit, ...noNote } = valid;
  assert.equal(FactorSetBody.safeParse(noNote).success, false);
});

test("an omitted factor is null, never 0", () => {
  const parsed = FactorSetBody.parse({
    ...valid,
    factors: { classes: { ejeep: {}, ctrike: {}, etrike: { kwhPerKm: 0.08 } }, fuelEmissionKgPerLitre: {} },
  });
  assert.equal(parsed.factors.classes.ejeep.kwhPerKm, null);
  assert.equal(parsed.factors.classes.etrike.kwhPerKm, 0.08);
  assert.equal(parsed.factors.fuelEmissionKgPerLitre.gasoline, null);
  assert.equal(parsed.factors.gridEmissionKgPerKwh, null);
});

test("negative, non-numeric, unknown fuel and unknown keys are rejected", () => {
  const withClass = (ejeep: object) => ({ ...valid, factors: { ...SEED_FACTORS, classes: { ...SEED_FACTORS.classes, ejeep } } });
  assert.equal(FactorSetBody.safeParse(withClass({ kwhPerKm: -1 })).success, false);
  assert.equal(FactorSetBody.safeParse(withClass({ kwhPerKm: "0.5" })).success, false);
  assert.equal(FactorSetBody.safeParse(withClass({ baselineFuel: "kerosene" })).success, false);
  assert.equal(FactorSetBody.safeParse(withClass({ kwhPerKmm: 0.5 })).success, false);
  assert.equal(FactorSetBody.safeParse({ ...valid, createdBy: "someone" }).success, false);
  assert.equal(FactorSetBody.safeParse({ ...valid, correction: "yes" }).success, false);
});

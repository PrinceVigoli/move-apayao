import assert from "node:assert/strict"
import test from "node:test"
import type { EnvironmentalFactors } from "@workspace/api-client-react"
import {
  factorGaps,
  factorLabel,
  fieldId,
  formatFactor,
  etrikeCutoverNotes,
  formatFigure,
  impactRows,
  initialForm,
  isPastEffectiveDate,
  isRealDate,
  keepTyped,
  needsFactorPrompt,
  noClassNote,
  parseFactorNumber,
  saveErrorMessage,
  unmeasuredNote,
  validateFactorForm,
} from "./environment"

const TODAY = "2026-12-17"

const SEED: EnvironmentalFactors = {
  classes: {
    ejeep: { kwhPerKm: null, baselineFuel: null, baselineLitresPerKm: null },
    ctrike: { kwhPerKm: null, baselineFuel: null, baselineLitresPerKm: null },
    etrike: { kwhPerKm: null, baselineFuel: null, baselineLitresPerKm: null },
  },
  fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 },
  gridEmissionKgPerKwh: null,
}

const FULL: EnvironmentalFactors = {
  classes: {
    ejeep: { kwhPerKm: 0.5, baselineFuel: "diesel", baselineLitresPerKm: 0.2 },
    ctrike: { kwhPerKm: 0, baselineFuel: "gasoline", baselineLitresPerKm: 0.05 },
    etrike: { kwhPerKm: 0.1, baselineFuel: "gasoline", baselineLitresPerKm: 0.05 },
  },
  fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 },
  gridEmissionKgPerKwh: 0.7,
}

test("factorGaps: the seed set lists every class value and the grid factor", () => {
  const gaps = factorGaps(SEED)
  assert.equal(gaps.length, 10)
  assert.ok(gaps.includes("ejeep.kwhPerKm"))
  assert.ok(gaps.includes("etrike.baselineFuel"))
  assert.ok(gaps.includes("ctrike.baselineLitresPerKm"))
  assert.ok(gaps.includes("gridEmissionKgPerKwh"))
  // No class chose a fuel yet, so no fuel emission factor is required.
  assert.ok(!gaps.some((g) => g.startsWith("fuelEmissionKgPerLitre")))
})

test("factorGaps: a complete set has none, and no set means factorSet", () => {
  assert.deepEqual(factorGaps(FULL), [])
  assert.deepEqual(factorGaps(null), ["factorSet"])
  assert.deepEqual(factorGaps(undefined), ["factorSet"])
})

test("factorGaps: zero is a value, not a gap", () => {
  assert.deepEqual(factorGaps(FULL), [])
  assert.equal(FULL.classes.ctrike.kwhPerKm, 0)
})

test("factorGaps: a used fuel needs its emission factor", () => {
  const f: EnvironmentalFactors = {
    ...FULL,
    fuelEmissionKgPerLitre: { gasoline: null, diesel: 2.68 },
  }
  assert.deepEqual(factorGaps(f), ["fuelEmissionKgPerLitre.gasoline"])
  const unusedDiesel: EnvironmentalFactors = {
    ...FULL,
    classes: { ...FULL.classes, ejeep: { ...FULL.classes.ejeep, baselineFuel: "gasoline" } },
    fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: null },
  }
  assert.deepEqual(factorGaps(unusedDiesel), [])
})

test("needsFactorPrompt does not depend on whether km exists", () => {
  assert.equal(needsFactorPrompt({ factorGaps: ["gridEmissionKgPerKwh"], missingFactors: [] }), true)
  assert.equal(needsFactorPrompt({ factorGaps: [], missingFactors: ["ejeep.kwhPerKm"] }), true)
  assert.equal(needsFactorPrompt({ factorGaps: [], missingFactors: [] }), false)
  assert.equal(needsFactorPrompt(undefined), false)
})

test("noClassNote", () => {
  assert.equal(noClassNote(0), null)
  assert.match(noClassNote(1)!, /^1 completed trike trip has no service class/)
  assert.match(noClassNote(3)!, /^3 completed trike trips have no service class/)
})

test("factorLabel", () => {
  assert.equal(factorLabel("ejeep.kwhPerKm"), "E-jeep energy use (kWh per km)")
  assert.equal(factorLabel("etrike.baselineFuel"), "E-trike baseline fuel")
  assert.equal(factorLabel("fuelEmissionKgPerLitre.diesel"), "diesel emission (kg CO₂ per litre)")
  assert.equal(factorLabel("gridEmissionKgPerKwh"), "grid emission (kg CO₂ per kWh)")
  assert.equal(factorLabel("factorSet"), "a factor set covering the whole period")
  assert.equal(factorLabel("something.else"), "something.else")
})

test("formatFigure: null is not available, never 0", () => {
  assert.equal(formatFigure(null, "kWh"), "Not available")
  assert.equal(formatFigure(undefined, "kWh"), "Not available")
  assert.equal(formatFigure(NaN, "kg"), "Not available")
  assert.equal(formatFigure(0, "kg"), "0 kg")
  assert.equal(formatFigure(1234.567, "km"), "1,234.57 km")
  assert.equal(formatFigure(-3.5, "kg"), "-3.5 kg")
  assert.equal(formatFactor(null), "Not set")
  assert.equal(formatFactor(0), "0")
  assert.equal(formatFactor(2.31), "2.31")
})

test("unmeasuredNote", () => {
  assert.equal(unmeasuredNote(0), null)
  assert.equal(unmeasuredNote(-1), null)
  assert.match(unmeasuredNote(1)!, /^1 completed trip, run or walk-up has no measured distance and is not counted/)
  assert.match(unmeasuredNote(1200)!, /^1,200 completed trips, runs and walk-ups have no measured distance and are not counted/)
})

test("impactRows label every figure estimated and keep nulls unavailable", () => {
  const rows = impactRows({ km: 120.5, energyKwh: null, fuelAvoidedL: 12, co2AvoidedKg: null, unmeasuredCount: 2 })
  assert.equal(rows.length, 4)
  for (const r of rows) assert.match(r.label, /\(estimated\)$/)
  assert.deepEqual(
    rows.map((r) => r.value),
    ["120.5 km", "Not available", "12 L", "Not available"],
  )
})

test("parseFactorNumber", () => {
  assert.deepEqual(parseFactorNumber("", 5), { ok: true, value: null })
  assert.deepEqual(parseFactorNumber("  ", 5), { ok: true, value: null })
  assert.deepEqual(parseFactorNumber("0", 5), { ok: true, value: 0 })
  assert.deepEqual(parseFactorNumber("0.25", 5), { ok: true, value: 0.25 })
  assert.deepEqual(parseFactorNumber(".5", 5), { ok: true, value: 0.5 })
  assert.deepEqual(parseFactorNumber("5", 5), { ok: true, value: 5 })
  for (const bad of ["-1", "abc", "1e2", "1,5", "Infinity", "NaN", "1.2.3", "+1", "0x10"]) {
    assert.equal(parseFactorNumber(bad, 5).ok, false, bad)
  }
  const over = parseFactorNumber("5.01", 5)
  assert.equal(over.ok, false)
  if (!over.ok) assert.match(over.error, /5 or less/)
})

test("dates", () => {
  assert.equal(isRealDate("2026-02-28"), true)
  assert.equal(isRealDate("2026-02-30"), false)
  assert.equal(isRealDate("2026-2-1"), false)
  assert.equal(isRealDate(""), false)
  assert.equal(isPastEffectiveDate("2026-12-16", TODAY), true)
  assert.equal(isPastEffectiveDate(TODAY, TODAY), false)
  assert.equal(isPastEffectiveDate("2026-12-18", TODAY), false)
  assert.equal(isPastEffectiveDate("garbage", TODAY), false)
})

test("initialForm starts from the current set, blank where null", () => {
  const f = initialForm(TODAY, SEED)
  assert.equal(f.effectiveFrom, TODAY)
  assert.equal(f.sourceNote, "")
  assert.equal(f.correctionConfirmed, false)
  assert.equal(f.classes.ejeep.kwhPerKm, "")
  assert.equal(f.classes.ejeep.baselineFuel, "")
  assert.equal(f.gasoline, "2.31")
  assert.equal(f.grid, "")
  const g = initialForm(TODAY, FULL)
  assert.equal(g.classes.ctrike.kwhPerKm, "0")
  assert.equal(g.classes.ejeep.baselineFuel, "diesel")
  assert.equal(g.grid, "0.7")
  const none = initialForm(TODAY, null)
  assert.equal(none.gasoline, "")
})

test("keepTyped: another set is in effect by now, and only what somebody typed stays", () => {
  const before = initialForm(TODAY, FULL)
  const newer = structuredClone(FULL)
  newer.gridEmissionKgPerKwh = 0.75
  newer.fuelEmissionKgPerLitre.gasoline = 2.4
  newer.classes.ejeep.kwhPerKm = 0.6
  newer.classes.etrike = { kwhPerKm: 0.2, baselineFuel: "diesel", baselineLitresPerKm: 0.04 }
  const next = initialForm("2026-12-18", newer)
  assert.deepEqual(keepTyped(before, before, next), next, "nothing was typed")

  const form = structuredClone(before)
  form.grid = "0.71"
  form.sourceNote = "DOST memo 12"
  form.classes.ejeep.baselineLitresPerKm = "0.25"
  form.classes.etrike.baselineLitresPerKm = "0.06"
  assert.deepEqual(keepTyped(form, before, next), {
    ...next,
    grid: "0.71",
    sourceNote: "DOST memo 12",
    classes: {
      ...next.classes,
      ejeep: { kwhPerKm: "0.6", baselineFuel: "diesel", baselineLitresPerKm: "0.25" },
      // Litres that were typed for gasoline are not the litres of diesel.
      etrike: { kwhPerKm: "0.2", baselineFuel: "gasoline", baselineLitresPerKm: "0.06" },
    },
  })
})

test("validateFactorForm: a valid form builds the body", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "  DOST memo 2026-114  "
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.isCorrection, false)
    assert.equal(r.body.sourceNote, "DOST memo 2026-114")
    assert.equal(r.body.correction, false)
    assert.equal(r.body.effectiveFrom, TODAY)
    assert.deepEqual(r.body.factors, FULL)
  }
})

test("validateFactorForm: blank factors are null, not 0", () => {
  const form = initialForm(TODAY, SEED)
  form.sourceNote = "Partial entry"
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.body.factors.classes.ejeep.kwhPerKm, null)
    assert.equal(r.body.factors.classes.ejeep.baselineFuel, null)
    assert.equal(r.body.factors.gridEmissionKgPerKwh, null)
  }
})

test("validateFactorForm: source note is required", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "   "
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, false)
  if (!r.ok) assert.match(r.errors.sourceNote, /required/)
  form.sourceNote = "x".repeat(2001)
  const long = validateFactorForm(form, TODAY)
  assert.equal(long.ok, false)
  if (!long.ok) assert.match(long.errors.sourceNote, /2000/)
})

test("validateFactorForm: negative, non-numeric and too-large values name their field", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "note"
  form.classes.ejeep.kwhPerKm = "-0.2"
  form.classes.ctrike.baselineLitresPerKm = "abc"
  form.gasoline = "11"
  form.grid = "2.5"
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, false)
  if (!r.ok) {
    assert.deepEqual(Object.keys(r.errors).sort(), [
      "ctrike.baselineLitresPerKm",
      "ejeep.kwhPerKm",
      "fuelEmissionKgPerLitre.gasoline",
      "gridEmissionKgPerKwh",
    ])
  }
})

test("validateFactorForm: a past date needs the correction confirm", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "Backdated per memo"
  form.effectiveFrom = "2026-10-01"
  const blocked = validateFactorForm(form, TODAY)
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.match(blocked.errors.correction, /correction/)
  form.correctionConfirmed = true
  const ok = validateFactorForm(form, TODAY)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.isCorrection, true)
    assert.equal(ok.body.correction, true)
  }
})

test("validateFactorForm: a stale confirm does not mark a future date as a correction", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "Planned change"
  form.effectiveFrom = "2027-01-01"
  form.correctionConfirmed = true
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, true)
  if (r.ok) assert.equal(r.body.correction, false)
})

test("validateFactorForm: an impossible date is rejected", () => {
  const form = initialForm(TODAY, FULL)
  form.sourceNote = "note"
  form.effectiveFrom = "2026-02-30"
  const r = validateFactorForm(form, TODAY)
  assert.equal(r.ok, false)
  if (!r.ok) assert.ok(r.errors.effectiveFrom)
})

test("fieldId is a stable DOM id", () => {
  assert.equal(fieldId("ejeep.kwhPerKm"), "env-ejeep-kwhPerKm")
  assert.equal(fieldId("sourceNote"), "env-sourceNote")
})

test("saveErrorMessage", () => {
  assert.equal(
    saveErrorMessage({ status: 409 }),
    "A factor set already exists for that effective date. Look in the history: it may be the one that you just saved. If not, pick another date.",
  )
  assert.equal(saveErrorMessage({ status: 400, data: { error: "Bad date" } }), "Bad date")
  assert.equal(saveErrorMessage(null), "The server did not answer. Check your connection and try again.")
  assert.equal(saveErrorMessage(new Error("x")), "The server did not answer. Check your connection and try again.")
})

test("a fault on the server while the factors are saved is not told as 'Internal server error'", () => {
  for (const data of [{ error: "Internal server error" }, null]) {
    assert.equal(saveErrorMessage({ status: 500, data }), "The server has a problem. Try again in a moment.")
  }
})

test("formatFigure rounds unrounded server values to 2 decimals", () => {
  assert.equal(formatFigure(1.005 + 0.00001, "kg"), "1.01 kg")
  assert.equal(formatFigure(12.3456789, "kWh"), "12.35 kWh")
  assert.equal(formatFigure(0.004, "L"), "0 L")
  assert.equal(formatFigure(-2.346, "kg"), "-2.35 kg")
})

test("analytics names the date e-trike km became GPS km on duty", () => {
  assert.deepEqual(etrikeCutoverNotes("2026-12-23"), {
    distance: "E-trike km before 23 Dec 2026 comes from trip GPS; from 23 Dec 2026 it is all GPS km while the driver is on duty on an assigned route.",
    trips: "C-trike rides; days before 23 Dec 2026 also include e-trike rides.",
  })
  assert.deepEqual(etrikeCutoverNotes(null), { distance: "E-trike km comes from trip GPS.", trips: "C-trike and e-trike rides." })
})

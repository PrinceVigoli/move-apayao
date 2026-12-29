/**
 * Environmental factors helpers (Part 12, Task 29). Pure, so they are tested
 * without a browser.
 *
 * Everything shown from these figures is an estimate. A missing factor is
 * shown as "not available", never as 0, and the page tells the admin which
 * factor is missing.
 *
 * Factor names (`ejeep.kwhPerKm`, `gridEmissionKgPerKwh`, ...) match the names
 * the server lists in `missingFactors`, so one label map serves both.
 */
import type {
  CreateEnvironmentalFactorSetBody,
  EnvironmentalFactors,
  EnvironmentalImpactFigures,
} from "@workspace/api-client-react"
import { day } from "./dates"
import { requestErrorText } from "./request-error"

export const SERVICE_CLASSES = ["ejeep", "ctrike", "etrike"] as const
export type ServiceClass = (typeof SERVICE_CLASSES)[number]

export const CLASS_LABEL: Record<ServiceClass, string> = {
  ejeep: "E-jeep",
  ctrike: "Conventional trike",
  etrike: "E-trike",
}

export const FUELS = ["gasoline", "diesel"] as const
export type Fuel = (typeof FUELS)[number]

export const FUEL_LABEL: Record<Fuel, string> = { gasoline: "Gasoline", diesel: "Diesel" }

export const ESTIMATED_LABEL = "Estimated — based on the factors listed"

/** Sensible upper bounds. The server accepts up to 100; these catch typos. */
export const FACTOR_MAX = {
  kwhPerKm: 5,
  baselineLitresPerKm: 2,
  fuelEmissionKgPerLitre: 10,
  gridEmissionKgPerKwh: 2,
} as const

export const SOURCE_NOTE_MAX = 2000

export type ClassFactorKey = "kwhPerKm" | "baselineFuel" | "baselineLitresPerKm"

const CLASS_FACTOR_LABEL: Record<ClassFactorKey, string> = {
  kwhPerKm: "energy use (kWh per km)",
  baselineFuel: "baseline fuel",
  baselineLitresPerKm: "baseline fuel use (litres per km)",
}

/** Human wording for a factor name from `missingFactors` or a form field. */
export function factorLabel(name: string): string {
  if (name === "factorSet") return "a factor set covering the whole period"
  if (name === "gridEmissionKgPerKwh") return "grid emission (kg CO₂ per kWh)"
  const [head, tail] = name.split(".")
  if (head === "fuelEmissionKgPerLitre" && (tail === "gasoline" || tail === "diesel")) {
    return `${FUEL_LABEL[tail].toLowerCase()} emission (kg CO₂ per litre)`
  }
  if ((SERVICE_CLASSES as readonly string[]).includes(head) && tail in CLASS_FACTOR_LABEL) {
    return `${CLASS_LABEL[head as ServiceClass]} ${CLASS_FACTOR_LABEL[tail as ClassFactorKey]}`
  }
  return name
}

/**
 * Factors the current set still needs. The server lists gaps for a period
 * that had trips; this works from the set alone, so the page can prompt even
 * when the selected range has no measured km.
 *
 * Needed: every class value and the grid factor. The fuel emission factor is
 * needed only for a fuel some class actually uses as its baseline.
 */
// Client-side gaps for one set: used by the factors page (current set). The
// impact card uses the server summary's `factorGaps` instead.
export function factorGaps(factors: EnvironmentalFactors | null | undefined): string[] {
  if (!factors) return ["factorSet"]
  const gaps: string[] = []
  const fuelsInUse = new Set<Fuel>()
  for (const cls of SERVICE_CLASSES) {
    const c = factors.classes?.[cls]
    if (c?.kwhPerKm == null) gaps.push(`${cls}.kwhPerKm`)
    if (c?.baselineFuel == null) gaps.push(`${cls}.baselineFuel`)
    else fuelsInUse.add(c.baselineFuel)
    if (c?.baselineLitresPerKm == null) gaps.push(`${cls}.baselineLitresPerKm`)
  }
  for (const fuel of FUELS) {
    if (fuelsInUse.has(fuel) && factors.fuelEmissionKgPerLitre?.[fuel] == null) {
      gaps.push(`fuelEmissionKgPerLitre.${fuel}`)
    }
  }
  if (factors.gridEmissionKgPerKwh == null) gaps.push("gridEmissionKgPerKwh")
  return gaps
}

/**
 * Whether the impact card should show the "Set the environmental factors"
 * prompt: the server reports gaps in the applied factor sets (independent of
 * km) or a missing factor that nulled a figure. Not based on whether km exists.
 */
export function needsFactorPrompt(summary: { factorGaps?: readonly string[]; missingFactors?: readonly string[] } | null | undefined): boolean {
  return (summary?.factorGaps?.length ?? 0) > 0 || (summary?.missingFactors?.length ?? 0) > 0
}

/** Caveat for legacy trike trips with no service class, or null when there are none. */
export function noClassNote(noClassCount: number): string | null {
  if (!Number.isFinite(noClassCount) || noClassCount <= 0) return null
  const n = Math.floor(noClassCount)
  return `${n.toLocaleString("en-US")} completed trike ${n === 1 ? "trip has" : "trips have"} no service class recorded and ${n === 1 ? "is" : "are"} not included in any figure.`
}

// ---------- Formatting ----------

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 })

/** A figure with its unit, rounded here to 2 decimals (the server sends unrounded values); null (a missing factor) is "Not available", never 0. */
export function formatFigure(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "Not available"
  return `${NUMBER.format(value)} ${unit}`
}

/** A stored factor for display; null is "Not set". */
export function formatFactor(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "Not set"
  return NUMBER.format(value)
}

/** The caveat for trips with no measured distance, or null when there are none. */
export function unmeasuredNote(unmeasuredCount: number): string | null {
  if (!Number.isFinite(unmeasuredCount) || unmeasuredCount <= 0) return null
  const n = Math.floor(unmeasuredCount)
  return `${n.toLocaleString("en-US")} completed ${n === 1 ? "trip, run or walk-up has" : "trips, runs and walk-ups have"} no measured distance and ${n === 1 ? "is" : "are"} not counted in these figures.`
}

export type ImpactRow = { key: string; label: string; value: string }

/** The four card figures, each labelled estimated. */
export function impactRows(total: EnvironmentalImpactFigures): ImpactRow[] {
  return [
    { key: "km", label: "Km driven (estimated)", value: formatFigure(total.km, "km") },
    { key: "energy", label: "Energy used (estimated)", value: formatFigure(total.energyKwh, "kWh") },
    { key: "fuel", label: "Fuel avoided (estimated)", value: formatFigure(total.fuelAvoidedL, "L") },
    { key: "co2", label: "CO₂ avoided (estimated)", value: formatFigure(total.co2AvoidedKg, "kg") },
  ]
}

// ---------- Form ----------

export type ClassFormState = { kwhPerKm: string; baselineFuel: "" | Fuel; baselineLitresPerKm: string }

export type FactorFormState = {
  effectiveFrom: string
  sourceNote: string
  /** Ticked to confirm a set that takes effect before today. */
  correctionConfirmed: boolean
  classes: Record<ServiceClass, ClassFormState>
  gasoline: string
  diesel: string
  grid: string
}

const str = (v: number | null | undefined) => (v == null ? "" : String(v))

/** A new form, starting from the current set so only the changes need typing. */
export function initialForm(today: string, current?: EnvironmentalFactors | null): FactorFormState {
  const cls = (c: ServiceClass): ClassFormState => ({
    kwhPerKm: str(current?.classes?.[c]?.kwhPerKm),
    baselineFuel: current?.classes?.[c]?.baselineFuel ?? "",
    baselineLitresPerKm: str(current?.classes?.[c]?.baselineLitresPerKm),
  })
  return {
    effectiveFrom: today,
    sourceNote: "",
    correctionConfirmed: false,
    classes: { ejeep: cls("ejeep"), ctrike: cls("ctrike"), etrike: cls("etrike") },
    gasoline: str(current?.fuelEmissionKgPerLitre?.gasoline),
    diesel: str(current?.fuelEmissionKgPerLitre?.diesel),
    grid: str(current?.gridEmissionKgPerKwh),
  }
}

/**
 * Another set is in effect by now. What somebody typed stays, everything else
 * takes its values: or the old ones would be saved again with the new number.
 * `before` is what the form started from.
 */
export function keepTyped(form: FactorFormState, before: FactorFormState, next: FactorFormState): FactorFormState {
  const cls = (c: ServiceClass): ClassFormState => {
    const [typed, old, now] = [form.classes[c], before.classes[c], next.classes[c]]
    // The litres are those of the fuel beside them.
    const isBaselineTyped = typed.baselineFuel !== old.baselineFuel || typed.baselineLitresPerKm !== old.baselineLitresPerKm
    const { baselineFuel, baselineLitresPerKm } = isBaselineTyped ? typed : now
    return { kwhPerKm: typed.kwhPerKm === old.kwhPerKm ? now.kwhPerKm : typed.kwhPerKm, baselineFuel, baselineLitresPerKm }
  }
  const fields = (Object.keys(form) as (keyof FactorFormState)[]).map((key) => [key, form[key] === before[key] ? next[key] : form[key]])
  return { ...Object.fromEntries(fields), classes: { ejeep: cls("ejeep"), ctrike: cls("ctrike"), etrike: cls("etrike") } }
}

/** True when the effective date is a valid date before today (Manila). */
export function isPastEffectiveDate(effectiveFrom: string, today: string): boolean {
  return isRealDate(effectiveFrom) && effectiveFrom < today
}

export function isRealDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export type ParsedNumber = { ok: true; value: number | null } | { ok: false; error: string }

/**
 * A blank field means "not entered yet" (null). Otherwise a plain
 * non-negative decimal no larger than `max`. No exponents, no signs.
 */
export function parseFactorNumber(raw: string, max: number): ParsedNumber {
  const text = raw.trim()
  if (text === "") return { ok: true, value: null }
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return { ok: false, error: "Enter a number, zero or more (no minus sign or letters)." }
  const value = Number(text)
  if (!Number.isFinite(value)) return { ok: false, error: "Enter a valid number." }
  if (value > max) return { ok: false, error: `Must be ${max} or less.` }
  return { ok: true, value }
}

export type FormErrors = Record<string, string>

export type FormResult =
  | { ok: true; body: CreateEnvironmentalFactorSetBody; isCorrection: boolean }
  | { ok: false; errors: FormErrors }

/** Field id for an error key, so labels, inputs and messages line up. */
export function fieldId(key: string): string {
  return `env-${key.replace(/\./g, "-")}`
}

export function validateFactorForm(form: FactorFormState, today: string): FormResult {
  const errors: FormErrors = {}

  const effectiveFrom = form.effectiveFrom.trim()
  if (!isRealDate(effectiveFrom)) errors.effectiveFrom = "Choose a valid date."
  const isCorrection = isPastEffectiveDate(effectiveFrom, today)
  if (isCorrection && !form.correctionConfirmed) {
    errors.correction = "This date is in the past. Confirm that this is a correction."
  }

  const sourceNote = form.sourceNote.trim()
  if (sourceNote === "") errors.sourceNote = "A source note is required, e.g. the DOST memo."
  else if (sourceNote.length > SOURCE_NOTE_MAX) errors.sourceNote = `Keep the source note to ${SOURCE_NOTE_MAX} characters.`

  const num = (key: string, raw: string, max: number): number | null => {
    const r = parseFactorNumber(raw, max)
    if (!r.ok) {
      errors[key] = r.error
      return null
    }
    return r.value
  }

  const classes = {} as Record<ServiceClass, { kwhPerKm: number | null; baselineFuel: Fuel | null; baselineLitresPerKm: number | null }>
  for (const cls of SERVICE_CLASSES) {
    const f = form.classes[cls]
    classes[cls] = {
      kwhPerKm: num(`${cls}.kwhPerKm`, f.kwhPerKm, FACTOR_MAX.kwhPerKm),
      baselineFuel: f.baselineFuel === "" ? null : f.baselineFuel,
      baselineLitresPerKm: num(`${cls}.baselineLitresPerKm`, f.baselineLitresPerKm, FACTOR_MAX.baselineLitresPerKm),
    }
  }
  const fuelEmissionKgPerLitre = {
    gasoline: num("fuelEmissionKgPerLitre.gasoline", form.gasoline, FACTOR_MAX.fuelEmissionKgPerLitre),
    diesel: num("fuelEmissionKgPerLitre.diesel", form.diesel, FACTOR_MAX.fuelEmissionKgPerLitre),
  }
  const gridEmissionKgPerKwh = num("gridEmissionKgPerKwh", form.grid, FACTOR_MAX.gridEmissionKgPerKwh)

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    isCorrection,
    body: {
      effectiveFrom,
      sourceNote,
      correction: isCorrection,
      factors: { classes, fuelEmissionKgPerLitre, gridEmissionKgPerKwh },
    },
  }
}

/** A readable message for a failed save: 409 means the date already has a set. */
export function saveErrorMessage(error: unknown): string {
  const e = error as { status?: number } | null
  if (e?.status === 409) {
    return "A factor set already exists for that effective date. Look in the history: it may be the one that you just saved. If not, pick another date."
  }
  return requestErrorText(error)
}

/**
 * Analytics notes about e-trike km. `since` is the Manila date of the first
 * e-trike duty session (null when there is none yet).
 */
export function etrikeCutoverNotes(since: string | null): { distance: string; trips: string } {
  if (since === null) return { distance: "E-trike km comes from trip GPS.", trips: "C-trike and e-trike rides." }
  const first = day(since)
  return {
    distance: `E-trike km before ${first} comes from trip GPS; from ${first} it is all GPS km while the driver is on duty on an assigned route.`,
    trips: `C-trike rides; days before ${first} also include e-trike rides.`,
  }
}

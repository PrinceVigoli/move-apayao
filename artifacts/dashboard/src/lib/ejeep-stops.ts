/**
 * The e-jeep stops editor's draft model and rules (pure, so they are unit
 * tested). The server is the source of truth: `prepareStops` in
 * api-server/src/lib/fixed-loop-stops.ts. The checks here mirror it so Save is
 * only offered for a draft the server will accept; a 400 is still shown as is.
 *
 * A stop's `key` is its identity on the server: the same key in both
 * directions is one physical place. In the draft that is the `placeId`, which
 * also links a new place (no key yet) added to both directions. Renaming or
 * re-pinning a place changes every occurrence, in both lists, so the server's
 * "same key, same name and pin" rule always holds.
 */

import type {
  AdminFixedLoopService,
  AdminFixedLoopStopInput,
  FixedLoopStop,
  UpdateAdminFixedLoopStopsBody,
} from "@workspace/api-client-react"

export type StopDirection = "outboundStops" | "returnStops"
export const STOP_DIRECTIONS: readonly StopDirection[] = ["outboundStops", "returnStops"]

export const DIRECTION_WORD: Record<StopDirection, string> = { outboundStops: "Outbound", returnStops: "Return" }
/** The route each list rides, as the apps show it (fixedLoopDirection). */
export const DIRECTION_ROUTE: Record<StopDirection, string> = { outboundStops: "Pudtol → ASC", returnStops: "ASC → Pudtol" }

export interface DraftStop {
  /** Local id for React keys and focus; never sent. */
  id: string
  /** Same value for the same physical place in both directions. */
  placeId: string
  /** The server key of an existing place; null for a new place. */
  key: string | null
  /** As typed. Trimmed and spaces collapsed when compared or sent. */
  name: string
  lat: number | null
  lon: number | null
}

export type StopsDraft = Record<StopDirection, DraftStop[]>

export interface Pin {
  lat: number
  lon: number
}

export interface StopLimits {
  minStops: number
  maxStops: number
  maxNameLength: number
}

export interface PinBounds {
  minLat: number
  maxLat: number
  minLon: number
  maxLon: number
}

/** The server's limits, used until the GET response says otherwise. */
export const DEFAULT_LIMITS: StopLimits = { minStops: 2, maxStops: 30, maxNameLength: 120 }

let localCounter = 0
const nextLocalId = (prefix: string) => `${prefix}${++localCounter}`

export const normaliseName = (name: string) => name.replace(/\s+/g, " ").trim()
const nameKey = (name: string) => normaliseName(name).toLocaleLowerCase("en")
const round7 = (value: number) => Math.round(value * 1e7) / 1e7
const placeIdForKey = (key: string) => `key:${key}`

function pinOf(stop: { lat?: number | null; lon?: number | null }): Pin | null {
  return stop.lat == null || stop.lon == null ? null : { lat: stop.lat, lon: stop.lon }
}

export function hasPin(stop: { lat?: number | null; lon?: number | null }): boolean {
  return pinOf(stop) !== null
}

function samePin(a: DraftStop | FixedLoopStop, b: DraftStop | FixedLoopStop): boolean {
  const pa = pinOf(a)
  const pb = pinOf(b)
  return pa === null || pb === null ? pa === pb : pa.lat === pb.lat && pa.lon === pb.lon
}

/** The editable draft for the stops the server returned. */
export function draftFromService(service: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">): StopsDraft {
  const toDraft = (stop: FixedLoopStop): DraftStop => {
    const pin = pinOf(stop)
    return {
      id: nextLocalId("s"),
      placeId: placeIdForKey(stop.key),
      key: stop.key,
      name: stop.name,
      lat: pin?.lat ?? null,
      lon: pin?.lon ?? null,
    }
  }
  return {
    outboundStops: service.outboundStops.map(toDraft),
    returnStops: service.returnStops.map(toDraft),
  }
}

/** The PUT body for a draft. */
export function toRequestBody(draft: StopsDraft, expectedVersion: string): UpdateAdminFixedLoopStopsBody {
  const toInput = (stop: DraftStop): AdminFixedLoopStopInput => {
    const input: AdminFixedLoopStopInput = { name: normaliseName(stop.name) }
    if (stop.key !== null) input.key = stop.key
    if (stop.lat !== null && stop.lon !== null) {
      input.lat = stop.lat
      input.lon = stop.lon
    }
    return input
  }
  return {
    expectedVersion,
    outboundStops: draft.outboundStops.map(toInput),
    returnStops: draft.returnStops.map(toInput),
  }
}

const canonical = (stops: Array<DraftStop | FixedLoopStop>) =>
  JSON.stringify(stops.map((s) => [s.key ?? null, normaliseName(s.name), s.lat ?? null, s.lon ?? null]))

/** Whether the draft differs from the stored stops (a new stop always does). */
export function isDraftChanged(original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">, draft: StopsDraft): boolean {
  return STOP_DIRECTIONS.some((d) => canonical(original[d]) !== canonical(draft[d]))
}

// ---------------------------------------------------------------- editing

/** Every occurrence of a place, in both directions, gets the new name. */
export function renamePlace(draft: StopsDraft, placeId: string, name: string): StopsDraft {
  return mapPlace(draft, placeId, (stop) => ({ ...stop, name }))
}

/** Sets (or with null clears) the pin of every occurrence of a place. */
export function setPlacePin(draft: StopsDraft, placeId: string, pin: Pin | null): StopsDraft {
  const lat = pin ? round7(pin.lat) : null
  const lon = pin ? round7(pin.lon) : null
  return mapPlace(draft, placeId, (stop) => ({ ...stop, lat, lon }))
}

function mapPlace(draft: StopsDraft, placeId: string, update: (stop: DraftStop) => DraftStop): StopsDraft {
  const map = (list: DraftStop[]) => list.map((stop) => (stop.placeId === placeId ? update(stop) : stop))
  return { outboundStops: map(draft.outboundStops), returnStops: map(draft.returnStops) }
}

/** Moves one stop up (-1) or down (+1); out of range is a no-op. */
export function moveStop(draft: StopsDraft, direction: StopDirection, index: number, delta: -1 | 1): StopsDraft {
  const list = draft[direction]
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return draft
  const next = [...list]
  const [stop] = next.splice(index, 1)
  next.splice(target, 0, stop!)
  return { ...draft, [direction]: next }
}

export function removeStop(draft: StopsDraft, direction: StopDirection, index: number): StopsDraft {
  if (index < 0 || index >= draft[direction].length) return draft
  return { ...draft, [direction]: draft[direction].filter((_, i) => i !== index) }
}

/** `position` is the index the stop will have; omitted or out of range adds it at the end. */
function insertAt(draft: StopsDraft, direction: StopDirection, stop: DraftStop, position?: number): StopsDraft {
  const list = [...draft[direction]]
  const at = position === undefined || position < 0 || position > list.length ? list.length : position
  list.splice(at, 0, stop)
  return { ...draft, [direction]: list }
}

/** Adds a brand-new place (the server gives it a key on save). */
export function addNewPlace(
  draft: StopsDraft,
  direction: StopDirection,
  place: { name: string; pin: Pin | null },
  position?: number,
): { draft: StopsDraft; stop: DraftStop } {
  const stop: DraftStop = {
    id: nextLocalId("s"),
    placeId: nextLocalId("new:"),
    key: null,
    name: normaliseName(place.name),
    lat: place.pin ? round7(place.pin.lat) : null,
    lon: place.pin ? round7(place.pin.lon) : null,
  }
  return { draft: insertAt(draft, direction, stop, position), stop }
}

/** Places listed in the other direction and not yet in this one, in that direction's order. */
export function reusablePlaces(draft: StopsDraft, direction: StopDirection): DraftStop[] {
  const other = direction === "outboundStops" ? draft.returnStops : draft.outboundStops
  const here = new Set(draft[direction].map((s) => s.placeId))
  const seen = new Set<string>()
  return other.filter((s) => {
    if (here.has(s.placeId) || seen.has(s.placeId)) return false
    seen.add(s.placeId)
    return true
  })
}

/** Adds a place from the other direction; it keeps that place's key, name and pin. */
export function addExistingPlace(
  draft: StopsDraft,
  direction: StopDirection,
  placeId: string,
  position?: number,
): { draft: StopsDraft; stop: DraftStop } | null {
  const source = reusablePlaces(draft, direction).find((s) => s.placeId === placeId)
  if (!source) return null
  const stop: DraftStop = { ...source, id: nextLocalId("s") }
  return { draft: insertAt(draft, direction, stop, position), stop }
}

/** Saved stops of this direction that the draft no longer has, in saved order. */
export function removedStops(
  original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">,
  draft: StopsDraft,
  direction: StopDirection,
): FixedLoopStop[] {
  const here = new Set(draft[direction].flatMap((s) => (s.key === null ? [] : [s.key])))
  return original[direction].filter((s) => !here.has(s.key))
}

/**
 * Puts a removed saved stop back with its key (and so its identity on the
 * server), after the nearest saved stop before it that is still in the list.
 * Name and pin come from the other direction when the place is still there
 * (they must match), otherwise from the saved stop.
 */
export function restoreStop(
  original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">,
  draft: StopsDraft,
  direction: StopDirection,
  key: string,
): { draft: StopsDraft; stop: DraftStop; position: number } | null {
  const saved = original[direction]
  const savedIndex = saved.findIndex((s) => s.key === key)
  if (savedIndex < 0 || draft[direction].some((s) => s.key === key)) return null
  const other = direction === "outboundStops" ? draft.returnStops : draft.outboundStops
  const twin = other.find((s) => s.placeId === placeIdForKey(key))
  const source = saved[savedIndex]!
  const pin = twin ? pinOf(twin) : pinOf(source)
  const stop: DraftStop = {
    id: nextLocalId("s"),
    placeId: placeIdForKey(key),
    key,
    name: twin ? twin.name : source.name,
    lat: pin?.lat ?? null,
    lon: pin?.lon ?? null,
  }
  let position = 0
  for (let i = savedIndex - 1; i >= 0; i--) {
    const at = draft[direction].findIndex((s) => s.key === saved[i]!.key)
    if (at >= 0) {
      position = at + 1
      break
    }
  }
  return { draft: insertAt(draft, direction, stop, position), stop, position }
}

/** Place ids that appear in both directions. */
export function sharedPlaceIds(draft: StopsDraft): Set<string> {
  const outbound = new Set(draft.outboundStops.map((s) => s.placeId))
  return new Set(draft.returnStops.filter((s) => outbound.has(s.placeId)).map((s) => s.placeId))
}

// ---------------------------------------------------------------- validation

export function pinProblem(pin: Pin, bounds: PinBounds): string | null {
  const { lat, lon } = pin
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return "This is not a valid latitude and longitude."
  }
  if (lat < bounds.minLat || lat > bounds.maxLat || lon < bounds.minLon || lon > bounds.maxLon) {
    return `This pin is outside the Apayao service area (latitude ${bounds.minLat} to ${bounds.maxLat}, longitude ${bounds.minLon} to ${bounds.maxLon}). Check that it was not dropped by mistake.`
  }
  return null
}

/** A typed latitude/longitude pair: both empty (no pin), both numbers, or an error. */
export function parsePinInput(latText: string, lonText: string): { pin: Pin | null } | { error: string } {
  const latBlank = latText.trim() === ""
  const lonBlank = lonText.trim() === ""
  if (latBlank && lonBlank) return { pin: null }
  if (latBlank || lonBlank) return { error: "Enter both latitude and longitude, or leave both empty." }
  const lat = Number(latText.trim())
  const lon = Number(lonText.trim())
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: "Latitude and longitude must be numbers, e.g. 18.33118 and 121.37235." }
  return { pin: { lat, lon } }
}

export function nameProblem(name: string, limits: StopLimits): string | null {
  const clean = normaliseName(name)
  if (!clean) return "Enter a name."
  if (clean.length > limits.maxNameLength) return `Use at most ${limits.maxNameLength} characters (now ${clean.length}).`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(clean)) return "The name contains characters that cannot be shown."
  return null
}

export interface DraftIssues {
  /** First problem per stop, by DraftStop.id. */
  stops: Record<string, string>
  /** Problems with a whole list (too few or too many stops). */
  directions: Partial<Record<StopDirection, string>>
  /** Every problem as a sentence naming the direction and stop number, in list order. */
  messages: string[]
}

/** Mirrors the server's checks; an empty `messages` means the draft can be saved. */
export function validateDraft(draft: StopsDraft, limits: StopLimits, bounds: PinBounds): DraftIssues {
  const issues: DraftIssues = { stops: {}, directions: {}, messages: [] }

  for (const direction of STOP_DIRECTIONS) {
    const list = draft[direction]
    const word = DIRECTION_WORD[direction]
    if (list.length < limits.minStops) {
      const message = `Add at least ${limits.minStops} stops.`
      issues.directions[direction] = message
      issues.messages.push(`${word}: ${message}`)
    } else if (list.length > limits.maxStops) {
      const message = `Use at most ${limits.maxStops} stops (now ${list.length}).`
      issues.directions[direction] = message
      issues.messages.push(`${word}: ${message}`)
    }

    const seenPlace = new Map<string, number>()
    const seenName = new Map<string, number>()
    list.forEach((stop, i) => {
      const report = (message: string) => {
        if (issues.stops[stop.id]) return
        issues.stops[stop.id] = message
        issues.messages.push(`${word} stop ${i + 1}: ${message}`)
      }
      const problem = nameProblem(stop.name, limits)
      if (problem) report(problem)
      const pin = pinOf(stop)
      if (pin) {
        const pinError = pinProblem(pin, bounds)
        if (pinError) report(pinError)
      }

      const prev = i > 0 ? list[i - 1]! : null
      if (prev) {
        if (prev.placeId === stop.placeId || (normaliseName(stop.name) && nameKey(prev.name) === nameKey(stop.name))) {
          report(`The same stop as stop ${i} just before it. Remove one of them.`)
        } else if (pin && pinOf(prev) && samePin(prev, stop)) {
          report(`The same map pin as stop ${i} just before it. Move one pin or remove the duplicate.`)
        }
      }

      const firstPlace = seenPlace.get(stop.placeId)
      if (firstPlace !== undefined && firstPlace !== i - 1) report(`Already stop ${firstPlace + 1} in this direction. A stop can appear only once per direction.`)
      if (firstPlace === undefined) seenPlace.set(stop.placeId, i)

      if (normaliseName(stop.name)) {
        const firstName = seenName.get(nameKey(stop.name))
        if (firstName !== undefined && firstName !== i - 1) report(`Stop ${firstName + 1} already has this name. Give each stop in a direction a different name.`)
        if (firstName === undefined) seenName.set(nameKey(stop.name), i)
      }
    })
  }

  return issues
}

// ---------------------------------------------------------------- change summary

export interface DirectionChanges {
  added: string[]
  removed: string[]
  /** Stops kept in this direction whose order changed (the fewest that explain it), with their new stop number. */
  moved: Array<{ name: string; position: number }>
}

export interface StopsChangeSummary {
  directions: Record<StopDirection, DirectionChanges>
  renamed: Array<{ from: string; to: string }>
  pinsAdded: string[]
  pinsMoved: string[]
  pinsCleared: string[]
  /** Number of individual changes listed. */
  count: number
}

/** Indexes (into `values`) of one longest strictly increasing subsequence. */
export function longestIncreasing(values: number[]): Set<number> {
  const n = values.length
  const length = new Array<number>(n).fill(1)
  const prev = new Array<number>(n).fill(-1)
  let best = -1
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (values[j]! < values[i]! && length[j]! + 1 > length[i]!) {
        length[i] = length[j]! + 1
        prev[i] = j
      }
    }
    if (best === -1 || length[i]! > length[best]!) best = i
  }
  const keep = new Set<number>()
  for (let i = best; i !== -1; i = prev[i]!) keep.add(i)
  return keep
}

/** What saving the draft would change, for the confirmation dialog. */
export function summariseChanges(
  original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">,
  draft: StopsDraft,
): StopsChangeSummary {
  const directions = {} as Record<StopDirection, DirectionChanges>
  for (const direction of STOP_DIRECTIONS) {
    const before = original[direction]
    const after = draft[direction]
    const beforeIndex = new Map(before.map((s, i) => [s.key, i]))
    const afterKeys = new Set(after.flatMap((s) => (s.key === null ? [] : [s.key])))
    const added = after.filter((s) => s.key === null || !beforeIndex.has(s.key)).map((s) => normaliseName(s.name))
    const removed = before.filter((s) => !afterKeys.has(s.key)).map((s) => s.name)
    const kept = after.filter((s) => s.key !== null && beforeIndex.has(s.key))
    const order = kept.map((s) => beforeIndex.get(s.key!)!)
    const inPlace = longestIncreasing(order)
    const moved = kept
      .filter((_, i) => !inPlace.has(i))
      .map((s) => ({ name: normaliseName(s.name), position: after.indexOf(s) + 1 }))
    directions[direction] = { added, removed, moved }
  }

  // Name and pin are per place: compare each existing place once.
  const originalByKey = new Map<string, FixedLoopStop>()
  for (const direction of STOP_DIRECTIONS) for (const s of original[direction]) if (!originalByKey.has(s.key)) originalByKey.set(s.key, s)
  const renamed: StopsChangeSummary["renamed"] = []
  const pinsAdded: string[] = []
  const pinsMoved: string[] = []
  const pinsCleared: string[] = []
  const done = new Set<string>()
  for (const direction of STOP_DIRECTIONS) {
    for (const stop of draft[direction]) {
      if (stop.key === null || done.has(stop.key)) continue
      const before = originalByKey.get(stop.key)
      if (!before) continue
      done.add(stop.key)
      const name = normaliseName(stop.name)
      if (name !== before.name) renamed.push({ from: before.name, to: name })
      const was = pinOf(before)
      const now = pinOf(stop)
      if (!was && now) pinsAdded.push(name)
      else if (was && !now) pinsCleared.push(name)
      else if (was && now && !samePin(before, stop)) pinsMoved.push(name)
    }
  }

  const count =
    STOP_DIRECTIONS.reduce((sum, d) => sum + directions[d].added.length + directions[d].removed.length + directions[d].moved.length, 0) +
    renamed.length +
    pinsAdded.length +
    pinsMoved.length +
    pinsCleared.length
  return { directions, renamed, pinsAdded, pinsMoved, pinsCleared, count }
}

const list = (names: string[]) => names.join(", ")

/** The summary as short lines, e.g. "Pudtol → ASC: added Luna Town Hall". */
export function changeLines(summary: StopsChangeSummary): string[] {
  const lines: string[] = []
  for (const direction of STOP_DIRECTIONS) {
    const route = DIRECTION_ROUTE[direction]
    const changes = summary.directions[direction]
    if (changes.added.length) lines.push(`${route}: added ${list(changes.added)}`)
    if (changes.removed.length) lines.push(`${route}: removed ${list(changes.removed)}`)
    for (const m of changes.moved) lines.push(`${route}: moved ${m.name} to stop ${m.position}`)
  }
  for (const r of summary.renamed) lines.push(`Renamed "${r.from}" to "${r.to}"`)
  if (summary.pinsAdded.length) lines.push(`Map pin added: ${list(summary.pinsAdded)}`)
  if (summary.pinsMoved.length) lines.push(`Map pin moved: ${list(summary.pinsMoved)}`)
  if (summary.pinsCleared.length) lines.push(`Map pin removed: ${list(summary.pinsCleared)}`)
  return lines
}

/** Directions whose stored list would change (a shared place's rename changes both). */
export function changedDirections(
  original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">,
  draft: StopsDraft,
): StopDirection[] {
  return STOP_DIRECTIONS.filter((d) => canonical(original[d]) !== canonical(draft[d]))
}

/** Each changed direction's stop names before and after, in riding order. */
export function orderChanges(
  original: Pick<AdminFixedLoopService, "outboundStops" | "returnStops">,
  draft: StopsDraft,
): Array<{ direction: StopDirection; before: string[]; after: string[] }> {
  return changedDirections(original, draft).map((direction) => ({
    direction,
    before: original[direction].map((s) => s.name),
    after: draft[direction].map((s) => normaliseName(s.name)),
  }))
}

export interface DepartureCounts {
  willUpdate: number
  willKeep: number
  withReservations: number
}

/** The departures of the given directions only (an edit leaves the other direction's departures alone). */
export function countsFor(byDirection: Record<StopDirection, DepartureCounts>, directions: StopDirection[]): DepartureCounts {
  return directions.reduce(
    (sum, d) => ({
      willUpdate: sum.willUpdate + byDirection[d].willUpdate,
      willKeep: sum.willKeep + byDirection[d].willKeep,
      withReservations: sum.withReservations + byDirection[d].withReservations,
    }),
    { willUpdate: 0, willKeep: 0, withReservations: 0 },
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3 booked, 2 under way or leaving now" for the departures that keep their stops. */
export function keptBreakdown(counts: DepartureCounts): string {
  const others = Math.max(0, counts.willKeep - counts.withReservations)
  const parts: string[] = []
  if (counts.withReservations > 0) parts.push(`${counts.withReservations} booked`)
  if (others > 0) parts.push(`${others} under way or leaving now`)
  return parts.join(", ")
}

/**
 * What saving does to departures, passengers and drivers, as sentences for
 * the confirmation dialog. Counts come from the GET (per direction) and cover
 * only the directions the draft changes.
 */
export function departureEffectLines(
  byDirection: Record<StopDirection, DepartureCounts>,
  directions: StopDirection[],
  summary: StopsChangeSummary,
): string[] {
  const counts = countsFor(byDirection, directions)
  const lines: string[] = []
  lines.push(
    counts.willUpdate > 0
      ? `${plural(counts.willUpdate, "upcoming departure")} with no bookings ${counts.willUpdate === 1 ? "switches" : "switch"} to the new stops.`
      : "No existing departure switches to the new stops.",
  )
  if (counts.willKeep > 0) {
    lines.push(
      `${plural(counts.willKeep, "departure")} ${counts.willKeep === 1 ? "keeps" : "keep"} the old stops (${keptBreakdown(counts)}), so tickets and trip history stay valid.`,
    )
    for (const d of directions) {
      const kept = byDirection[d].willKeep
      const removed = summary.directions[d].removed
      if (kept > 0 && removed.length > 0) {
        lines.push(
          `${DIRECTION_ROUTE[d]}: ${plural(kept, "booked or under-way departure")} still ${kept === 1 ? "stops" : "stop"} at ${list(removed)}. Tell the drivers.`,
        )
      }
    }
    lines.push("New bookings use the new stops right away, except on the departures that keep the old stops.")
  } else {
    lines.push("No departure keeps the old stops. New bookings use the new stops right away.")
  }
  lines.push("Days not created yet use the new stops automatically.")
  return lines
}

/** The result of a save, for the toast and the lasting note in the card. */
export function savedText(result: { changed: boolean; departuresUpdated: number; departuresKept: number }): string {
  if (!result.changed) return "Nothing changed: the stops already matched."
  const kept =
    result.departuresKept > 0
      ? ` ${plural(result.departuresKept, "departure")} kept the old stops because ${result.departuresKept === 1 ? "it has" : "they have"} bookings or ${result.departuresKept === 1 ? "is" : "are"} under way.`
      : ""
  return `${plural(result.departuresUpdated, "departure")} switched to the new stops.${kept} New days use the new stops.`
}

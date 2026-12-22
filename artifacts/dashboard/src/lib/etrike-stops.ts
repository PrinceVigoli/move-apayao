/**
 * The e-trike stops editor's draft model and rules (pure, so they are unit
 * tested). An e-trike route is one ordered list that loops: after the last
 * stop the trike goes back to stop 1. The server is the source of truth; the
 * checks here mirror it so Save is only offered for a draft it will accept.
 *
 * A stop's `stopId` is its identity on the server. A new stop has none.
 */

import type { AdminEtrikeRoute, EtrikeStop, ReplaceEtrikeStopsBody } from "@workspace/api-client-react"
import { nameProblem, normaliseName, pinProblem, type Pin, type PinBounds, type StopLimits } from "./ejeep-stops"

export const ETRIKE_STOP_LIMITS: StopLimits = { minStops: 2, maxStops: 40, maxNameLength: 120 }
export const ETRIKE_PIN_BOUNDS: PinBounds = { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 }
/** A trike within this distance of a stop has reached it (contract §2). */
export const ETRIKE_STOP_RADIUS_M = 60

export interface EtrikeDraftStop {
  /** Local id for React keys and focus; never sent. */
  id: string
  /** The server's stop id; null for a new stop. */
  stopId: number | null
  /** As typed. Trimmed and spaces collapsed when compared or sent. */
  name: string
  lat: number | null
  lon: number | null
  isEnd: boolean
}

export type EtrikeDraft = EtrikeDraftStop[]
export type SavedStops = Pick<AdminEtrikeRoute, "stops">

let localCounter = 0
const nextLocalId = () => `e${++localCounter}`
const round7 = (value: number) => Math.round(value * 1e7) / 1e7
const nameKey = (name: string) => normaliseName(name).toLocaleLowerCase("en")
const bySequence = (stops: EtrikeStop[]) => [...stops].sort((a, b) => a.sequence - b.sequence)

/** The editable draft for the stops the server returned. */
export function draftFromRoute(route: SavedStops): EtrikeDraft {
  return bySequence(route.stops).map((stop) => ({
    id: nextLocalId(),
    stopId: stop.id,
    name: stop.name,
    lat: stop.lat,
    lon: stop.lon,
    isEnd: stop.isEnd,
  }))
}

/** A draft for a route that does not exist yet, from the create dialog's map picker. */
export function draftFromPicker(stops: ReadonlyArray<{ name: string; sequence: number; lat: number; lon: number }>): EtrikeDraft {
  return [...stops]
    .sort((a, b) => a.sequence - b.sequence)
    .map((stop) => ({ id: nextLocalId(), stopId: null, name: stop.name, lat: stop.lat, lon: stop.lon, isEnd: false }))
}

/** The stops of a PUT body. Save is only offered for a valid draft, so every stop has a pin. */
export function toStopInputs(draft: EtrikeDraft): ReplaceEtrikeStopsBody["stops"] {
  return draft.map((stop) => ({
    ...(stop.stopId !== null ? { id: stop.stopId } : {}),
    name: normaliseName(stop.name),
    lat: stop.lat as number,
    lon: stop.lon as number,
    isEnd: stop.isEnd,
  }))
}

export function toReplaceBody(draft: EtrikeDraft, expectedVersion: number): ReplaceEtrikeStopsBody {
  return { expectedVersion, stops: toStopInputs(draft) }
}

const canonicalSaved = (stops: EtrikeStop[]) =>
  JSON.stringify(bySequence(stops).map((s) => [s.id, normaliseName(s.name), s.lat, s.lon, s.isEnd]))
const canonicalDraft = (draft: EtrikeDraft) =>
  JSON.stringify(draft.map((s) => [s.stopId, normaliseName(s.name), s.lat, s.lon, s.isEnd]))

/** Whether the draft differs from the saved stops (a new stop always does). */
export function isDraftChanged(route: SavedStops, draft: EtrikeDraft): boolean {
  return canonicalSaved(route.stops) !== canonicalDraft(draft)
}

// ---------------------------------------------------------------- editing

const mapStop = (draft: EtrikeDraft, id: string, update: (stop: EtrikeDraftStop) => EtrikeDraftStop) =>
  draft.map((stop) => (stop.id === id ? update(stop) : stop))

export function renameStop(draft: EtrikeDraft, id: string, name: string): EtrikeDraft {
  return mapStop(draft, id, (stop) => ({ ...stop, name }))
}

/** Sets (or with null clears) a stop's pin, rounded to 7 decimals. */
export function setStopPin(draft: EtrikeDraft, id: string, pin: Pin | null): EtrikeDraft {
  const lat = pin ? round7(pin.lat) : null
  const lon = pin ? round7(pin.lon) : null
  return mapStop(draft, id, (stop) => ({ ...stop, lat, lon }))
}

export function setStopEnd(draft: EtrikeDraft, id: string, isEnd: boolean): EtrikeDraft {
  return mapStop(draft, id, (stop) => ({ ...stop, isEnd }))
}

/** Moves one stop up (-1) or down (+1); out of range is a no-op. */
export function moveStop(draft: EtrikeDraft, index: number, delta: -1 | 1): EtrikeDraft {
  const target = index + delta
  if (index < 0 || index >= draft.length || target < 0 || target >= draft.length) return draft
  const next = [...draft]
  const [stop] = next.splice(index, 1)
  next.splice(target, 0, stop!)
  return next
}

export function removeStop(draft: EtrikeDraft, index: number): EtrikeDraft {
  if (index < 0 || index >= draft.length) return draft
  return draft.filter((_, i) => i !== index)
}

/** `position` is the index the stop will have; omitted or out of range adds it at the end. */
function insertAt(draft: EtrikeDraft, stop: EtrikeDraftStop, position?: number): EtrikeDraft {
  const next = [...draft]
  const at = position === undefined || position < 0 || position > next.length ? next.length : position
  next.splice(at, 0, stop)
  return next
}

/** Adds a brand-new stop (the server gives it an id on save). */
export function addStop(
  draft: EtrikeDraft,
  place: { name: string; pin: Pin | null },
  position?: number,
): { draft: EtrikeDraft; stop: EtrikeDraftStop } {
  const stop: EtrikeDraftStop = {
    id: nextLocalId(),
    stopId: null,
    name: normaliseName(place.name),
    lat: place.pin ? round7(place.pin.lat) : null,
    lon: place.pin ? round7(place.pin.lon) : null,
    isEnd: false,
  }
  return { draft: insertAt(draft, stop, position), stop }
}

/** Saved stops the draft no longer has, in saved order. */
export function removedStops(route: SavedStops, draft: EtrikeDraft): EtrikeStop[] {
  const kept = new Set(draft.flatMap((s) => (s.stopId === null ? [] : [s.stopId])))
  return bySequence(route.stops).filter((s) => !kept.has(s.id))
}

/**
 * Puts a removed saved stop back with its id, after the nearest saved stop
 * before it that is still in the list.
 */
export function restoreStop(
  route: SavedStops,
  draft: EtrikeDraft,
  stopId: number,
): { draft: EtrikeDraft; stop: EtrikeDraftStop; position: number } | null {
  const saved = bySequence(route.stops)
  const savedIndex = saved.findIndex((s) => s.id === stopId)
  if (savedIndex < 0 || draft.some((s) => s.stopId === stopId)) return null
  const source = saved[savedIndex]!
  const stop: EtrikeDraftStop = {
    id: nextLocalId(),
    stopId,
    name: source.name,
    lat: source.lat,
    lon: source.lon,
    isEnd: source.isEnd,
  }
  let position = 0
  for (let i = savedIndex - 1; i >= 0; i--) {
    const at = draft.findIndex((s) => s.stopId === saved[i]!.id)
    if (at >= 0) {
      position = at + 1
      break
    }
  }
  return { draft: insertAt(draft, stop, position), stop, position }
}

// ---------------------------------------------------------------- validation

const EARTH_RADIUS_M = 6_371_000
const toRad = (deg: number) => (deg * Math.PI) / 180

/** Great-circle distance in metres (haversine), as the server measures it. */
export function metresBetween(a: Pin, b: Pin): number {
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface EtrikeDraftIssues {
  /** First problem per stop, by EtrikeDraftStop.id. */
  stops: Record<string, string>
  /** Problem with the whole list (too few or too many stops). */
  list: string | null
  /** The list problem, then each stop's problem as "Stop n: ...", in list order. */
  messages: string[]
}

const pinOf = (stop: EtrikeDraftStop): Pin | null => (stop.lat === null || stop.lon === null ? null : { lat: stop.lat, lon: stop.lon })

/** Mirrors the server's checks; an empty `messages` means the draft can be saved. */
export function validateEtrikeDraft(
  draft: EtrikeDraft,
  limits: StopLimits = ETRIKE_STOP_LIMITS,
  bounds: PinBounds = ETRIKE_PIN_BOUNDS,
): EtrikeDraftIssues {
  const issues: EtrikeDraftIssues = { stops: {}, list: null, messages: [] }
  if (draft.length < limits.minStops) issues.list = `Add at least ${limits.minStops} stops.`
  else if (draft.length > limits.maxStops) issues.list = `Use at most ${limits.maxStops} stops (now ${draft.length}).`
  if (issues.list) issues.messages.push(issues.list)

  draft.forEach((stop, i) => {
    const problem = stopProblem(draft, i, limits, bounds)
    if (!problem) return
    issues.stops[stop.id] = problem
    issues.messages.push(`Stop ${i + 1}: ${problem}`)
  })
  return issues
}

function stopProblem(draft: EtrikeDraft, i: number, limits: StopLimits, bounds: PinBounds): string | null {
  const stop = draft[i]!
  const nameError = nameProblem(stop.name, limits)
  if (nameError) return nameError
  const pin = pinOf(stop)
  if (!pin) return "Drop a map pin for this stop. E-trike stops need one."
  const pinError = pinProblem(pin, bounds)
  if (pinError) return pinError

  const prev = i > 0 ? draft[i - 1]! : null
  if (prev) {
    if (nameKey(prev.name) === nameKey(stop.name)) return `The same name as stop ${i} just before it. Rename or remove one of them.`
    const prevPin = pinOf(prev)
    if (prevPin && metresBetween(prevPin, pin) <= ETRIKE_STOP_RADIUS_M) {
      return `Within ${ETRIKE_STOP_RADIUS_M} m of stop ${i} just before it, so an e-trike reaching one reaches both. Move one pin or remove one stop.`
    }
  }
  if (i === draft.length - 1 && draft.length >= 3) {
    const firstPin = pinOf(draft[0]!)
    if (firstPin && metresBetween(pin, firstPin) <= ETRIKE_STOP_RADIUS_M) {
      return `Within ${ETRIKE_STOP_RADIUS_M} m of stop 1. The route returns to stop 1 by itself, so remove this stop.`
    }
  }
  return null
}

/** A hint (not an error) when no stop is marked as a route end. */
export function endHint(draft: EtrikeDraft): string | null {
  if (draft.length === 0 || draft.some((s) => s.isEnd)) return null
  const last = draft[draft.length - 1]!
  return `No stop is marked as a route end. Passengers then see every stop as "towards ${normaliseName(last.name)}".`
}

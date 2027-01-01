/**
 * Driver SOS in the dashboard (Part 17, Task 45): the pure rules behind the
 * global banner, its sound and tab-title flash, the page of one SOS and what
 * "I take it" and "Close the SOS" answer. Pure, so they are tested without a
 * browser.
 *
 * Polling `GET /admin/sos/active` every 10 s is the source of truth. Staff
 * push is throttled after 3 SOS per driver in 10 minutes, so nothing here
 * depends on push.
 */

import type { AdminSosLocation } from "@workspace/api-client-react"
import { maybeSaved } from "./request-error"
import { timeWords } from "./dates"
import { callName, moment, placeLine } from "./sos-words"

export const SOS_POLL_MS = 10_000
export const SOS_LIST_PATH = "/sos"
export const LOCATION_UNKNOWN = "Location unknown"
/** Which SOS somebody made silent on this computer: their numbers, with commas between them. */
export const SOS_SILENT_KEY = "move-apayao:sos-silent"
/** The feed counts as not updating once its data is older than this. */
export const SOS_FEED_STALE_MS = 30_000
export const SOS_MAP_ZOOM = 16

// --- feed health and polling -------------------------------------------------------

export interface FeedHealth {
  /** False when the feed errored or its data is too old to trust. */
  ok: boolean
  /** The warning to show when not ok, else null. */
  message: string | null
}

/**
 * Whether the SOS feed can be trusted. A failed poll keeps the last data in
 * React Query, so an errored or old feed must never read as "no SOS".
 * `dataUpdatedAt` is 0 before the first success; the first load counts as
 * just loading for 30 s from `startedAt` (when the feed was mounted), then it
 * warns too. The time in the message is the server's, like every other time of
 * an SOS.
 */
export function feedHealth(
  isError: boolean,
  dataUpdatedAt: number,
  now: number,
  startedAt: number = now,
  onServerClock: (at: number) => number = (at) => at,
): FeedHealth {
  const never = !(dataUpdatedAt > 0)
  const fresh = never ? now - startedAt <= SOS_FEED_STALE_MS : now - dataUpdatedAt <= SOS_FEED_STALE_MS
  if (!isError && fresh) return { ok: true, message: null }
  return {
    ok: false,
    message: never
      ? "The SOS list could not be loaded"
      : `The SOS list is from ${timeWords(new Date(onServerClock(dataUpdatedAt)), new Date(onServerClock(now)))}`,
  }
}

/**
 * Whether the next poll is due: 10 s after the last attempt (success or
 * error), and never while one is running. An attempt in the future is from
 * before this computer's clock was set back: to wait for it would stop the
 * list for as long as the clock was ahead.
 */
export function sosPollDue(input: {
  now: number
  dataUpdatedAt: number
  errorUpdatedAt: number
  isFetching: boolean
}): boolean {
  if (input.isFetching) return false
  const attempts = [input.dataUpdatedAt, input.errorUpdatedAt].filter((at) => at <= input.now + SOS_POLL_MS)
  return input.now - Math.max(0, ...attempts) >= SOS_POLL_MS
}

// --- map view -----------------------------------------------------------------------

/** Below this span (degrees, about 11 m) the bounds have no useful area. */
const MIN_SPAN_DEG = 0.0001

export type SosMapView =
  | { kind: "fit"; bounds: { north: number; south: number; east: number; west: number } }
  | { kind: "center"; center: { lat: number; lng: number }; zoom: number }

/**
 * How to frame the SOS points. One point, or a driver who has not moved,
 * gives zero-area bounds that `fitBounds` would zoom to the maximum, so those
 * are centred at street zoom instead.
 */
export function sosMapView(points: ReadonlyArray<{ lat: number; lng: number }>): SosMapView | null {
  const valid = points.filter((p) => finite(p.lat) && finite(p.lng))
  if (valid.length === 0) return null
  const lats = valid.map((p) => p.lat)
  const lngs = valid.map((p) => p.lng)
  const north = Math.max(...lats)
  const south = Math.min(...lats)
  const east = Math.max(...lngs)
  const west = Math.min(...lngs)
  if (north - south < MIN_SPAN_DEG && east - west < MIN_SPAN_DEG) {
    return { kind: "center", center: valid[valid.length - 1]!, zoom: SOS_MAP_ZOOM }
  }
  return { kind: "fit", bounds: { north, south, east, west } }
}

/** The fields of an `AdminSos` these helpers read. */
export interface SosLike {
  id: number
  status: "open" | "reviewing" | "resolved"
  createdAt: string
  driver: { name: string | null }
  plate: string | null
  acknowledgedBy: { name: string | null } | null
  acknowledgedAt?: string | null
  cancelledByReporter: boolean
  /** Without `near` from a server that is some seconds older than this page. */
  latestLocation?: Partial<Pick<AdminSosLocation, "near" | "ageSeconds" | "stale">> | null
}

export interface TrailPointLike {
  capturedAt: string
  lat: number
  lon: number
  accuracyM: number | null
}

// --- roles and paths -----------------------------------------------------------

/** Roles the server lets read and acknowledge SOS (municipal admins: own town only). */
export function canSeeSos(role: string | null | undefined): boolean {
  return role === "admin" || role === "superadmin" || role === "municipal_admin"
}

/** Resolving uses `PATCH /incidents/:id`, which is provincial only. */
export function canResolveSos(role: string | null | undefined): boolean {
  return role === "admin" || role === "superadmin"
}

export function sosDetailPath(id: number): string {
  return `${SOS_LIST_PATH}/${id}`
}

/** A positive integer id from a route param, else null. */
export function parseSosId(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !/^[1-9]\d{0,15}$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

/** The id of `/sos/<id>`, ignoring query, hash and a trailing slash; else null. */
export function sosDetailId(path: string): number | null {
  const bare = (path.split(/[?#]/, 1)[0] || "/").replace(/\/+$/, "")
  const match = /^\/sos\/([^/]+)$/.exec(bare)
  return match ? parseSosId(match[1]) : null
}

// --- new-SOS detection and sound --------------------------------------------------

/**
 * Which SOS are new since the last poll. Only `open` SOS ring: one already
 * acknowledged is being handled. An open one is remembered, also when it leaves
 * the list, so a poll never rings twice for the same SOS. One that was taken is
 * forgotten: when it is open again (the account of the one who took it was
 * switched off), nobody takes care of it any more, and it rings like a new one.
 */
export function detectNewSos(
  seen: ReadonlySet<number>,
  items: ReadonlyArray<Pick<SosLike, "id" | "status">>,
): { newOpenIds: number[]; seen: Set<number> } {
  const next = new Set(seen)
  const newOpenIds: number[] = []
  for (const item of items) {
    if (item.status !== "open") {
      next.delete(item.id)
      continue
    }
    if (!next.has(item.id)) newOpenIds.push(item.id)
    next.add(item.id)
  }
  return { newOpenIds, seen: next }
}

export type SosSoundDecision = "play" | "wait-for-unlock" | "none"

/**
 * Whether a poll plays the alert. Browsers block audio until the page has
 * had a click or key press; until then the banner asks for one and the sound
 * plays on that click if an SOS is still open.
 */
export function sosSoundDecision(input: {
  newOpenIds: readonly number[]
  muted: boolean
  unlocked: boolean
}): SosSoundDecision {
  if (input.newOpenIds.length === 0 || input.muted) return "none"
  return input.unlocked ? "play" : "wait-for-unlock"
}

/** While an SOS is unacknowledged, the tone repeats this long after the last play. */
export const SOS_REPEAT_MS = 20_000

/**
 * Whether the tone should play again now. It repeats every `SOS_REPEAT_MS`
 * while nobody has taken an SOS, counted from the last time the tone
 * played (a new SOS's own beep included, so there is never a double beep).
 * Never when muted, when nothing is open or while audio is locked. With no
 * play yet (`lastPlayedAt` null) it is not due: the caller starts the clock,
 * so the tone never comes in a burst. A last play far in the future is from
 * before this computer's clock was set back, and the tone is due.
 */
export function sosRepeatDue(input: {
  openCount: number
  muted: boolean
  unlocked: boolean
  lastPlayedAt: number | null
  now: number
}): boolean {
  if (input.openCount <= 0 || input.muted || !input.unlocked) return false
  if (input.lastPlayedAt === null) return false
  return Math.abs(input.now - input.lastPlayedAt) >= SOS_REPEAT_MS
}

// --- banner ---------------------------------------------------------------------

function driverName(item: Pick<SosLike, "driver">): string {
  return item.driver.name?.trim() || "Unknown driver"
}

function plateLabel(item: Pick<SosLike, "plate">): string {
  return item.plate?.trim() || "No plate"
}

/** Whole minutes between two instants on the server clock, never negative. */
export function minutesAgo(createdAt: string, serverTime: string): number {
  const ms = Date.parse(serverTime) - Date.parse(createdAt)
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 60_000) : 0
}

function agoLabel(minutes: number): string {
  if (minutes < 1) return "just now"
  const hours = Math.floor(minutes / 60)
  return `${[hours && `${hours} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ")} ago`
}

/** "SOS: <driver> · <plate> · 5 min ago", later "2 h 5 min ago" (Part 17). */
export function sosBannerLine(item: SosLike, serverTime: string): string {
  return `SOS: ${driverName(item)} · ${plateLabel(item)} · ${agoLabel(minutesAgo(item.createdAt, serverTime))}`
}

/** The driver inside a sentence. */
function theDriver(item: Pick<SosLike, "driver">): string {
  return item.driver.name?.trim() || "a driver"
}

export interface SosBannerItem {
  id: number
  line: string
  /** "Wilma Accad", or "a driver": for "the SOS from …". */
  driver: string
  /** Where the driver is, in words; null while that is not known. */
  place: string | null
}

export interface SosBannerState {
  /** SOS that nobody has taken yet, newest first (the server's order). The banner shows these. */
  open: SosBannerItem[]
  /** Who takes care of which SOS and where to read about it; null while nobody does. */
  handling: { text: string; path: string } | null
  /** The banner's main line, or null when nothing is waiting for an admin. */
  headline: string | null
}

/**
 * The banner stays up until every SOS is taken or closed. `serverTime` is the
 * server's clock now, and `sinceRead` the seconds since it sent the list: while
 * it is away, the SOS and the places get older all the same.
 */
export function sosBannerState(items: readonly SosLike[], serverTime: string, sinceRead = 0): SosBannerState {
  const open = items
    .filter((item) => item.status === "open")
    .map((item) => ({
      id: item.id,
      line: sosBannerLine(item, serverTime),
      driver: theDriver(item),
      place: placeLine(item.latestLocation, sinceRead),
    }))
  const headline = open.length === 0 ? null : open.length === 1 ? open[0]!.line : `${open.length} SOS are waiting`
  return { open, handling: handlingLine(items.filter((item) => item.status === "reviewing"), serverTime), headline }
}

/** After this time an SOS that somebody took may be forgotten. */
const LONG_TAKEN_MS = 2 * 3_600_000
export const isLongTaken = (sos: SosLike, serverTime: string): boolean =>
  sos.status !== "open" && Date.parse(serverTime) - Date.parse(sos.acknowledgedAt ?? sos.createdAt) >= LONG_TAKEN_MS

/**
 * Who takes care of what. An SOS that stays open for hours makes the same
 * driver's next emergency silent: the phone opens the old one and sends
 * nothing. The words stay the same from then on, or a screen reader would say
 * them again every minute.
 */
function handlingLine(taken: readonly SosLike[], serverTime: string): SosBannerState["handling"] {
  const [first] = taken
  if (!first) return null
  const long = taken.some((item) => isLongTaken(item, serverTime))
  if (taken.length > 1) {
    const why = long ? " Until an SOS is closed, its driver can't send a new one." : ""
    return { text: `${taken.length} SOS are being taken care of.${why}`, path: SOS_LIST_PATH }
  }
  const admin = first.acknowledgedBy?.name?.trim() || "An admin"
  const which = `the SOS from ${theDriver(first)}`
  return {
    text: long
      ? `${admin} took ${which}${moment(first.acknowledgedAt, new Date(serverTime))}, and it is still open. Until it is closed, ${callName(first.driver.name)} can't send a new one.`
      : `${admin} takes care of ${which}.`,
    path: sosDetailPath(first.id),
  }
}

/** For SOS that ended while they still waited: whoever comes running must read that it is over, and whose it was. */
export function sosEndedLine(ended: readonly SosLike[]): { text: string; path: string } {
  const [first] = ended
  if (!first || ended.length > 1) return { text: `${ended.length} SOS have ended.`, path: SOS_LIST_PATH }
  const plate = first.plate?.trim()
  return {
    text: `The SOS from ${theDriver(first)}${plate ? `, ${plate},` : ""} has ended.`,
    path: sosDetailPath(first.id),
  }
}

/** The text of the screen-reader alert for newly arrived SOS ("" when none). */
export function sosAnnouncement(newItems: readonly SosLike[]): string {
  if (newItems.length === 0) return ""
  const describe = (item: SosLike) => `${driverName(item)}, ${plateLabel(item)}`
  if (newItems.length > 1) return `${newItems.length} new SOS: ${newItems.map(describe).join("; ")}.`
  const [item] = newItems as [SosLike]
  const place = placeLine(item.latestLocation, 0)
  return `New SOS from ${describe(item)}.${place ? ` ${place}.` : ""}`
}

/** The tab title on each flash tick: alternates while any SOS is unacknowledged. */
export function sosTitle(baseTitle: string, openCount: number, tick: number): string {
  if (openCount <= 0 || tick % 2 === 1) return baseTitle
  return `(${openCount}) SOS! ${baseTitle}`
}

// --- action results -------------------------------------------------------------------

export type SosAction = "acknowledge" | "resolve"

export interface SosCopy {
  title: string
  description: string
  /** Not a fault: the first press of the same person had already done it. */
  own?: true
}

interface ErrorLike {
  status?: unknown
  data?: unknown
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

/** The name inside `{ id, name }`; "" for a bare id, which some answers carry instead. */
function nameOf(person: unknown): string {
  const { name } = record(person)
  return typeof name === "string" ? name.trim() : ""
}

/**
 * What a failed "I take it" (`POST /admin/sos/:id/acknowledge`, 409s carry
 * `sos`) or "Close the SOS" (`PATCH /incidents/:id`, 409s carry `report`)
 * says. Without an answer it can have worked all the same, and then the page
 * behind the window shows it: the words must not say the opposite. Pressing
 * again is safe: the same admin can take it twice, and close it twice with the
 * same words. Closing it again with other words is refused, and `me` (the id
 * of this admin) tells that from a colleague who was first.
 */
export function sosActionErrorCopy(error: unknown, action: SosAction, me?: string): SosCopy {
  const e = record(error) as ErrorLike
  const data = record(e.data)
  const subject = record(data.sos ?? data.report)

  if (e.status === 409 && data.code === "SOS_ALREADY_ACKNOWLEDGED") {
    return {
      title: "Already taken",
      description: `${nameOf(subject.acknowledgedBy) || "Another admin"} has already taken this SOS.`,
    }
  }
  if (e.status === 409 && data.code === "SOS_CLOSED") {
    const by = nameOf(subject.resolvedBy)
    if (me !== undefined && record(subject.resolvedBy).id === me && subject.cancelledByReporter !== true) {
      return action === "resolve"
        ? {
            title: "The SOS is closed",
            description: "Your first press had already closed it. What you chose and wrote then is saved, not what stands here now.",
            own: true,
          }
        : { title: "Already closed", description: "You have already closed this SOS." }
    }
    return {
      title: "Already closed",
      description:
        subject.cancelledByReporter === true
          ? "The driver ended it: \"I'm safe\"."
          : by
            ? `${by} has already closed this SOS.`
            : "This SOS is already closed.",
    }
  }
  if (e.status === 404) {
    return {
      title: "SOS not found",
      description: "This SOS is not in your list any more.",
    }
  }
  if (e.status === 403) {
    return {
      title: "Not allowed",
      description:
        action === "resolve" ? "Only the provincial office can close an SOS." : "Your account can't take an SOS.",
    }
  }
  if (maybeSaved(error)) {
    return {
      title: action === "acknowledge" ? "It is not sure that you have taken it" : "It is not sure that the SOS is closed",
      description:
        typeof e.status === "number"
          ? "The server has a problem. Press again in a moment: that does no harm."
          : "The server did not answer. Check your connection and press again: that does no harm.",
    }
  }
  return {
    title: action === "acknowledge" ? "Could not take the SOS" : "Could not close the SOS",
    description:
      e.status === 409
        ? "This SOS has just changed. Look at it again, then try once more."
        : "The server has a problem. Try again in a moment.",
  }
}

export function sosActionSuccessCopy(action: SosAction, replay: boolean): SosCopy {
  if (action === "resolve") {
    return { title: "The SOS is closed", description: "The driver's phone goes back to its normal screen." }
  }
  return {
    title: replay ? "You have already taken this SOS" : "You take care of this SOS",
    description: "The driver's phone shows that the office is responding. Call the driver now.",
  }
}

// --- position and trail ------------------------------------------------------------------

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

/** "lat, lon" to 5 decimals, or "Location unknown" for an SOS without a fix. */
export function formatSosPosition(lat: number | null | undefined, lon: number | null | undefined): string {
  if (!finite(lat) || !finite(lon)) return LOCATION_UNKNOWN
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`
}

/** The trail as map points, oldest first, skipping any malformed point. */
export function trailPath(points: readonly TrailPointLike[] | null | undefined): Array<{ lat: number; lng: number }> {
  return (points ?? []).filter((p) => finite(p.lat) && finite(p.lon)).map((p) => ({ lat: p.lat, lng: p.lon }))
}

/**
 * The accuracy of the latest position. `latestLocation` carries none, so it
 * is read from the trail point captured at the same instant (null when that
 * point was not stored, e.g. within 10 s of another).
 */
export function latestPointAccuracy(
  latest: { capturedAt: string | null } | null | undefined,
  points: readonly TrailPointLike[] | null | undefined,
): number | null {
  const at = latest?.capturedAt ? Date.parse(latest.capturedAt) : Number.NaN
  if (!Number.isFinite(at)) return null
  const match = (points ?? []).find((p) => Date.parse(p.capturedAt) === at)
  return match && finite(match.accuracyM) ? match.accuracyM : null
}

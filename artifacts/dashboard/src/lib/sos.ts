/**
 * Driver SOS in the dashboard (Part 17, Task 45): the pure rules behind the
 * global banner, its sound and tab-title flash, the SOS detail view and its
 * Acknowledge / Resolve actions. Pure, so they are tested without a browser.
 *
 * Polling `GET /admin/sos/active` every 10 s is the source of truth. Staff
 * push is throttled after 3 SOS per driver in 10 minutes, so nothing here
 * depends on push.
 */

import { formatChatTime } from "./trip-chat"

export const SOS_POLL_MS = 10_000
export const SOS_LIST_PATH = "/sos"
export const LOCATION_UNKNOWN = "Location unknown"
export const SOS_MUTE_KEY = "move-apayao:sos-sound-muted"
/** The feed counts as not updating once its data is older than this. */
export const SOS_FEED_STALE_MS = 30_000
export const SOS_MAP_ZOOM = 16

// --- feed health and polling -------------------------------------------------------

const MANILA_CLOCK = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
})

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
 * warns too. A `paused` query (React Query's `fetchStatus === "paused"`:
 * the browser is offline) always warns, since nothing is being fetched.
 */
export function feedHealth(
  isError: boolean,
  dataUpdatedAt: number,
  now: number,
  startedAt: number = now,
  paused = false,
): FeedHealth {
  const never = !(dataUpdatedAt > 0)
  const fresh = never ? now - startedAt <= SOS_FEED_STALE_MS : now - dataUpdatedAt <= SOS_FEED_STALE_MS
  if (!isError && !paused && fresh) return { ok: true, message: null }
  return {
    ok: false,
    message: never
      ? "SOS feed not updating, no successful check yet"
      : `SOS feed not updating, last checked ${MANILA_CLOCK.format(new Date(dataUpdatedAt))} (Manila)`,
  }
}

/**
 * Whether the next poll is due: 10 s after the last attempt (success or
 * error), and never while one is running.
 */
export function sosPollDue(input: {
  now: number
  dataUpdatedAt: number
  errorUpdatedAt: number
  isFetching: boolean
}): boolean {
  if (input.isFetching) return false
  const last = Math.max(input.dataUpdatedAt || 0, input.errorUpdatedAt || 0)
  return input.now - last >= SOS_POLL_MS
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
  cancelledByReporter: boolean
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
 * acknowledged is being handled. Every id seen is remembered (also ones that
 * later leave the list), so a poll never rings twice for the same SOS.
 */
export function detectNewSos(
  seen: ReadonlySet<number>,
  items: ReadonlyArray<Pick<SosLike, "id" | "status">>,
): { newOpenIds: number[]; seen: Set<number> } {
  const next = new Set(seen)
  const newOpenIds: number[] = []
  for (const item of items) {
    if (!next.has(item.id) && item.status === "open") newOpenIds.push(item.id)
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
export const SOS_REPEAT_MS = 60_000

/**
 * Whether the tone should play again now. It repeats every minute while at
 * least one SOS is unacknowledged, counted from the last time the tone
 * played (a new SOS's own beep included, so there is never a double beep).
 * Never when muted, when nothing is open or while audio is locked. With no
 * play yet (`lastPlayedAt` null, e.g. just unmuted) it is not due: the caller
 * starts the clock, so turning sound on waits a minute instead of bursting.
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
  return input.now - input.lastPlayedAt >= SOS_REPEAT_MS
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
  return minutes < 1 ? "just now" : `${minutes} min ago`
}

/** "SOS: <driver> · <plate> · <n> min ago" (Part 17). */
export function sosBannerLine(item: SosLike, serverTime: string): string {
  return `SOS: ${driverName(item)} · ${plateLabel(item)} · ${agoLabel(minutesAgo(item.createdAt, serverTime))}`
}

export interface SosBannerItem {
  id: number
  line: string
}

export interface SosBannerState {
  /** Unacknowledged SOS, newest first (the server's order). The banner shows these. */
  open: SosBannerItem[]
  /** Acknowledged SOS still being handled. */
  handlingCount: number
  /** The banner's main line, or null when nothing is waiting for an admin. */
  headline: string | null
}

/** The banner stays up until every SOS is acknowledged or resolved. */
export function sosBannerState(items: readonly SosLike[], serverTime: string): SosBannerState {
  const open = items
    .filter((item) => item.status === "open")
    .map((item) => ({ id: item.id, line: sosBannerLine(item, serverTime) }))
  const handlingCount = items.filter((item) => item.status === "reviewing").length
  const headline = open.length === 0 ? null : open.length === 1 ? open[0]!.line : `${open.length} open SOS alerts`
  return { open, handlingCount, headline }
}

/** The text of the screen-reader alert for newly arrived SOS ("" when none). */
export function sosAnnouncement(newItems: readonly SosLike[]): string {
  if (newItems.length === 0) return ""
  const describe = (item: SosLike) => `${driverName(item)}, ${plateLabel(item)}`
  if (newItems.length === 1) return `New SOS from ${describe(newItems[0]!)}.`
  return `${newItems.length} new SOS alerts: ${newItems.map(describe).join("; ")}.`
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
}

interface ErrorLike {
  status?: unknown
  data?: unknown
  message?: unknown
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

/**
 * Copy for a failed Acknowledge (`POST /admin/sos/:id/acknowledge`, 409s
 * carry `sos`) or Resolve (`PATCH /incidents/:id`, 409s carry `report`).
 * Every failure is followed by a refetch, so the view catches up.
 */
export function sosActionErrorCopy(error: unknown, action: SosAction): SosCopy {
  const e = record(error) as ErrorLike
  const status = typeof e.status === "number" ? e.status : null
  const data = record(e.data)
  const code = typeof data.code === "string" ? data.code : null
  const subject = record(data.sos ?? data.report)
  const serverMessage = typeof data.error === "string" && data.error.trim() ? data.error.trim() : null

  if (status === 409 && code === "SOS_ALREADY_ACKNOWLEDGED") {
    const by = record(subject.acknowledgedBy)
    const name = typeof by.name === "string" && by.name.trim() ? by.name.trim() : "Another admin"
    return {
      title: "Already acknowledged",
      description: `${name} acknowledged this SOS first. It is being handled.`,
    }
  }
  if (status === 409 && code === "SOS_CLOSED") {
    return {
      title: "SOS already closed",
      description:
        subject.cancelledByReporter === true
          ? "The driver cancelled this SOS (\"I'm safe\"). Nothing more to do."
          : "This SOS was already resolved. Nothing more to do.",
    }
  }
  if (status === 409) {
    return { title: "SOS changed", description: serverMessage ?? "This SOS changed. Refresh and try again." }
  }
  if (status === 404) {
    return {
      title: "SOS not found",
      description: "This SOS is outside your area or no longer exists.",
    }
  }
  if (status === 403) {
    return {
      title: "Not allowed",
      description:
        action === "resolve" ? "Only provincial admins can resolve an SOS." : "Your role can't act on this SOS.",
    }
  }
  return {
    title: action === "acknowledge" ? "Could not acknowledge SOS" : "Could not resolve SOS",
    description:
      serverMessage ?? (typeof e.message === "string" && e.message ? e.message : "Check your connection and try again."),
  }
}

export function sosActionSuccessCopy(action: SosAction, replay: boolean): SosCopy {
  if (action === "acknowledge") {
    return replay
      ? { title: "Already acknowledged by you", description: "This SOS is marked as being handled." }
      : { title: "SOS acknowledged", description: "The driver's app now shows that the office is responding." }
  }
  return { title: "SOS resolved", description: "The SOS is closed and the driver's app leaves the SOS screen." }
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

export function formatAccuracy(meters: number | null | undefined): string | null {
  if (!finite(meters) || meters < 0) return null
  if (meters >= 1000) return `±${(meters / 1000).toFixed(1)} km`
  return `±${Math.round(meters)} m`
}

export function formatLocationAge(seconds: number | null | undefined): string {
  if (!finite(seconds)) return "age unknown"
  const s = Math.max(0, Math.floor(seconds))
  if (s < 10) return "just now"
  if (s < 60) return `${s} s ago`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min ago` : `${hours} h ago`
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

/** A time on the Manila clock, or an em dash. */
export function sosTime(iso: string | null | undefined): string {
  return iso ? formatChatTime(iso) : "—"
}

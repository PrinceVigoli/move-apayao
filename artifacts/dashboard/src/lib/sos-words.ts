/**
 * What the pages of an SOS say in words. Pure, so it is tested without a
 * browser. The facts (the nearest place, who is on board) come from the server.
 * For some seconds during an update an older server answers: a field it does
 * not know is missing, and that counts as null everywhere here.
 */
import {
  OfficePhoneArea,
  type AdminSos,
  type AdminSosLocation,
  type AdminSosNear,
  type EmergencyPhone,
  type EmergencyPhoneKind,
  type SosClosingResult,
  type SosTrailPoint,
} from "@workspace/api-client-react"
import { clock, dateTime, day, when } from "./dates"
import { spacedPhone } from "./office-phone"
import { serviceClassLabel } from "./service-class"
import { formatCoordinates, mapLink } from "./trip-chat"

const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// --- the driver ----------------------------------------------------------------

/** How a sentence calls the driver: "Wilma", "Ma. Teresa", or "the driver" when no name is saved. */
export function callName(name: string | null | undefined): string {
  const full = name?.trim()
  if (!full) return "the driver"
  if (full.includes(",")) return full
  const [first, second] = full.split(/\s+/)
  return first!.endsWith(".") && second ? `${first} ${second}` : first!
}

/** The title of an SOS: "SOS from Wilma Accad". */
export function sosFrom(name: string | null | undefined): string {
  return `SOS from ${name?.trim() || "a driver"}`
}

/** "0917 000 1109", also for a number saved as +639170001109. */
export function phoneWords(phone: string): string {
  return spacedPhone(phone.replace(/^\+63(?=\d{9,10}$)/, "0"))
}

// --- times ------------------------------------------------------------------------

/**
 * The server's clock at `now`, from the last list of SOS (`readAt` is when this
 * computer got it). Office computers can be minutes off, and "2 minutes ago"
 * must be true.
 */
export function serverNow(list: { serverTime: string } | undefined, readAt: number, now: number): number {
  const at = list ? Date.parse(list.serverTime) : Number.NaN
  return Number.isFinite(at) ? at + (now - readAt) : now
}

/** "20 seconds ago" in steps of ten, "2 minutes ago", "2 hours 5 minutes ago", "3 days ago". */
export function agoWords(seconds: number): string {
  const s = Math.floor(seconds)
  if (s < 10) return "just now"
  if (s < 60) return `${Math.floor(s / 10) * 10} seconds ago`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${counted(minutes, "minute")} ago`
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${counted(Math.floor(hours / 24), "day")} ago`
  const rest = minutes % 60
  return `${counted(hours, "hour")}${rest ? ` ${counted(rest, "minute")}` : ""} ago`
}

/** "6:05 PM", with the day in front when it was not today. */
export function timeWords(value: string | Date, now: Date): string {
  return day(value) === day(now) ? clock(value) : dateTime(value)
}

/** " at 6:07 PM", " on 27 Dec 2026, 6:07 PM", or nothing when the time is not known. */
export function moment(value: string | null | undefined, now: Date): string {
  if (!value) return ""
  return `${day(value) === day(now) ? " at" : " on"} ${timeWords(value, now)}`
}

// --- the place --------------------------------------------------------------------

/** Up to here the driver is "near" the place; a direction would say more than the phone knows. */
const NEAR_M = 150
/** The server's limit for `stale`. */
const OLD_SECONDS = 120

/** "450 m", "1.8 km" */
function distanceWords(meters: number): string {
  const rounded = Math.round(meters / 50) * 50
  return rounded < 1000 ? `${rounded} m` : `${(meters / 1000).toFixed(1)} km`
}

/** "About 1.8 km southwest of Tumog, Luna", or null when no place of our list is near. */
export function placeWords(near: AdminSosNear | null | undefined): string | null {
  if (!near) return null
  const place = `${near.name}, ${near.municipality}`
  return near.distanceM <= NEAR_M ? `Near ${place}` : `About ${distanceWords(near.distanceM)} ${near.direction} of ${place}`
}

/** The place for a message to somebody else, who can't see how old it is: words, numbers, map link and its time. */
export function placeToCopy({ near, lat, lon, capturedAt }: AdminSosLocation, now: Date): string {
  const time = capturedAt && `The phone sent this place${moment(capturedAt, now)}.`
  return [placeWords(near), formatCoordinates(lat, lon), mapLink(lat, lon), time].filter(Boolean).join("\n")
}

/**
 * How old the place is. `sinceRead` are the seconds since the server answered:
 * while it is away the place gets older, and the page must say so.
 */
export function placeAge(
  { ageSeconds, stale }: Partial<Pick<AdminSosLocation, "ageSeconds" | "stale">>,
  sinceRead: number,
): { text: string; old: boolean } {
  if (ageSeconds == null) return { text: "It is not known when the phone sent this place.", old: true }
  const age = ageSeconds + Math.max(0, sinceRead)
  return stale || age > OLD_SECONDS
    ? { text: `This place is old: the phone sent it ${agoWords(age)}.`, old: true }
    : { text: `The phone sent this place ${agoWords(age)}.`, old: false }
}

/**
 * The place in one line, for the bar on top and for a screen reader. Whoever
 * reads it out may stop after the first words, so "old" comes first. Null when
 * no place of our list is near.
 */
export function placeLine(
  location: Partial<Pick<AdminSosLocation, "near" | "ageSeconds" | "stale">> | null | undefined,
  sinceRead: number,
): string | null {
  const words = placeWords(location?.near)
  if (!location || !words || !placeAge(location, sinceRead).old) return words
  const { ageSeconds } = location
  return `Old place${ageSeconds == null ? "" : `, from ${agoWords(ageSeconds + Math.max(0, sinceRead))}`}: ${words}`
}

/** For a closed SOS, where the phone sends no more places. */
export function lastPlaceWords({ capturedAt }: AdminSosLocation, now: Date): string {
  return `This is the last place the phone sent${capturedAt ? `: ${when(capturedAt, now)}` : ""}.`
}

/** "exact to about 12 m", or null when the phone did not say. */
export function exactWords(meters: number | null | undefined): string | null {
  if (meters == null || !(meters >= 0)) return null
  return `exact to about ${meters < 1000 ? `${Math.max(1, Math.round(meters))} m` : `${(meters / 1000).toFixed(1)} km`}`
}

/** "The phone sent 14 places since 6:05 PM.", or null while there is no way to show. */
export function trailWords(points: readonly SosTrailPoint[], now: Date): string | null {
  return points.length < 2 ? null : `The phone sent ${points.length} places since ${timeWords(points[0]!.capturedAt, now)}.`
}

// --- the vehicle and who is in it ---------------------------------------------------

/** "C-trike CT-122", or what is known of it. */
export function vehicleWords({ service, plate }: Pick<AdminSos, "service" | "plate">): string {
  const number = plate?.trim()
  if (!service) return number || "No plate saved"
  return `${serviceClassLabel(service)}${number ? ` ${number}` : ", no plate saved"}`
}

/** One SOS in one line: "SOS from Wilma Accad, C-trike CT-122". */
export function sosLine(sos: AdminSos): string {
  return `${sosFrom(sos.driver.name)}, ${vehicleWords(sos)}`
}

const people = (n: number) => counted(n, "person", "people")
const NOT_KNOWN = "The system does not know who is on board."

/** The ride the driver had when the SOS came. "Not known" is never written like "nobody". */
export function rideWords(sos: AdminSos): string {
  const { trip, walkUp, run, service, orderedBy } = sos
  const { count, state } = sos.people ?? { count: null, state: null }
  if (trip) {
    const name = `Trip #${trip.id}`
    if (count === null) return `${name}. ${NOT_KNOWN}`
    if (state === "ended") return `${name} with ${people(count)}. The trip has ended.`
    const by = orderedBy ? `, ordered by ${orderedBy}` : ""
    // Drivers press Start only when everybody sits in the vehicle, and without signal the server never hears of it.
    return state === "not_picked_up"
      ? `${name} for ${people(count)}${by}. In the system the trip has not started yet, but ${count === 1 ? "this person" : "they"} can already be on board.`
      : `${name} with ${people(count)}${by}`
  }
  if (walkUp) {
    if (count === null) return `A ride from the road. ${NOT_KNOWN}`
    return `A ride from the road with ${people(count)}${state === "ended" ? ". The ride has ended." : ""}`
  }
  if (run) {
    const name = `E-jeep trip #${run.id}`
    if (count === null) return `${name}. ${NOT_KNOWN}`
    return count === 0
      ? `${name}. The driver has marked nobody as on board.`
      : `${name} with ${people(count)}, as the driver marked them`
  }
  return service === "etrike"
    ? "The system does not know who is on board of an e-trike."
    : "No ride in the system. Somebody can still be on board."
}

// --- whom to call ---------------------------------------------------------------------

const isTown = (value: string | null | undefined): value is OfficePhoneArea =>
  value !== "province" && (Object.values(OfficePhoneArea) as unknown[]).includes(value)

/** Whose police and rescue team to call: the town where the phone is, else the driver's own town. */
export function sosTown(sos: AdminSos): OfficePhoneArea | null {
  return [sos.latestLocation?.near?.municipality, sos.driver.municipality].find(isTown) ?? null
}

/**
 * What to say beside the numbers of `town` when it is not sure that the phone
 * is there. Null when it is, and when somebody chose another town. They are
 * "for" the town: where it has none, they are the province's.
 */
export function townDoubt(sos: AdminSos, town: OfficePhoneArea, sinceRead: number): string | null {
  if (town === "province" || town !== sosTown(sos)) return null
  const place = sos.latestLocation
  if (place?.near?.municipality !== town) {
    return `It is not known in which town ${callName(sos.driver.name)} is. The numbers below are for ${town}, the driver's own town.`
  }
  return placeAge(place, sinceRead).old
    ? `The place is old. The numbers below are for ${town}, where the phone was then.`
    : null
}

export interface HelpNumber {
  kind: EmergencyPhoneKind
  /** Whose number it is: "Police of Luna". */
  label: string
  phone: string | null
}

const HELP_KINDS = [
  ["police", "Police"],
  ["rescue", "Rescue team"],
  ["hospital", "Hospital"],
] as const satisfies readonly (readonly [EmergencyPhoneKind, string])[]

/** The three numbers of a town. Where it has none, the province's is there, and the label says whose it is. */
export function helpNumbers(list: readonly EmergencyPhone[], town: OfficePhoneArea | null): HelpNumber[] {
  return HELP_KINDS.map(([kind, name]) => {
    const saved = (area: OfficePhoneArea) => list.find((row) => row.area === area && row.kind === kind)?.phone || null
    const own = town && saved(town)
    const provincial = saved("province")
    const whose = !town || town === "province" || (!own && provincial) ? "the province" : town
    return { kind, label: `${name} of ${whose}`, phone: own || provincial }
  })
}

// --- how it went ------------------------------------------------------------------------

/** The four answers to "How did it end?" */
export const CLOSING_WORDS: Readonly<Record<SosClosingResult, string>> = {
  help_came: "Help came",
  driver_safe: "The driver is safe",
  false_alarm: "False alarm",
  other: "Something else",
}

export function adminName(admin: { name: string | null } | null | undefined): string {
  return admin?.name?.trim() || "An admin"
}

/** "Rosa Tamayo took it at 6:07 PM.", or null when nobody took it. */
export function takenWords(sos: AdminSos, now: Date): string | null {
  if (sos.status !== "reviewing" && !sos.acknowledgedBy) return null
  return `${adminName(sos.acknowledgedBy)} took it${moment(sos.acknowledgedAt, now)}.`
}

/** "Rosa Tamayo closed it at 6:20 PM."; nobody is named when the server does not know who it was. */
export function closedWords(sos: AdminSos, now: Date): string {
  const at = moment(sos.resolvedAt, now)
  if (sos.cancelledByReporter) return `The driver ended it${at}: "I'm safe".`
  return sos.resolvedBy ? `${adminName(sos.resolvedBy)} closed it${at}.` : `It was closed${at}.`
}

/**
 * What a line of the audit log says to the office. With each line the server
 * writes the name of an action and some facts. ACTIONS says for every name what
 * was done and, from the facts, what was changed. Facts can be missing (they are
 * wiped when an account is deleted) and an older server wrote them differently:
 * what is not known is left out. An id that is shown nowhere else is left out too.
 */
import type { FixedLoopStop } from "@workspace/api-client-react"
import { cancelReasonLabel } from "./cancellation"
import { dateTime, day } from "./dates"
import { DRIVER_EXPORT_FORMATS } from "./driver-trip-export"
import { ROAD_DIRECTIONS, roadDirectionLabel } from "./ejeep-road-line"
import { changeLines, draftFromService, summariseChanges } from "./ejeep-stops"
import { incidentTypeLabel } from "./incidents-view"
import { KIND_LABEL } from "./places"
import { REPORTS } from "./reports"
import { serviceClassLabel } from "./service-class"
import { CLOSING_WORDS, helpNumbers, phoneWords } from "./sos-words"
import { humanizeStatus, statusDisplay, type StatusDomain } from "./status-display"
import { ALERT_KIND_LABEL } from "./tracker-display"
import { formatPHP } from "./utils"

export interface AuditLog {
  id: number
  action: string
  amount: number | null
  metadata: unknown
  createdAt: string
  actorId: string | null
  actorEmail: string | null
  /** Missing in the answer of an older server. */
  actorName?: string | null
  targetUserId: string | null
  targetEmail: string | null
  targetName: string | null
}

type Facts = Readonly<Record<string, unknown>>
type Words = string | null

// --- reading a fact ---------------------------------------------------------------

/** The most letters of one text, and of all words of a line. */
const TEXT_MAX = 120
const LINE_MAX = 240

function shorten(words: string, max: number): string {
  const letters = [...words]
  return letters.length <= max ? words : `${letters.slice(0, max).join("").trimEnd()}…`
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function text(value: unknown): Words {
  if (typeof value !== "string" || UUID.test(value)) return null
  return shorten(value.replace(/\s+/g, " ").trim(), TEXT_MAX) || null
}

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null)
const isFacts = (value: unknown): value is Facts => typeof value === "object" && value !== null && !Array.isArray(value)
const facts = (value: unknown): Facts => (isFacts(value) ? value : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

// --- putting words together ---------------------------------------------------------

const join = (parts: (Words | false)[], between: string): Words => parts.filter(Boolean).join(between) || null

/** One sentence after the other. Only the last one keeps its dot. */
function sentences(...parts: (Words | false)[]): Words {
  const known = parts.filter((part): part is string => Boolean(part))
  return known.map((part, i) => (i < known.length - 1 ? part.replace(/[.\s]+$/, "") : part)).join(". ") || null
}

/** "SOS #7: 3 sent"; one of the two when the other is not known. */
const about = (what: Words, words: Words) => join([what, words], ": ")

const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1)

function numbered(what: string, value: unknown): Words {
  const n = number(value)
  return n === null ? null : `${what} #${n}`
}

function counted(value: unknown, one: string, many = `${one}s`): Words {
  const n = number(value)
  return n === null ? null : `${n} ${n === 1 ? one : many}`
}

const sos = (f: Facts) => numbered("SOS", f.incidentId)
const trip = (f: Facts) => numbered("Trip", f.tripId)
const run = (f: Facts) => numbered("E-jeep trip", f.runId)

/** A code in words: the label it has on the pages, else "premium_monthly" as "Premium monthly". */
function spelled(value: unknown, labels: Readonly<Record<string, string>> = {}): Words {
  const code = text(value)
  return code && (Object.hasOwn(labels, code) ? labels[code]! : humanizeStatus(code))
}

function status(domain: StatusDomain, value: unknown): Words {
  const code = text(value)
  return code && statusDisplay(domain, code).label
}

const change = (from: Words, to: Words) => join([from, to], " → ")
const statusChange = (domain: StatusDomain, f: Facts) =>
  change(status(domain, f.previousStatus), status(domain, f.newStatus))

const onOff = (value: unknown): Words => (typeof value === "boolean" ? (value ? "On" : "Off") : null)

/** A code from a list, or what somebody typed. */
function reason(value: unknown): Words {
  const words = text(value)
  if (!words) return null
  const isCode = /^[a-z]+(_[a-z]+)*$/.test(words)
  return `Reason: ${isCode ? lower(cancelReasonLabel(words).replace(/^Admin: /, "")) : words}`
}

const amount = (label: string, value: unknown): Words => {
  const pesos = number(value)
  return pesos === null ? null : `${label} ${formatPHP(pesos)}`
}

/** Only for a day or a moment the server wrote as a text. */
const dayOf = (value: unknown): Words => (typeof value === "string" ? day(value) || null : null)

function period(from: unknown, to: unknown): Words {
  const [first, last] = [dayOf(from), dayOf(to)]
  return first === last ? first : join([first, last], " to ")
}

const formatName = (value: unknown): Words => DRIVER_EXPORT_FORMATS.find((format) => format.value === value)?.label ?? null

function kilometres(meters: unknown): Words {
  const m = number(meters)
  return m === null ? null : `${(m / 1000).toFixed(1)} km`
}

// --- what was changed ------------------------------------------------------------------

function phoneChange(whose: Words, { before, after }: Facts): Words {
  const phone = (value: unknown) => phoneWords(text(value) ?? "") || "no number"
  return whose && `${whose}: ${phone(before)} → ${phone(after)}`
}

const areaOf = (f: Facts): Words => {
  const area = text(f.area)
  return area === "province" ? "the province" : area
}

function emergencyPhone(f: Facts): Words {
  const area = areaOf(f)
  // The page of an SOS calls the three numbers the same.
  const label = helpNumbers([], null).find(({ kind }) => kind === f.kind)?.label
  return area && label ? phoneChange(label.replace("the province", area), f) : null
}

/** A value of a form in words: "4", "Yes", "E-jeep, E-trike", or "empty". */
function filled(raw: unknown): string {
  if (typeof raw === "boolean") return raw ? "Yes" : "No"
  if (typeof raw === "number") return String(number(raw) ?? "empty")
  return (Array.isArray(raw) ? join(raw.map(text), ", ") : text(raw)) ?? "empty"
}

type Field = [label: string, words?: (raw: unknown) => string]

const PLACE_FIELDS: Record<string, Field> = {
  name: ["Name"],
  otherNames: ["Other names"],
  kind: ["Kind", (raw) => spelled(raw, KIND_LABEL) ?? "empty"],
  municipality: ["Town"],
  shown: ["Shown in the app"],
}
const TERMINAL_FIELDS: Record<string, Field> = {
  name: ["Name"],
  radiusM: ["Radius", (raw) => (number(raw) === null ? "empty" : `${number(raw)} m`)],
  status: ["Status", (raw) => status("facility", raw) ?? "empty"],
  notes: ["Notes"],
}
const STATION_FIELDS: Record<string, Field> = {
  name: ["Name"],
  serves: ["Serves", (raw) => filled(list(raw).map((service) => serviceClassLabel(text(service) ?? "")))],
  chargerType: ["Charger type"],
  spots: ["Spots"],
  openingHours: ["Opening hours"],
  contactName: ["Contact name"],
  contactPhone: ["Contact phone"],
  notes: ["Notes"],
  isActive: ["Active"],
}

/** The server writes only the fields that were changed. */
function fieldChanges(f: Facts, fields: Record<string, Field>): Words {
  const before = facts(f.before)
  const after = facts(f.after)
  const lines = Object.entries(fields)
    .filter(([key]) => key in after)
    .map(([key, [label, words = filled]]) => {
      const [was, is] = [words(before[key]), words(after[key])]
      return was === is ? `${label} changed` : `${label}: ${was} → ${is}`
    })
  if ("lat" in after || "lon" in after) lines.push("Moved on the map")
  return sentences(text(f.name), join(lines, "; "))
}

const ROUTE_FIELDS = { name: "name", description: "description", fare: "fare", municipality: "town", isActive: "on or off" }

function routeChange(f: Facts): Words {
  const fields = join(list(f.changed).map((field) => spelled(field, ROUTE_FIELDS)), ", ")
  return sentences(text(f.name), fields && `Changed: ${fields}`)
}

function stopLists(raw: unknown) {
  const stops = (value: unknown): FixedLoopStop[] =>
    list(value).flatMap((stop) => {
      const { key, name, lat, lon } = facts(stop)
      return typeof key === "string" && typeof name === "string"
        ? [{ key, name, lat: number(lat), lon: number(lon) } as FixedLoopStop]
        : []
    })
  const { outboundStops, returnStops } = facts(raw)
  return { outboundStops: stops(outboundStops), returnStops: stops(returnStops) }
}

const stopChanges = (f: Facts): Words =>
  join(changeLines(summariseChanges(stopLists(f.before), draftFromService(stopLists(f.after)))), "; ")

const roadLength = (direction: (typeof ROAD_DIRECTIONS)[number], meters: unknown): Words =>
  kilometres(meters) && `${roadDirectionLabel(direction)} ${kilometres(meters)}`

// --- the actions -----------------------------------------------------------------------------

/** The groups of the filter on the page, in its order. */
export const AUDIT_GROUPS = {
  sos: "SOS, reports and feedback",
  drivers: "Drivers",
  rides: "Rides",
  accounts: "Accounts",
  settings: "Places, vehicles and settings",
  views: "Looked at and downloaded",
} as const
export type AuditGroup = keyof typeof AUDIT_GROUPS

const SOS_PLACE = {
  sent: "with the place of the phone",
  profile: "with the last known place",
  none: "without a place",
}
const VIEW = { earnings: "Earnings", work_summary: "Work summary" }
const DRIVER_LIST = {
  applications: "Drivers",
  live: "Map of the drivers",
  shift_checks: "Shift checks",
  sos: "SOS",
  incidents: "SOS history",
}
const FEEDBACK_KIND = { bug: "App bug", suggestion: "Suggestion", other: "Other feedback" }
const PASSWORD_VIA = { link: "With the link of an email", signed_in: "While signed in" }
const RUN_ENDED = { arrived: "Arrived", cannot_go_on: "Could not go on" }

type Action = [group: AuditGroup, title: string, detail?: (f: Facts) => Words]

const ACTIONS: Readonly<Record<string, Action>> = {
  "sos.raised": ["sos", "SOS sent", (f) =>
    join([
      sos(f),
      numbered("trip", f.tripId),
      numbered("e-jeep trip", f.fixedLoopRunId),
      typeof f.location === "string" && Object.hasOwn(SOS_PLACE, f.location) && SOS_PLACE[f.location as keyof typeof SOS_PLACE],
    ], ", ")],
  "sos.push_throttled": ["sos", "SOS without a message to the office", (f) => {
    const [n, minutes] = [number(f.createdInWindow), number(f.windowMinutes)]
    return about(sos(f), n !== null && minutes !== null ? `number ${n} from this driver in ${minutes} minutes` : null)
  }],
  "sos.emailed": ["sos", "Email about an SOS", (f) => {
    const [sent, failed] = [number(f.sent), number(f.failed)]
    return about(sos(f), join([sent !== null && `${sent} sent`, !!failed && `${failed} could not be sent`], ", "))
  }],
  "sos.location": ["sos", "Place sent during an SOS", sos],
  "sos.cancelled": ["sos", "SOS ended by the driver", (f) => {
    const note = text(f.note)
    return sentences(sos(f), note && `The driver wrote: "${note}"`)
  }],
  "sos.acknowledged": ["sos", "SOS taken", sos],
  "sos.resolved": ["sos", "SOS closed", (f) =>
    sentences(
      sos(f),
      spelled(f.closingResult, CLOSING_WORDS),
      f.hasNote === true && "A note was written",
      f.reason === "account_deleted" && "The driver's account was deleted",
    )],
  "incident.reported": ["sos", "Report sent", (f) => {
    const type = text(f.type)
    const severity = status("incidentSeverity", f.severity)
    return join([
      numbered(type ? incidentTypeLabel(type) : "Report", f.incidentId),
      severity && `severity ${lower(severity)}`,
      numbered("trip", f.tripId),
    ], ", ")
  }],
  "incident.status_changed": ["sos", "Report changed", (f) =>
    about(numbered("Report", f.incidentId), statusChange("incidentStatus", f))],
  "feedback.created": ["sos", "Feedback sent", (f) => spelled(f.category, FEEDBACK_KIND)],
  "feedback.status_changed": ["sos", "Feedback changed", (f) => statusChange("feedback", f)],

  "driver.application.approved": ["drivers", "Driver approved", (f) => sentences(statusChange("application", f), reason(f.reason))],
  "driver.application.rejected": ["drivers", "Application rejected", (f) => sentences(statusChange("application", f), reason(f.reason))],
  "driver.access.revoked": ["drivers", "Driver access revoked", (f) => sentences(statusChange("application", f), reason(f.reason))],
  "driver.municipality_changed": ["drivers", "Driver's town changed", (f) => text(f.to) && change(text(f.from) ?? "No town", text(f.to))],
  "driver.service_class_changed": ["drivers", "Driver's service changed", (f) => {
    const [from, to] = [text(f.from), text(f.to)]
    return sentences(
      change(from && serviceClassLabel(from), to && serviceClassLabel(to)),
      f.leftQueue === true && "Taken out of the queue",
      number(f.unassignedRouteId) !== null && "Removed from the e-trike route",
      f.endedShift === true && "Taken offline",
    )
  }],
  "loop.driver_assigned": ["drivers", "Driver assigned to a loop"],
  "loop.driver_unassigned": ["drivers", "Driver removed from a loop"],
  "etrike.driver_assigned": ["drivers", "Driver assigned to an e-trike route"],
  "etrike.driver_unassigned": ["drivers", "Driver removed from an e-trike route"],
  "fixed_loop.driver_changed": ["drivers", "New driver of the e-jeep"],
  "iot.vehicle.assigned": ["drivers", "Vehicle assigned to a driver"],
  "wellness.consented": ["drivers", "Driver agreed to wellness monitoring"],
  "wellness.withdrawn": ["drivers", "Driver ended wellness monitoring", (f) => {
    const summaries = counted(f.deletedSummaries, "summary", "summaries")
    return summaries && `${summaries} deleted`
  }],
  "wellness.watch_linked": ["drivers", "Driver linked a watch"],
  "wellness.device_issued": ["drivers", "Watch connected"],

  "trip.cancelled": ["rides", "Trip cancelled by the office", (f) => {
    const from = status("trip", f.from)
    return sentences(about(trip(f), from && change(from, "Cancelled")), reason(f.reason), text(f.details))
  }],
  "trip.force_closed": ["rides", "Trip closed by the office", (f) =>
    sentences(about(trip(f), change(status("trip", f.from), status("trip", f.outcome))), reason(f.reason))],
  "trip.no_show_refused_mock_location": ["rides", "No-show not accepted", (f) =>
    trip(f) && about(trip(f), "the driver's phone gave a made-up place")],
  "trip.share_created": ["rides", "Trip link made", (f) => {
    const until = typeof f.expiresAt === "string" && dateTime(f.expiresAt)
    return join([trip(f), until && `until ${until}`], ", ")
  }],
  "trip.share_revoked": ["rides", "Trip link switched off", trip],
  "walk_up.force_closed": ["rides", "Walk-up trip closed by the office", (f) =>
    sentences(
      about(numbered("Walk-up trip", f.walkUpId), join([status("trip", f.outcome), amount("fare", f.fare)], ", ")),
      reason(f.reason),
    )],
  "fixed_loop.reserved": ["rides", "E-jeep ride booked", (f) => about(run(f), people(f))],
  "fixed_loop.walk_in": ["rides", "Passenger without a booking added", (f) => about(run(f), people(f))],
  "fixed_loop.cancelled": ["rides", "E-jeep booking cancelled", (f) => sentences(run(f), reason(f.reason))],
  "fixed_loop.boarded": ["rides", "Passenger got on the e-jeep", run],
  "fixed_loop.no_show": ["rides", "Passenger did not come to the e-jeep", run],
  "fixed_loop.boarding": ["rides", "E-jeep boarding started", run],
  "fixed_loop.start": ["rides", "E-jeep trip started", run],
  "fixed_loop.stop_confirmed": ["rides", "E-jeep arrived at a stop", (f) => {
    const index = number(f.stopIndex)
    return join([run(f), index !== null && `stop ${index + 1}`], ", ")
  }],
  "fixed_loop.completed": ["rides", "E-jeep trip ended", run],
  "fixed_loop.run_cancelled": ["rides", "E-jeep trip cancelled", run],
  "fixed_loop.runs_cancelled": ["rides", "E-jeep trips cancelled by the office", (f) =>
    sentences(runs(f), reason(f.reason), hadBooked(f))],
  "fixed_loop.runs_restored": ["rides", "E-jeep trips brought back", (f) => sentences(runs(f), placesBack(f))],
  // Also when the driver ends a trip on the way, in the app.
  "fixed_loop.run_ended": ["rides", "E-jeep trip ended", (f) =>
    sentences(
      about(run(f), spelled(f.how, RUN_ENDED)),
      reason(f.reason),
      !!number(f.people) && `${persons(f.people)} lost the ride`,
    )],
  // Here and not under the settings: no other line tells that these trips were cancelled.
  "fixed_loop.switched_off": ["rides", "E-jeep switched off", (f) =>
    sentences(reason(f.reason), trips(f) && `${trips(f)} cancelled`, hadBooked(f))],
  "fixed_loop.switched_on": ["rides", "E-jeep switched on", (f) =>
    sentences(trips(f) && `${trips(f)} brought back`, placesBack(f))],
  "receipt.generated": ["rides", "Receipt made", (f) => join([text(f.number) && "Receipt", text(f.number)], " ")],
  "receipt.emailed": ["rides", "Receipt sent by email", (f) => join([text(f.number) && "Receipt", text(f.number)], " ")],

  "user.consent_updated": ["accounts", "Terms and privacy notice accepted", (f) => {
    const [terms, privacy] = [dayOf(f.termsVersion), dayOf(f.privacyVersion)]
    return join([terms && `Terms of ${terms}`, privacy && `privacy notice of ${privacy}`], ", ")
  }],
  "user.admin_created": ["accounts", "Office account created", account],
  "user.access_changed": ["accounts", "Office account changed", (f) => {
    const openAgain = join(list(f.sosOpenAgain).map((id) => numbered("SOS", id)), ", ")
    return sentences(
      about(typeof f.active === "boolean" ? (f.active ? "Switched on" : "Switched off") : null, account(f)),
      openAgain && `${openAgain} open again`,
    )
  }],
  "user.password_changed": ["accounts", "New password for an office account", (f) => spelled(f.via, PASSWORD_VIA)],
  "user.wellness_access_changed": ["accounts", "Access to driver wellness changed", (f) =>
    change(onOff(f.previous), onOff(f.canViewWellness))],
  "account_deletion.requested": ["accounts", "Account deletion requested"],
  "account_deletion.reviewing": ["accounts", "Account deletion under review"],
  "account_deletion.completed": ["accounts", "Account deleted", (f) =>
    f.operationalRecordsRetained === true ? "Some records are kept" : null],
  "subscription.created": ["accounts", "Subscription created", (f) => join([spelled(f.plan), period(f.startsAt, f.expiresAt)], ", ")],
  "subscription.status_changed": ["accounts", "Subscription changed", (f) => statusChange("subscription", f)],

  "office_phone.updated": ["settings", "Office phone changed", (f) => phoneChange(areaOf(f) && `Office phone of ${areaOf(f)}`, f)],
  "emergency_phone.updated": ["settings", "Emergency phone changed", emergencyPhone],
  "place.created": ["settings", "Place added", (f) => {
    const { name, kind, municipality } = facts(f.after)
    return about(text(name), join([spelled(kind, KIND_LABEL), text(municipality)], " in "))
  }],
  "place.updated": ["settings", "Place changed", (f) => fieldChanges(f, PLACE_FIELDS)],
  "terminal.created": ["settings", "C-trike terminal added", (f) => text(facts(f.after).name)],
  "terminal.updated": ["settings", "C-trike terminal changed", (f) => {
    const waiting = number(f.queueEntriesClosed) ? counted(f.queueEntriesClosed, "driver") : null
    return sentences(fieldChanges(f, TERMINAL_FIELDS), waiting && `${waiting} taken out of the queue`)
  }],
  "charging_station.created": ["settings", "Charging station added", (f) => text(facts(f.after).name)],
  "charging_station.updated": ["settings", "Charging station changed", (f) => fieldChanges(f, STATION_FIELDS)],
  "etrike.route_created": ["settings", "E-trike route created", (f) => join([text(f.name), counted(f.stops, "stop")], ", ")],
  "etrike.route_updated": ["settings", "E-trike route changed", routeChange],
  "etrike.stops_replaced": ["settings", "E-trike stops changed", (f) =>
    sentences(text(f.name), join([
      Array.isArray(f.added) && `${f.added.length} added`,
      Array.isArray(f.retired) && `${f.retired.length} removed`,
      Array.isArray(f.kept) && `${f.kept.length} kept`,
    ], ", "))],
  "fixed_loop.stops_updated": ["settings", "E-jeep stops changed", stopChanges],
  "fixed_loop.road_line_built": ["settings", "E-jeep road line made", (f) =>
    join(ROAD_DIRECTIONS.map((direction) => roadLength(direction, facts(f.lengthM)[direction])), ", ")],
  "fixed_loop.road_line_confirmed": ["settings", "E-jeep road line confirmed", (f) => {
    const direction = ROAD_DIRECTIONS.find((known) => known === f.direction)
    return direction ? (roadLength(direction, f.lengthM) ?? roadDirectionLabel(direction)) : null
  }],
  "loop.created": ["settings", "Loop created", (f) => {
    const km = number(f.distanceKm)
    return join([text(f.name), counted(f.stopCount, "stop"), km !== null && `${km.toFixed(1)} km`], ", ")
  }],
  "fare.policy.updated": ["settings", "C-trike fares changed", (f) =>
    join([
      amount("Base fare", f.baseFare),
      amount("per kilometre", f.perKmFare),
      amount("minimum fare", f.minimumFare),
      amount("extra passenger fee", f.extraPassengerFare),
    ], ", ")],
  "environment_factors.created": ["settings", "Environmental factors saved", (f) => {
    const from = dayOf(f.effectiveFrom)
    return sentences(from && `Used from ${from}`, f.correction === true && "A correction")
  }],
  "settings.wellness_toggled": ["settings", "Driver wellness switched on or off", (f) => change(onOff(f.previous), onOff(f.enabled))],
  "iot.vehicle.created": ["settings", "Vehicle added", (f) => text(f.plateNumber)],
  "iot.device.provisioned": ["settings", "Tracker added", (f) => tracker(f.externalId)],
  "iot.device.revoked": ["settings", "Tracker switched off", (f) => tracker(f.externalId)],
  "tracker.registered": ["settings", "Tracker added", (f) => tracker(f.imei)],
  "tracker_alert.acknowledged": ["settings", "Tracker alert acknowledged", (f) => spelled(f.kind, ALERT_KIND_LABEL)],

  "trip_chat.viewed": ["views", "Trip chat read", trip],
  "trip_chat.photo_viewed": ["views", "Photo in a trip chat opened", trip],
  "municipal_admin.viewed_driver": ["views", "Municipal admin looked at a driver", (f) => text(f.municipality)],
  "municipal_admin.viewed_drivers": ["views", "Municipal admin looked at a list", (f) =>
    join([spelled(f.list, DRIVER_LIST), text(f.municipality)], ", ")],
  "admin.viewed_driver_earnings": ["views", "Looked at a driver's work", (f) => join([spelled(f.view, VIEW), period(f.from, f.to)], ", ")],
  "admin.driver_trips_exported": ["views", "Downloaded a driver's trips", (f) => join([period(f.from, f.to), formatName(f.format)], ", ")],
  "driver.trips_exported": ["views", "Driver downloaded own trips", (f) => join([period(f.from, f.to), formatName(f.format)], ", ")],
  "report.downloaded": ["views", "File downloaded", (f) =>
    join([
      REPORTS.find(({ key }) => key === f.report)?.title ?? spelled(f.report),
      period(f.from, f.to),
      formatName(f.format),
      text(f.municipality),
    ], ", ")],
  "wellness.viewed_list": ["views", "Looked at driver wellness", (f) => counted(f.count, "driver")],
  "wellness.viewed_driver": ["views", "Looked at a driver's wellness", (f) =>
    number(f.hours) === null ? null : `The last ${counted(f.hours, "hour")}`],
}

function people(f: Facts): Words {
  return join([!!number(f.seated) && `${f.seated} seated`, !!number(f.standing) && `${f.standing} standing`], ", ")
}

const persons = (value: unknown) => counted(value, "person", "people")
const trips = (f: Facts) => counted(list(f.runIds).length || null, "trip")

/** Each one with its number: who looks for a trip in this list finds the line. */
function runs(f: Facts): Words {
  const ids = list(f.runIds).flatMap((id) => number(id) ?? [])
  if (ids.length === 0) return null
  const [what, numbers] = ids.length === 1
    ? [`E-jeep trip #${ids[0]}`, null]
    : [`${ids.length} e-jeep trips`, ids.map((id) => `#${id}`).join(", ")]
  return about(join([what, dayOf(f.date)], " of "), numbers)
}

const hadBooked = (f: Facts): Words =>
  number(f.people) === 0 ? "Nobody had booked" : persons(f.people) && `${persons(f.people)} had booked`

function placesBack(f: Facts): Words {
  const [all, kept] = [number(f.people), number(f.keptPlaces)]
  if (all === null || kept === null) return null
  return sentences(
    kept > 0 && `${persons(kept)} got ${kept === 1 ? "the place" : "their places"} back`,
    all > kept && `${persons(all - kept)} must book again`,
  )
}

function account(f: Facts): Words {
  return join([status("role", f.role), text(f.municipality)], ", ")
}

function tracker(name: unknown): Words {
  return text(name) && `Tracker ${text(name)}`
}

/** For an action that has no words here yet. */
function unknownDetail(f: Facts): Words {
  return sentences(change(spelled(f.previousStatus), spelled(f.newStatus)), reason(f.reason))
}

const known = (action: string): Action | null => (Object.hasOwn(ACTIONS, action) ? ACTIONS[action]! : null)

/** The filter group of an action; null for one that has no words here yet. */
export const auditGroup = (action: string): AuditGroup | null => known(action)?.[0] ?? null

/** What was done, and what was changed. */
export function auditWords({ action, metadata, amount: pesos }: AuditLog): { title: string; detail: string | null } {
  const [, title, detail] = known(action) ?? [null, humanizeStatus(action), unknownDetail]
  const words = sentences(detail?.(facts(metadata)) ?? null, pesos === null ? null : formatPHP(pesos))
  return { title, detail: words && shorten(words, LINE_MAX) }
}

// --- the people --------------------------------------------------------------------------------

export interface AuditPerson {
  name: string
  email: string | null
}

/** Written with the driver as the one who did it, but the server does it by itself. */
const BY_THE_SYSTEM: readonly string[] = ["sos.emailed", "sos.push_throttled"]

function person(name: string | null, email: string | null): AuditPerson {
  // The address the server gives to a deleted account.
  if (email?.endsWith("@deleted.invalid")) return { name: "Deleted account", email: null }
  const full = name?.trim()
  return full ? { name: full, email } : { name: email ?? "Not known", email: null }
}

/** Who did it, and whom it is about when that is somebody else. */
export function auditPeople(log: AuditLog): { by: AuditPerson; about: AuditPerson | null } {
  const target = log.targetUserId ? person(log.targetName, log.targetEmail) : null
  if (BY_THE_SYSTEM.includes(log.action)) return { by: { name: "The system", email: null }, about: target }
  if (target && log.actorId === log.targetUserId) return { by: target, about: null }
  return { by: person(log.actorName ?? null, log.actorEmail), about: target }
}

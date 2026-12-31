/**
 * What waits for the office: which lines there are, in which order and in which
 * words. The list on the first page, the numbers in the menu and the boxes above
 * the lists all take it from here, so they can't say different things. Pure, so
 * it is tested without a browser. In the answer of the server a part that is null
 * could not be checked, and a part that is missing is not for this account.
 */
import {
  Municipality,
  type AdminSos,
  type EmergencyPhoneKind,
  type WaitingCount,
  type WaitingEjeep,
  type WaitingEmergencyPhones,
  type WaitingFromPeople,
  type WaitingOfficePhone,
  type WaitingRides,
  type WaitingRidesOldestKind,
  type WaitsResponse,
} from "@workspace/api-client-react"
import { atWords, dayWords, fromWords, sinceDay, sinceWords } from "./dates"
import { problemWords } from "./ejeep-problem"
import type { LoadState } from "./load-state"
import { agoWords, moment, sosFrom, takenWords } from "./sos-words"

export type WaitKind =
  | "sos"
  | "officePhone"
  | "reports"
  | "sosTaken"
  | "rides"
  | "ejeep"
  | "applications"
  | "emergencyPhones"
  | "trackers"
  | "deletions"
  | "feedback"
/** Red, yellow, grey. */
export type WaitTone = "danger" | "warning" | "neutral"

export interface WaitLine {
  key: string
  kind: WaitKind
  tone: WaitTone
  title: string
  detail: string
  /** The word on the button, and the page behind it that shows exactly these things. */
  action: string
  href: string
}

/** A line without a page behind it: its button asks this source again. */
export interface NotChecked {
  key: string
  ask: "sos" | "waits"
  tone: WaitTone
  title: string
  /** "SOS", or "rides and new drivers": for the name of the button. */
  what: string
}

export interface ToDo {
  lines: (WaitLine | NotChecked)[]
  /** What was checked just now and is empty, as the last line calls it. */
  nothing: string[]
  /** Everything that this account can see was checked just now, and nothing waits. */
  allClear: boolean
}

export interface WhatWaits {
  waits: WaitsResponse | undefined
  waitsState: LoadState
  sos: readonly AdminSos[] | undefined
  sosState: LoadState
  /** The server's clock when the list of SOS was read. */
  sosReadAt: Date
  /** The server's clock now: the one of the office computer can be wrong. */
  now: Date
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

// British lists have no comma before "and": "police, rescue team and hospital".
const AND = new Intl.ListFormat("en-GB", { type: "conjunction" })
const OR = new Intl.ListFormat("en-GB", { type: "disjunction" })
/** "SOS, reports and trackers" */
export const listed = (names: Iterable<string>) => AND.format(names)

/** For a time that the server could not say there is no half sentence. */
const said = (at: string | null, words: (at: string) => string) => (at ? words(at) : "")

// --- SOS --------------------------------------------------------------------------

const SOS_SHOWN = 3

function sosTitle({ driver, plate }: AdminSos): string {
  const number = plate?.trim()
  return `${sosFrom(driver.name)}${number ? `, ${number}` : ""}`
}

/** The newest stands first, as in the red line on top of every page. */
function sosLines({ sos = [], sosState, sosReadAt, now }: WhatWaits): {
  red: (WaitLine | NotChecked)[]
  yellow: WaitLine[]
} {
  const waiting = sos.filter(({ status }) => status === "open")
  const taken = sos.filter(({ status }) => status === "reviewing")
  const notNow = sosState === "old" || sosState === "failed"
  /** Of an old list only the past is true: "At 6:05 PM nobody had taken it." */
  const then = (words: string) => `${capital(moment(sosReadAt.toISOString(), now).trim())} ${words}`

  const red: (WaitLine | NotChecked)[] = waiting.slice(0, SOS_SHOWN).map((one) => ({
    key: `sos-${one.id}`,
    kind: "sos",
    tone: "danger",
    title: sosTitle(one),
    detail: `${capital(agoWords(Math.max(0, now.getTime() - Date.parse(one.createdAt)) / 1000))}. ${notNow ? then("nobody had taken it.") : "Nobody has taken it yet."}`,
    action: "Open",
    href: `/sos/${one.id}`,
  }))
  const more = waiting.length - red.length
  if (more > 0) {
    const it = more === 1 ? "it" : "them"
    red.push({
      key: "sos-more",
      kind: "sos",
      tone: "danger",
      title: `${more} more SOS ${more === 1 ? "waits" : "wait"}`,
      detail: notNow ? then(`nobody had taken ${it}.`) : `Nobody has taken ${it} yet.`,
      action: "Open",
      href: "/sos",
    })
  }
  if (notNow && waiting.length === 0) {
    red.push({ key: "sos-not-checked", ask: "sos", tone: "danger", title: "Could not check for SOS.", what: "SOS" })
  }

  const [one] = taken
  const yellow: WaitLine[] = one
    ? [
        {
          key: "sos-taken",
          kind: "sosTaken",
          tone: "warning",
          title:
            taken.length === 1
              ? `${sosTitle(one)}${one.plate?.trim() ? "," : ""} is not closed`
              : `${taken.length} SOS are not closed`,
          detail: [
            taken.length === 1 ? takenWords(one, now) : "Somebody takes care of them.",
            notNow && then(taken.length === 1 ? "it was not closed yet." : "they were not closed yet."),
          ]
            .filter(Boolean)
            .join(" "),
          action: "Open",
          href: taken.length === 1 ? `/sos/${one.id}` : "/sos",
        },
      ]
    : []
  return { red, yellow }
}

// --- from people --------------------------------------------------------------------

/** "passengers", "a driver", "passengers and drivers" or, for a title, "people". */
function senders({ count, fromPassengers, fromDrivers }: WaitingFromPeople, both: string): string {
  if (count === 1) return fromDrivers ? "a driver" : "a passenger"
  return fromPassengers && fromDrivers ? both : fromDrivers ? "drivers" : "passengers"
}

const reportsTitle = (reports: WaitingFromPeople) =>
  `${reports.count} ${reports.count === 1 ? "report" : "reports"} from ${senders(reports, "people")} ${reports.count === 1 ? "is" : "are"} open`

const feedbackTitle = ({ count }: WaitingFromPeople) =>
  `${count} new ${count === 1 ? "message" : "messages"} about the app`

function feedbackDetail(feedback: WaitingFromPeople, now: Date): string {
  const from = `From ${senders(feedback, "passengers and drivers")}`
  return said(feedback.oldestAt, (at) =>
    feedback.count === 1 ? `${from}, ${fromWords(at, now)}.` : `${from}, since ${sinceDay(at, now)}.`,
  )
}

// --- rides ---------------------------------------------------------------------------

export type RideKind = WaitingRidesOldestKind

/** "Trip #409", "A ride from the road", "E-jeep trip #12" */
export function rideName(kind: RideKind, id: number): string {
  if (kind === "walk_up") return "A ride from the road"
  return `${kind === "ejeep" ? "E-jeep trip" : "Trip"} #${id}`
}

const TRIP_STATE: Readonly<Record<string, string>> = {
  requested: "looking for a driver",
  matched: "waiting to start",
  accepted: "waiting to start",
  arrived: "waiting to start",
  in_progress: "in progress",
  completing: "in progress",
}

/** After the name of a ride: "in progress since 10:45 AM". A state that only a newer server knows is just "open". */
export function rideState(
  { kind, status, since }: { kind: RideKind; status: string; since: string | Date },
  now: Date,
): string {
  // Until it leaves, the time of an e-jeep trip is the one of the timetable.
  if (kind === "ejeep" && status === "boarding") return `it should have left ${atWords(since, now)}`
  const state = kind === "ejeep" ? "on the road" : kind === "walk_up" ? "in progress" : (TRIP_STATE[status] ?? "open")
  return `${state} since ${sinceWords(since, now)}`
}

const ridesTitle = ({ count }: WaitingRides) => `${count} ${count === 1 ? "ride has" : "rides have"} not ended`

function ridesDetail({ count, oldest, oldestAt }: WaitingRides, now: Date): string {
  if (!oldest || !oldestAt) return ""
  const name = rideName(oldest.kind, oldest.id)
  return `${count === 1 ? name : `The oldest: ${small(name)}`}, ${rideState({ ...oldest, since: oldestAt }, now)}.`
}

const ejeepTitle = ({ problems: { length: count } }: WaitingEjeep) =>
  `${count} ${count === 1 ? "problem" : "problems"} with the e-jeep`

// --- phone numbers ---------------------------------------------------------------------

function officePhoneLine(
  { townsWithout: towns }: WaitingOfficePhone,
  town: string | null,
): Pick<WaitLine, "title" | "detail"> {
  const from =
    town !== null
      ? ` from ${town}`
      : towns.length === Object.keys(Municipality).length
        ? ""
        : ` from ${towns.length === 1 ? towns[0] : `${towns.length} towns`}`
  return {
    title: `Drivers${from} can't call the office`,
    detail:
      town === null
        ? "The number of the provincial office is empty."
        : `There is no number for ${town} and none for the provincial office.`,
  }
}

const EMERGENCY: readonly (readonly [EmergencyPhoneKind, string])[] = [
  ["police", "the police"],
  ["rescue", "the rescue team"],
  ["hospital", "the hospital"],
]

function emergencyDetail({ missing }: WaitingEmergencyPhones, town: string | null): string {
  const called = EMERGENCY.flatMap(([kind, name]) => {
    const towns = missing.find((one) => one.kind === kind)?.towns ?? []
    return towns.length ? [{ name, towns }] : []
  })
  const everywhere =
    town === null ? called.filter(({ towns }) => towns.length === Object.keys(Municipality).length) : called
  const somewhere = called.filter((one) => !everywhere.includes(one))
  const towns = new Set(somewhere.flatMap((one) => one.towns))
  const names = (list: typeof called, format: Intl.ListFormat) => format.format(list.map(({ name }) => name))
  return [
    everywhere.length > 0 &&
      `The ${everywhere.length === 1 ? "number" : "numbers"} of ${names(everywhere, AND)}${town === null ? "" : ` in ${town}`} ${everywhere.length === 1 ? "is" : "are"} empty.`,
    somewhere.length > 0 &&
      `${towns.size === 1 ? `${[...towns][0]} has` : "Some towns have"} no number for ${names(somewhere, OR)}.`,
  ]
    .filter(Boolean)
    .join(" ")
}

// --- drivers, trackers, deletions --------------------------------------------------------

const applicationsTitle = ({ count }: WaitingCount) =>
  `${count} new ${count === 1 ? "driver waits" : "drivers wait"} for your yes`
const trackersTitle = ({ count }: WaitingCount) => `${count} tracker ${count === 1 ? "alert waits" : "alerts wait"}`
const deletionsTitle = ({ count }: WaitingCount) =>
  `${count} ${count === 1 ? "person wants" : "people want"} their account deleted`

const DAY_MS = 86_400_000
const DELETION_DAYS = 30
/** From here on the line is yellow. */
const DELETION_SOON_DAYS = 7
// Manila has no summer time.
const manilaDay = (at: Date) => Math.floor((at.getTime() + 8 * 3_600_000) / DAY_MS)

/** The last day on which an account must be deleted. */
export function deletionDeadline(requestedAt: string | Date): Date {
  return new Date(new Date(requestedAt).getTime() + DELETION_DAYS * DAY_MS)
}

/** In days of Manila: 0 on the last day, -1 the day after it. */
export function deletionDaysLeft(requestedAt: string | Date, now: Date): number {
  return manilaDay(deletionDeadline(requestedAt)) - manilaDay(now)
}

function deletionsLine({ count, oldestAt }: WaitingCount, now: Date): Pick<WaitLine, "tone" | "detail"> {
  if (!oldestAt) return { tone: "neutral", detail: "" }
  const left = deletionDaysLeft(oldestAt, now)
  const day = dayWords(deletionDeadline(oldestAt), now)
  const it = count === 1 ? "It" : "The first one"
  return left < 0
    ? { tone: "danger", detail: `${it} is late. The last day was ${day}.` }
    : { tone: left <= DELETION_SOON_DAYS ? "warning" : "neutral", detail: `${it} must be done by ${day}.` }
}

// --- the list ----------------------------------------------------------------------------

const RANK: Readonly<Record<WaitTone, number>> = { danger: 0, warning: 1, neutral: 2 }

export function toDoList(input: WhatWaits): ToDo {
  const { waits, waitsState, sos, sosState, now } = input
  const { red, yellow } = sosLines(input)
  const town = waits?.municipality ?? null
  /**
   * An old answer says how late the e-jeep was then. It can have left since, so these minutes
   * don't go on. The time until a trip leaves does: it stands in the timetable.
   */
  const lateAt = waits && waitsState === "old" ? new Date(waits.checkedAt) : now
  const lines: WaitLine[] = []
  const nothing: string[] = []
  const notChecked: string[] = []

  /** `undefined`: not for this account; `null`: not checked. */
  function part<T>(
    value: T | null | undefined,
    name: string,
    waiting: (value: NoInfer<T>) => boolean,
    line: (value: NoInfer<T>) => WaitLine | WaitLine[],
  ) {
    if (value === undefined) return
    if (value === null) notChecked.push(name)
    else if (waiting(value)) lines.push(...[line(value)].flat())
    else nothing.push(name)
  }
  const some = ({ count }: { count: number }) => count > 0
  /** One thing: "Waiting since 22 December."; several: what the oldest of them says. */
  const oldest = ({ count, oldestAt }: WaitingCount, one: (at: string) => string, more: (at: string) => string) =>
    said(oldestAt, count === 1 ? one : more)

  // The order of this list is the order of the lines of one colour.
  part(
    waits?.officePhone,
    "office phone",
    ({ townsWithout }) => townsWithout.length > 0,
    (phone) => ({
      key: "office-phone",
      kind: "officePhone",
      tone: "danger",
      ...officePhoneLine(phone, town),
      action: "Add it",
      href: "/office-phone",
    }),
  )
  part(waits?.reports, "reports", some, (reports) => ({
    key: "reports",
    kind: "reports",
    tone: "danger",
    title: reportsTitle(reports),
    action: "Read",
    href: "/incidents?status=open",
    detail: oldest(
      reports,
      (at) => `It is from ${fromWords(at, now)}.`,
      (at) => `The oldest is from ${fromWords(at, now)}.`,
    ),
  }))
  part(waits?.rides, "rides", some, (rides) => ({
    key: "rides",
    kind: "rides",
    tone: "warning",
    title: ridesTitle(rides),
    detail: ridesDetail(rides, now),
    action: "Look",
    href: "/trips?show=not-ended",
  }))
  part(
    waits?.ejeep,
    "e-jeep",
    ({ problems }) => problems.length > 0,
    ({ problems }) =>
      problems.map((problem) => ({
        // Not the number of the trip: the line stays the same one when the next trip is late too.
        key: `ejeep-${problem.kind}`,
        kind: "ejeep",
        tone: "warning",
        ...problemWords(problem, problem.kind === "not_left" ? lateAt : now, "e-jeep"),
        action: "Look",
        href: "/loops",
      })),
  )
  part(waits?.applications, "new drivers", some, (drivers) => ({
    key: "applications",
    kind: "applications",
    tone: "warning",
    title: applicationsTitle(drivers),
    action: "Check",
    href: "/drivers?tab=applications",
    detail: oldest(
      drivers,
      (at) => `Waiting since ${sinceDay(at, now)}.`,
      (at) => `The oldest has waited since ${sinceDay(at, now)}.`,
    ),
  }))
  part(
    waits?.emergencyPhones,
    "emergency numbers",
    ({ missing }) => missing.length > 0,
    (phones) => ({
      key: "emergency-phones",
      kind: "emergencyPhones",
      tone: "warning",
      title: "Emergency numbers are missing",
      detail: emergencyDetail(phones, town),
      action: "Add them",
      href: "/office-phone?show=emergency",
    }),
  )
  part(waits?.trackers, "trackers", some, (trackers) => ({
    key: "trackers",
    kind: "trackers",
    tone: "warning",
    title: trackersTitle(trackers),
    action: "Look",
    href: "/trackers",
    detail: oldest(
      trackers,
      (at) => `A tracker in a vehicle is silent or has no power. The alert is from ${fromWords(at, now)}.`,
      (at) => `The oldest is from ${fromWords(at, now)}.`,
    ),
  }))
  part(waits?.deletions, "account deletion", some, (deletions) => ({
    key: "deletions",
    kind: "deletions",
    title: deletionsTitle(deletions),
    ...deletionsLine(deletions, now),
    action: "Look",
    href: "/account-deletion",
  }))
  part(waits?.feedback, "messages", some, (feedback) => ({
    key: "feedback",
    kind: "feedback",
    tone: "neutral",
    title: feedbackTitle(feedback),
    detail: feedbackDetail(feedback, now),
    action: "Read",
    href: "/feedback?status=open",
  }))

  const what = listed(onePage(notChecked, "some"))
  const ordered: ToDo["lines"] = [
    ...red,
    ...(what
      ? [{ key: "not-checked", ask: "waits", tone: "warning", title: `Could not check: ${what}.`, what } as const]
      : []),
    ...yellow,
    ...lines,
  ].sort((a, b) => RANK[a.tone] - RANK[b.tone])

  const noSos = sosState === "ready" && !sos?.some(({ status }) => status !== "resolved")
  return {
    lines: ordered,
    nothing: [...(noSos ? ["SOS"] : []), ...(waitsState === "ready" ? onePage(nothing, "both") : [])],
    allClear: ordered.length === 0 && noSos && waitsState === "ready",
  }
}

/**
 * Both kinds of phone number stand on the page "Office phone", so together they
 * have one name. Empty is that page only when no number of both kinds is
 * missing. Not checked can be the emergency numbers alone: they are named then,
 * because the line about the office number is true.
 */
function onePage(names: readonly string[], when: "some" | "both"): string[] {
  const has = (name: string) => names.includes(name)
  const rest = names.filter((name) => name !== "office phone" && name !== "emergency numbers")
  if (has("office phone") && (when === "some" || has("emergency numbers"))) return ["office phone", ...rest]
  return when === "some" ? [...names] : rest
}

/** "Updated a moment ago", "Updated 3 minutes ago" */
export function updatedWords(readAt: Date, now: Date): string {
  const seconds = (now.getTime() - readAt.getTime()) / 1000
  return `Updated ${seconds < 90 ? "a moment ago" : agoWords(seconds)}`
}

// --- the numbers in the menu ---------------------------------------------------------------

export interface MenuNumber {
  count: number
  tone: "danger" | "warning"
  /** What the number counts: "2 reports from passengers are open". */
  label: string
}

/** By the address of the page. */
export type MenuNumbers = Readonly<Partial<Record<string, MenuNumber>>>

/** The two lines about phone numbers have none: they are no number of things. */
export function menuNumbers(waits: WaitsResponse | undefined, sos: { open: number; handling: number }): MenuNumbers {
  const numbers: Partial<Record<string, MenuNumber>> = {}
  const add = (address: string, count: number, tone: MenuNumber["tone"], label: string) => {
    if (count > 0) numbers[address] = { count, tone, label }
  }
  if (sos.open > 0) add("/sos", sos.open, "danger", `${sos.open} SOS not taken yet`)
  else add("/sos", sos.handling, "warning", `${sos.handling} SOS ${sos.handling === 1 ? "is" : "are"} not closed yet`)

  const { reports, rides, ejeep, applications, trackers, deletions, feedback } = waits ?? {}
  if (reports) add("/incidents", reports.count, "danger", reportsTitle(reports))
  if (rides) add("/trips", rides.count, "warning", ridesTitle(rides))
  if (ejeep) add("/loops", ejeep.problems.length, "warning", ejeepTitle(ejeep))
  if (applications) add("/drivers", applications.count, "warning", applicationsTitle(applications))
  if (trackers) add("/trackers", trackers.count, "warning", trackersTitle(trackers))
  if (deletions) {
    const late = deletionsLine(deletions, new Date(waits!.checkedAt)).tone === "danger"
    add("/account-deletion", deletions.count, late ? "danger" : "warning", deletionsTitle(deletions))
  }
  if (feedback) add("/feedback", feedback.count, "warning", feedbackTitle(feedback))
  return numbers
}

/** What waits behind a closed "More": all of these numbers together, red as soon as one of them is. */
export function numberBehind(numbers: MenuNumbers, addresses: readonly string[]): MenuNumber | null {
  const behind = addresses.flatMap((address) => numbers[address] ?? [])
  const count = behind.reduce((sum, one) => sum + one.count, 0)
  return count === 0
    ? null
    : {
        count,
        tone: behind.some(({ tone }) => tone === "danger") ? "danger" : "warning",
        label: count === 1 ? "1 thing waits here" : `${count} things wait here`,
      }
}

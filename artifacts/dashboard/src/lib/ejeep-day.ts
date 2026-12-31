/**
 * A day of the e-jeep in words, for its page and its windows: the state of each
 * trip, which trips a choice means, the message before it goes out, and what
 * was done. What may be done with a trip comes from the server (left, canCancel,
 * canEnd, comeBack). `now` is always the server's clock: office computers can be
 * minutes off. Pure, so it is tested without a browser.
 */
import {
  directionTown,
  manilaDatePlus,
  type CancelEjeepRunsResponse,
  type ChangeEjeepDriverResponse,
  type EjeepCancelReason,
  type EjeepDayResponse,
  type EjeepDayRun,
  type EjeepDriver,
  type EjeepDriverToCall,
  type EjeepPersonToCall,
  type EjeepSkippedRun,
  type EjeepTold,
  type EndEjeepRunResponse,
  type RestoreEjeepRunsResponse,
  type SwitchEjeepResponse,
} from "@workspace/api-client-react"
import { clock, dayWords, longDay, sinceWords, timeWords } from "./dates"
import { formatKm, isFullyMeasured } from "./distance"
import { tripName } from "./ejeep-problem"
import { REASON_WORDS, rideCannotGoOn, rideDoesNotCome, rideRunsAfterAll, rideRunsAgain, shortDay } from "./ejeep-words"
import { isValidDateParam, manilaToday } from "./shift-checks"
import { agoWords, callName, phoneWords, placeWords } from "./sos-words"
import type { StatusTone } from "./status-display"

type Trips = readonly EjeepDayRun[]

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
const sentences = (...parts: (string | false | null)[]) => parts.filter(Boolean).join(" ")
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`
const trips = (n: number) => `${n} ${n === 1 ? "trip" : "trips"}`
const sum = (list: Trips, of: "booked" | "tooLate" | "lost") => list.reduce((total, run) => total + run[of], 0)
const leavesAt = ({ departureAt }: { departureAt: string }) => Date.parse(departureAt)

// --- one trip ------------------------------------------------------------------

/** From here on a planned trip is called late. */
const LATE_MS = 5 * MINUTE_MS

export function tripState(run: EjeepDayRun, now: Date): { words: string; tone: StatusTone } {
  switch (run.state) {
    case "planned": {
      const late = now.getTime() - leavesAt(run)
      if (late < LATE_MS) return { words: "Planned", tone: "neutral" }
      return { words: agoWords(late / 1000).replace(/ago$/, "late"), tone: "warning" }
    }
    case "boarding":
      return { words: "Getting on", tone: "info" }
    case "on_route":
      return { words: "On the road", tone: "info" }
    case "completed":
      return { words: "Done", tone: "success" }
    case "ended_early":
      return { words: "Could not go on", tone: "danger" }
    case "not_left":
      return { words: "Did not leave", tone: "warning" }
    case "cancelled":
      return { words: "Cancelled", tone: "danger" }
  }
}

/** "The e-jeep is broken.", or who did it when no reason is saved. */
function whyWords({ state, cancelReason, cancelledBy }: EjeepDayRun): string {
  const reason = cancelReason !== null && cancelReason !== "other" && `${REASON_WORDS[cancelReason]}.`
  if (cancelledBy === "switch") return sentences("The e-jeep was switched off.", reason)
  if (reason) return reason
  // Trips from before this page: nobody noted who it was.
  if (cancelledBy === null) return ""
  return `The ${cancelledBy} ${state === "cancelled" ? "cancelled it" : "ended it on the way"}.`
}

/** "14 people rode, 14.2 km"; a dash in place of the number when nothing was measured. */
function rodeWords({ carried, distanceKm, distanceSource }: EjeepDayRun): string {
  const km = formatKm(distanceKm, distanceSource)
  return `${carried === 0 ? "Nobody" : people(carried)} rode, ${km.endsWith("km") ? km : `${km} km`}`
}

/** Nobody had ended the trip, so it could still be booked. */
const bookedTooLate = (n: number) => `${people(n)} booked it after it had arrived.`
const waitWords = (n: number) => `${n} ${n === 1 ? "waits" : "wait"} at a stop`
const notMarked = (n: number) => `${n === 1 ? "was" : "were"} not marked as on board`

/** Nobody has ended it for so long that nobody stands at a stop for it any more. */
const leftLongAgo = (run: EjeepDayRun, now: Date) =>
  Date.parse(run.startedAt ?? run.departureAt) + 2 * HOUR_MS <= now.getTime()

/** The line under "To Luna". */
export function tripLine(run: EjeepDayRun, now: Date): string {
  const { booked, onBoard, waiting, lost, free } = run
  switch (run.state) {
    case "planned":
      if (booked === 0) return "Nobody has booked yet"
      return `${booked} booked${free === null ? "" : `, ${free || "no"} ${free > 1 ? "places" : "place"} free`}`
    case "not_left":
      return booked === 0 ? "Nobody had booked" : `${booked} ${run.left ? "booked" : "had booked"}`
    case "boarding":
    case "on_route": {
      const rest = leftLongAgo(run, now) ? `${waiting} ${notMarked(waiting)}` : waitWords(waiting)
      return `${onBoard || "Nobody"} on board${waiting === 0 ? "" : `, ${rest}`}`
    }
    case "completed":
      return lost === 0 ? rodeWords(run) : `${rodeWords(run)}. ${bookedTooLate(lost)}`
    case "ended_early":
      return sentences(whyWords(run), `${rodeWords(run)}.`, lost > 0 && `${lost} still waited at a stop.`)
    case "cancelled":
      // Of a trip from before this page nobody knows how many had booked it either.
      return sentences(whyWords(run), run.cancelledBy !== null && `${lost || "Nobody"} had booked.`)
  }
}

/** The trip that the e-jeep drives now, also one that nobody ended on an earlier day. */
export function tripOnTheRoad({ runs, open }: Pick<EjeepDayResponse, "runs" | "open">): EjeepDayRun | null {
  return [...open, ...runs].find(({ state }) => state === "on_route") ?? null
}

/** Why something has to wait. */
export const onTheRoadWords = (run: EjeepDayRun, now: Date): string => `${capital(tripName(run, now))} is on the road.`

// --- the list of a day -----------------------------------------------------------

/** What is over and needs nobody any more. It is folded into one line, so that the next trip stands on top. */
export function earlierTrips(runs: Trips, now: Date): EjeepDayRun[] {
  return runs.filter(
    (run) =>
      leavesAt(run) < now.getTime() &&
      !run.left &&
      !run.canEnd &&
      run.comeBack === null &&
      run.toCall.length === 0 &&
      // Nobody started it, and people booked it: the office has to cancel it.
      !(run.canCancel && run.booked > 0),
  )
}

const ENDS = [
  ["completed", "done"],
  ["ended_early", "could not go on"],
  ["not_left", "did not leave"],
  ["cancelled", "cancelled"],
] as const

/** "Earlier today: 7 trips. 6 done, 1 cancelled." */
export function earlierWords(earlier: Trips): string {
  const ends = ENDS.map(([state, words]) => [earlier.filter((run) => run.state === state).length, words] as const)
  return `Earlier today: ${trips(earlier.length)}. ${ends
    .filter(([n]) => n > 0)
    .map(([n, words]) => `${n} ${words}`)
    .join(", ")}.`
}

/** "~70.7 km in 6 trips", or null when no trip of the day has ended. A "~" says that a part is missing. */
export function kilometres(runs: Trips): string | null {
  const driven = runs.filter(({ state }) => state === "completed" || state === "ended_early")
  if (driven.length === 0) return null
  const km = driven.reduce((total, run) => total + (run.distanceKm ?? 0), 0)
  const whole = driven.every(({ distanceSource }) => isFullyMeasured(distanceSource))
  return `${km === 0 && !whole ? "—" : `${whole ? "" : "~"}${km.toFixed(1)}`} km in ${trips(driven.length)}`
}

const noon = (date: string) => `${date}T12:00:00+08:00`

/** Today and the last day that can be booked, as the server says it. */
export type OpenDays = Pick<EjeepDayResponse, "today" | "lastDay">

/** The days as buttons: "Today", "Fri 1", "Sat 2", ... */
export function dayTabs({ today, lastDay }: OpenDays): { date: string; label: string }[] {
  const days = [{ date: today, label: "Today" }]
  for (let date = manilaDatePlus(today, 1); date <= lastDay; date = manilaDatePlus(date, 1)) {
    days.push({ date, label: `${longDay(noon(date)).slice(0, 3)} ${Number(date.slice(8))}` })
  }
  return days
}

/** The day in the address. When this page can't show it, it is today. */
export function openDay(asked: string | null, { today, lastDay }: OpenDays): string {
  return asked !== null && isValidDateParam(asked) && asked <= lastDay ? asked : today
}

/** "Saturday, 2 January", with the year when it is long ago. */
export function dayName(date: string, now: Date): string {
  return `${longDay(noon(date)).split(",")[0]}, ${dayWords(noon(date), now)}`
}

/** The server does not answer any more. `at`: the time in its last answer. */
export const oldWords = (at: string, now: Date): string =>
  `What you see is from ${timeWords(at, now)}. The page keeps trying.`

// --- which trips a choice means ----------------------------------------------------

/** Only this trip, this one and the next ones of its part of the day, or all that are left of the day. */
export type TripChoice = "trip" | "until" | "day"

/** Between two trips of the same part of the day there is no more than this. */
const SAME_PART_MS = 30 * MINUTE_MS

/** This trip and those after it, up to the next long break of the timetable. Cancelled ones belong to it too. */
function partFrom(runs: Trips, runId: number | null): Trips {
  const from = runs.findIndex(({ id }) => id === runId)
  if (from < 0) return []
  const end = runs.findIndex((run, n) => n > from && leavesAt(run) - leavesAt(runs[n - 1]!) > SAME_PART_MS)
  return runs.slice(from, end < 0 ? undefined : end)
}

/** `runId` is the trip somebody came from. It stays in every choice as long as it can be cancelled, also hours late. */
export function tripsOf(choice: TripChoice, runs: Trips, runId: number | null): EjeepDayRun[] {
  // The server says why this one can't be cancelled, so it is always sent.
  if (choice === "trip") return runs.filter(({ id }) => id === runId)
  if (choice === "day") return runs.filter((run) => run.left || (run.id === runId && run.canCancel))
  return partFrom(runs, runId).filter(({ canCancel }) => canCancel)
}

/** "12:30 PM": the last trip of the part of the day in which this one leaves. */
export const partEnd = (runs: Trips, runId: number): string => clock(partFrom(runs, runId).at(-1)?.departureAt)

/** Whether "this trip and the next ones until ..." means something else than the other choices: more than this trip, and not all that are left. */
export function hasPartOfDay(runs: Trips, runId: number | null): boolean {
  const part = tripsOf("until", runs, runId)
  const day = tripsOf("day", runs, runId)
  return part.length > 1 && (part.length !== day.length || part.some((run) => !day.includes(run)))
}

/** "9 trips, 23 people booked" */
export function countWords(chosen: Trips): string {
  if (chosen.length === 0) return "There is no trip to cancel."
  const booked = sum(chosen, "booked")
  return `${trips(chosen.length)}, ${booked === 0 ? "nobody" : people(booked)} booked`
}

/** "the trip", "9 trips", "16 trips on Sat, Jan 2": for a button, which names what it does. */
export function theTrips(chosen: Trips, now: Date): string {
  const [first] = chosen
  if (!first) return "the trips"
  const what = chosen.length === 1 ? "the trip" : trips(chosen.length)
  const today = manilaToday(now)
  if (first.serviceDate === today) return what
  return `${what} ${first.serviceDate < today ? "of" : "on"} ${shortDay(first.departureAt)}`
}

/** What people can take instead: "The next e-jeep to Luna leaves at 12:30 PM." */
export function nextTripWords(runs: Trips, runId: number, now: Date): string {
  const trip = runs.find(({ id }) => id === runId)
  if (!trip) return ""
  const later = runs.filter((run) => run.direction === trip.direction && leavesAt(run) > leavesAt(trip))
  const town = directionTown(trip.direction)
  // One that "did not leave" is not coming any more, although it still can.
  const next = later.find((run) => run.left && run.state !== "not_left")
  // It has left the first stop only: the others can still take it.
  const onTheRoad = later.find(({ state }) => state === "on_route")
  if (onTheRoad) {
    return sentences(
      `The ${clock(onTheRoad.departureAt)} e-jeep to ${town} is on the road.`,
      next !== undefined && `The next one leaves at ${clock(next.departureAt)}.`,
    )
  }
  if (next) return `The next e-jeep to ${town} leaves at ${clock(next.departureAt)}.`
  return `No later e-jeep to ${town} comes ${trip.serviceDate === manilaToday(now) ? "today" : "on that day"}.`
}

/** What the new driver takes over. */
export function leftTodayWords(runs: Trips, name: string): string {
  const left = tripsOf("day", runs, null)
  if (left.length === 0) return "No trip is left today."
  const one = left.length === 1
  const booked = sum(left, "booked")
  const it = one ? "it" : "them"
  return `${trips(left.length)} ${one ? "is" : "are"} left today, ${booked === 0 ? `nobody has booked ${it} yet` : `${people(booked)} booked ${it}`}. Only ${name} can drive ${it}.`
}

// --- the message, before it goes out --------------------------------------------------

/** A line of the grey box. `message`: word for word what stands on the phones. */
export interface Line {
  text: string
  message?: true
}

const message = ({ body }: { body: string }): Line => ({ text: body, message: true })
const CHOOSE_FIRST = "Choose a reason, then you see the message here."
const intro = (one: boolean) => (one ? "this message:" : "a message like this:")
const noneFor = (n: number) => `${n === 1 ? "this person gets" : "they get"} no message.`
/** The server counts those whom a message would not help any more (`tooLate`). On the same trip others can have booked later: they get one. */
const noMessage = (n: number): Line[] => (n === 0 ? [] : [{ text: `For ${people(n)} it is too late: ${noneFor(n)}` }])
const allTooLate = (n: number, one: boolean): Line[] => [
  {
    text: `${people(n)} booked. ${one ? "The trip" : "Their trips"} should have left more than an hour ago, so ${noneFor(n)}`,
  },
]

/** Somebody else was faster. Only a trip that was chosen for itself stays in the window then. */
export const isCancelled = (chosen: Trips): boolean => chosen.length === 1 && chosen[0]!.state === "cancelled"

/** `runs` are all trips of that day: when none of them is left, the message says so. */
export function cancelMessage(chosen: Trips, runs: Trips, reason: EjeepCancelReason | null, now: Date): Line[] {
  if (isCancelled(chosen)) return [{ text: "This trip is cancelled already." }]
  const [all, late] = [sum(chosen, "booked"), sum(chosen, "tooLate")]
  // Not "no message": the driver gets one, and so does who had booked before the trip was cancelled the first time.
  if (all === 0) return [{ text: "Nobody has booked." }]
  const said = `${people(all)} booked.`
  const one = chosen.length === 1
  const first = chosen.find((run) => run.booked > run.tooLate)
  if (!first) return allTooLate(all, one)
  if (!reason) return [{ text: `${said} ${CHOOSE_FIRST}` }]

  // One that is on the road still comes to the stops.
  const others = runs.some((run) => !chosen.includes(run) && (run.left || run.state === "on_route"))
  const read = (onBoard: boolean) =>
    message(rideDoesNotCome(first, reason, now, { onBoard, ...(!others && { none: "day" }) }))
  // The two read different words, and nobody knows on which side those are for whom it is too late.
  const both = first.waiting > 0 && first.waiting < first.booked
  if (one && both && late === 0) {
    return [
      { text: `${said} People who wait at a stop get this message:` },
      read(false),
      { text: "People who are on board already get this one:" },
      read(true),
    ]
  }
  const who = late === 0 ? "Everybody who booked gets" : `${all - late} of them ${all - late === 1 ? "gets" : "get"}`
  return [{ text: `${said} ${who} ${intro(one && !both)}` }, read(first.waiting === 0), ...noMessage(late)]
}

/** Somebody else was faster: none of them is cancelled any more. */
export const runAlready = (chosen: Trips): boolean => chosen.every(({ state }) => state !== "cancelled")

export function restoreMessage(chosen: Trips, now: Date): Line[] {
  if (runAlready(chosen))
    return [{ text: chosen.length === 1 ? "This trip runs already." : "These trips run already." }]
  const groups = [
    {
      rule: "People get their places back.",
      of: chosen.filter(({ comeBack }) => comeBack === "same_places"),
      read: rideRunsAfterAll,
    },
    {
      rule: "People must book again.",
      of: chosen.filter(({ comeBack }) => comeBack !== "same_places"),
      read: rideRunsAgain,
    },
  ].filter(({ of }) => sum(of, "lost") > 0)
  if (groups.length === 0) return [{ text: "Nobody had booked." }]
  return groups.flatMap(({ rule, of, read }) => [
    {
      text: `${groups.length > 1 ? `On ${trips(of.length)} ` : ""}${people(sum(of, "lost"))} had booked. ${rule} Everybody gets ${intro(of.length === 1)}`,
    },
    message(read(of.find(({ lost }) => lost > 0)!, now)),
  ])
}

/**
 * What the trips do that come back. One whose time is over does not leave by
 * itself: the driver has to look for it, because the app goes on to the next trip.
 */
export function runsWords(chosen: Trips, now: Date): string {
  const late = chosen.filter((run) => leavesAt(run) <= now.getTime())
  const onTime = chosen.length - late.length
  if (chosen.length === 1) {
    return onTime === 1
      ? "It then runs at its time, and people can book it."
      : `Its time was ${clock(late[0]!.departureAt)}. Please call the driver, so that it leaves now. In the app it stands under Details, Trips.`
  }
  if (late.length === 0) return "They then run at their times, and people can book them."
  return sentences(
    `${namesOf(late)} ${late.length === 1 ? "is" : "are"} late: please call the driver.`,
    `In the app ${late.length === 1 ? "it stands" : "they stand"} under Details, Trips.`,
    onTime > 0 &&
      (onTime === 1
        ? "The other one runs at its time, and people can book it."
        : "The others run at their times, and people can book them."),
  )
}

/** Under "The e-jeep has arrived". */
export const arrivedWords = ({ onBoard }: EjeepDayRun): string =>
  `${onBoard === 0 ? "Nobody" : people(onBoard)} ${onBoard > 1 ? "are" : "is"} on board. The trip counts as done.`

const stillWait = (waiting: number) => `${people(waiting)} still ${waiting === 1 ? "waits" : "wait"} at a stop`

/** As long after its start as the timetable gives it. */
const plannedEnd = (run: EjeepDayRun) =>
  Date.parse(run.startedAt ?? run.departureAt) + Date.parse(run.arrivalAt) - leavesAt(run)

/** They count as people who did not come. Who booked it when it had arrived already is told: the server works out when that was. */
export function arrivedMessage(run: EjeepDayRun, now: Date): Line[] {
  const { waiting } = run
  if (waiting === 0) return []
  const said = `${people(waiting)} ${notMarked(waiting)}`
  if (now.getTime() <= plannedEnd(run)) {
    return [{ text: `${said}${waiting === 1 ? " and gets" : ". They get"} no message.` }]
  }
  const lately = leftLongAgo(run, now) ? ", and in the last 2 hours," : ""
  return [{ text: `${said}. Only people who booked after the e-jeep had arrived${lately} get a message.` }]
}

/** Under "The e-jeep can't go on". */
export function cannotGoOnWords(run: EjeepDayRun, now: Date): string {
  const { waiting } = run
  if (waiting === 0) return "Nobody waits at a stop."
  if (leftLongAgo(run, now)) return `${people(waiting)} ${notMarked(waiting)}.`
  return `${stillWait(waiting)}${waiting === 1 ? " and gets a message." : ". They get a message."}`
}

/** When the e-jeep can't go on. */
export function endMessage(run: EjeepDayRun, reason: EjeepCancelReason | null, now: Date): Line[] {
  const { waiting } = run
  if (waiting === 0) return [{ text: "Nobody waits at a stop." }]
  if (leftLongAgo(run, now)) {
    return [
      {
        text: `${people(waiting)} ${notMarked(waiting)}. The trip left more than 2 hours ago: only people who booked in the last 2 hours get a message.`,
      },
    ]
  }
  const said = stillWait(waiting)
  if (!reason) return [{ text: `${said}. ${CHOOSE_FIRST}` }]
  return [
    { text: `${said} and ${waiting === 1 ? "gets" : "get"} this message:` },
    message(rideCannotGoOn(run, reason, now)),
  ]
}

export function switchOffMessage(
  { people: booked, tooLate, first }: EjeepDayResponse["coming"],
  reason: EjeepCancelReason | null,
  now: Date,
): Line[] {
  if (booked === 0 || !first)
    return tooLate === 0 ? [{ text: "Nobody has booked." }] : allTooLate(tooLate, tooLate === 1)
  const said = `${people(booked)} booked a trip that is still to come.`
  if (!reason) return [{ text: `${said} ${CHOOSE_FIRST}` }]
  const who = tooLate === 0 ? "Everybody who booked gets" : booked === 1 ? "This person gets" : "They get"
  return [
    { text: `${said} ${who} ${intro(false)}` },
    message(rideDoesNotCome(first, reason, now, { none: "off" })),
    ...noMessage(tooLate),
  ]
}

/** What comes back with the switch. The server counts it: the page knows the trips of one or two days, not of all. */
export function runAgainWords(count: number): string | null {
  if (count === 0) return null
  return sentences(
    `${trips(count)} that the switch cancelled ${count === 1 ? "runs" : "run"} again.`,
    "People who had booked get a message.",
    // The answer does not say when it was switched off, so this is the rule.
    "When the e-jeep was off for more than 15 minutes, they must book again.",
  )
}

/**
 * Whom to call about the trips that the switch brings back, because no message
 * reaches them: of today and of the open day, more days the page does not have.
 */
export function callAfterSwitch({
  today,
  day,
}: {
  today: EjeepDayResponse
  day: EjeepDayResponse
}): EjeepPersonToCall[] {
  const now = Date.parse(today.now)
  // As on the server: within 15 minutes after the cancel a trip comes back up to an hour after its time.
  const wasJustNow = ({ endedAt }: EjeepDayRun) => endedAt !== null && now - Date.parse(endedAt) < 15 * MINUTE_MS
  const runs = day.date === today.date ? today.runs : [...today.runs, ...day.runs]
  return runs
    .filter((run) => run.cancelledBy === "switch" && leavesAt(run) + (wasJustNow(run) ? HOUR_MS : 0) > now)
    .flatMap(({ toCall }) => toCall)
}

// --- the box that stays after an action -------------------------------------------------

/** Somebody to call, whom no message reaches. */
export interface Call {
  who: string
  phone: string | null
  about: string
}

/** What was done, in the numbers of the server's answer. */
export interface Done {
  /** Something was done: only then the box is green. */
  ok: boolean
  title: string
  text: string
  toCall: Call[]
  driver: { text: string; phone: string | null } | null
  /** After a breakdown: the trips that follow can't run either. */
  cancelNext?: true
}

/** `now` when they booked different trips: then each line names its trip, and its day when that is not today. */
export function callsOf(toCall: readonly EjeepPersonToCall[], now?: Date): Call[] {
  return toCall.map((person) => {
    const isToday = now && manilaToday(new Date(person.departureAt)) === manilaToday(now)
    const trip = `${clock(person.departureAt)} to ${directionTown(person.direction)}${isToday ? "" : ` on ${shortDay(person.departureAt)}`}`
    return {
      who: person.name?.trim() || "Name not known",
      phone: person.phone,
      about: `${now ? `${trip}, ` : ""}${people(person.people)}, stop: ${person.stop}`,
    }
  })
}

/** Who of these people hears it on the phone. Not "all of them": the sentence before it can speak of others too. */
function toldWords({ people: all, told, tooLate }: EjeepTold): string {
  const noPhone = all - told - tooLate
  const everybody = all === 2 ? "Both" : `All ${all}`
  if (all === 0) return ""
  if (tooLate === all) return "It is too late for a message."
  if (told === all)
    return all === 1 ? "This person gets the message on the phone." : `${everybody} get the message on their phone.`
  if (noPhone === all)
    return all === 1 ? "This person has no phone for messages." : `${everybody} have no phone for messages.`
  const parts = [
    told > 0 && `${told} of them ${told === 1 ? "gets the message on the phone" : "get the message on their phone"}`,
    noPhone > 0 && `${noPhone} ${noPhone === 1 ? "has" : "have"} no phone for messages`,
    tooLate > 0 && `for ${tooLate} it is too late`,
  ]
  return `${capital(parts.filter(Boolean).join(", "))}.`
}

function driverLine(driver: EjeepDriverToCall | null): Done["driver"] {
  if (!driver) return null
  const { phone, told } = driver
  if (phone)
    return {
      text: told ? "Please call the driver too:" : "The driver gets no message on the phone. Please call:",
      phone,
    }
  return {
    text: `The driver gets ${told ? "a message on the phone. No" : "no message on the phone, and no"} phone number is saved for this driver.`,
    phone: null,
  }
}

/** The press before had done it, only its answer got lost. The server tells nobody twice, so it has no numbers any more. */
const DONE_BEFORE = "It worked the first time."
/** Then nobody knows whether the driver's phone got the message. */
const callToo = ({ phone }: Named): Done["driver"] => (phone ? { text: "Please call the driver too:", phone } : null)

/** "The 11:30 AM trip", "The 11:30 AM and 12:00 PM trips", "4 trips" */
function namesOf(runs: Trips): string {
  if (runs.length > 3) return trips(runs.length)
  const times = runs.map(({ departureAt }) => clock(departureAt))
  return `The ${times.length > 1 ? `${times.slice(0, -1).join(", ")} and ` : ""}${times.at(-1)} ${times.length > 1 ? "trips" : "trip"}`
}

/** `shown` are the trips of the window: the answer only has their numbers. */
function skippedWords(skipped: readonly EjeepSkippedRun[], shown: Trips, cancelled: (names: string) => string): string {
  const SAID: Record<EjeepSkippedRun["why"], (names: string, one: boolean) => string> = {
    left: (names) => `${names} had left already.`,
    cancelled,
    done: (names, one) => `${names} ${one ? "was" : "were"} over already.`,
    past: (names) => `It is too late for ${lower(names)}.`,
    unknown: () => "",
  }
  const why = Object.keys(SAID) as EjeepSkippedRun["why"][]
  const known = why.map((reason) => {
    const runs = skipped.flatMap(({ id, why: said }) => (said === reason ? shown.filter((run) => run.id === id) : []))
    return runs.length > 0 && SAID[reason](namesOf(runs), runs.length === 1)
  })
  const missing = skipped.filter(
    ({ id, why: said }) => said === "unknown" || !shown.some((run) => run.id === id),
  ).length
  return sentences(...known, missing > 0 && `${trips(missing)} ${missing === 1 ? "was" : "were"} not found.`)
}

/** "The 11:30 AM trip to Luna is cancelled", "16 trips on Sat, Jan 2 are cancelled" */
function tripsAre(ids: readonly number[], shown: Trips, now: Date, one: string, many: string): string {
  const done = shown.filter(({ id }) => ids.includes(id))
  const [first] = done
  if (first && ids.length === 1) return `${capital(tripName(first, now))} ${one}`
  const other =
    first &&
    first.serviceDate !== manilaToday(now) &&
    done.every(({ serviceDate }) => serviceDate === first.serviceDate)
  return `${trips(ids.length)}${other ? ` on ${shortDay(first.departureAt)}` : ""} ${ids.length === 1 ? one : many}`
}

const hadBooked = (told: EjeepTold) =>
  sentences(`${told.people === 0 ? "Nobody" : people(told.people)} had booked.`, toldWords(told))

/** `shown` are the trips that the window named. */
export function cancelDone({ cancelled, skipped, told }: CancelEjeepRunsResponse, shown: Trips, now: Date): Done {
  const ok = cancelled.length > 0
  return {
    ok,
    title: ok ? tripsAre(cancelled, shown, now, "is cancelled", "are cancelled") : "No trip was cancelled",
    text: sentences(
      ok && hadBooked(told),
      skippedWords(skipped, shown, (names) => `The driver had cancelled ${lower(names)} already.`),
    ),
    toCall: callsOf(told.toCall, cancelled.length > 1 ? now : undefined),
    driver: driverLine(told.driver),
  }
}

/** "4 people have their places back, 2 must book again." */
function backWords(kept: number, told: EjeepTold): string {
  const again = told.people - kept
  if (told.people === 0) return "Nobody had booked."
  const places = kept > 0 && `${people(kept)} ${kept === 1 ? "has the place" : "have their places"} back`
  if (!places) return sentences(`${people(again)} must book again.`, toldWords(told))
  return sentences(`${places}${again > 0 ? `, ${again} must book again` : ""}.`, toldWords(told))
}

/** `again`: the press before got no answer. It is the driver as the window knew them then. */
export function restoreDone(
  { restored, skipped, keptPlaces, told }: RestoreEjeepRunsResponse,
  shown: Trips,
  now: Date,
  again: Named | null = null,
): Done {
  // The driver hears of every trip that comes back. Nobody was told: it ran already.
  const isNew = restored.length > 0 && told.driver !== null
  const before = restored.length > 0 && !isNew ? again : null
  const ok = isNew || before !== null
  return {
    ok,
    title:
      restored.length === 0
        ? "No trip was brought back"
        : tripsAre(restored, shown, now, ok ? "runs again" : "runs already", ok ? "run again" : "run already"),
    text: sentences(
      isNew ? backWords(keptPlaces, told) : before ? DONE_BEFORE : restored.length > 0 && "Nothing was changed.",
      skippedWords(skipped, shown, (names) => `${names} had left before it was cancelled.`),
    ),
    toCall: callsOf(
      before ? shown.flatMap(({ id, toCall }) => (restored.includes(id) ? toCall : [])) : told.toCall,
      restored.length > 1 ? now : undefined,
    ),
    driver: before ? callToo(before) : driverLine(told.driver),
  }
}

export function endDone({ endedEarly, carried, told }: EndEjeepRunResponse, run: EjeepDayRun, now: Date): Done {
  const waited = endedEarly
    ? told.people === 0
      ? "Nobody waited at a stop."
      : `${people(told.people)} ${leftLongAgo(run, now) ? notMarked(told.people) : "still waited at a stop"}.`
    : told.people > 0 && bookedTooLate(told.people)
  return {
    ok: true,
    title: `${capital(tripName(run, now))} ${endedEarly ? "could not go on" : "is done"}`,
    text: sentences(`${carried === 0 ? "Nobody" : people(carried)} rode.`, waited, toldWords(told)),
    toCall: callsOf(told.toCall),
    driver: driverLine(told.driver),
    ...(endedEarly && { cancelNext: true as const }),
  }
}

/** `again` as in `restoreDone`, with those who must be called once more. */
export function switchDone(
  { enabled, changed, trips: count, keptPlaces, told }: SwitchEjeepResponse,
  now: Date,
  again: (Named & { toCall?: readonly EjeepPersonToCall[] }) | null = null,
): Done {
  const before = changed ? null : again
  const ok = changed || before !== null
  const numbers =
    count > 0 &&
    sentences(
      `${trips(count)} ${enabled ? (count === 1 ? "runs again" : "run again") : count === 1 ? "is cancelled" : "are cancelled"}.`,
      enabled ? backWords(keptPlaces, told) : hadBooked(told),
    )
  const already = `The e-jeep was switched ${enabled ? "on" : "off"} already`
  return {
    ok,
    title: !ok ? already : enabled ? "Passengers can book the e-jeep again" : "The e-jeep is switched off",
    text: before
      ? sentences(DONE_BEFORE, !enabled && "Under each trip you see whom to call.")
      : sentences(!changed && "Nothing was changed.", numbers),
    toCall: callsOf(before?.toCall ?? told.toCall, now),
    driver: before ? callToo(before) : driverLine(told.driver),
  }
}

// --- the driver ----------------------------------------------------------------------------

type Named = { name: string | null; phone: string | null }

export const driverName = ({ name, phone }: Named): string =>
  name?.trim() || (phone ? `the driver with ${phoneWords(phone)}` : "the driver without a name")

/** "Nestor", or as much of the name as tells this driver from the others in the same window. */
export function nameAmong(driver: Named, others: readonly Named[]): string {
  const first = (one: Named) => (one.name?.trim() ? callName(one.name) : driverName(one))
  const withNumber = (one: Named) => `${driverName(one)}${one.phone ? ` (${phoneWords(one.phone)})` : ""}`
  const apart = [first, driverName].find((name) => others.every((other) => name(other) !== name(driver))) ?? withNumber
  return apart(driver)
}

/** What the office reads next while the e-jeep is off. The driver's phone says that nothing runs until then. */
export const switchOnWhen = (name: string): string =>
  `The e-jeep is still switched off. Switch it on when ${name} can start.`

/** `again`: the press before got no answer. It is the driver who had the e-jeep then. */
export function driverDone(
  { changed, driver, before }: ChangeEjeepDriverResponse,
  enabled: boolean,
  again: Named | null = null,
): Done {
  const title = `${capital(driverName(driver))} drives the e-jeep`
  const last = changed ? before : again
  if (!last) return { ok: false, title: `${title} already`, text: "Nothing was changed.", toCall: [], driver: null }
  const [next, other] = [nameAmong(driver, [last]), nameAmong(last, [driver])]
  const [reached, missed] = driver.told ? [next, other] : [other, next]
  return {
    ok: true,
    title: `${title} now`,
    text: sentences(
      !before
        ? DONE_BEFORE
        : driver.told && before.told
          ? "Both get a message on their phone."
          : driver.told || before.told
            ? `${capital(reached)} gets a message on the phone, ${missed} does not.`
            : "No message reaches their phones.",
      enabled
        ? `${capital(next)} ${driver.onDuty ? "is on duty already." : "must press “Start duty” in the app."}`
        : switchOnWhen(next),
    ),
    toCall: [
      {
        who: capital(driverName(driver)),
        phone: driver.phone,
        about: enabled ? "starts the trips now" : "has the e-jeep now",
      },
      { who: capital(driverName(last)), phone: last.phone, about: "can't start a trip any more" },
    ],
    driver: null,
  }
}

/** Why the server lets nobody start a trip. */
export const DRIVER_PROBLEM: Record<NonNullable<EjeepDriver["problem"]>, string> = {
  account_off: "This account is switched off, so nobody may drive the e-jeep.",
  not_approved: "This driver is not approved, so nobody may drive the e-jeep.",
  other_vehicle: "This driver is registered for another vehicle, so nobody may drive the e-jeep.",
}

/** "Benjie Siababa drives it now.", or why nobody may. */
export function driverNowWords(driver: EjeepDriver): string {
  const name = capital(driverName(driver))
  return driver.problem ? `${name} has the e-jeep now. ${DRIVER_PROBLEM[driver.problem]}` : `${name} drives it now.`
}

export function dutyWords({ onDutySince }: Pick<EjeepDriver, "onDutySince">, now: Date): string {
  return onDutySince ? `On duty since ${sinceWords(onDutySince, now)}` : "Not on duty"
}

/** As old as the server's own limit for "the e-jeep stands at the stop". */
const FRESH_S = 3 * 60

function seen({ at, near }: NonNullable<EjeepDayResponse["place"]>, now: Date) {
  const seconds = (now.getTime() - Date.parse(at)) / 1000
  const words = placeWords(near)
  return { ago: agoWords(seconds), old: seconds > FRESH_S, near: words && lower(words) }
}

/** About the driver's phone, for the window that ends a trip. */
export function phoneSeen({ place, driver }: Pick<EjeepDayResponse, "place" | "driver">, now: Date): string {
  if (place) {
    const { ago, near } = seen(place, now)
    return `The driver's phone was last seen ${ago}${near ? `, ${near}` : ""}.`
  }
  return driver.onDutySince
    ? "The driver is on duty, but the phone has not sent a place yet."
    : "The driver is not on duty, so nobody can see where the e-jeep is."
}

/** "The e-jeep is about 300 m west of Capitol, Luna, seen 1 minute ago."; null while no place is known. */
export function ejeepPlace(place: EjeepDayResponse["place"], now: Date): string | null {
  if (!place) return null
  const { ago, old, near } = seen(place, now)
  if (!near) return `The driver's phone was last seen ${ago}.`
  return old ? `The e-jeep was last seen ${ago}, ${near}.` : `The e-jeep is ${near}, seen ${ago}.`
}

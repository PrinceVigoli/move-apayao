/**
 * What people read on their phone when the office changes an e-jeep trip, word
 * for word as the server sends it (artifacts/api-server/src/lib/ejeep-words.ts):
 * the office sees the message before it goes out. The test compares both files.
 * Pure, so it is tested without a browser.
 */
import { directionTown, type EjeepCancelReason } from "@workspace/api-client-react"
import { clock, longDay } from "./dates"
import { manilaToday } from "./shift-checks"

export interface Message {
  title: string
  body: string
}

/** The part of a trip that names it. `departureAt` is an ISO time. */
export interface TripTime {
  departureAt: string
  direction: string
  serviceDate: string
}

/** What the office chooses from, in this order. */
export const REASON_WORDS: Record<EjeepCancelReason, string> = {
  broken: "The e-jeep is broken",
  weather: "Bad weather",
  road_closed: "The road is closed",
  no_driver: "No driver",
  holiday: "Holiday",
  other: "Another reason",
}

const REASON: Record<EjeepCancelReason, string> = {
  broken: "The e-jeep is broken.",
  weather: "The weather is too bad.",
  road_closed: "The road is closed.",
  no_driver: "There is no driver.",
  holiday: "It is a holiday.",
  other: "The office had to cancel it.",
}

const sentences = (...parts: (string | false | null)[]) => parts.filter(Boolean).join(" ")
const isToday = (trip: TripTime, now: Date) => trip.serviceDate === manilaToday(now)

/** "Thu, Dec 31" */
export function shortDay(at: string): string {
  const [weekday, date, month] = longDay(at).split(/,? /)
  return `${weekday!.slice(0, 3)}, ${month!.slice(0, 3)} ${date}`
}

/** "The 11:30 AM e-jeep to Luna", and " on Thu, Dec 31" when it is not today. */
const ride = (trip: TripTime, now: Date) =>
  `The ${clock(trip.departureAt)} e-jeep to ${directionTown(trip.direction)}${isToday(trip, now) ? "" : ` on ${shortDay(trip.departureAt)}`}`

/** `reason` is null when the driver did it. `none`: no trip of this day is left, or the e-jeep is switched off. */
export function rideDoesNotCome(
  trip: TripTime,
  reason: EjeepCancelReason | null,
  now: Date,
  { onBoard = false, none }: { onBoard?: boolean; none?: "day" | "off" } = {},
): Message {
  return {
    title: "E-jeep trip cancelled",
    body: sentences(
      `${ride(trip, now)} does not ${onBoard ? "leave" : "come"}.`,
      reason && REASON[reason],
      none === "off" && "The e-jeep does not run for some time.",
      none === "day" && (isToday(trip, now) ? "No more e-jeep trips today." : "No e-jeep comes on that day."),
    ),
  }
}

/** To those who still wait at a stop when the e-jeep broke down on the way. */
export function rideCannotGoOn(trip: TripTime, reason: EjeepCancelReason | null, now: Date): Message {
  return {
    title: "E-jeep trip can't go on",
    body: sentences(`${ride(trip, now)} can't go on.`, reason !== null && reason !== "other" && REASON[reason]),
  }
}

export const rideRunsAfterAll = (trip: TripTime, now: Date): Message => ({
  title: "E-jeep trip runs after all",
  body: `${ride(trip, now)} runs after all${Date.parse(trip.departureAt) <= now.getTime() ? ", but late" : ""}. Your place is still yours.`,
})

export const rideRunsAgain = (trip: TripTime, now: Date): Message => ({
  title: "E-jeep trip runs again",
  body: `${ride(trip, now)} runs again. Your old ticket does not count. Book again in the app.`,
})

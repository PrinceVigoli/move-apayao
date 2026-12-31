/**
 * What is wrong with the e-jeep, in words: for the yellow boxes of its page and
 * for the list of what waits, so that both say the same. Pure, so it is tested
 * without a browser. It says only what the system knows: when nobody pressed
 * Start, the e-jeep can be on the road all the same.
 */
import { directionTown, type EjeepProblem } from "@workspace/api-client-react"
import { clock, sinceWords } from "./dates"
import { shortDay } from "./ejeep-words"
import { manilaToday } from "./shift-checks"
import { agoWords } from "./sos-words"

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const sentences = (...parts: (string | false)[]) => parts.filter(Boolean).join(" ")
/** "6 people booked" */
const booked = (people: number) => `${people} ${people === 1 ? "person" : "people"} booked`
/** "12 minutes", "2 hours 5 minutes", counted like every "... ago" of these pages. */
const long = (minutes: number) => agoWords(minutes * 60).replace(/ ago$/, "")

/** On the page of the e-jeep "trip" is enough. On the others it can be any ride. */
type TripWord = "trip" | "e-jeep"

/** "the 11:30 AM trip to Luna"; of an earlier day "... of Wed, Dec 30", of a coming one "... on Sat, Jan 2". */
export function tripName(
  trip: { direction: string; departureAt: string; serviceDate: string },
  now: Date,
  word: TripWord = "trip",
): string {
  const today = manilaToday(now)
  const name = `the ${clock(trip.departureAt)} ${word} to ${directionTown(trip.direction)}`
  if (trip.serviceDate === today) return name
  return `${name} ${trip.serviceDate < today ? "of" : "on"} ${shortDay(trip.departureAt)}`
}

/** `word` is for the only title that does not name the e-jeep by itself. */
export function problemWords(
  problem: EjeepProblem,
  now: Date,
  word: TripWord = "trip",
): { title: string; detail: string } {
  const { people, more, startedAt } = problem
  const trip = tripName(problem, now)
  // Down to whole minutes, before the departure too: 18 minutes are left at 11:12:30, as the clock shows it.
  const late = Math.floor((now.getTime() - Date.parse(problem.departureAt)) / 60_000)

  switch (problem.kind) {
    case "not_left": {
      const name = tripName(problem, now, word)
      const [title, one, many] = problem.atFirstStop
        ? [`${capital(name)} has not left`, "has not left", "have not left"]
        : [`Nobody has started ${name}`, "was not started", "were not started"]
      return {
        title,
        detail: sentences(
          `${long(late)} late.`,
          `${booked(people)} it.`,
          more > 0 && `${more} more booked ${more === 1 ? `trip ${one}` : `trips ${many}`} either.`,
        ),
      }
    }
    case "not_on_duty": {
      const leaves =
        late > 0 ? `should have left ${long(late)} ago` : late < 0 ? `leaves in ${long(-late)}` : "leaves now"
      // Not how many more: the server counts only those of the next half hour here, and later ones can be booked too.
      return {
        title: "The e-jeep driver is not on duty",
        detail: sentences(`${capital(trip)} ${leaves}.`, `${booked(people)} it.`),
      }
    }
    case "nobody_may_drive":
      return {
        title: "Nobody may drive the e-jeep",
        detail: sentences(
          `${booked(people)} ${trip}.`,
          more > 0 && `${more} more ${more === 1 ? "trip is" : "trips are"} booked.`,
        ),
      }
    case "trip_open":
      return {
        title: `${capital(trip)} has not ended`,
        detail: startedAt
          ? `On the road since ${sinceWords(startedAt, now)}.`
          : "People were getting on, but nobody has started it.",
      }
  }
}

import assert from "node:assert/strict"
import test from "node:test"
import type { EjeepProblem } from "@workspace/api-client-react"
import { problemWords, tripName } from "./ejeep-problem"

// Thursday, 31 December 2026, 11:42 AM in Manila: the clock of the drawing the owner said yes to.
const NOW = new Date("2026-12-31T11:42:00+08:00")
const today = (time: string) => new Date(`2026-12-31T${time}:00+08:00`)
const trip = (time: string, direction: "to_asc" | "to_pudtol", serviceDate = "2026-12-31") => ({
  direction,
  departureAt: `${serviceDate}T${time}:00+08:00`,
  serviceDate,
})
const problem = (kind: EjeepProblem["kind"], change: Partial<EjeepProblem> = {}): EjeepProblem => ({
  kind,
  runId: 12,
  ...trip("11:30", "to_asc"),
  startedAt: null,
  people: 6,
  more: 0,
  atFirstStop: false,
  ...change,
})
/** "Title | detail" */
const read = (one: EjeepProblem, now = NOW) => {
  const { title, detail } = problemWords(one, now)
  return `${title} | ${detail}`
}

test("a trip has its time and its town, and its day only when that is not today", () => {
  assert.equal(tripName(trip("11:30", "to_asc"), NOW), "the 11:30 AM trip to Luna")
  assert.equal(tripName(trip("16:00", "to_pudtol"), NOW), "the 4:00 PM trip to Pudtol")
  assert.equal(tripName(trip("11:30", "to_asc", "2026-12-30"), NOW), "the 11:30 AM trip to Luna of Wed, Dec 30")
  assert.equal(tripName(trip("06:00", "to_pudtol", "2027-01-02"), NOW), "the 6:00 AM trip to Pudtol on Sat, Jan 2")
})

test("the day changes at midnight in Manila", () => {
  const last = trip("18:30", "to_pudtol")
  assert.equal(tripName(last, new Date("2026-12-30T23:59:59+08:00")), "the 6:30 PM trip to Pudtol on Thu, Dec 31")
  assert.equal(tripName(last, new Date("2026-12-31T00:00:00+08:00")), "the 6:30 PM trip to Pudtol")
  assert.equal(tripName(last, new Date("2026-12-31T23:59:59+08:00")), "the 6:30 PM trip to Pudtol")
  assert.equal(tripName(last, new Date("2027-01-01T00:00:00+08:00")), "the 6:30 PM trip to Pudtol of Thu, Dec 31")
})

test("a booked trip is late: 'has not left' only when the e-jeep is seen at the first stop", () => {
  assert.equal(
    read(problem("not_left", { atFirstStop: true })),
    "The 11:30 AM trip to Luna has not left | 12 minutes late. 6 people booked it.",
  )
  // The driver may have left and forgotten to press Start.
  assert.equal(
    read(problem("not_left")),
    "Nobody has started the 11:30 AM trip to Luna | 12 minutes late. 6 people booked it.",
  )
})

test("the other late trips are counted, and also of them nobody says more than is known", () => {
  const detail = (change: Partial<EjeepProblem>) => problemWords(problem("not_left", change), NOW).detail
  assert.equal(
    detail({ atFirstStop: true, more: 2 }),
    "12 minutes late. 6 people booked it. 2 more booked trips have not left either.",
  )
  assert.equal(
    detail({ atFirstStop: true, more: 1, people: 1 }),
    "12 minutes late. 1 person booked it. 1 more booked trip has not left either.",
  )
  assert.equal(detail({ more: 2 }), "12 minutes late. 6 people booked it. 2 more booked trips were not started either.")
  assert.equal(detail({ more: 1 }), "12 minutes late. 6 people booked it. 1 more booked trip was not started either.")
})

test("how late: whole minutes as on the clock, and hours when it is long", () => {
  const late = (now: Date) => problemWords(problem("not_left"), now).detail.replace(" 6 people booked it.", "")
  assert.deepEqual(
    ["11:40", "12:29", "12:30", "12:31", "13:30", "13:35"].map((time) => late(today(time))),
    [
      "10 minutes late.",
      "59 minutes late.",
      "1 hour late.",
      "1 hour 1 minute late.",
      "2 hours late.",
      "2 hours 5 minutes late.",
    ],
  )
  assert.equal(late(new Date("2026-12-31T11:42:59+08:00")), "12 minutes late.")
})

test("the driver is not on duty: before the time of the trip, at it and after it", () => {
  assert.equal(
    read(problem("not_on_duty"), today("11:12")),
    "The e-jeep driver is not on duty | The 11:30 AM trip to Luna leaves in 18 minutes. 6 people booked it.",
  )
  const leaves = (time: string) =>
    problemWords(problem("not_on_duty", { people: 1 }), new Date(`2026-12-31T${time}+08:00`)).detail
  assert.deepEqual(["11:12:30", "11:29:00", "11:29:59", "11:30:00", "11:30:59", "11:31:00", "11:33:00"].map(leaves), [
    "The 11:30 AM trip to Luna leaves in 18 minutes. 1 person booked it.",
    "The 11:30 AM trip to Luna leaves in 1 minute. 1 person booked it.",
    "The 11:30 AM trip to Luna leaves in 1 minute. 1 person booked it.",
    "The 11:30 AM trip to Luna leaves now. 1 person booked it.",
    "The 11:30 AM trip to Luna leaves now. 1 person booked it.",
    "The 11:30 AM trip to Luna should have left 1 minute ago. 1 person booked it.",
    "The 11:30 AM trip to Luna should have left 3 minutes ago. 1 person booked it.",
  ])
  // The server counts only the trips of the next half hour here. Later ones can be booked all the same.
  assert.equal(
    problemWords(problem("not_on_duty", { more: 1 }), today("11:33")).detail,
    "The 11:30 AM trip to Luna should have left 3 minutes ago. 6 people booked it.",
  )
})

test("nobody may drive: the first booked trip with its day, and how many more", () => {
  assert.equal(
    read(problem("nobody_may_drive")),
    "Nobody may drive the e-jeep | 6 people booked the 11:30 AM trip to Luna.",
  )
  const detail = (change: Partial<EjeepProblem>) => problemWords(problem("nobody_may_drive", change), NOW).detail
  assert.equal(detail({ more: 3 }), "6 people booked the 11:30 AM trip to Luna. 3 more trips are booked.")
  assert.equal(
    detail({ people: 1, more: 1, ...trip("16:00", "to_pudtol", "2027-01-02") }),
    "1 person booked the 4:00 PM trip to Pudtol on Sat, Jan 2. 1 more trip is booked.",
  )
})

test("a trip that nobody ended: since when it is on the road, or that nobody has started it", () => {
  const open = { ...trip("11:00", "to_pudtol"), startedAt: "2026-12-31T11:04:00+08:00" }
  assert.equal(
    read(problem("trip_open", open)),
    "The 11:00 AM trip to Pudtol has not ended | On the road since 11:04 AM.",
  )
  assert.equal(
    read(problem("trip_open", { ...open, startedAt: null })),
    "The 11:00 AM trip to Pudtol has not ended | People were getting on, but nobody has started it.",
  )
  const yesterday = { ...trip("11:00", "to_pudtol", "2026-12-30"), startedAt: "2026-12-30T11:04:00+08:00" }
  assert.equal(
    read(problem("trip_open", yesterday)),
    "The 11:00 AM trip to Pudtol of Wed, Dec 30 has not ended | On the road since yesterday, 11:04 AM.",
  )
})

test("only normal blanks: a narrow one before PM can't be searched or copied", () => {
  for (const kind of ["not_left", "not_on_duty", "nobody_may_drive", "trip_open"] as const) {
    assert.doesNotMatch(read(problem(kind, { more: 2, startedAt: "2026-12-30T11:04:00+08:00" })), /[^\x20-\x7e]/)
  }
})

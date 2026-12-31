import assert from "node:assert/strict"
import test from "node:test"
import { EjeepCancelReason } from "@workspace/api-client-react"
import { REASON_WORDS, rideCannotGoOn, rideDoesNotCome, rideRunsAfterAll, rideRunsAgain, shortDay } from "./ejeep-words"

/** What really goes to the phones. It is loaded by URL because it is outside this package. */
const server = await import(new URL("../../../api-server/src/lib/ejeep-words.ts", import.meta.url).href)

// Thursday, 31 December 2026, 11:42 AM in Manila.
const NOW = new Date("2026-12-31T11:42:00+08:00")
const REASONS = [...Object.values(EjeepCancelReason), null]
const trip = (at: string, direction: string) => ({
  departureAt: new Date(at).toISOString(),
  direction,
  serviceDate: at.slice(0, 10),
})
/** Both ways; today, a coming day, a past one, and the first and the last minute of today. */
const TRIPS = ["to_asc", "to_pudtol"].flatMap((direction) =>
  [
    "2026-12-31T11:30:00+08:00",
    "2027-01-02T16:00:00+08:00",
    "2026-12-30T18:30:00+08:00",
    "2026-12-31T00:00:00+08:00",
    "2026-12-31T23:59:00+08:00",
  ].map((at) => trip(at, direction)),
)
/** The same trip as the server has it. */
const there = (one: (typeof TRIPS)[number]) => ({ ...one, departureAt: new Date(one.departureAt) })

test("a cancelled trip: the office reads exactly what the people get", () => {
  let compared = 0
  for (const one of TRIPS) {
    for (const reason of REASONS) {
      for (const onBoard of [false, true]) {
        for (const none of [undefined, "day", "off"] as const) {
          const about = { onBoard, none }
          assert.deepEqual(rideDoesNotCome(one, reason, NOW, about), server.rideDoesNotCome(there(one), reason, NOW, about))
          compared += 1
        }
      }
    }
  }
  assert.equal(compared, 10 * 7 * 2 * 3)
  assert.deepEqual(rideDoesNotCome(TRIPS[0]!, "broken", NOW), {
    title: "E-jeep trip cancelled",
    body: "The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken.",
  })
  assert.equal(
    rideDoesNotCome(TRIPS[6]!, "weather", NOW, { none: "day" }).body,
    "The 4:00 PM e-jeep to Pudtol on Sat, Jan 2 does not come. The weather is too bad. No e-jeep comes on that day.",
  )
})

test("a trip that can't go on, that runs after all, or that runs again: also these word for word", () => {
  for (const one of TRIPS) {
    for (const reason of REASONS) {
      assert.deepEqual(rideCannotGoOn(one, reason, NOW), server.rideCannotGoOn(there(one), reason, NOW))
    }
    assert.deepEqual(rideRunsAfterAll(one, NOW), server.rideRunsAfterAll(there(one), NOW))
    assert.deepEqual(rideRunsAgain(one, NOW), server.rideRunsAgain(there(one), NOW))
  }
  assert.equal(rideCannotGoOn(TRIPS[5]!, "broken", NOW).body, "The 11:30 AM e-jeep to Pudtol can't go on. The e-jeep is broken.")
  assert.equal(
    rideRunsAfterAll(TRIPS[0]!, NOW).body,
    "The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours.",
  )
  assert.equal(
    rideRunsAfterAll(TRIPS[1]!, NOW).body,
    "The 4:00 PM e-jeep to Luna on Sat, Jan 2 runs after all. Your place is still yours.",
  )
})

test("at midnight in Manila today becomes another day, here and there", () => {
  const last = trip("2026-12-31T18:30:00+08:00", "to_asc")
  for (const now of [new Date("2026-12-31T23:59:59+08:00"), new Date("2027-01-01T00:00:00+08:00")]) {
    assert.deepEqual(rideDoesNotCome(last, "other", now, { none: "day" }), server.rideDoesNotCome(there(last), "other", now, { none: "day" }))
  }
})

test("six reasons, in the order and the words of the drawing", () => {
  assert.deepEqual(Object.entries(REASON_WORDS), [
    ["broken", "The e-jeep is broken"],
    ["weather", "Bad weather"],
    ["road_closed", "The road is closed"],
    ["no_driver", "No driver"],
    ["holiday", "Holiday"],
    ["other", "Another reason"],
  ])
})

test("a day as the messages write it", () => {
  assert.equal(shortDay("2026-12-31T11:30:00+08:00"), "Thu, Dec 31")
  assert.equal(shortDay("2027-01-02T00:00:00+08:00"), "Sat, Jan 2")
})

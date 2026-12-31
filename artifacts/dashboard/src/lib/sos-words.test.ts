import assert from "node:assert/strict"
import test from "node:test"
import type { AdminSos } from "@workspace/api-client-react"
import { SOS_NOW, aHelpNumber, aPlace, anSos, closedSos, fromOlderServer, takenSos } from "../test-support/sos"
import {
  CLOSING_WORDS,
  agoWords,
  callName,
  closedWords,
  exactWords,
  helpNumbers,
  lastPlaceWords,
  phoneWords,
  placeAge,
  placeLine,
  placeToCopy,
  placeWords,
  rideWords,
  serverNow,
  sosFrom,
  sosTown,
  townDoubt,
  takenWords,
  trailWords,
  vehicleWords,
} from "./sos-words"

const tumog = { name: "Tumog", municipality: "Luna", distanceM: 1_840, direction: "southwest" } as const
const NOW = new Date(SOS_NOW)

test("the place in words: near, in metres, in kilometres, or nothing", () => {
  assert.equal(placeWords(tumog), "About 1.8 km southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 0 }), "Near Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 150 }), "Near Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 151, direction: "north" }), "About 150 m north of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 460 }), "About 450 m southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 974 }), "About 950 m southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 980 }), "About 1.0 km southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 5_000 }), "About 5.0 km southwest of Tumog, Luna")
  assert.equal(placeWords(null), null)
  assert.equal(placeWords(undefined), null)
})

test("the copied place: words, numbers, map link and the time of it, each on its own line", () => {
  const numbers = "18.30980, 121.36600\nhttps://www.google.com/maps?q=18.3098,121.366"
  const words = "About 1.8 km southwest of Tumog, Luna"
  assert.equal(placeToCopy(aPlace(), NOW), `${words}\n${numbers}\nThe phone sent this place at 6:06 PM.`)
  assert.equal(placeToCopy(aPlace({ near: null }), NOW), `${numbers}\nThe phone sent this place at 6:06 PM.`)
  // Who reads the message must not take a place of yesterday for the present one.
  assert.match(placeToCopy(aPlace({ capturedAt: "2026-12-27T08:02:00Z" }), NOW), /\nThe phone sent this place on 27 Dec 2026, 4:02 PM\.$/)
  assert.equal(placeToCopy(aPlace({ capturedAt: null }), NOW), `${words}\n${numbers}`)
})

test("the place in one line: an old one is called old before it is read", () => {
  const words = "About 1.8 km southwest of Tumog, Luna"
  assert.equal(placeLine(aPlace(), 0), words)
  assert.equal(placeLine(aPlace({ ageSeconds: 7_500, stale: true }), 0), `Old place, from 2 hours 5 minutes ago: ${words}`)
  assert.equal(placeLine(aPlace(), 101), `Old place, from 2 minutes ago: ${words}`, "the server is away")
  assert.equal(placeLine(aPlace({ ageSeconds: null, stale: true }), 0), `Old place: ${words}`)
  for (const none of [null, undefined, aPlace({ near: null }), {}]) assert.equal(placeLine(none, 0), null)
})

test("how old the place is; after 2 minutes the page calls it old", () => {
  assert.deepEqual(placeAge(aPlace(), 0), { text: "The phone sent this place 20 seconds ago.", old: false })
  assert.deepEqual(placeAge(aPlace({ ageSeconds: 7_200, stale: true }), 0), {
    text: "This place is old: the phone sent it 2 hours ago.",
    old: true,
  })
  // The server is away: the age goes on, so nobody reads "20 seconds ago" for minutes.
  assert.deepEqual(placeAge(aPlace(), 45), { text: "The phone sent this place 1 minute ago.", old: false })
  assert.deepEqual(placeAge(aPlace(), 101), { text: "This place is old: the phone sent it 2 minutes ago.", old: true })
  assert.deepEqual(placeAge(aPlace({ ageSeconds: null, stale: true }), 0), {
    text: "It is not known when the phone sent this place.",
    old: true,
  })
})

test("a time that has passed, in words", () => {
  for (const [seconds, words] of [
    [-5, "just now"],
    [9, "just now"],
    [10, "10 seconds ago"],
    [59, "50 seconds ago"],
    [60, "1 minute ago"],
    [150, "2 minutes ago"],
    [3_600, "1 hour ago"],
    [3_660, "1 hour 1 minute ago"],
    [7_500, "2 hours 5 minutes ago"],
    [86_399, "23 hours 59 minutes ago"],
    [86_400, "1 day ago"],
    [3 * 86_400 + 5, "3 days ago"],
  ] as const) assert.equal(agoWords(seconds), words, String(seconds))
})

test("the last place of a closed SOS has its time and is not called old", () => {
  assert.equal(lastPlaceWords(aPlace(), NOW), "This is the last place the phone sent: Today, 6:06 PM.")
  assert.equal(lastPlaceWords(aPlace({ capturedAt: null }), NOW), "This is the last place the phone sent.")
})

test("how exact the place is", () => {
  assert.equal(exactWords(12.4), "exact to about 12 m")
  assert.equal(exactWords(0.2), "exact to about 1 m")
  assert.equal(exactWords(1_540), "exact to about 1.5 km")
  for (const unknown of [null, undefined, -1, Number.NaN]) assert.equal(exactWords(unknown), null)
})

test("the way of the phone: how many places since when", () => {
  const point = (capturedAt: string) => ({ capturedAt, lat: 18.3, lon: 121.3, accuracyM: null })
  assert.equal(trailWords([], NOW), null)
  assert.equal(trailWords([point("2026-12-28T10:05:00Z")], NOW), null, "one place is no way")
  assert.equal(
    trailWords([point("2026-12-28T10:05:00Z"), point("2026-12-28T10:05:30Z"), point("2026-12-28T10:06:00Z")], NOW),
    "The phone sent 3 places since 6:05 PM.",
  )
  assert.equal(
    trailWords([point("2026-12-27T10:05:00Z"), point("2026-12-28T10:06:00Z")], NOW),
    "The phone sent 2 places since 27 Dec 2026, 6:05 PM.",
  )
})

test("the vehicle: service and plate, or what is known of them", () => {
  assert.equal(vehicleWords(anSos()), "C-trike CT-122")
  assert.equal(vehicleWords(anSos({ service: "ejeep", plate: "NAA 1234" })), "E-jeep NAA 1234")
  assert.equal(vehicleWords(anSos({ service: "etrike", plate: null })), "E-trike, no plate saved")
  assert.equal(vehicleWords(anSos({ service: null })), "CT-122")
  assert.equal(vehicleWords(anSos({ service: null, plate: "  " })), "No plate saved")
  assert.equal(vehicleWords(fromOlderServer(anSos())), "CT-122")
})

test("a trip: who is on board, who may already be on board, and that it has ended", () => {
  assert.equal(rideWords(anSos()), "Trip #410 with 3 people, ordered by Carla Bangayan")
  assert.equal(rideWords(anSos({ orderedBy: null })), "Trip #410 with 3 people")
  assert.equal(rideWords(anSos({ people: { count: 1, state: "on_board" } })), "Trip #410 with 1 person, ordered by Carla Bangayan")
  assert.equal(
    rideWords(anSos({ people: { count: 3, state: "not_picked_up" } })),
    "Trip #410 for 3 people, ordered by Carla Bangayan. In the system the trip has not started yet, but they can already be on board.",
  )
  assert.equal(
    rideWords(anSos({ people: { count: 1, state: "not_picked_up" }, orderedBy: null })),
    "Trip #410 for 1 person. In the system the trip has not started yet, but this person can already be on board.",
  )
  assert.equal(rideWords(anSos({ people: { count: 3, state: "ended" } })), "Trip #410 with 3 people. The trip has ended.")
})

test("the other rides, and never an empty vehicle when the system only does not know", () => {
  const none = { trip: null, orderedBy: null, people: null } satisfies Partial<AdminSos>
  const walkUp = { ...none, walkUp: { id: 5, status: "in_progress" } }
  assert.equal(rideWords(anSos({ ...walkUp, people: { count: 2, state: "on_board" } })), "A ride from the road with 2 people")
  assert.equal(
    rideWords(anSos({ ...walkUp, people: { count: 1, state: "ended" } })),
    "A ride from the road with 1 person. The ride has ended.",
  )

  const ejeep = { ...none, service: "ejeep" as const, run: { id: 12, unitLabel: null, status: "on_route" } }
  assert.equal(
    rideWords(anSos({ ...ejeep, people: { count: 7, state: "on_board" } })),
    "E-jeep trip #12 with 7 people, as the driver marked them",
  )
  assert.equal(
    rideWords(anSos({ ...ejeep, people: { count: 0, state: "on_board" } })),
    "E-jeep trip #12. The driver has marked nobody as on board.",
  )

  assert.equal(rideWords(anSos({ ...none, service: "etrike" })), "The system does not know who is on board of an e-trike.")
  assert.equal(rideWords(anSos(none)), "No ride in the system. Somebody can still be on board.")
})

test("an e-jeep trip that is over still says how many people were in it", () => {
  const run = { id: 12, unitLabel: null, status: "completed" }
  const ended = (count: number) => rideWords(anSos({ trip: null, orderedBy: null, service: "ejeep", run, people: { count, state: "ended" } }))
  assert.equal(ended(14), "E-jeep trip #12 with 14 people. The trip has ended.")
  assert.equal(ended(1), "E-jeep trip #12 with 1 person. The trip has ended.")
  assert.equal(ended(0), "E-jeep trip #12. The driver had marked nobody as on board. The trip has ended.")
})

test("a ride whose people the system does not know says so", () => {
  // The trip has another driver by now, or an older server does not count them.
  assert.equal(rideWords(anSos({ people: null })), "Trip #410. The system does not know who is on board.")
  assert.equal(rideWords(fromOlderServer(anSos())), "Trip #410. The system does not know who is on board.")
  const run = { id: 12, unitLabel: null, status: "completed" }
  assert.equal(rideWords(anSos({ trip: null, people: null, run })), "E-jeep trip #12. The system does not know who is on board.")
  assert.equal(
    rideWords(anSos({ trip: null, people: null, walkUp: { id: 5, status: "in_progress" } })),
    "A ride from the road. The system does not know who is on board.",
  )
  assert.equal(rideWords(fromOlderServer(anSos({ trip: null }))), "No ride in the system. Somebody can still be on board.")
})

test("the page says when it is not sure that the phone is in the town of the numbers", () => {
  assert.equal(townDoubt(anSos(), "Luna", 0), null)
  assert.equal(
    townDoubt(anSos({ latestLocation: null }), "Luna", 0),
    "It is not known in which town Wilma is. The numbers below are for Luna, the driver's own town.",
  )
  assert.match(townDoubt(anSos({ latestLocation: aPlace({ near: null }) }), "Luna", 0)!, /^It is not known in which town/)
  const old = anSos({ latestLocation: aPlace({ ageSeconds: 7_200, stale: true, near: { ...tumog, municipality: "Pudtol" } }) })
  assert.equal(townDoubt(old, "Pudtol", 0), "The place is old. The numbers below are for Pudtol, where the phone was then.")
  assert.match(townDoubt(anSos(), "Luna", 200)!, /^The place is old\./, "the server is away")
  // Somebody has chosen the town, or there is none to doubt.
  assert.equal(townDoubt(old, "Luna", 0), null)
  assert.equal(townDoubt(anSos({ latestLocation: null }), "province", 0), null)
})

test("the town of the numbers: where the phone is, else the driver's town", () => {
  const elsewhere = aPlace({ near: { ...tumog, municipality: "Pudtol" } })
  assert.equal(sosTown(anSos({ latestLocation: elsewhere })), "Pudtol")
  assert.equal(sosTown(anSos({ latestLocation: aPlace({ near: null }) })), "Luna")
  assert.equal(sosTown(anSos({ latestLocation: null })), "Luna")
  assert.equal(sosTown(fromOlderServer(anSos())), "Luna")
  const driver = { ...anSos().driver, municipality: null }
  assert.equal(sosTown(anSos({ latestLocation: null, driver })), null)
  assert.equal(sosTown(anSos({ latestLocation: null, driver: { ...driver, municipality: "Tuguegarao" } })), null, "not one of our towns")
})

test("police, rescue team and hospital of the town; the province's number where the town has none", () => {
  const list = [
    aHelpNumber("Luna", "police", "09170002201"),
    aHelpNumber("Luna", "rescue", null),
    aHelpNumber("province", "police", "09170009901"),
    aHelpNumber("province", "rescue", "09170009902"),
    aHelpNumber("Pudtol", "hospital", "09170003303"),
  ]
  assert.deepEqual(helpNumbers(list, "Luna"), [
    { kind: "police", label: "Police of Luna", phone: "09170002201" },
    { kind: "rescue", label: "Rescue team of the province", phone: "09170009902" },
    { kind: "hospital", label: "Hospital of Luna", phone: null },
  ])
  assert.deepEqual(helpNumbers(list, null), [
    { kind: "police", label: "Police of the province", phone: "09170009901" },
    { kind: "rescue", label: "Rescue team of the province", phone: "09170009902" },
    { kind: "hospital", label: "Hospital of the province", phone: null },
  ])
  assert.deepEqual(helpNumbers(list, "province"), helpNumbers(list, null))
  assert.deepEqual(helpNumbers([], "Santa Marcela").map((row) => [row.label, row.phone]), [
    ["Police of Santa Marcela", null],
    ["Rescue team of Santa Marcela", null],
    ["Hospital of Santa Marcela", null],
  ])
})

test("numbers are written with blanks, also those saved with +63", () => {
  assert.equal(phoneWords("09170001109"), "0917 000 1109")
  assert.equal(phoneWords("+639170001109"), "0917 000 1109")
  assert.equal(phoneWords("911"), "911")
  assert.equal(phoneWords("+15551234567"), "+15551234567", "a number from another country stays as it is")
})

test("the driver's name in a sentence and in the title", () => {
  assert.equal(callName("Wilma Accad"), "Wilma")
  assert.equal(callName("  Ma. Teresa Cruz "), "Ma. Teresa")
  assert.equal(callName("Ma."), "Ma.")
  assert.equal(callName("Wilma"), "Wilma")
  assert.equal(callName("Juan Cruz, Jr."), "Juan Cruz, Jr.", "with a comma nobody can say which part is the first name")
  for (const nobody of [null, undefined, "", "   "]) assert.equal(callName(nobody), "the driver")
  assert.equal(sosFrom("Wilma Accad"), "SOS from Wilma Accad")
  assert.equal(sosFrom(null), "SOS from a driver")
})

test("who took it and when", () => {
  assert.equal(takenWords(takenSos(), NOW), "Rosa Tamayo took it at 6:07 PM.")
  assert.equal(takenWords(takenSos({ acknowledgedAt: "2026-12-27T10:07:00Z" }), NOW), "Rosa Tamayo took it on 27 Dec 2026, 6:07 PM.")
  assert.equal(takenWords(takenSos({ acknowledgedAt: null }), NOW), "Rosa Tamayo took it.")
  assert.equal(takenWords(takenSos({ acknowledgedBy: { id: "x", name: null } }), NOW), "An admin took it at 6:07 PM.")
  assert.equal(takenWords(anSos(), NOW), null)
  // Closed before anybody took it.
  assert.equal(takenWords(closedSos({ acknowledgedBy: null, acknowledgedAt: null }), NOW), null)
})

test("who closed it and when", () => {
  assert.equal(closedWords(closedSos(), NOW), "Rosa Tamayo closed it at 6:20 PM.")
  assert.equal(closedWords(closedSos({ resolvedBy: { id: "x", name: null } }), NOW), "An admin closed it at 6:20 PM.")
  assert.equal(
    closedWords(closedSos({ cancelledByReporter: true, resolvedBy: { id: "driver-1", name: "Wilma Accad" } }), NOW),
    "The driver ended it at 6:20 PM: \"I'm safe\".",
  )
  assert.equal(closedWords(fromOlderServer(closedSos()), NOW), "It was closed at 6:20 PM.", "it is not known by whom")
  assert.equal(closedWords(closedSos({ resolvedAt: null }), NOW), "Rosa Tamayo closed it.")
})

test("how it ended, in the words of the question", () => {
  assert.deepEqual(CLOSING_WORDS, {
    help_came: "Help came",
    driver_safe: "The driver is safe",
    false_alarm: "False alarm",
    other: "Something else",
  })
})

test("the page counts on the server's clock: an office computer can be minutes off", () => {
  const readAt = Date.parse("2026-12-28T10:12:00Z") // this computer is 5 minutes fast
  const list = { serverTime: "2026-12-28T10:07:00Z" }
  assert.equal(new Date(serverNow(list, readAt, readAt + 30_000)).toISOString(), "2026-12-28T10:07:30.000Z")
  assert.equal(serverNow(undefined, 0, SOS_NOW), SOS_NOW, "nothing read yet: the computer's own clock")
})

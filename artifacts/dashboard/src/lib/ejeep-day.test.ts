import assert from "node:assert/strict"
import test from "node:test"
import type { EjeepCancelReason, EjeepDayRun } from "@workspace/api-client-react"
import {
  BENJIE,
  EJEEP_NOW,
  MARIA,
  NESTOR,
  NOBODY_TOLD,
  TODAY,
  aTrip,
  anEjeepDay,
  bookedTrip,
  cancelledTrip,
  doneTrip,
  roadTrip,
  todaysTrips,
  toldSix,
  tripsOn,
} from "../test-support/ejeep"
import {
  arrivedMessage,
  arrivedWords,
  callAfterSwitch,
  callsOf,
  cancelDone,
  cancelMessage,
  cannotGoOnWords,
  countWords,
  dayName,
  dayTabs,
  driverDone,
  driverName,
  driverNowWords,
  dutyWords,
  earlierTrips,
  earlierWords,
  ejeepPlace,
  endDone,
  endMessage,
  hasPartOfDay,
  kilometres,
  leftTodayWords,
  nameAmong,
  nextTripWords,
  onTheRoadWords,
  openDay,
  partEnd,
  phoneSeen,
  restoreDone,
  restoreMessage,
  runAgainWords,
  runsWords,
  switchDone,
  switchOffMessage,
  theTrips,
  tripLine,
  tripOnTheRoad,
  tripState,
  tripsOf,
  type Line,
} from "./ejeep-day"

const NOW = new Date(EJEEP_NOW)
const at = (time: string) => new Date(`2026-12-31T${time}+08:00`)
const hours = (trips: readonly EjeepDayRun[]) =>
  trips.map(({ departureAt }) => new Date(Date.parse(departureAt) + 8 * 3_600_000).toISOString().slice(11, 16))
const text = (lines: readonly Line[]) => lines.map((line) => (line.message ? `"${line.text}"` : line.text))

// --- one trip ---------------------------------------------------------------------------

test("a planned trip is late from the fifth minute on, in the words of the yellow box", () => {
  const trip = bookedTrip("11:30", 6)
  const words = (time: string) => tripState(trip, at(time))
  assert.deepEqual(words("11:12:00"), { words: "Planned", tone: "neutral" })
  assert.deepEqual(words("11:34:59"), { words: "Planned", tone: "neutral" })
  assert.deepEqual(words("11:35:00"), { words: "5 minutes late", tone: "warning" })
  assert.deepEqual(words("11:42:59"), { words: "12 minutes late", tone: "warning" })
  assert.deepEqual(
    ["12:29:59", "12:30:00", "13:35:00"].map((time) => words(time).words),
    ["59 minutes late", "1 hour late", "2 hours 5 minutes late"],
  )
})

test("the other states of a trip, as the server says them", () => {
  const states = ["boarding", "on_route", "completed", "ended_early", "not_left", "cancelled"] as const
  assert.deepEqual(
    states.map((state) => Object.values(tripState(aTrip("11:30", { state }), at("15:00:00")))),
    [
      ["Getting on", "info"],
      ["On the road", "info"],
      ["Done", "success"],
      ["Could not go on", "danger"],
      ["Did not leave", "warning"],
      ["Cancelled", "danger"],
    ],
  )
})

test("the second line: who booked and how many places are free", () => {
  const line = (booked: number, over: Partial<EjeepDayRun> = {}) => tripLine(bookedTrip("11:30", booked, over), NOW)
  assert.equal(line(6), "6 booked, 23 places free")
  assert.equal(line(0), "Nobody has booked yet")
  assert.equal(line(28), "28 booked, 1 place free")
  assert.equal(line(29), "29 booked, no place free")
  // It can't be booked any more. The six still wait until it is an hour late.
  assert.equal(line(6, { state: "not_left", free: null }), "6 booked")
  assert.equal(line(6, { state: "not_left", free: null, left: false }), "6 had booked")
  assert.equal(line(0, { state: "not_left", left: false }), "Nobody had booked")
})

test("the second line under way and after it: who rode, and the kilometres with their ~ and dash", () => {
  const line = (run: EjeepDayRun, now = NOW) => tripLine(run, now)
  assert.equal(line(roadTrip()), "14 on board, 3 wait at a stop")
  assert.equal(line(roadTrip({ waiting: 1 })), "14 on board, 1 waits at a stop")
  assert.equal(line(roadTrip({ waiting: 0 })), "14 on board")
  assert.equal(line(aTrip("11:30", { state: "boarding", booked: 6, waiting: 6 })), "Nobody on board, 6 wait at a stop")
  // It left at 11:04 AM and nobody has ended it: after two hours nobody stands at a stop any more.
  assert.equal(line(roadTrip(), at("13:03:59")), "14 on board, 3 wait at a stop")
  assert.deepEqual(
    [0, 1, 3].map((waiting) => line(roadTrip({ waiting }), at("13:04:00"))),
    ["14 on board", "14 on board, 1 was not marked as on board", "14 on board, 3 were not marked as on board"],
  )
  assert.equal(line(doneTrip("08:00", 14, 14.2, "gps")), "14 people rode, 14.2 km")
  assert.equal(line(doneTrip("08:00", 1, 9.13, "gps_partial")), "1 person rode, ~9.1 km")
  assert.equal(line(doneTrip("08:00", 0, null, "no_gps")), "Nobody rode, — km")
  // Nobody had ended it, so others could still book it. The office may have to call them.
  assert.equal(
    line(doneTrip("08:00", 14, 14.2, "gps", { lost: 2 })),
    "14 people rode, 14.2 km. 2 people booked it after it had arrived.",
  )
})

test("the second line of a cancelled trip says why, or who did it", () => {
  const line = (over: Partial<EjeepDayRun>) => tripLine(cancelledTrip("11:30", 6, over), NOW)
  assert.equal(line({}), "The e-jeep is broken. 6 had booked.")
  assert.equal(line({ cancelReason: "weather", lost: 0 }), "Bad weather. Nobody had booked.")
  assert.equal(line({ cancelReason: "other" }), "The office cancelled it. 6 had booked.")
  assert.equal(line({ cancelReason: null, cancelledBy: "driver" }), "The driver cancelled it. 6 had booked.")
  assert.equal(
    line({ cancelReason: "no_driver", cancelledBy: "switch" }),
    "The e-jeep was switched off. No driver. 6 had booked.",
  )
  assert.equal(line({ cancelReason: "other", cancelledBy: "switch" }), "The e-jeep was switched off. 6 had booked.")
  // From before the office could cancel: nobody noted who did it, and nobody counted who had booked.
  assert.equal(line({ cancelReason: null, cancelledBy: null, lost: 0 }), "")
})

test("the second line of a trip that broke down on the way", () => {
  const early = (over: Partial<EjeepDayRun>) =>
    tripLine(
      doneTrip("11:00", 14, 6.3, "gps", {
        state: "ended_early",
        cancelReason: "broken",
        cancelledBy: "office",
        lost: 3,
        ...over,
      }),
      NOW,
    )
  assert.equal(early({}), "The e-jeep is broken. 14 people rode, 6.3 km. 3 still waited at a stop.")
  assert.equal(
    early({ cancelReason: null, cancelledBy: "driver", lost: 0 }),
    "The driver ended it on the way. 14 people rode, 6.3 km.",
  )
  assert.equal(
    early({ cancelReason: "other", lost: 1 }),
    "The office ended it on the way. 14 people rode, 6.3 km. 1 still waited at a stop.",
  )
})

// --- the list of a day --------------------------------------------------------------------

test("what is over is folded into one line, and nothing that still needs somebody", () => {
  const trips = todaysTrips()
  const folded = earlierTrips(trips, NOW)
  assert.deepEqual(hours(folded), ["06:00", "06:30", "07:00", "07:30", "08:00", "08:30", "11:00"])
  assert.equal(earlierWords(folded), "Earlier today: 7 trips. 6 done, 1 cancelled.")

  const still = [
    cancelledTrip("06:00", 2, { comeBack: "same_places" }),
    cancelledTrip("06:30", 2, { toCall: [{ ...MARIA, runId: 102 }] }),
    bookedTrip("07:00", 3, { state: "not_left", left: false }),
    roadTrip(),
    // Late, but it can still leave, also when nobody has booked it.
    aTrip("11:30"),
    // Cancelled by the driver, but its time has not come: it is not "earlier".
    cancelledTrip("16:00", 0),
  ]
  assert.deepEqual(earlierTrips(still, NOW), [])
  assert.deepEqual(hours(earlierTrips([aTrip("06:00", { state: "not_left", left: false }), ...still], NOW)), ["06:00"])
})

test("the folded line with one trip, and with every way a trip can end", () => {
  assert.equal(earlierWords([doneTrip("06:00", 1, 14, "gps")]), "Earlier today: 1 trip. 1 done.")
  const each = (["cancelled", "not_left", "ended_early", "completed"] as const).map((state) =>
    aTrip("06:00", { state }),
  )
  assert.equal(earlierWords(each), "Earlier today: 4 trips. 1 done, 1 could not go on, 1 did not leave, 1 cancelled.")
})

test("the kilometres of the day: a ~ as soon as one trip was not measured all the way", () => {
  assert.equal(kilometres(todaysTrips()), "~70.7 km in 6 trips")
  assert.equal(kilometres([doneTrip("06:00", 9, 14.2, "gps")]), "14.2 km in 1 trip")
  assert.equal(
    kilometres([doneTrip("06:00", 9, 14.2, "gps"), doneTrip("06:30", 4, 6.3, "gps", { state: "ended_early" })]),
    "20.5 km in 2 trips",
  )
  assert.equal(kilometres([doneTrip("06:00", 9, null, "no_gps")]), "— km in 1 trip")
  assert.equal(kilometres([aTrip("06:00"), cancelledTrip("06:30", 3)]), null)
  assert.equal(kilometres([]), null)
})

test("the days as buttons, also over the end of the year: up to the last one that the server lets people book", () => {
  const days = anEjeepDay()
  assert.deepEqual(
    dayTabs(days).map(({ label }) => label),
    ["Today", "Fri 1", "Sat 2", "Sun 3", "Mon 4", "Tue 5", "Wed 6"],
  )
  assert.deepEqual(
    dayTabs({ ...days, lastDay: "2027-01-02" }).map(({ date }) => date),
    ["2026-12-31", "2027-01-01", "2027-01-02"],
  )
  assert.deepEqual(
    dayTabs({ ...days, lastDay: TODAY }).map(({ label }) => label),
    ["Today"],
  )
})

test("the day in the address: a real day up to the last one that can be booked, else today", () => {
  const days = anEjeepDay()
  for (const day of ["2027-01-02", "2027-01-06", "2026-12-30", "2025-02-28", TODAY])
    assert.equal(openDay(day, days), day)
  for (const day of [null, "", "2027-01-07", "2027-02-30", "tomorrow"]) assert.equal(openDay(day, days), TODAY)
  assert.equal(openDay("2027-01-03", { ...days, lastDay: "2027-01-02" }), TODAY)
})

test("a day by its name", () => {
  assert.equal(dayName("2027-01-02", NOW), "Saturday, 2 January")
  assert.equal(dayName("2025-12-24", NOW), "Wednesday, 24 December 2025")
})

// --- which trips a choice means -----------------------------------------------------------

test("a choice means these trips and no others", () => {
  const trips = todaysTrips()
  assert.deepEqual(hours(tripsOf("trip", trips, 108)), ["11:30"])
  assert.deepEqual(hours(tripsOf("until", trips, 108)), ["11:30", "12:00", "12:30"])
  assert.deepEqual(hours(tripsOf("day", trips, 108)), [
    "11:30",
    "12:00",
    "12:30",
    "16:00",
    "16:30",
    "17:00",
    "17:30",
    "18:00",
    "18:30",
  ])
  assert.equal(countWords(tripsOf("day", trips, null)), "9 trips, 23 people booked")
  assert.equal(countWords(tripsOf("until", trips, 108)), "3 trips, 19 people booked")
})

test("the numbers of a choice: 0, 1 and many", () => {
  assert.equal(countWords([]), "There is no trip to cancel.")
  assert.equal(countWords([bookedTrip("11:30", 1)]), "1 trip, 1 person booked")
  assert.equal(countWords(tripsOn("2027-01-02")), "16 trips, nobody booked")
  assert.equal(countWords(tripsOn("2027-01-02", { "16:00": 4 })), "16 trips, 4 people booked")
})

test("a button names what it does, with the day when it is not today", () => {
  assert.equal(theTrips([], NOW), "the trips")
  assert.equal(theTrips([bookedTrip("11:30", 6)], NOW), "the trip")
  assert.equal(theTrips(todaysTrips().slice(7), NOW), "9 trips")
  assert.equal(theTrips(tripsOn("2027-01-02"), NOW), "16 trips on Sat, Jan 2")
  assert.equal(theTrips([aTrip("18:30", { serviceDate: "2026-12-30" })], NOW), "the trip of Wed, Dec 30")
})

test("a trip that is hours late stays in every choice of somebody who came from it", () => {
  const trips = [
    bookedTrip("06:00", 2, { state: "not_left", left: false }),
    doneTrip("06:30", 1, 14, "gps"),
    aTrip("07:00", { state: "not_left", left: false }),
    bookedTrip("11:30", 6),
  ]
  assert.deepEqual(hours(tripsOf("until", trips, 101)), ["06:00", "07:00"])
  assert.deepEqual(hours(tripsOf("day", trips, 101)), ["06:00", "11:30"])
  // Without coming from it, it is not left today.
  assert.deepEqual(hours(tripsOf("day", trips, null)), ["11:30"])
  // Somebody else cancelled it while the window was open.
  const taken = [cancelledTrip("06:00", 2), ...trips.slice(1)]
  assert.deepEqual([hours(tripsOf("until", taken, 101)), hours(tripsOf("day", taken, 101))], [["07:00"], ["11:30"]])
})

test("what can't be cancelled is never in a choice for several trips", () => {
  const trips = [
    roadTrip(),
    bookedTrip("11:30", 6),
    cancelledTrip("12:00", 3),
    doneTrip("12:30", 1, 14, "gps"),
    aTrip("16:00"),
  ]
  assert.deepEqual(hours(tripsOf("until", trips, 108)), ["11:30"])
  assert.deepEqual(hours(tripsOf("day", trips, null)), ["11:30", "16:00"])
  // The one trip is sent all the same: the server says why it can't be cancelled.
  assert.deepEqual(hours(tripsOf("trip", trips, 107)), ["11:00"])
})

test("a part of the day ends where the next trip leaves more than 30 minutes later", () => {
  const trips = todaysTrips()
  const end = (hour: string) => partEnd(trips, aTrip(hour).id)
  assert.deepEqual(["06:00", "08:30", "11:30", "12:30", "16:00", "18:30"].map(end), [
    "8:30 AM",
    "8:30 AM",
    "12:30 PM",
    "12:30 PM",
    "6:30 PM",
    "6:30 PM",
  ])
  // To the minute: half an hour later is the same part, a minute more is a break.
  const after = (minutes: number) => [
    aTrip("11:30"),
    aTrip("12:00", { departureAt: new Date(at("11:30:00").getTime() + minutes * 60_000).toISOString() }),
  ]
  assert.deepEqual(
    [30, 31].map((minutes) => partEnd(after(minutes), 108)),
    ["12:00 PM", "11:30 AM"],
  )
  // Cancelled trips belong to the timetable too.
  assert.equal(
    partEnd([bookedTrip("11:30", 1), cancelledTrip("12:00", 0), cancelledTrip("12:30", 0), aTrip("16:00")], 108),
    "12:30 PM",
  )
})

test("'this trip and the next ones until 12:30 PM' only when it means something else than the other choices", () => {
  const trips = todaysTrips()
  const offered = (hour: string, day = trips) => hasPartOfDay(day, aTrip(hour).id)
  assert.equal(offered("11:30"), true)
  assert.equal(offered("12:30"), false, "the last of its part: only this trip")
  assert.equal(offered("16:00"), true, "not the trips before the long break")
  assert.equal(offered("16:00", tripsOn(TODAY)), true, "a storm comes in the afternoon")
  // Before 4:00 PM only the afternoon is left: the first trip means all that are left, the second one does not.
  const afternoon = [...trips.slice(0, 7), ...trips.slice(10)]
  assert.deepEqual(
    ["16:00", "16:30", "18:30"].map((hour) => offered(hour, afternoon)),
    [false, true, false],
  )
  assert.equal(
    offered("11:30", [bookedTrip("11:30", 1), cancelledTrip("12:00", 0), aTrip("16:00")]),
    false,
    "the next ones are cancelled already",
  )
  assert.equal(hasPartOfDay(trips, null), false)
})

test("whom to call after switching on: of the trips that the server brings back", () => {
  const minutesAgo = (minutes: number) => new Date(EJEEP_NOW - minutes * 60_000).toISOString()
  const off = (time: string, name: string, minutes: number) =>
    cancelledTrip(time, 1, { cancelledBy: "switch", endedAt: minutesAgo(minutes), toCall: [{ ...MARIA, name }] })
  // It is 11:42 AM.
  const names = (...runs: EjeepDayRun[]) => {
    const today = anEjeepDay({ enabled: false, runs })
    return callAfterSwitch({ today, day: today }).map(({ name }) => name)
  }
  assert.deepEqual(names(off("11:30", "Rosa", 14), off("12:00", "Ador", 14)), ["Rosa", "Ador"], "a late one too")
  assert.deepEqual(
    names(off("11:30", "Rosa", 15), off("12:00", "Ador", 15)),
    ["Ador"],
    "after 15 minutes it stays cancelled",
  )
  assert.deepEqual(names(off("08:30", "Rosa", 5)), [], "more than an hour late it stays cancelled")
  assert.deepEqual(names({ ...off("12:00", "Ador", 5), cancelledBy: "office" }), [], "the office had cancelled it")
})

test("the next e-jeep the same way", () => {
  const trips = todaysTrips()
  assert.equal(nextTripWords(trips, 108, NOW), "The next e-jeep to Luna leaves at 12:30 PM.")
  assert.equal(nextTripWords(trips, 109, NOW), "The next e-jeep to Pudtol leaves at 4:00 PM.")
  assert.equal(nextTripWords(trips, 116, NOW), "No later e-jeep to Luna comes today.")
  assert.equal(
    nextTripWords([bookedTrip("11:30", 6), cancelledTrip("12:30", 2), aTrip("16:30")], 108, NOW),
    "The next e-jeep to Luna leaves at 4:30 PM.",
  )
  assert.equal(nextTripWords(tripsOn("2027-01-02"), 216, NOW), "No later e-jeep to Luna comes on that day.")
  // From 20 minutes on it is not coming any more: nobody can book it, and the driver's app has gone on to the next one.
  const at1230 = (state: EjeepDayRun["state"]) =>
    nextTripWords([bookedTrip("11:30", 6), aTrip("12:30", { state }), aTrip("16:30")], 108, at("12:51:00"))
  assert.equal(at1230("planned"), "The next e-jeep to Luna leaves at 12:30 PM.")
  assert.equal(at1230("not_left"), "The next e-jeep to Luna leaves at 4:30 PM.")
})

test("the e-jeep has left for a later trip: it still comes to those who wait for the one before", () => {
  const forgotten = bookedTrip("17:30", 3, { state: "not_left", left: false })
  const last = aTrip("18:30", { state: "on_route", left: false })
  const at1835 = (...trips: EjeepDayRun[]) => nextTripWords([forgotten, ...trips], forgotten.id, at("18:35:00"))
  assert.equal(at1835(last), "The 6:30 PM e-jeep to Luna is on the road.")
  const at1235 = [bookedTrip("11:30", 6), aTrip("12:30", { state: "on_route", left: false }), aTrip("16:30")]
  assert.equal(
    nextTripWords(at1235, 108, at("12:35:00")),
    "The 12:30 PM e-jeep to Luna is on the road. The next one leaves at 4:30 PM.",
  )
  assert.equal(at1835({ ...last, state: "completed" }), "No later e-jeep to Luna comes today.")
  assert.equal(at1835({ ...last, direction: "to_pudtol" }), "No later e-jeep to Luna comes today.")
})

// --- the message, before it goes out -------------------------------------------------------

test("one trip: the message that everybody gets", () => {
  const trips = todaysTrips()
  const shown = (reason: EjeepCancelReason | null, trip = trips[7]!, day = trips) =>
    text(cancelMessage([trip], day, reason, NOW))
  assert.deepEqual(shown("broken"), [
    "6 people booked. Everybody who booked gets this message:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken."',
  ])
  assert.deepEqual(shown(null), ["6 people booked. Choose a reason, then you see the message here."])
  assert.deepEqual(shown("broken", aTrip("16:00")), ["Nobody has booked."])
  assert.deepEqual(shown(null, aTrip("16:00")), ["Nobody has booked."])
  assert.deepEqual(shown("broken", bookedTrip("12:00", 1)).slice(0, 1), [
    "1 person booked. Everybody who booked gets this message:",
  ])
})

test("somebody else has cancelled the trip while its window was open: the window does not promise a message", () => {
  const trip = cancelledTrip("11:30", 6)
  for (const reason of ["broken", null] as const) {
    assert.deepEqual(text(cancelMessage([trip], [trip, aTrip("12:00")], reason, NOW)), [
      "This trip is cancelled already.",
    ])
  }
})

test("one trip while people get on: who sits in it reads something else than who waits", () => {
  const trip = aTrip("11:30", { state: "boarding", booked: 6, waiting: 2, onBoard: 4 })
  const day = [trip, aTrip("12:00")]
  assert.deepEqual(text(cancelMessage([trip], day, "broken", NOW)), [
    "6 people booked. People who wait at a stop get this message:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken."',
    "People who are on board already get this one:",
    '"The 11:30 AM e-jeep to Luna does not leave. The e-jeep is broken."',
  ])
  const all = { ...trip, waiting: 0, onBoard: 6 }
  assert.deepEqual(text(cancelMessage([all], [all, aTrip("12:00")], "broken", NOW)), [
    "6 people booked. Everybody who booked gets this message:",
    '"The 11:30 AM e-jeep to Luna does not leave. The e-jeep is broken."',
  ])
})

test("several trips: a message like this, of the first trip that somebody booked", () => {
  const day = tripsOn("2027-01-02", { "16:00": 4 })
  assert.deepEqual(text(cancelMessage(tripsOf("day", day, null), day, "weather", NOW)), [
    "4 people booked. Everybody who booked gets a message like this:",
    '"The 4:00 PM e-jeep to Pudtol on Sat, Jan 2 does not come. The weather is too bad. No e-jeep comes on that day."',
  ])
  const today = todaysTrips()
  assert.deepEqual(text(cancelMessage(tripsOf("until", today, 108), today, "broken", NOW)), [
    "19 people booked. Everybody who booked gets a message like this:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken."',
  ])
})

test("the last sentence comes only when no e-jeep of that day is left, and one on the road still is", () => {
  const last = bookedTrip("18:30", 2)
  const message = (day: EjeepDayRun[]) => text(cancelMessage([last], day, "other", at("18:20:00")))[1]
  const without = '"The 6:30 PM e-jeep to Luna does not come. The office had to cancel it."'
  const withIt = '"The 6:30 PM e-jeep to Luna does not come. The office had to cancel it. No more e-jeep trips today."'
  assert.equal(message([doneTrip("18:00", 3, 14, "gps"), last]), withIt)
  assert.equal(message([roadTrip(), last]), without)
  assert.equal(message([aTrip("18:00"), last]), without)
  assert.equal(message([aTrip("06:00", { state: "not_left", left: false }), last]), withIt)
})

test("one trip, and a message would come too late: for everybody, or only for those who booked long ago", () => {
  const shown = (trip: EjeepDayRun, reason: EjeepCancelReason | null = "broken") =>
    text(cancelMessage([trip], [trip, aTrip("16:00")], reason, at("12:55:00")))
  const nobody = ["6 people booked. The trip should have left more than an hour ago, so they get no message."]
  assert.deepEqual(shown(bookedTrip("11:30", 6, { tooLate: 6 })), nobody)
  assert.deepEqual(shown(bookedTrip("11:30", 6, { tooLate: 6 }), null), nobody)
  assert.deepEqual(shown(bookedTrip("11:30", 1, { tooLate: 1 })), [
    "1 person booked. The trip should have left more than an hour ago, so this person gets no message.",
  ])

  // The others booked it a moment ago: they still wait.
  assert.deepEqual(shown(bookedTrip("11:30", 4, { tooLate: 3 })), [
    "4 people booked. 1 of them gets this message:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken."',
    "For 3 people it is too late: they get no message.",
  ])
  const most = shown(bookedTrip("11:30", 4, { tooLate: 1 }))
  assert.deepEqual(
    [most[0], most[2]],
    ["4 people booked. 3 of them get this message:", "For 1 person it is too late: this person gets no message."],
  )
  // Nobody knows whether those in time sit in it already: then their message says "does not leave".
  assert.deepEqual(shown(aTrip("11:30", { state: "boarding", booked: 6, waiting: 2, onBoard: 4, tooLate: 5 })), [
    "6 people booked. 1 of them gets a message like this:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken."',
    "For 5 people it is too late: they get no message.",
  ])
})

test("several trips, and for some of them a message would come too late", () => {
  const day = [bookedTrip("06:00", 2, { state: "not_left", left: false, tooLate: 2 }), bookedTrip("11:30", 6)]
  assert.deepEqual(text(cancelMessage(day, day, "broken", NOW)), [
    "8 people booked. 6 of them get a message like this:",
    '"The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken. No more e-jeep trips today."',
    "For 2 people it is too late: they get no message.",
  ])
  const single = [day[0]!, bookedTrip("11:30", 1)]
  assert.equal(
    text(cancelMessage(single, single, "broken", NOW))[0],
    "3 people booked. 1 of them gets a message like this:",
  )
  const early = [day[0]!, bookedTrip("06:30", 1, { state: "not_left", left: false, tooLate: 1 })]
  assert.deepEqual(text(cancelMessage(early, early, "broken", NOW)), [
    "3 people booked. Their trips should have left more than an hour ago, so they get no message.",
  ])
  // Somebody booked the first one a moment ago: then it is the example.
  const both = [bookedTrip("11:00", 3, { tooLate: 2 }), bookedTrip("11:30", 6)]
  assert.deepEqual(text(cancelMessage(both, [...both, aTrip("16:00")], "broken", at("12:05:00"))), [
    "9 people booked. 7 of them get a message like this:",
    '"The 11:00 AM e-jeep to Pudtol does not come. The e-jeep is broken."',
    "For 2 people it is too late: they get no message.",
  ])
})

test("what a trip does that comes back: at its time, or not by itself when its time is over", () => {
  const [late, next, last] = [cancelledTrip("11:30", 6), cancelledTrip("12:00", 2), cancelledTrip("12:30", 0)]
  assert.equal(runsWords([late], at("11:29:59")), "It then runs at its time, and people can book it.")
  assert.equal(
    runsWords([late], at("11:30:00")),
    "Its time was 11:30 AM. Please call the driver, so that it leaves now. In the app it stands under Details, Trips.",
  )
  assert.equal(runsWords([late, next], at("11:29:59")), "They then run at their times, and people can book them.")
  assert.equal(
    runsWords([late, next], NOW),
    "The 11:30 AM trip is late: please call the driver. In the app it stands under Details, Trips. The other one runs at its time, and people can book it.",
  )
  assert.equal(
    runsWords([late, next, last], NOW),
    "The 11:30 AM trip is late: please call the driver. In the app it stands under Details, Trips. The others run at their times, and people can book them.",
  )
  assert.equal(
    runsWords([cancelledTrip("11:00", 1), late], at("11:50:00")),
    "The 11:00 AM and 11:30 AM trips are late: please call the driver. In the app they stand under Details, Trips.",
  )
})

test("bringing a trip back: the places too, or people must book again", () => {
  const shown = (...trips: EjeepDayRun[]) => text(restoreMessage(trips, NOW))
  assert.deepEqual(shown(cancelledTrip("11:30", 6, { comeBack: "same_places" })), [
    "6 people had booked. People get their places back. Everybody gets this message:",
    '"The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours."',
  ])
  assert.deepEqual(shown(cancelledTrip("12:00", 1, { comeBack: "book_again" })), [
    "1 person had booked. People must book again. Everybody gets this message:",
    '"The 12:00 PM e-jeep to Pudtol runs again. Your old ticket does not count. Book again in the app."',
  ])
  assert.deepEqual(shown(cancelledTrip("12:00", 0, { comeBack: "book_again" })), ["Nobody had booked."])
})

test("somebody else has brought it back while the window was open: the window does not promise a message", () => {
  const [back, other] = [bookedTrip("11:30", 6), bookedTrip("12:00", 1)]
  assert.deepEqual(text(restoreMessage([back], NOW)), ["This trip runs already."])
  assert.deepEqual(text(restoreMessage([back, other], NOW)), ["These trips run already."])
  // One of them is still cancelled: the server says what it did not have to bring back.
  assert.equal(text(restoreMessage([back, cancelledTrip("12:00", 1, { comeBack: "book_again" })], NOW)).length, 2)
})

test("bringing several trips back, also when only some of them keep their places", () => {
  const same = [
    cancelledTrip("11:30", 6, { comeBack: "same_places" }),
    cancelledTrip("12:00", 0, { comeBack: "same_places" }),
    cancelledTrip("12:30", 2, { comeBack: "same_places" }),
  ]
  assert.deepEqual(text(restoreMessage(same, NOW)), [
    "8 people had booked. People get their places back. Everybody gets a message like this:",
    '"The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours."',
  ])
  assert.deepEqual(text(restoreMessage([...same, cancelledTrip("16:00", 4, { comeBack: "book_again" })], NOW)), [
    "On 3 trips 8 people had booked. People get their places back. Everybody gets a message like this:",
    '"The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours."',
    "On 1 trip 4 people had booked. People must book again. Everybody gets this message:",
    '"The 4:00 PM e-jeep to Pudtol runs again. Your old ticket does not count. Book again in the app."',
  ])
  assert.deepEqual(
    text(
      restoreMessage(
        [cancelledTrip("16:00", 0, { comeBack: "same_places" }), cancelledTrip("16:30", 0, { comeBack: "book_again" })],
        NOW,
      ),
    ),
    ["Nobody had booked."],
  )
})

test("the e-jeep can't go on: who still waits at a stop gets a message, until 2 hours after it left", () => {
  assert.deepEqual(text(endMessage(roadTrip(), "broken", NOW)), [
    "3 people still wait at a stop and get this message:",
    '"The 11:00 AM e-jeep to Pudtol can\'t go on. The e-jeep is broken."',
  ])
  assert.deepEqual(text(endMessage(roadTrip({ waiting: 1 }), "other", NOW)), [
    "1 person still waits at a stop and gets this message:",
    '"The 11:00 AM e-jeep to Pudtol can\'t go on."',
  ])
  assert.deepEqual(text(endMessage(roadTrip(), null, NOW)), [
    "3 people still wait at a stop. Choose a reason, then you see the message here.",
  ])
  assert.deepEqual(text(endMessage(roadTrip({ waiting: 0 }), null, NOW)), ["Nobody waits at a stop."])
  assert.equal(endMessage(roadTrip(), "broken", at("13:03:59")).length, 2)
  // Nobody has waited there since then.
  assert.deepEqual(
    [1, 3].flatMap((waiting) => text(endMessage(roadTrip({ waiting }), "broken", at("13:04:00")))),
    [
      "1 person was not marked as on board. The trip left more than 2 hours ago: only people who booked in the last 2 hours get a message.",
      "3 people were not marked as on board. The trip left more than 2 hours ago: only people who booked in the last 2 hours get a message.",
    ],
  )
})

test("the two ways to end a trip: 0, 1 and many people", () => {
  const arrived = (onBoard: number) => arrivedWords(roadTrip({ onBoard }))
  assert.deepEqual([0, 1, 14].map(arrived), [
    "Nobody is on board. The trip counts as done.",
    "1 person is on board. The trip counts as done.",
    "14 people are on board. The trip counts as done.",
  ])
  const stuck = (waiting: number, now = NOW) => cannotGoOnWords(roadTrip({ waiting }), now)
  assert.deepEqual(
    [0, 1, 3].map((waiting) => stuck(waiting)),
    [
      "Nobody waits at a stop.",
      "1 person still waits at a stop and gets a message.",
      "3 people still wait at a stop. They get a message.",
    ],
  )
  // It left at 11:04 AM. After two hours the server tells only who has booked since.
  assert.equal(stuck(3, at("13:03:59")), "3 people still wait at a stop. They get a message.")
  assert.deepEqual(
    [0, 1, 3].map((waiting) => stuck(waiting, at("13:04:00"))),
    ["Nobody waits at a stop.", "1 person was not marked as on board.", "3 people were not marked as on board."],
  )
})

test("the e-jeep has arrived: who was not marked as on board hears nothing, but who booked it afterwards", () => {
  // It left at 11:04 AM and takes half an hour.
  const lines = (time: string) => [0, 1, 3].flatMap((waiting) => text(arrivedMessage(roadTrip({ waiting }), at(time))))
  assert.deepEqual(lines("11:34:00"), [
    "1 person was not marked as on board and gets no message.",
    "3 people were not marked as on board. They get no message.",
  ])
  assert.deepEqual(lines("11:34:01"), [
    "1 person was not marked as on board. Only people who booked after the e-jeep had arrived get a message.",
    "3 people were not marked as on board. Only people who booked after the e-jeep had arrived get a message.",
  ])
  assert.deepEqual(lines("13:03:59"), lines("11:34:01"))
  // Two hours after booking nobody waits any more.
  assert.deepEqual(lines("13:04:00"), [
    "1 person was not marked as on board. Only people who booked after the e-jeep had arrived, and in the last 2 hours, get a message.",
    "3 people were not marked as on board. Only people who booked after the e-jeep had arrived, and in the last 2 hours, get a message.",
  ])
})

test("switching the e-jeep on: how many trips come back, of all days, and what people must do then", () => {
  const rule =
    "People who had booked get a message. When the e-jeep was off for more than 15 minutes, they must book again."
  assert.deepEqual([0, 1, 105].map(runAgainWords), [
    null,
    `1 trip that the switch cancelled runs again. ${rule}`,
    `105 trips that the switch cancelled run again. ${rule}`,
  ])
})

test("switching the e-jeep off: everybody who booked, of all days", () => {
  const { coming } = anEjeepDay()
  assert.deepEqual(text(switchOffMessage(coming, "no_driver", NOW)), [
    "27 people booked a trip that is still to come. Everybody who booked gets a message like this:",
    '"The 11:30 AM e-jeep to Luna does not come. There is no driver. The e-jeep does not run for some time."',
  ])
  assert.deepEqual(text(switchOffMessage(coming, null, NOW)), [
    "27 people booked a trip that is still to come. Choose a reason, then you see the message here.",
  ])
  assert.deepEqual(text(switchOffMessage({ people: 0, tooLate: 0, first: null }, "no_driver", NOW)), [
    "Nobody has booked.",
  ])
})

test("switching the e-jeep off when a message would come too late for some: the window says so before the press", () => {
  const { first } = anEjeepDay().coming
  const shown = (people: number, tooLate: number, reason: EjeepCancelReason | null = "no_driver") =>
    text(switchOffMessage({ people, tooLate, first: people > 0 ? first : null }, reason, NOW))
  assert.deepEqual(shown(27, 2), [
    "27 people booked a trip that is still to come. They get a message like this:",
    '"The 11:30 AM e-jeep to Luna does not come. There is no driver. The e-jeep does not run for some time."',
    "For 2 people it is too late: they get no message.",
  ])
  const one = shown(1, 1)
  assert.deepEqual(
    [one[0], one[2]],
    [
      "1 person booked a trip that is still to come. This person gets a message like this:",
      "For 1 person it is too late: this person gets no message.",
    ],
  )
  for (const reason of ["no_driver", null] as const) {
    assert.deepEqual(shown(0, 32, reason), [
      "32 people booked. Their trips should have left more than an hour ago, so they get no message.",
    ])
  }
  assert.deepEqual(shown(0, 1), [
    "1 person booked. The trip should have left more than an hour ago, so this person gets no message.",
  ])
})

// --- the box that stays after an action -------------------------------------------------------

test("one trip is cancelled: who hears it, who does not, and the driver", () => {
  const done = cancelDone({ cancelled: [108], skipped: [], told: toldSix() }, todaysTrips(), NOW)
  assert.deepEqual(done, {
    ok: true,
    title: "The 11:30 AM trip to Luna is cancelled",
    text: "6 people had booked. 5 of them get the message on their phone, 1 has no phone for messages.",
    toCall: [{ who: "Maria Cruz", phone: "09170001203", about: "1 person, stop: Capitol" }],
    driver: { text: "Please call the driver too:", phone: "09170001107" },
  })
})

test("the box counts with the numbers of the server's answer: 0, 1 and many", () => {
  const words = (over: Partial<ReturnType<typeof toldSix>>) =>
    cancelDone({ cancelled: [108], skipped: [], told: toldSix(over) }, todaysTrips(), NOW).text
  assert.equal(words({ told: 6 }), "6 people had booked. All 6 get the message on their phone.")
  assert.equal(words({ people: 2, told: 2 }), "2 people had booked. Both get the message on their phone.")
  assert.equal(words({ people: 1, told: 1 }), "1 person had booked. This person gets the message on the phone.")
  assert.equal(words({ people: 1, told: 0 }), "1 person had booked. This person has no phone for messages.")
  assert.equal(words({ told: 0 }), "6 people had booked. All 6 have no phone for messages.")
  assert.equal(words({ people: 2, told: 0 }), "2 people had booked. Both have no phone for messages.")
  assert.equal(
    words({ told: 1 }),
    "6 people had booked. 1 of them gets the message on the phone, 5 have no phone for messages.",
  )
  assert.equal(words({ told: 0, tooLate: 6 }), "6 people had booked. It is too late for a message.")
  assert.equal(
    words({ told: 3, tooLate: 2 }),
    "6 people had booked. 3 of them get the message on their phone, 1 has no phone for messages, for 2 it is too late.",
  )
  assert.equal(words({ people: 0, told: 0 }), "Nobody had booked.")
})

test("the driver in the box: also without a message, and without a number", () => {
  const driver = (over: object | null) =>
    cancelDone(
      {
        cancelled: [108],
        skipped: [],
        told: toldSix({
          driver: over && { name: "Benjie Siababa", phone: "09170001107", onDuty: true, told: true, ...over },
        }),
      },
      todaysTrips(),
      NOW,
    ).driver
  assert.deepEqual(driver({ told: false }), {
    text: "The driver gets no message on the phone. Please call:",
    phone: "09170001107",
  })
  assert.deepEqual(driver({ phone: null }), {
    text: "The driver gets a message on the phone. No phone number is saved for this driver.",
    phone: null,
  })
  assert.deepEqual(driver({ phone: null, told: false }), {
    text: "The driver gets no message on the phone, and no phone number is saved for this driver.",
    phone: null,
  })
  assert.equal(driver(null), null)
})

test("several trips are cancelled, today and on another day; who must be called is named with the trip", () => {
  const trips = todaysTrips()
  const today = cancelDone({ cancelled: [108, 109, 110], skipped: [], told: toldSix() }, trips, NOW)
  assert.equal(today.title, "3 trips are cancelled")
  assert.deepEqual(today.toCall, [
    { who: "Maria Cruz", phone: "09170001203", about: "11:30 AM to Luna, 1 person, stop: Capitol" },
  ])
  // Only one of them could be cancelled: the title names it already.
  assert.equal(
    cancelDone({ cancelled: [108], skipped: [{ id: 109, why: "left" }], told: toldSix() }, trips, NOW).toCall[0]!.about,
    "1 person, stop: Capitol",
  )
  const saturday = tripsOn("2027-01-02")
  assert.equal(
    cancelDone({ cancelled: saturday.map(({ id }) => id), skipped: [], told: NOBODY_TOLD }, saturday, NOW).title,
    "16 trips on Sat, Jan 2 are cancelled",
  )
  assert.equal(
    cancelDone({ cancelled: [216], skipped: [], told: NOBODY_TOLD }, saturday, NOW).title,
    "The 6:30 PM trip to Luna on Sat, Jan 2 is cancelled",
  )
})

test("what the server skipped is named, and a box without any cancelled trip is not green", () => {
  const trips = todaysTrips()
  const nothing = cancelDone({ cancelled: [], skipped: [{ id: 108, why: "left" }], told: NOBODY_TOLD }, trips, NOW)
  assert.deepEqual(
    [nothing.ok, nothing.title, nothing.text],
    [false, "No trip was cancelled", "The 11:30 AM trip had left already."],
  )

  const some = cancelDone(
    {
      cancelled: [110],
      skipped: [
        { id: 108, why: "left" },
        { id: 109, why: "cancelled" },
        { id: 107, why: "done" },
        { id: 101, why: "past" },
        { id: 999, why: "unknown" },
      ],
      told: toldSix({ told: 6, toCall: [] }),
    },
    trips,
    NOW,
  )
  assert.equal(some.ok, true)
  assert.equal(
    some.text,
    [
      "6 people had booked. All 6 get the message on their phone.",
      "The 11:30 AM trip had left already.",
      "The driver had cancelled the 12:00 PM trip already.",
      "The 11:00 AM trip was over already.",
      "It is too late for the 6:00 AM trip.",
      "1 trip was not found.",
    ].join(" "),
  )
})

test("many skipped trips are counted, a few are named", () => {
  const trips = todaysTrips()
  const skipped = (ids: number[]) =>
    cancelDone(
      { cancelled: [], skipped: ids.map((id) => ({ id, why: "left" as const })), told: NOBODY_TOLD },
      trips,
      NOW,
    ).text
  assert.equal(skipped([108, 109]), "The 11:30 AM and 12:00 PM trips had left already.")
  assert.equal(skipped([108, 109, 110]), "The 11:30 AM, 12:00 PM and 12:30 PM trips had left already.")
  assert.equal(skipped([108, 109, 110, 111]), "4 trips had left already.")
})

test("a trip runs again: with the old places, or people must book again", () => {
  const trips = todaysTrips()
  const back = (
    restored: number[],
    keptPlaces: number,
    told = toldSix(),
    skipped: { id: number; why: "left" | "done" | "cancelled" | "past" | "unknown" }[] = [],
  ) => restoreDone({ restored, skipped, keptPlaces, told }, trips, NOW)
  assert.deepEqual(
    [back([108], 6).title, back([108], 6).text],
    [
      "The 11:30 AM trip to Luna runs again",
      "6 people have their places back. 5 of them get the message on their phone, 1 has no phone for messages.",
    ],
  )
  assert.match(back([108], 0).text, /^6 people must book again\. 5 of them/)
  assert.match(back([108, 109], 4).text, /^4 people have their places back, 2 must book again\. 5 of them/)
  assert.match(back([108, 109], 5).text, /^5 people have their places back, 1 must book again\. /)
  assert.equal(back([108, 109], 4).title, "2 trips run again")
  assert.equal(back([108], 0, toldSix({ people: 0, told: 0, toCall: [] })).text, "Nobody had booked.")
  assert.deepEqual(back([108], 6).driver, { text: "Please call the driver too:", phone: "09170001107" })
})

test("bringing back what runs already changes nothing, and what can't come back is named", () => {
  const trips = todaysTrips()
  const again = restoreDone({ restored: [108], skipped: [], keptPlaces: 0, told: NOBODY_TOLD }, trips, NOW)
  assert.deepEqual(
    [again.ok, again.title, again.text],
    [false, "The 11:30 AM trip to Luna runs already", "Nothing was changed."],
  )
  const none = restoreDone(
    {
      restored: [],
      skipped: [
        { id: 108, why: "past" },
        { id: 107, why: "cancelled" },
      ],
      keptPlaces: 0,
      told: NOBODY_TOLD,
    },
    trips,
    NOW,
  )
  assert.deepEqual(
    [none.ok, none.title, none.text],
    [
      false,
      "No trip was brought back",
      "The 11:00 AM trip had left before it was cancelled. It is too late for the 11:30 AM trip.",
    ],
  )
})

test("the office ended a trip: it arrived, or it could not go on", () => {
  const arrived = endDone(
    { endedEarly: false, carried: 14, told: { ...NOBODY_TOLD, driver: toldSix().driver } },
    roadTrip(),
    NOW,
  )
  assert.deepEqual(
    [arrived.ok, arrived.title, arrived.text, arrived.cancelNext],
    [true, "The 11:00 AM trip to Pudtol is done", "14 people rode.", undefined],
  )
  const booked = endDone(
    { endedEarly: false, carried: 1, told: toldSix({ people: 2, told: 2, toCall: [] }) },
    roadTrip(),
    NOW,
  )
  assert.equal(
    booked.text,
    "1 person rode. 2 people booked it after it had arrived. Both get the message on their phone.",
  )

  const early = endDone(
    { endedEarly: true, carried: 14, told: toldSix({ people: 3, told: 3, toCall: [] }) },
    roadTrip(),
    NOW,
  )
  assert.deepEqual(
    [early.title, early.text, early.cancelNext],
    [
      "The 11:00 AM trip to Pudtol could not go on",
      // Not "all of them", which can mean the 14 too.
      "14 people rode. 3 people still waited at a stop. All 3 get the message on their phone.",
      true,
    ],
  )
  assert.equal(
    endDone({ endedEarly: true, carried: 0, told: NOBODY_TOLD }, roadTrip(), NOW).text,
    "Nobody rode. Nobody waited at a stop.",
  )
  // The driver forgot to end it: the next morning nobody stands at a stop any more.
  const forgotten = roadTrip({ serviceDate: "2026-12-30", startedAt: "2026-12-30T03:04:00.000Z" })
  const next = (people: number) =>
    endDone({ endedEarly: true, carried: 14, told: { ...NOBODY_TOLD, people, tooLate: people } }, forgotten, NOW).text
  assert.deepEqual([0, 1, 3].map(next), [
    "14 people rode. Nobody waited at a stop.",
    "14 people rode. 1 person was not marked as on board. It is too late for a message.",
    "14 people rode. 3 people were not marked as on board. It is too late for a message.",
  ])
})

test("another driver: what both must know, by the first name", () => {
  const nestor = { name: NESTOR.name, phone: NESTOR.phone, onDuty: false, told: true }
  const benjie = { name: BENJIE.name, phone: BENJIE.phone, onDuty: true, told: true }
  assert.deepEqual(driverDone({ changed: true, driver: nestor, before: benjie }, true), {
    ok: true,
    title: "Nestor Pagulayan drives the e-jeep now",
    text: "Both get a message on their phone. Nestor must press “Start duty” in the app.",
    toCall: [
      { who: "Nestor Pagulayan", phone: "09170001108", about: "starts the trips now" },
      { who: "Benjie Siababa", phone: "09170001107", about: "can't start a trip any more" },
    ],
    driver: null,
  })
  const words = (over: object, other: object = {}) =>
    driverDone({ changed: true, driver: { ...nestor, ...over }, before: { ...benjie, ...other } }, true).text
  assert.equal(
    words({ told: false }),
    "Benjie gets a message on the phone, Nestor does not. Nestor must press “Start duty” in the app.",
  )
  assert.equal(
    words({}, { told: false }),
    "Nestor gets a message on the phone, Benjie does not. Nestor must press “Start duty” in the app.",
  )
  assert.equal(
    words({ told: false }, { told: false }),
    "No message reaches their phones. Nestor must press “Start duty” in the app.",
  )
  assert.equal(words({ onDuty: true }), "Both get a message on their phone. Nestor is on duty already.")
  const same = driverDone({ changed: false, driver: nestor, before: null }, true)
  assert.deepEqual(
    [same.ok, same.title, same.text, same.toCall],
    [false, "Nestor Pagulayan drives the e-jeep already", "Nothing was changed.", []],
  )
})

test("another driver while the e-jeep is switched off: nobody starts anything before the switch, and the office reads that", () => {
  const nestor = { name: NESTOR.name, phone: NESTOR.phone, onDuty: false, told: true }
  const benjie = { name: BENJIE.name, phone: BENJIE.phone, onDuty: false, told: true }
  const off = driverDone({ changed: true, driver: nestor, before: benjie }, false)
  // The driver reads: "The e-jeep is switched off now. The office tells you when it runs again."
  assert.equal(
    off.text,
    "Both get a message on their phone. The e-jeep is still switched off. Switch it on when Nestor can start.",
  )
  assert.deepEqual(
    off.toCall.map(({ who, about }) => [who, about]),
    [
      ["Nestor Pagulayan", "has the e-jeep now"],
      ["Benjie Siababa", "can't start a trip any more"],
    ],
  )
  assert.equal(driverDone({ changed: true, driver: { ...nestor, onDuty: true }, before: benjie }, false).text, off.text)
})

test("the switch: how many trips, how many people", () => {
  const off = switchDone({ enabled: false, changed: true, trips: 16, keptPlaces: 0, told: toldSix() }, NOW)
  assert.deepEqual(
    [off.ok, off.title, off.text],
    [
      true,
      "The e-jeep is switched off",
      "16 trips are cancelled. 6 people had booked. 5 of them get the message on their phone, 1 has no phone for messages.",
    ],
  )
  // These trips are of seven days: who calls must know which e-jeep does not come.
  assert.deepEqual(off.toCall, [
    { who: "Maria Cruz", phone: "09170001203", about: "11:30 AM to Luna, 1 person, stop: Capitol" },
  ])
  const on = switchDone(
    { enabled: true, changed: true, trips: 1, keptPlaces: 6, told: toldSix({ told: 6, toCall: [] }) },
    NOW,
  )
  assert.deepEqual(
    [on.title, on.text],
    [
      "Passengers can book the e-jeep again",
      "1 trip runs again. 6 people have their places back. All 6 get the message on their phone.",
    ],
  )
  assert.equal(switchDone({ enabled: true, changed: true, trips: 0, keptPlaces: 0, told: NOBODY_TOLD }, NOW).text, "")
  const already = switchDone({ enabled: false, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD }, NOW)
  assert.deepEqual(
    [already.ok, already.title, already.text],
    [false, "The e-jeep was switched off already", "Nothing was changed."],
  )
})

test("the answer got lost, and the same is asked again: the first press had worked, and whom to call", () => {
  // As the window knew the driver when it asked.
  const { driver } = anEjeepDay()
  const callToo = { text: "Please call the driver too:", phone: "09170001107" }

  // Who gets no messages was called when it was cancelled, and must be called again.
  const trip = cancelledTrip("11:30", 6, { toCall: [MARIA] })
  assert.deepEqual(
    restoreDone({ restored: [108], skipped: [], keptPlaces: 0, told: NOBODY_TOLD }, [trip], NOW, driver),
    {
      ok: true,
      title: "The 11:30 AM trip to Luna runs again",
      text: "It worked the first time.",
      toCall: [{ who: "Maria Cruz", phone: "09170001203", about: "1 person, stop: Capitol" }],
      driver: callToo,
    },
  )
  const none = restoreDone(
    { restored: [], skipped: [{ id: 108, why: "past" }], keptPlaces: 0, told: NOBODY_TOLD },
    [trip],
    NOW,
    driver,
  )
  assert.deepEqual(
    [none.ok, none.text, none.toCall, none.driver],
    [false, "It is too late for the 11:30 AM trip.", [], null],
  )

  const turned = (enabled: boolean, over: object = {}) =>
    switchDone({ enabled, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD }, NOW, { ...driver, ...over })
  assert.deepEqual(turned(false), {
    ok: true,
    title: "The e-jeep is switched off",
    text: "It worked the first time. Under each trip you see whom to call.",
    toCall: [],
    driver: callToo,
  })
  assert.deepEqual(
    [turned(true).title, turned(true).text],
    ["Passengers can book the e-jeep again", "It worked the first time."],
  )
  assert.equal(turned(true, { phone: null }).driver, null)
  // Who gets no message was called when it was switched off, and must be called again: which trips run again only the window knows.
  const back = switchDone({ enabled: true, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD }, NOW, {
    ...driver,
    toCall: [MARIA],
  })
  assert.deepEqual(back.toCall, [
    { who: "Maria Cruz", phone: "09170001203", about: "11:30 AM to Luna, 1 person, stop: Capitol" },
  ])

  const nestor = { name: NESTOR.name, phone: NESTOR.phone, onDuty: false, told: true }
  assert.deepEqual(driverDone({ changed: false, driver: nestor, before: null }, true, driver), {
    ok: true,
    title: "Nestor Pagulayan drives the e-jeep now",
    text: "It worked the first time. Nestor must press “Start duty” in the app.",
    toCall: [
      { who: "Nestor Pagulayan", phone: "09170001108", about: "starts the trips now" },
      { who: "Benjie Siababa", phone: "09170001107", about: "can't start a trip any more" },
    ],
    driver: null,
  })
})

test("the answer got lost before it was saved: the next press does it, and the box has the numbers", () => {
  const { driver } = anEjeepDay()
  const back = restoreDone(
    { restored: [108], skipped: [], keptPlaces: 6, told: toldSix() },
    [cancelledTrip("11:30", 6)],
    NOW,
    driver,
  )
  assert.deepEqual(
    [back.text, back.toCall.length],
    ["6 people have their places back. 5 of them get the message on their phone, 1 has no phone for messages.", 1],
  )
  const off = switchDone(
    { enabled: false, changed: true, trips: 1, keptPlaces: 0, told: toldSix({ told: 6, toCall: [], driver: null }) },
    NOW,
    driver,
  )
  assert.deepEqual(
    [off.text, off.driver],
    ["1 trip is cancelled. 6 people had booked. All 6 get the message on their phone.", null],
  )
  const given = { changed: true, driver: { ...NESTOR, told: true }, before: { ...BENJIE, onDuty: true, told: true } }
  assert.deepEqual(driverDone(given, true, driver), driverDone(given, true))
})

test("people to call: without a name, without a number", () => {
  assert.deepEqual(callsOf([{ ...MARIA, name: " ", phone: null, people: 3, stop: "Between Capitol and Tumog" }]), [
    { who: "Name not known", phone: null, about: "3 people, stop: Between Capitol and Tumog" },
  ])
})

test("people to call for different trips: each line names the trip, and the day when it is not today", () => {
  const about = (over: Partial<typeof MARIA>, now = NOW) => callsOf([{ ...MARIA, ...over }], now)[0]!.about
  assert.equal(about({}), "11:30 AM to Luna, 1 person, stop: Capitol")
  assert.equal(
    about({ direction: "to_pudtol", departureAt: "2027-01-02T08:00:00.000Z", people: 4 }),
    "4:00 PM to Pudtol on Sat, Jan 2, 4 people, stop: Capitol",
  )
  // 6:00 AM in Manila is still the day before in London.
  assert.equal(
    about({ direction: "to_pudtol", departureAt: "2026-12-30T22:00:00.000Z" }, at("05:00:00")),
    "6:00 AM to Pudtol, 1 person, stop: Capitol",
  )
})

// --- the driver and the e-jeep now ---------------------------------------------------------------

test("two drivers are called by their first names, and by both names when the first ones are the same", () => {
  const names = (one: Parameters<typeof nameAmong>[0], other: typeof one) => [
    nameAmong(one, [other]),
    nameAmong(other, [one]),
  ]
  assert.deepEqual(names(BENJIE, NESTOR), ["Benjie", "Nestor"])
  assert.deepEqual(names({ name: "Nestor Aguinaldo", phone: null }, NESTOR), ["Nestor Aguinaldo", "Nestor Pagulayan"])
  assert.deepEqual(names({ name: null, phone: "09170001107" }, { name: "", phone: null }), [
    "the driver with 0917 000 1107",
    "the driver without a name",
  ])
  assert.deepEqual(names({ name: "Nestor Pagulayan", phone: "09170001101" }, NESTOR), [
    "Nestor Pagulayan (0917 000 1101)",
    "Nestor Pagulayan (0917 000 1108)",
  ])
  // On a list one other Nestor is enough.
  assert.equal(nameAmong(NESTOR, [BENJIE, { name: "Nestor Aguinaldo", phone: null }]), "Nestor Pagulayan")
  assert.equal(nameAmong(NESTOR, []), "Nestor")
})

test("a driver by the full name, or by what is known instead", () => {
  assert.equal(driverName(BENJIE), "Benjie Siababa")
  assert.equal(driverName({ name: null, phone: "09170001107" }), "the driver with 0917 000 1107")
  assert.equal(driverName({ name: " ", phone: null }), "the driver without a name")
})

test("who drives it now, or why nobody may", () => {
  const { driver } = anEjeepDay()
  assert.equal(driverNowWords(driver), "Benjie Siababa drives it now.")
  assert.deepEqual(
    (["account_off", "not_approved", "other_vehicle"] as const).map((problem) =>
      driverNowWords({ ...driver, problem }),
    ),
    [
      "Benjie Siababa has the e-jeep now. This account is switched off, so nobody may drive the e-jeep.",
      "Benjie Siababa has the e-jeep now. This driver is not approved, so nobody may drive the e-jeep.",
      "Benjie Siababa has the e-jeep now. This driver is registered for another vehicle, so nobody may drive the e-jeep.",
    ],
  )
  assert.equal(driverNowWords({ ...driver, name: null, phone: null }), "The driver without a name drives it now.")
})

test("how many trips the new driver has today", () => {
  assert.equal(
    leftTodayWords(todaysTrips(), "Nestor"),
    "9 trips are left today, 23 people booked them. Only Nestor can drive them.",
  )
  assert.equal(
    leftTodayWords([bookedTrip("18:30", 1)], "Nestor"),
    "1 trip is left today, 1 person booked it. Only Nestor can drive it.",
  )
  assert.equal(
    leftTodayWords([aTrip("18:00"), aTrip("18:30")], "Nestor"),
    "2 trips are left today, nobody has booked them yet. Only Nestor can drive them.",
  )
  assert.equal(leftTodayWords([], "Nestor"), "No trip is left today.")
})

test("on duty since when", () => {
  const { driver } = anEjeepDay()
  assert.equal(dutyWords(driver, NOW), "On duty since 5:48 AM")
  assert.equal(
    dutyWords({ ...driver, onDutySince: "2026-12-30T01:00:00.000Z" }, NOW),
    "On duty since yesterday, 9:00 AM",
  )
  assert.equal(dutyWords({ ...driver, onDutySince: null }, NOW), "Not on duty")
})

test("where the e-jeep is, only as sure as it is known", () => {
  const { place, driver } = anEjeepDay()
  assert.equal(ejeepPlace(place, NOW), "The e-jeep is near Pudtol terminal, Pudtol, seen 1 minute ago.")
  const far = { at: place!.at, near: { name: "Capitol", municipality: "Luna", distanceM: 310, direction: "west" } }
  assert.equal(
    ejeepPlace(far as typeof place, NOW),
    "The e-jeep is about 300 m west of Capitol, Luna, seen 1 minute ago.",
  )
  assert.equal(
    ejeepPlace(far as typeof place, at("12:21:00")),
    "The e-jeep was last seen 40 minutes ago, about 300 m west of Capitol, Luna.",
  )
  assert.equal(ejeepPlace({ at: place!.at, near: null }, NOW), "The driver's phone was last seen 1 minute ago.")
  assert.equal(ejeepPlace(null, NOW), null)
  const phone = (over: Parameters<typeof anEjeepDay>[0]) => phoneSeen(anEjeepDay(over), NOW)
  assert.equal(phone({}), "The driver's phone was last seen 1 minute ago, near Pudtol terminal, Pudtol.")
  assert.equal(phone({ place: { at: place!.at, near: null } }), "The driver's phone was last seen 1 minute ago.")
  assert.equal(
    phone({ place: null, driver: { ...driver, onDutySince: null } }),
    "The driver is not on duty, so nobody can see where the e-jeep is.",
  )
  assert.equal(phone({ place: null }), "The driver is on duty, but the phone has not sent a place yet.")
})

test("the trip on the road now, also one that was left open on an earlier day", () => {
  const yesterday = roadTrip({ id: 90, serviceDate: "2026-12-30" })
  assert.equal(tripOnTheRoad(anEjeepDay()), null)
  assert.equal(tripOnTheRoad(anEjeepDay({ runs: [roadTrip()] }))?.id, 107)
  assert.equal(tripOnTheRoad(anEjeepDay({ open: [yesterday] }))?.id, 90)
  assert.equal(onTheRoadWords(roadTrip(), NOW), "The 11:00 AM trip to Pudtol is on the road.")
  assert.equal(onTheRoadWords(yesterday, NOW), "The 11:00 AM trip to Pudtol of Wed, Dec 30 is on the road.")
  // Getting on is not on the road: the driver can still be changed.
  assert.equal(tripOnTheRoad(anEjeepDay({ runs: [aTrip("11:30", { state: "boarding" })] })), null)
})

import assert from "node:assert/strict"
import { test } from "node:test"
import type { AdminSos, EjeepProblem, Municipality, WaitsResponse } from "@workspace/api-client-react"
import { canOpenPath } from "./admin-access"
import {
  deletionDaysLeft,
  deletionDeadline,
  menuNumbers,
  numberBehind,
  rideName,
  rideState,
  toDoList,
  updatedWords,
  type WhatWaits,
} from "./what-waits"

// Monday, 28 December 2026, 6:12 PM in Manila, as in the drawing the owner said yes to.
const NOW = new Date("2026-12-28T10:12:00Z")
const TOWNS: Municipality[] = ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"]
const KINDS = ["police", "rescue", "hospital"] as const

const sos = (id: number, change: Partial<AdminSos> = {}): AdminSos => ({
  id,
  status: "open",
  createdAt: "2026-12-28T10:10:00Z",
  note: null,
  driver: { userId: `d${id}`, name: "Wilma Accad", phone: null, municipality: "Luna" } as AdminSos["driver"],
  service: "ctrike",
  plate: "CT-122",
  trip: null,
  run: null,
  walkUp: null,
  people: null,
  orderedBy: null,
  latestLocation: null,
  acknowledgedBy: null,
  acknowledgedAt: null,
  resolvedAt: null,
  resolvedBy: null,
  cancelledByReporter: false,
  closingResult: null,
  closingNote: null,
  ...change,
})
const takenBy = (id: number, change: Partial<AdminSos> = {}) =>
  sos(id, {
    status: "reviewing",
    acknowledgedBy: { name: "Rosa Tamayo" } as AdminSos["acknowledgedBy"],
    acknowledgedAt: "2026-12-28T10:07:00Z",
    ...change,
  })

const nobody = { count: 0, oldestAt: null }
/** Everything was checked and nothing waits. */
const EMPTY: WaitsResponse = {
  checkedAt: NOW.toISOString(),
  municipality: null,
  reports: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
  rides: { ...nobody, oldest: null },
  applications: nobody,
  deletions: nobody,
  feedback: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
  trackers: nobody,
  officePhone: { townsWithout: [] },
  emergencyPhones: { missing: [] },
}
const DRAWN: WaitsResponse = {
  ...EMPTY,
  reports: { count: 2, oldestAt: "2026-12-28T01:07:00Z", fromPassengers: 2, fromDrivers: 0 },
  rides: { count: 1, oldestAt: "2026-12-28T02:45:00Z", oldest: { kind: "trip", id: 409, status: "in_progress" } },
  applications: { count: 3, oldestAt: "2026-12-22T02:00:00Z" },
  deletions: { count: 2, oldestAt: "2026-12-22T02:00:00Z" },
  feedback: { count: 2, oldestAt: "2026-12-27T02:00:00Z", fromPassengers: 2, fromDrivers: 0 },
  officePhone: { townsWithout: TOWNS },
}

/** Twelve minutes late, by the timetable of the e-jeep. */
const LATE: EjeepProblem = {
  kind: "not_left",
  runId: 15,
  serviceDate: "2026-12-28",
  direction: "to_pudtol",
  departureAt: "2026-12-28T10:00:00Z",
  startedAt: null,
  people: 6,
  more: 0,
  atFirstStop: true,
}
const NOT_ON_DUTY: EjeepProblem = {
  ...LATE,
  kind: "not_on_duty",
  runId: 16,
  direction: "to_asc",
  departureAt: "2026-12-28T10:30:00Z",
  people: 1,
}

const list = (waits: Partial<WaitsResponse> | undefined, change: Partial<WhatWaits> = {}) =>
  toDoList({
    waits: waits && { ...EMPTY, ...waits },
    waitsState: "ready",
    sos: [],
    sosState: "ready",
    sosReadAt: NOW,
    now: NOW,
    ...change,
  })
/** "red | title | small sentence | button, address" */
const COLOUR = { danger: "red", warning: "yellow", neutral: "grey" }
const read = (toDo: ReturnType<typeof toDoList>) =>
  toDo.lines.map((line) =>
    [
      COLOUR[line.tone],
      line.title,
      ...("ask" in line ? [`ask ${line.ask}`] : [line.detail, `${line.action} ${line.href}`]),
    ].join(" | "),
  )
const only = (waits: Partial<WaitsResponse>, change?: Partial<WhatWaits>) => {
  const lines = read(list(waits, change))
  assert.equal(lines.length, 1, lines.join("\n"))
  return lines[0]
}

test("the list of the drawing, word for word and in its order", () => {
  const toDo = list(DRAWN, { sos: [sos(7)] })
  assert.deepEqual(read(toDo), [
    "red | SOS from Wilma Accad, CT-122 | 2 minutes ago. Nobody has taken it yet. | Open /sos/7",
    "red | Drivers can't call the office | The number of the provincial office is empty. | Add it /office-phone",
    "red | 2 reports from passengers are open | The oldest is from today, 9:07 AM. | Read /incidents?status=open",
    "yellow | 1 ride has not ended | Trip #409, in progress since 10:45 AM. | Look /trips?show=not-ended",
    "yellow | 3 new drivers wait for your yes | The oldest has waited since 22 December. | Check /drivers?tab=applications",
    "grey | 2 people want their account deleted | The first one must be done by 21 January. | Look /account-deletion",
    "grey | 2 new messages about the app | From passengers, since 27 December. | Read /feedback?status=open",
  ])
  assert.deepEqual([toDo.nothing, toDo.allClear], [["trackers"], false])
})

test("nothing waits: every name was really checked, and only then all is clear", () => {
  const toDo = list({})
  assert.deepEqual(toDo, {
    lines: [],
    nothing: ["SOS", "office phone", "reports", "rides", "new drivers", "trackers", "account deletion", "messages"],
    allClear: true,
  })
  assert.equal(list({}, { sos: undefined, sosState: "loading" }).allClear, false)
  assert.deepEqual(list({}, { sos: undefined, sosState: "loading" }).nothing.includes("SOS"), false)
})

test("SOS: the newest three have a line each, the others one together", () => {
  const many = [9, 8, 7, 6, 5].map((id) =>
    sos(id, { plate: null, driver: { ...sos(id).driver, name: null } as AdminSos["driver"] }),
  )
  assert.deepEqual(read(list({}, { sos: many })), [
    "red | SOS from a driver | 2 minutes ago. Nobody has taken it yet. | Open /sos/9",
    "red | SOS from a driver | 2 minutes ago. Nobody has taken it yet. | Open /sos/8",
    "red | SOS from a driver | 2 minutes ago. Nobody has taken it yet. | Open /sos/7",
    "red | 2 more SOS wait | Nobody has taken them yet. | Open /sos",
  ])
  assert.equal(
    read(list({}, { sos: many.slice(1) }))[3],
    "red | 1 more SOS waits | Nobody has taken it yet. | Open /sos",
  )
  assert.equal(
    only({}, { sos: [sos(7, { createdAt: "2026-12-28T10:11:55Z" })] }),
    "red | SOS from Wilma Accad, CT-122 | Just now. Nobody has taken it yet. | Open /sos/7",
  )
})

test("an SOS that somebody took still waits, but in yellow; a closed one does not", () => {
  assert.equal(
    only({}, { sos: [takenBy(7), sos(8, { status: "resolved" })] }),
    "yellow | SOS from Wilma Accad, CT-122, is not closed | Rosa Tamayo took it at 6:07 PM. | Open /sos/7",
  )
  assert.match(only({}, { sos: [takenBy(7, { plate: " " })] })!, /\| SOS from Wilma Accad is not closed \|/)
  assert.equal(
    only({}, { sos: [takenBy(7), takenBy(6)] }),
    "yellow | 2 SOS are not closed | Somebody takes care of them. | Open /sos",
  )
  assert.equal(list({}, { sos: [takenBy(7)] }).nothing.includes("SOS"), false)
})

test("an old list of SOS says only what was true when it was read, and an empty one is not 'no SOS'", () => {
  const old = { sosState: "old", sosReadAt: new Date("2026-12-28T10:05:00Z") } as const
  const before = { createdAt: "2026-12-28T10:00:00Z" }
  assert.deepEqual(read(list({}, { ...old, sos: [5, 4, 3, 2, 1].map((id) => sos(id, before)) })).slice(2), [
    "red | SOS from Wilma Accad, CT-122 | 12 minutes ago. At 6:05 PM nobody had taken it. | Open /sos/3",
    "red | 2 more SOS wait | At 6:05 PM nobody had taken them. | Open /sos",
  ])
  const yesterday = new Date("2026-12-27T10:05:00Z")
  assert.match(
    only({}, { ...old, sosReadAt: yesterday, sos: [sos(7, before)] })!,
    /\. On 27 Dec 2026, 6:05 PM nobody had taken it\. \|/,
  )
  const notKnown = "red | Could not check for SOS. | ask sos"
  assert.equal(only({}, { ...old, sos: [] }), notKnown)
  assert.equal(only({}, { ...old, sosState: "failed", sos: undefined }), notKnown)
  assert.deepEqual(read(list({}, { ...old, sos: [takenBy(7)] })), [
    notKnown,
    "yellow | SOS from Wilma Accad, CT-122, is not closed | Rosa Tamayo took it at 6:07 PM. At 6:05 PM it was not closed yet. | Open /sos/7",
  ])
  assert.match(
    read(list({}, { ...old, sos: [takenBy(7), takenBy(6)] }))[1]!,
    /them\. At 6:05 PM they were not closed yet\. \|/,
  )
  assert.deepEqual(
    [list({}, { ...old, sos: [] }).allClear, list({}, { ...old, sos: [] }).nothing.includes("SOS")],
    [false, false],
  )
})

test("reports: who sent them, for one and for several", () => {
  const reports = (count: number, fromDrivers: number, oldestAt = "2026-12-27T01:07:00Z") =>
    only({ reports: { count, fromDrivers, fromPassengers: count - fromDrivers, oldestAt } })
  const open = "Read /incidents?status=open"
  assert.equal(reports(1, 0), `red | 1 report from a passenger is open | It is from yesterday, 9:07 AM. | ${open}`)
  assert.equal(reports(1, 1), `red | 1 report from a driver is open | It is from yesterday, 9:07 AM. | ${open}`)
  assert.equal(
    reports(2, 2),
    `red | 2 reports from drivers are open | The oldest is from yesterday, 9:07 AM. | ${open}`,
  )
  assert.equal(
    reports(3, 1, "2026-12-20T01:07:00Z"),
    `red | 3 reports from people are open | The oldest is from 20 December. | ${open}`,
  )
})

test("messages about the app", () => {
  const feedback = (count: number, fromDrivers: number, oldestAt: string) =>
    only({ feedback: { count, fromDrivers, fromPassengers: count - fromDrivers, oldestAt } })
  const open = "Read /feedback?status=open"
  assert.equal(
    feedback(1, 0, "2026-12-28T01:07:00Z"),
    `grey | 1 new message about the app | From a passenger, today, 9:07 AM. | ${open}`,
  )
  assert.equal(
    feedback(1, 1, "2026-12-20T01:07:00Z"),
    `grey | 1 new message about the app | From a driver, 20 December. | ${open}`,
  )
  assert.equal(
    feedback(4, 1, "2026-12-28T01:07:00Z"),
    `grey | 4 new messages about the app | From passengers and drivers, since 9:07 AM. | ${open}`,
  )
})

test("rides: the oldest by its kind and its state", () => {
  const rides = (
    count: number,
    kind: "trip" | "walk_up" | "ejeep",
    status: string,
    oldestAt = "2026-12-28T02:45:00Z",
  ) => only({ rides: { count, oldestAt, oldest: { kind, id: 12, status } } })
  const look = "Look /trips?show=not-ended"
  assert.equal(
    rides(3, "trip", "completing"),
    `yellow | 3 rides have not ended | The oldest: trip #12, in progress since 10:45 AM. | ${look}`,
  )
  assert.equal(
    rides(2, "walk_up", "in_progress"),
    `yellow | 2 rides have not ended | The oldest: a ride from the road, in progress since 10:45 AM. | ${look}`,
  )
  assert.equal(
    rides(1, "ejeep", "boarding", "2026-12-27T23:00:00Z"),
    `yellow | 1 ride has not ended | E-jeep trip #12, it should have left at 7:00 AM. | ${look}`,
  )
  assert.equal(
    only({ rides: { count: 1, oldestAt: null, oldest: null } }),
    `yellow | 1 ride has not ended |  | ${look}`,
  )

  const words = (kind: "trip" | "walk_up" | "ejeep", status: string, since = "2026-12-28T02:45:00Z") =>
    rideState({ kind, status, since }, NOW)
  assert.equal(words("trip", "requested"), "looking for a driver since 10:45 AM")
  for (const status of ["matched", "accepted", "arrived"])
    assert.equal(words("trip", status), "waiting to start since 10:45 AM")
  assert.equal(words("trip", "a state of tomorrow"), "open since 10:45 AM")
  assert.equal(words("ejeep", "on_route", "2026-12-26T23:00:00Z"), "on the road since yesterday, 7:00 AM")
  assert.equal(words("ejeep", "boarding", "2026-12-26T23:00:00Z"), "it should have left yesterday at 7:00 AM")
  assert.equal(words("ejeep", "boarding", "2026-12-21T23:00:00Z"), "it should have left on 22 December at 7:00 AM")
  assert.deepEqual(
    [rideName("trip", 409), rideName("walk_up", 3), rideName("ejeep", 12)],
    ["Trip #409", "A ride from the road", "E-jeep trip #12"],
  )
})

test("the e-jeep: one line for each thing that is wrong, directly after the rides", () => {
  const toDo = list({ ...DRAWN, ejeep: { problems: [LATE, NOT_ON_DUTY] } })
  assert.deepEqual(read(toDo).slice(2, 6), [
    "yellow | 1 ride has not ended | Trip #409, in progress since 10:45 AM. | Look /trips?show=not-ended",
    "yellow | The 6:00 PM e-jeep to Pudtol has not left | 12 minutes late. 6 people booked it. | Look /loops",
    "yellow | The e-jeep driver is not on duty | The 6:30 PM trip to Luna leaves in 18 minutes. 1 person booked it. | Look /loops",
    "yellow | 3 new drivers wait for your yes | The oldest has waited since 22 December. | Check /drivers?tab=applications",
  ])
  const keys = toDo.lines.map(({ key }) => key)
  assert.equal(new Set(keys).size, keys.length)
  assert.deepEqual(toDo.nothing, ["SOS", "trackers"])
})

test("every line about the e-jeep names it: on this page a trip can be any ride", () => {
  const { people, departureAt } = LATE
  for (const kind of ["not_left", "not_on_duty", "nobody_may_drive"] as const) {
    for (const atFirstStop of [true, false]) {
      assert.match(only({ ejeep: { problems: [{ ...LATE, kind, atFirstStop, people, departureAt }] } })!, /^yellow \| [^|]*e-jeep/)
    }
  }
  assert.match(
    only({ ejeep: { problems: [{ ...LATE, atFirstStop: false }] } })!,
    /^yellow \| Nobody has started the 6:00 PM e-jeep to Pudtol \| /,
  )
})

test("the e-jeep: all is well, not checked, or not in the answer of an older server", () => {
  const well = list({ ejeep: { problems: [] } })
  assert.deepEqual(well.nothing, [
    "SOS",
    "office phone",
    "reports",
    "rides",
    "e-jeep",
    "new drivers",
    "trackers",
    "account deletion",
    "messages",
  ])
  assert.equal(well.allClear, true)
  assert.equal(only({ ejeep: null }), "yellow | Could not check: e-jeep. | ask waits")
  assert.equal(list({ ejeep: null }).nothing.includes("e-jeep"), false)
  assert.equal(list({}).nothing.includes("e-jeep"), false)
})

test("the minutes of a late e-jeep stop with an old answer: the trip can have left since", () => {
  const seen = (waitsState: WhatWaits["waitsState"], problem = LATE, now = "2026-12-28T11:12:00Z") =>
    only({ ejeep: { problems: [problem] } }, { waitsState, now: new Date(now) })
  assert.match(seen("ready")!, /has not left \| 1 hour 12 minutes late\. 6 people booked it\. \|/)
  assert.match(seen("old")!, /has not left \| 12 minutes late\. 6 people booked it\. \|/)
  // When a trip leaves stands in the timetable, so this time goes on.
  assert.match(
    seen("old", NOT_ON_DUTY, "2026-12-28T10:29:00Z")!,
    /\| The 6:30 PM trip to Luna leaves in 1 minute\. 1 person booked it\. \|/,
  )
})

test("new drivers and trackers", () => {
  const since = { oldestAt: "2026-12-22T02:00:00Z" }
  assert.equal(
    only({ applications: { count: 1, ...since } }),
    "yellow | 1 new driver waits for your yes | Waiting since 22 December. | Check /drivers?tab=applications",
  )
  assert.match(
    only({ applications: { count: 2, oldestAt: "2026-12-28T01:07:00Z" } })!,
    /\| The oldest has waited since 9:07 AM\. \|/,
  )
  assert.equal(
    only({ trackers: { count: 1, oldestAt: "2026-12-28T01:07:00Z" } }),
    "yellow | 1 tracker alert waits | A tracker in a vehicle is silent or has no power. The alert is from today, 9:07 AM. | Look /trackers",
  )
  assert.equal(
    only({ trackers: { count: 2, ...since } }),
    "yellow | 2 tracker alerts wait | The oldest is from 22 December. | Look /trackers",
  )
})

test("the number that drivers call", () => {
  const without = (...townsWithout: Municipality[]) => only({ officePhone: { townsWithout } })
  assert.equal(
    without("Conner"),
    "red | Drivers from Conner can't call the office | The number of the provincial office is empty. | Add it /office-phone",
  )
  assert.match(without("Conner", "Luna")!, /^red \| Drivers from 2 towns can't call the office \|/)
})

test("emergency numbers: what is empty everywhere, and what only some towns have", () => {
  const missing = (towns: Partial<Record<(typeof KINDS)[number], Municipality[]>>) =>
    only({
      emergencyPhones: {
        missing: KINDS.flatMap((kind) => (towns[kind] ? [{ kind, towns: towns[kind] }] : [])).reverse(),
      },
    })!
  const detail = (line: string) => line.split(" | ")[2]
  assert.equal(
    missing({ police: TOWNS, rescue: TOWNS, hospital: TOWNS }),
    "yellow | Emergency numbers are missing | The numbers of the police, the rescue team and the hospital are empty. | Add them /office-phone?show=emergency",
  )
  assert.equal(detail(missing({ hospital: TOWNS })), "The number of the hospital is empty.")
  assert.equal(
    detail(missing({ police: ["Conner", "Kabugao"], hospital: ["Luna"] })),
    "Some towns have no number for the police or the hospital.",
  )
  assert.equal(detail(missing({ police: ["Conner"] })), "Conner has no number for the police.")
  assert.equal(
    detail(missing({ police: ["Conner"], hospital: TOWNS })),
    "The number of the hospital is empty. Conner has no number for the police.",
  )
})

test("an account must be deleted within 30 days: grey, yellow in the last week, red from the day after the last one", () => {
  const asked = "2026-12-22T01:00:00Z" // 9 AM, so the last day is 21 January
  const seen = (now: string, count = 1) => only({ deletions: { count, oldestAt: asked } }, { now: new Date(now) })!
  const look = "Look /account-deletion"
  assert.equal(
    seen("2027-01-13T15:59:00Z"),
    `grey | 1 person wants their account deleted | It must be done by 21 January. | ${look}`,
  )
  assert.match(seen("2027-01-13T16:00:00Z"), /^yellow \| .* \| It must be done by 21 January\./)
  // The last evening is still in time, whatever the hour of the request was.
  assert.match(seen("2027-01-21T15:59:00Z"), /^yellow /)
  assert.equal(
    seen("2027-01-21T16:00:00Z"),
    `red | 1 person wants their account deleted | It is late. The last day was 21 January. | ${look}`,
  )
  assert.match(
    seen("2027-02-01T00:00:00Z", 2),
    /^red \| 2 people want their account deleted \| The first one is late\. The last day was 21 January\./,
  )
  assert.equal(deletionDeadline(asked).toISOString(), "2027-01-21T01:00:00.000Z")
  assert.deepEqual(
    ["2026-12-22T01:00:00Z", "2027-01-20T16:00:00Z", "2027-01-21T16:00:00Z"].map((now) =>
      deletionDaysLeft(asked, new Date(now)),
    ),
    [30, 0, -1],
  )
})

test("what could not be checked is one line, never a 0 and never 'nothing waits'", () => {
  const toDo = list({
    ...DRAWN,
    rides: null,
    applications: null,
    emergencyPhones: null,
    officePhone: { townsWithout: [] },
  })
  assert.deepEqual(read(toDo).slice(0, 2), [
    "red | 2 reports from passengers are open | The oldest is from today, 9:07 AM. | Read /incidents?status=open",
    "yellow | Could not check: rides, new drivers and emergency numbers. | ask waits",
  ])
  assert.deepEqual([toDo.nothing, toDo.allClear], [["SOS", "trackers"], false])
  assert.equal(only({ trackers: null }), "yellow | Could not check: trackers. | ask waits")
})

test("the two kinds of phone number have one name, but only when both could not be checked", () => {
  const unchecked = (parts: Partial<WaitsResponse>) => read(list({ ...DRAWN, ...parts })).filter((line) => line.includes("Could not"))
  assert.deepEqual(unchecked({ officePhone: null, emergencyPhones: null }), ["yellow | Could not check: office phone. | ask waits"])
  assert.deepEqual(unchecked({ emergencyPhones: null }), ["yellow | Could not check: emergency numbers. | ask waits"])
  // The office number is missing: that line stays true, and the one that was not checked is named beside it.
  const missing = read(list({ officePhone: { townsWithout: ["Luna"] }, emergencyPhones: null }))
  assert.equal(missing.length, 2)
  assert.match(missing.join("\n"), /Could not check: emergency numbers\./)
})

test("an old answer keeps its lines, and nothing in it is called empty", () => {
  const toDo = list(DRAWN, { waitsState: "old" })
  assert.equal(toDo.lines.length, 6)
  assert.deepEqual([toDo.nothing, toDo.allClear], [["SOS"], false])
  assert.deepEqual(
    [list({}, { waitsState: "old" }).nothing, list({}, { waitsState: "old" }).allClear],
    [["SOS"], false],
  )
})

test("without an answer only the SOS are known", () => {
  for (const waitsState of ["loading", "failed"] as const) {
    const toDo = list(undefined, { waitsState, sos: [sos(7)] })
    assert.deepEqual([toDo.lines.map(({ key }) => key), toDo.nothing, toDo.allClear], [["sos-7"], [], false])
  }
})

test("a town admin reads only about the own town", () => {
  const { checkedAt } = EMPTY
  const town: WaitsResponse = {
    checkedAt,
    municipality: "Luna",
    applications: { count: 1, oldestAt: "2026-12-27T02:00:00Z" },
    officePhone: { townsWithout: ["Luna"] },
    emergencyPhones: {
      missing: [
        { kind: "police", towns: ["Luna"] },
        { kind: "hospital", towns: ["Luna"] },
      ],
    },
  }
  const change = { waits: town, waitsState: "ready", sos: [], sosState: "ready", sosReadAt: NOW, now: NOW } as const
  assert.deepEqual(read(toDoList(change)), [
    "red | Drivers from Luna can't call the office | There is no number for Luna and none for the provincial office. | Add it /office-phone",
    "yellow | 1 new driver waits for your yes | Waiting since 27 December. | Check /drivers?tab=applications",
    "yellow | Emergency numbers are missing | The numbers of the police and the hospital in Luna are empty. | Add them /office-phone?show=emergency",
  ])
  assert.deepEqual(toDoList(change).nothing, ["SOS"])
  const one = { ...town, emergencyPhones: { missing: [{ kind: "police" as const, towns: ["Luna" as const] }] } }
  assert.match(read(toDoList({ ...change, waits: one }))[2]!, /\| The number of the police in Luna is empty\. \|/)

  const all = toDoList({ ...change, sos: [sos(9), sos(8), sos(7), sos(6), takenBy(5)] })
  for (const line of all.lines) if ("href" in line) assert.ok(canOpenPath("municipal_admin", line.href), line.href)
})

test("no line of the province leads to a page that is closed for it", () => {
  const all = list(
    {
      ...DRAWN,
      trackers: { count: 1, oldestAt: null },
      emergencyPhones: { missing: [{ kind: "police", towns: TOWNS }] },
      ejeep: { problems: [LATE] },
    },
    { sos: [sos(9), sos(8), sos(7), sos(6), takenBy(5)] },
  )
  assert.equal(all.lines.length, 14)
  for (const line of all.lines) if ("href" in line) assert.ok(canOpenPath("admin", line.href), line.href)
})

test("the numbers in the menu are the lines of the list", () => {
  assert.deepEqual(menuNumbers(DRAWN, { open: 1, handling: 2 }), {
    "/sos": { count: 1, tone: "danger", label: "1 SOS not taken yet" },
    "/incidents": { count: 2, tone: "danger", label: "2 reports from passengers are open" },
    "/trips": { count: 1, tone: "warning", label: "1 ride has not ended" },
    "/drivers": { count: 3, tone: "warning", label: "3 new drivers wait for your yes" },
    "/account-deletion": { count: 2, tone: "warning", label: "2 people want their account deleted" },
    "/feedback": { count: 2, tone: "warning", label: "2 new messages about the app" },
  })
  assert.deepEqual(menuNumbers(undefined, { open: 0, handling: 1 }), {
    "/sos": { count: 1, tone: "warning", label: "1 SOS is not closed yet" },
  })
  assert.equal(menuNumbers(undefined, { open: 0, handling: 2 })["/sos"]?.label, "2 SOS are not closed yet")
  assert.deepEqual(menuNumbers({ ...EMPTY, reports: null, rides: null }, { open: 0, handling: 0 }), {})
  const ejeep = (problems: EjeepProblem[] | null) =>
    menuNumbers({ ...EMPTY, ejeep: problems && { problems } }, { open: 0, handling: 0 })
  assert.deepEqual(ejeep([LATE]), { "/loops": { count: 1, tone: "warning", label: "1 problem with the e-jeep" } })
  assert.deepEqual(ejeep([LATE, NOT_ON_DUTY]), {
    "/loops": { count: 2, tone: "warning", label: "2 problems with the e-jeep" },
  })
  assert.deepEqual([ejeep([]), ejeep(null)], [{}, {}])
})

test("behind More: the sum, red as soon as something in it is", () => {
  const behind = ["/trackers", "/account-deletion", "/feedback"]
  const numbers = (change: Partial<WaitsResponse>) =>
    numberBehind(menuNumbers({ ...EMPTY, ...change }, { open: 1, handling: 0 }), behind)
  assert.deepEqual(numbers(DRAWN), { count: 4, tone: "warning", label: "4 things wait here" })
  assert.deepEqual(numbers({ trackers: { count: 1, oldestAt: null } }), {
    count: 1,
    tone: "warning",
    label: "1 thing waits here",
  })
  assert.equal(numbers({}), null)
  // By the server's clock.
  const late = { checkedAt: "2027-01-22T01:00:00Z", deletions: { count: 1, oldestAt: "2026-12-22T01:00:00Z" } }
  assert.deepEqual(numbers(late), { count: 1, tone: "danger", label: "1 thing waits here" })
})

test("how old the list is", () => {
  const words = (seconds: number) => updatedWords(new Date(NOW.getTime() - seconds * 1000), NOW)
  assert.deepEqual(
    [words(0), words(89), words(90), words(200), words(50_400)],
    [
      "Updated a moment ago",
      "Updated a moment ago",
      "Updated 1 minute ago",
      "Updated 3 minutes ago",
      "Updated 14 hours ago",
    ],
  )
})

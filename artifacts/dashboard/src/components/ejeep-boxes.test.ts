import { elementsIn, textOf } from "../test-support/render"
import { buttonIn, partsOf, pressIn, wordsOf } from "../test-support/ejeep-view"
import {
  BENJIE,
  EJEEP_NOW,
  NESTOR,
  TODAY,
  anEjeepDay,
  bookedTrip,
  lateProblem,
  roadTrip,
  todaysTrips,
  toldSix,
} from "../test-support/ejeep"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import type { ReactElement } from "react"
import type { EjeepDayResponse, EjeepDayRun, EjeepProblem } from "@workspace/api-client-react"
import { cancelDone, driverDone, endDone } from "../lib/ejeep-day"
import type { EjeepRequest } from "./ejeep-window"

const { EjeepProblemBox, EjeepDoneBox } = await import("./ejeep-boxes")

const NOW = new Date(EJEEP_NOW)
const NO_PHONE = { driver: { ...BENJIE, phone: null, onDutySince: null, problem: null } }

function yellow(over: Partial<EjeepProblem> = {}, today: Partial<EjeepDayResponse> = {}, now = NOW) {
  const asked: EjeepRequest[] = []
  const box = EjeepProblemBox({
    problem: lateProblem(over),
    today: anEjeepDay(today),
    now,
    onAsk: (request) => void asked.push(request),
  })
  return {
    box,
    asked,
    words: wordsOf(box),
    buttons: partsOf(box)
      .filter((el) => el.props.variant === "outline")
      .map(textOf),
  }
}

test("a trip has not left: how late, how many people, where the e-jeep is, and what the office can do", () => {
  const { box, asked, words } = yellow()
  assert.deepEqual(words, [
    "The 11:30 AM trip to Luna has not left",
    "12 minutes late. 6 people booked it. The e-jeep is near Pudtol terminal, Pudtol, seen 1 minute ago. ",
    "© OpenStreetMap",
    " (opens in a new tab)",
    "Call 0917 000 1107",
    "Cancel this trip",
  ])
  const call = partsOf(box).find((el) => el.type === "a" && el.props.href === "tel:09170001107")
  assert.equal(call?.props["aria-label"], "Call 0917 000 1107, Benjie")
  pressIn(box, "Cancel this trip")
  assert.deepEqual(asked, [{ kind: "cancel", date: TODAY, run: todaysTrips()[7], only: true }])
})

test("the yellow box says it once: the minutes go on, but only the title is read aloud", () => {
  const { box } = yellow()
  const aloud = partsOf(box).filter((el) => el.props.role === "alert")
  assert.deepEqual(aloud.map(textOf), ["The 11:30 AM trip to Luna has not left"])
})

test("the e-jeep is still on another trip: that explains why this one has not left", () => {
  const runs = todaysTrips().map((run) => (run.id === 107 ? roadTrip() : run))
  assert.match(
    yellow({}, { runs }).words[1]!,
    /^12 minutes late\. 6 people booked it\. The e-jeep is still on the 11:00 AM trip to Pudtol\. The e-jeep is near /,
  )
})

test("a trip that the first page of the driver's app has given up: where it stands now", () => {
  const says = (state: EjeepDayRun["state"], over: Partial<EjeepProblem> = {}) => {
    const runs = todaysTrips().map((run) => (run.id === 108 ? { ...run, state } : run))
    return yellow(over, { runs }, new Date("2026-12-31T11:51:00+08:00")).words[1]!
  }
  assert.match(
    says("not_left"),
    /^21 minutes late\. 6 people booked it\. The driver finds it in the app under Details, Trips\. The e-jeep was /,
  )
  // While people get on, the first page keeps it, with the big button "Start trip".
  assert.doesNotMatch(says("boarding"), /in the app/)
  assert.doesNotMatch(says("planned"), /in the app/)
  assert.doesNotMatch(says("not_left", { kind: "nobody_may_drive" }), /in the app/)
})

test("the server and the driver's app give a trip up in the same minute, and the app calls the place like that", () => {
  const code = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8")
  assert.match(code("driver/components/home/DriverMapHome.tsx"), />Details<\/Text>/)
  assert.match(code("driver/components/ejeep/EjeepSheet.tsx"), /<SectionTitle>Trips<\/SectionTitle>/)
  assert.match(code("driver/lib/ejeep-home.ts"), /LATE_KEPT_MS = 20 \* MINUTE/)
  assert.match(code("api-server/src/lib/fixed-loop.ts"), /LATE_DEPARTURE_MS = 20 \* 60_000/)
})

test("without a number there is no button to call, and nobody looks for one", () => {
  const { words, buttons } = yellow({}, { ...NO_PHONE, place: null })
  assert.equal(words[1], "12 minutes late. 6 people booked it. No phone number is saved for this driver.")
  assert.deepEqual(buttons, ["Cancel this trip"])
})

test("a trip that nobody ended: end it, or cancel it when it never left", () => {
  const yesterday = {
    serviceDate: "2026-12-30",
    departureAt: "2026-12-30T10:30:00.000Z",
    direction: "to_asc",
    kind: "trip_open",
    runId: 90,
  } as const
  const left = roadTrip({ id: 90, serviceDate: "2026-12-30", departureAt: yesterday.departureAt, direction: "to_asc" })
  const ended = yellow({ ...yesterday, startedAt: "2026-12-30T10:34:00.000Z" }, { open: [left] })
  assert.equal(ended.words[0], "The 6:30 PM trip to Luna of Wed, Dec 30 has not ended")
  assert.match(
    ended.words[1]!,
    /This is E-jeep trip #90\./,
    "so it is called on the page Rides, which sends people here",
  )
  assert.doesNotMatch(yellow().words[1]!, /#/, "a trip of today stands in the list with its number")
  assert.deepEqual(ended.buttons, ["Call 0917 000 1107", "End this trip"])
  pressIn(ended.box, "End this trip")
  assert.deepEqual(ended.asked, [{ kind: "end", run: left }])

  const boarding = bookedTrip("18:30", 2, { id: 90, serviceDate: "2026-12-30", state: "boarding", left: false })
  const stuck = yellow(yesterday, { open: [boarding] })
  assert.deepEqual(stuck.buttons, ["Call 0917 000 1107", "Cancel this trip"])
  pressIn(stuck.box, "Cancel this trip")
  assert.deepEqual(stuck.asked, [{ kind: "cancel", date: "2026-12-30", run: boarding, only: true }])
  // Somebody else did it, and the next answer is not here yet.
  assert.deepEqual(yellow(yesterday).buttons, ["Call 0917 000 1107"])
})

test("nobody may drive: why, another driver, or cancel the trips", () => {
  const { box, asked, words, buttons } = yellow(
    { kind: "nobody_may_drive" },
    { driver: { ...BENJIE, onDutySince: null, problem: "account_off" } },
  )
  assert.deepEqual(words.slice(0, 2), [
    "Nobody may drive the e-jeep",
    "6 people booked the 11:30 AM trip to Luna. Benjie Siababa has the e-jeep now. This account is switched off, so nobody may drive the e-jeep.",
  ])
  assert.deepEqual(buttons, ["Change driver", "Cancel several trips"])
  pressIn(box, "Change driver")
  pressIn(box, "Cancel several trips")
  assert.deepEqual(asked, [{ kind: "driver" }, { kind: "cancel", date: TODAY }])
})

test("the driver is not on duty shortly before a booked trip: call, or another driver", () => {
  const { box, asked, buttons } = yellow({ kind: "not_on_duty" })
  assert.deepEqual(buttons, ["Call 0917 000 1107", "Change driver"])
  pressIn(box, "Change driver")
  assert.deepEqual(asked, [{ kind: "driver" }])
})

// --- what was done ----------------------------------------------------------------------

type Props = Parameters<typeof EjeepDoneBox>[0]
const green = (over: Partial<Props>) => {
  const pressed: string[] = []
  const box = EjeepDoneBox({
    done: cancelDone({ cancelled: [108], skipped: [], told: toldSix() }, todaysTrips(), NOW),
    boxRef: { current: null },
    onClose: () => void pressed.push("close"),
    onCancelNext: null,
    ...over,
  }) as ReactElement<{ className: string }>
  return { box, pressed, words: wordsOf(box) }
}

test("what was done, who hears it, and whom to call: with the number and the stop", () => {
  const { box, pressed, words } = green({})
  assert.deepEqual(words, [
    "The 11:30 AM trip to Luna is cancelled",
    "6 people had booked. 5 of them get the message on their phone, 1 has no phone for messages. Please call the driver too: ",
    "0917 000 1107",
    ".",
    "Please call:",
    ...["Maria Cruz", ", ", "0917 000 1203", ", 1 person, stop: Capitol"],
    "Close",
  ])
  assert.deepEqual(
    partsOf(box)
      .filter((el) => el.type === "a")
      .map((el) => [el.props.href, el.props["aria-label"]]),
    [
      ["tel:09170001107", "Call 0917 000 1107, the driver"],
      ["tel:09170001203", "Call 0917 000 1203, Maria Cruz"],
    ],
  )
  assert.match(box.props.className, /border-success/)
  assert.ok("data-keeps-page" in box.props, "the people to call stand nowhere else")
  pressIn(box, "Close")
  assert.deepEqual(pressed, ["close"])
})

test("the keyboard and the screen reader come to the box after sending", () => {
  const boxRef = { current: null }
  const { box } = green({ boxRef })
  const props = box.props as unknown as Record<string, unknown>
  assert.deepEqual([props.ref, props.tabIndex], [boxRef, -1])
  const named = [props["aria-labelledby"], props["aria-describedby"]].map((id) =>
    textOf(elementsIn(box).find((el) => el.props.id === id)),
  )
  assert.equal(named[0], "The 11:30 AM trip to Luna is cancelled")
  assert.match(named[1]!, /^6 people had booked\./)
})

test("nothing was done: the box is not green", () => {
  const done = cancelDone(
    {
      cancelled: [],
      skipped: [{ id: 108, why: "left" }],
      told: toldSix({ people: 0, told: 0, toCall: [], driver: null }),
    },
    todaysTrips(),
    NOW,
  )
  const { box, words } = green({ done })
  assert.deepEqual(words, ["No trip was cancelled", "The 11:30 AM trip had left already.", "Close"])
  assert.doesNotMatch(box.props.className, /success/)
})

test("the e-jeep could not go on: the next trips can be cancelled right here, as long as some are left", () => {
  const done = endDone(
    { endedEarly: true, carried: 14, told: toldSix({ people: 0, told: 0, toCall: [], driver: null }) },
    roadTrip(),
    NOW,
  )
  let asked = 0
  const { box } = green({ done, onCancelNext: () => void asked++ })
  pressIn(box, "Cancel the next trips")
  assert.equal(asked, 1)
  assert.equal(buttonIn(green({ done, onCancelNext: null }).box, "Cancel the next trips"), undefined)
  assert.equal(
    buttonIn(green({ onCancelNext: () => {} }).box, "Cancel the next trips"),
    undefined,
    "only after a breakdown",
  )
})

test("a new driver: both to call, also one without a number", () => {
  const done = driverDone(
    {
      changed: true,
      driver: { ...NESTOR, phone: null, told: false },
      before: { ...BENJIE, onDuty: true, told: true },
    },
    true,
  )
  assert.deepEqual(green({ done }).words, [
    "Nestor Pagulayan drives the e-jeep now",
    "Benjie gets a message on the phone, Nestor does not. Nestor must press “Start duty” in the app.",
    "Please call:",
    ...["Nestor Pagulayan", ", no phone number is saved, starts the trips now"],
    ...["Benjie Siababa", ", ", "0917 000 1107", ", can't start a trip any more"],
    "Close",
  ])
})

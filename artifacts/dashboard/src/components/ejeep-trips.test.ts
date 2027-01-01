import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import { buttonIn, partsOf, pressIn, wordsOf } from "../test-support/ejeep-view"
import {
  EJEEP_NOW,
  MARIA,
  TODAY,
  aTrip,
  anEjeepDay,
  bookedTrip,
  cancelledTrip,
  doneTrip,
  roadTrip,
  todaysTrips,
  tripsOn,
} from "../test-support/ejeep"
import assert from "node:assert/strict"
import test from "node:test"
import { act } from "react"
import type { EjeepDayRun } from "@workspace/api-client-react"
import type { EjeepRequest } from "./ejeep-window"

const { EjeepTrips, EjeepDayButtons, PastDay } = await import("./ejeep-trips")
const { FilterChips } = await import("./filter-chips")

const NOW = new Date(EJEEP_NOW)

function list(runs: EjeepDayRun[], over: Partial<Parameters<typeof EjeepTrips>[0]> = {}) {
  const asked: EjeepRequest[] = []
  const shown: boolean[] = []
  const view = EjeepTrips({
    runs,
    isToday: true,
    isOff: false,
    now: NOW,
    showsEarlier: false,
    onShowEarlier: (next) => void shown.push(next),
    onAsk: (request) => void asked.push(request),
    ...over,
  })
  const parts = partsOf(view)
  return {
    view,
    asked,
    shown,
    parts,
    words: wordsOf(view),
    rows: parts.filter((el) => el.type === "li" && String(el.props.className).includes("grid")),
  }
}
const names = (parts: ReturnType<typeof partsOf>) => parts.map((el) => el.props["aria-label"]).filter(Boolean)

test("the day of the drawing: what is over is one line, then one row for each trip with its state and its button", () => {
  const { words, rows, parts } = list(todaysTrips())
  assert.deepEqual(words.slice(0, 14), [
    ...["Earlier today: 7 trips. 6 done, 1 cancelled.", "Show"],
    ...["11:30 AM", "To Luna", "#108", "12 minutes late", "6 booked, 23 places free", "Cancel"],
    ...["12:00 PM", "To Pudtol", "#109", "Planned", "11 booked, 18 places free", "Cancel"],
  ])
  assert.deepEqual(words.slice(-6), ["6:30 PM", "To Luna", "#116", "Planned", "Nobody has booked yet", "Cancel"])
  assert.equal(rows.length, 9)
  assert.deepEqual(names(parts).slice(0, 2), ["Cancel the 11:30 AM trip to Luna", "Cancel the 12:00 PM trip to Pudtol"])
})

test("the earlier trips can be shown: then all stand there in the order of the day", () => {
  const closed = list(todaysTrips())
  assert.equal(buttonIn(closed.view, "Show")?.props["aria-expanded"], false)
  pressIn(closed.view, "Show")
  const open = list(todaysTrips(), { showsEarlier: true })
  assert.equal(buttonIn(open.view, "Hide")?.props["aria-expanded"], true)
  pressIn(open.view, "Hide")
  assert.deepEqual([closed.shown, open.shown], [[true], [false]])
  assert.equal(open.rows.length, 16)
  assert.deepEqual(wordsOf(open.rows[1]).slice(0, 5), ["6:30 AM", "To Luna", "#102", "Done", "14 people rode, 14.1 km"])
})

test("each row has one button, and it opens the window of that trip", () => {
  const late = bookedTrip("11:30", 6)
  const boarding = bookedTrip("11:30", 6, { state: "boarding", left: false, canCancel: true })
  const broken = cancelledTrip("12:00", 11, { comeBack: "same_places" })
  const cases: [EjeepDayRun, string | null, EjeepRequest | null][] = [
    [late, "Cancel the 11:30 AM trip to Luna", { kind: "cancel", date: TODAY, run: late, only: true }],
    [boarding, "Cancel the 11:30 AM trip to Luna", { kind: "cancel", date: TODAY, run: boarding, only: true }],
    [roadTrip(), "End this trip: the 11:00 AM trip to Pudtol", { kind: "end", run: roadTrip() }],
    [broken, "Bring back the 12:00 PM trip to Pudtol", { kind: "restore", runs: [broken] }],
    [doneTrip("11:00", 12, 14.2, "gps"), null, null],
  ]
  for (const [trip, name, request] of cases) {
    const { rows, asked } = list([trip], { showsEarlier: true })
    const buttons = partsOf(rows[0]).filter((el) => el.props.variant === "outline")
    assert.deepEqual(
      buttons.map((el) => el.props["aria-label"]),
      name ? [name] : [],
    )
    if (buttons[0]) (buttons[0].props.onClick as () => void)()
    assert.deepEqual(asked, request ? [request] : [])
  }
})

test("a cancelled trip: why, how many had booked, and whom nobody has told", () => {
  const told = cancelledTrip("11:30", 6, {
    comeBack: "same_places",
    toCall: [MARIA, { ...MARIA, name: "Ador Bayan", phone: null, people: 2, stop: "Turod" }],
  })
  const { words, parts } = list([told])
  assert.deepEqual(words, [
    ...["11:30 AM", "To Luna", "#108", "Cancelled", "The e-jeep is broken. 6 had booked.", "Bring back"],
    ...["Please call:", "Maria Cruz", ", ", "0917 000 1203", ", 1 person, stop: Capitol"],
    ...["Ador Bayan", ", no phone number is saved, 2 people, stop: Turod"],
  ])
  assert.equal(parts.find((el) => el.type === "a")?.props.href, "tel:09170001203")
})

test("several trips that can come back have one button above the list; a single one has only its own", () => {
  const cancelled = tripsOn("2027-01-02").map((trip) =>
    cancelledTrip(...hourOf(trip), { serviceDate: "2027-01-02", comeBack: "book_again" }),
  )
  const all = list(cancelled, { isToday: false })
  assert.equal(all.words[0], "Bring back 16 trips")
  pressIn(all.view, "Bring back 16 trips")
  assert.deepEqual(all.asked, [{ kind: "restore", runs: cancelled }])
  const one = list([cancelledTrip("12:00", 0, { comeBack: "book_again" }), aTrip("12:30")])
  assert.deepEqual(
    one.words.filter((words) => words.startsWith("Bring back")),
    ["Bring back"],
  )
})
const hourOf = (trip: EjeepDayRun): [string, number] => [
  new Date(Date.parse(trip.departureAt) + 8 * 3_600_000).toISOString().slice(11, 16),
  0,
]

test("another day shows all its trips; a past one with the kilometres of each", () => {
  const coming = list(tripsOn("2027-01-02", { "16:00": 4 }), { isToday: false })
  assert.equal(coming.rows.length, 16)
  assert.equal(names(coming.parts)[0], "Cancel the 6:00 AM trip to Pudtol on Sat, Jan 2")
  const past = [
    doneTrip("06:00", 9, 14.2, "gps", { serviceDate: "2026-12-29" }),
    doneTrip("06:30", 2, 13.8, "gps_partial", { serviceDate: "2026-12-29" }),
    doneTrip("07:00", 4, null, "no_gps", { serviceDate: "2026-12-29" }),
  ]
  assert.deepEqual(
    list(past, { isToday: false }).words.filter((words) => words.includes("rode")),
    ["9 people rode, 14.2 km", "2 people rode, ~13.8 km", "4 people rode, — km"],
  )
})

test("a day without trips says so, and why when the e-jeep is switched off", () => {
  assert.deepEqual(list([], { isToday: false }).words, ["No e-jeep trips on this day"])
  assert.deepEqual(list([], { isOff: true }).words, ["No trips are planned: the e-jeep is switched off"])
  // In the evening everything is over.
  const over = list(todaysTrips().slice(0, 7))
  assert.deepEqual(over.words, ["Earlier today: 7 trips. 6 done, 1 cancelled.", "Show", "No trip is left today."])
})

test("on a phone the buttons are big enough for a finger, and no text is smaller than 13 px", () => {
  const { parts } = list([...todaysTrips().slice(0, 15), cancelledTrip("18:30", 1, { comeBack: "same_places" })], {
    showsEarlier: true,
  })
  for (const button of parts.filter((el) => el.props.variant === "outline"))
    assert.match(String(button.props.className), /\bh-11\b/)
  assert.doesNotMatch(JSON.stringify(parts.map((el) => el.props.className)), /text-xs|text-\[1[012]px\]/)
})

// --- the days -------------------------------------------------------------------------------

function days(day: string) {
  const asked: string[] = []
  // The date field has a state of its own and is looked at below.
  const parts = elementsIn(
    EjeepDayButtons({ day, days: anEjeepDay(), now: NOW, onDay: (next) => void asked.push(next) }),
  )
  const chips = parts.find((el) => el.type === FilterChips)!
  return { asked, chips, field: parts.find((el) => el.type === PastDay) }
}

test("today, six more days and the past are one press away", () => {
  const { asked, chips, field } = days(TODAY)
  const { value, options, onValueChange } = chips.props as {
    value: string
    options: { value: string; label: string }[]
    onValueChange: (value: string) => void
  }
  assert.deepEqual(
    options.map(({ label }) => label),
    ["Today", "Fri 1", "Sat 2", "Sun 3", "Mon 4", "Tue 5", "Wed 6", "Past days"],
  )
  assert.equal(options.find((option) => option.value === value)?.label, "Today")
  assert.equal(field, undefined)
  onValueChange(options[2]!.value)
  onValueChange(options[7]!.value)
  assert.deepEqual(asked, ["2027-01-02", "2026-12-30"], "the past begins with yesterday")
})

test("a past day is chosen in a date field, which passes on whole dates only", async (t) => {
  const { chips, field } = days("2026-12-28")
  const { value, options } = chips.props as { value: string; options: { value: string; label: string }[] }
  assert.equal(options.find((option) => option.value === value)?.label, "Past days")
  assert.deepEqual([field?.props.day, field?.props.last], ["2026-12-28", "2026-12-30"])

  const asked: string[] = []
  const { tree, end } = await run(() =>
    PastDay({ day: "2026-12-28", last: "2026-12-30", now: NOW, onDay: (next) => void asked.push(next) }),
  )
  t.after(end)
  /** Beside the field, and read aloud when it changes. */
  const shown = () => textOf(partsOf(tree()).find((el) => el.props.role === "status"))
  assert.equal(shown(), "Monday, 28 December")
  const input = () => partsOf(tree()).find((el) => el.props.type === "date")!
  const type = (next: string, valid: boolean) =>
    act(async () =>
      (input().props.onChange as (event: object) => void)({ target: { value: next, validity: { valid } } }),
    )
  assert.deepEqual([input().props.value, input().props.max], ["2026-12-28", "2026-12-30"])
  assert.ok(input().props.min, "a year that is only half typed, like 0002, is no day")
  assert.ok(
    input().props["data-typed-for-now"],
    "the day stands in the address: a new version of the page shows it again",
  )
  await type("", true)
  assert.equal(input().props.value, "", "the field stays as it was typed")
  await type("0002-12-29", false)
  // In January somebody types only the day and the month, and the year is the new one: the list below stays, and says which day it is.
  await type("2027-12-27", false)
  assert.deepEqual([input().props.value, shown(), asked], ["2027-12-27", "Monday, 28 December", []])
  await type("2026-12-29", true)
  assert.deepEqual(asked, ["2026-12-29"])
  assert.equal(textOf(partsOf(tree()).find((el) => el.props.htmlFor === input().props.id)), "Which day?")
})

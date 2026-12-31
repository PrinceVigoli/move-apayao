import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import { buttonIn, partsOf, pressIn, wordsOf } from "../test-support/ejeep-view"
import {
  EJEEP_NOW,
  TODAY,
  anEjeepDay,
  bookedTrip,
  cancelledTrip,
  doneTrip,
  lateProblem,
  roadTrip,
  todaysTrips,
  toldSix,
  tripsOn,
} from "../test-support/ejeep"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { getGetEjeepDayQueryKey, type EjeepDayResponse } from "@workspace/api-client-react"
import { readAgain } from "../lib/change-loaded"
import { cancelDone, endDone } from "../lib/ejeep-day"
import { newQueryClient } from "../lib/query-client"

const { default: Loops } = await import("./loops")
const { EjeepProblemBox, EjeepDoneBox } = await import("../components/ejeep-boxes")
const { EjeepDriverPart, EjeepSwitchPart, EjeepStopsPart } = await import("../components/ejeep-side")
const { EjeepDayButtons, EjeepTrips } = await import("../components/ejeep-trips")
const { EjeepWindow } = await import("../components/ejeep-window")
const { SectionCard } = await import("../components/section-card")
const { ErrorState, LoadingState, NotUpToDate } = await import("../components/query-state")
const { Button } = await import("../components/ui/button")

type AnyElement = ReactElement<Record<string, unknown>>
/** "away": no internet. "broken": the server is there, but something is wrong with it. */
type Answer = EjeepDayResponse | Promise<EjeepDayResponse> | "away" | "broken"

const SATURDAY = "2027-01-02"
const aDay = (date: string, over: Partial<EjeepDayResponse> = {}) => anEjeepDay({ date, runs: tripsOn(date), ...over })

/**
 * The page as the browser keeps it. `answers`: what the server says, by "?date=...", and "" for today. `fast`: the clock
 * of this computer is wrong. `before`: the days that somebody looked at `ago`, then they went to another page;
 * `failed`: the last try there did not work. `client`: with `newQueryClient()` a question is tried again, as in the browser.
 */
async function open(
  t: TestContext,
  answers: Record<string, Answer>,
  search = "",
  {
    clock = false,
    fast = 0,
    before = {} as Record<string, EjeepDayResponse>,
    ago = 180_000,
    failed = false,
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: "always" } },
    }),
  } = {},
) {
  if (clock) t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: EJEEP_NOW + 7_000 + fast })
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const query = new URL(url, "https://x").search
    asked.push(query)
    const answer = answers[query]
    if (!answer || answer === "away") throw new TypeError("Failed to fetch")
    if (answer === "broken") return Response.json({ error: "Internal server error" }, { status: 500 })
    return Response.json(await answer)
  })
  for (const [query, day] of Object.entries(before)) {
    const date = new URLSearchParams(query).get("date")
    client.setQueryData(getGetEjeepDayQueryKey(date ? { date } : undefined), day, { updatedAt: Date.now() - ago })
  }
  for (const query of failed ? client.getQueryCache().getAll() : [])
    query.setState({ status: "error", error: new TypeError("Failed to fetch"), errorUpdateCount: 1 })
  const at = memoryLocation({ path: "/loops", searchPath: search, record: true })
  const view = await run(Loops, (node) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(Router, { hook: at.hook, searchHook: at.searchHook }, node),
    ),
  )
  t.after(async () => {
    await view.end()
    client.clear()
  })
  const settle = () =>
    act(async () => {
      for (let turn = 0, quiet = 0; turn < 40 && quiet < 4; turn++) {
        await new Promise(setImmediate)
        if (clock) t.mock.timers.tick(1)
        else await new Promise((resolve) => setTimeout(resolve, 0))
        quiet = client.isFetching() === 0 ? quiet + 1 : 0
      }
    })
  const all = (type: unknown) => elementsIn(view.tree()).filter((el) => el.type === type) as AnyElement[]
  const one = (type: unknown) => {
    const [found, ...more] = all(type)
    assert.ok(found && more.length === 0, `${more.length + (found ? 1 : 0)} of them`)
    return found
  }
  await settle()
  return {
    client,
    asked,
    all,
    one,
    settle,
    tree: view.tree,
    address: () => at.history!.at(-1),
    /** How often the Back button of the browser stays on this page. */
    steps: () => at.history!.length - 1,
    refresh: async () => {
      await act(async () => void client.refetchQueries({ type: "active" }))
      await settle()
    },
    /** As after a press: what is on its way is stopped, and everything is asked from the beginning. */
    again: async () => {
      await act(async () => readAgain(client, { queryKey: getGetEjeepDayQueryKey() }))
      await settle()
    },
    /** Lets time go by. */
    wait: async (ms: number) => {
      await act(async () => t.mock.timers.tick(ms))
      await settle()
    },
    choose: async (day: string) => {
      await act(async () => (one(EjeepDayButtons).props.onDay as (day: string) => void)(day))
      await settle()
    },
    press: (type: unknown, name: string) => act(async () => pressIn(one(type), name)),
    /** A button of the page's own; those of its parts are found with `one`. */
    button: (name: string) => (all(Button) as AnyElement[]).find((el) => textOf(el) === name),
    /** What the windows have to answer now. */
    request: () => one(EjeepWindow).props.request,
    ids: () => (one(EjeepTrips).props.runs as { id: number }[]).map(({ id }) => id),
  }
}

test("the page of the drawing, in the order of a phone: what is wrong, the driver, the trips, the rest", () => {
  const client = new QueryClient()
  // Half a minute later, so that the time the test needs does not matter.
  const now = new Date(EJEEP_NOW + 30_000).toISOString()
  client.setQueryData(getGetEjeepDayQueryKey(), anEjeepDay({ now, problems: [lateProblem()] }))
  const page = createElement(
    QueryClientProvider,
    { client },
    createElement(Router, { ssrPath: "/loops" }, createElement(Loops)),
  )
  const words = wordsOf(page)
  assert.deepEqual(words.slice(0, 3), [
    "E-jeep",
    "The 11:30 AM trip to Luna has not left",
    "12 minutes late. 6 people booked it. The e-jeep is near Pudtol terminal, Pudtol, seen 1 minute ago. ",
  ])
  const order = [
    "Cancel this trip",
    "Benjie Siababa",
    "Trips",
    "Cancel several trips",
    "Today",
    "Past days",
    "Earlier today: 7 trips. 6 done, 1 cancelled.",
    "11:30 AM",
    "6:30 PM",
    "~70.7 km in 6 trips",
    "Stops and road",
    "Passengers can book the e-jeep",
  ]
  assert.deepEqual(
    order.map((text) => words.indexOf(text)).filter((place, n, places) => place > (places[n - 1] ?? 0)).length,
    order.length,
    words.join(" | "),
  )
  const markup = renderToStaticMarkup(page)
  assert.deepEqual(
    [...markup.matchAll(/<h([1-6])/g)].map(([, level]) => level),
    ["1", "2", "2", "2", "2"],
  )
  assert.doesNotMatch(markup, /E-Jeep/)
  // The frame under the list has it; the text inside is bigger.
  assert.deepEqual(markup.match(/text-xs|text-\[1[012]px\]/g), ["text-xs"])
  client.clear()
})

test("when all is well there is no box above the trips", async (t) => {
  const page = await open(t, { "": anEjeepDay() })
  assert.deepEqual(
    [page.all(EjeepProblemBox).length, page.all(EjeepDoneBox).length, page.all(NotUpToDate).length],
    [0, 0, 0],
  )
  assert.deepEqual(page.asked, [""], "only today was asked")
})

test("each problem has its own box", async (t) => {
  const open90 = roadTrip({ id: 90, serviceDate: "2026-12-30", departureAt: "2026-12-30T10:30:00.000Z" })
  const problems = [
    lateProblem({ kind: "trip_open", runId: 90, serviceDate: "2026-12-30", departureAt: open90.departureAt }),
    lateProblem(),
  ]
  const page = await open(t, { "": anEjeepDay({ problems, open: [open90] }) })
  assert.deepEqual(
    page.all(EjeepProblemBox).map((el) => el.props.problem),
    problems,
  )
  await act(async () => pressIn(page.all(EjeepProblemBox)[0], "End this trip"))
  assert.deepEqual(page.request(), { kind: "end", run: open90 })
})

test("today is asked again every 15 seconds, also in a hidden tab: nobody comes back to an old list", async (t) => {
  const page = await open(t, { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }, "", { clock: true })
  await page.wait(15_000)
  assert.deepEqual(page.asked, ["", ""])
  browser.visibilityState = "hidden"
  t.after(() => void (browser.visibilityState = "visible"))
  await page.wait(15_000)
  assert.deepEqual(page.asked, ["", "", ""])
  // The driver and the problems are always those of today, so today is asked too while another day is open.
  await page.choose(SATURDAY)
  page.asked.length = 0
  await page.wait(15_000)
  assert.deepEqual(page.asked.sort(), ["", `?date=${SATURDAY}`])
})

test("the open day stands in the address, today does not", async (t) => {
  const page = await open(t, { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) })
  assert.equal(page.ids()[0], 101)
  await page.choose(SATURDAY)
  assert.equal(page.address(), `/loops?day=${SATURDAY}`)
  assert.equal(page.ids()[0], 201)
  assert.deepEqual([page.one(EjeepTrips).props.isToday, page.one(EjeepDayButtons).props.day], [false, SATURDAY])
  await page.choose(TODAY)
  assert.equal(page.address(), "/loops")
  assert.equal(page.ids()[0], 101)
  assert.equal(page.steps(), 0, "Back leaves the page, however many days were looked at")
})

test("opened with a day in the address it shows that day; a day that can't be shown is today", async (t) => {
  const page = await open(t, { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }, `day=${SATURDAY}`)
  assert.equal(page.ids()[0], 201)
  await act(async () => (page.button("Cancel several trips")!.props.onClick as () => void)())
  assert.deepEqual(page.request(), { kind: "cancel", date: SATURDAY })
  const { today, day } = page.one(EjeepWindow).props.days as { today: EjeepDayResponse; day: EjeepDayResponse }
  assert.deepEqual([today.date, day.date], [TODAY, SATURDAY], "the window knows the trips of both")
  for (const wrong of ["2027-01-07", "2027-02-31", "tomorrow", TODAY]) {
    const other = await open(t, { "": anEjeepDay() }, `day=${wrong}`)
    assert.deepEqual([other.ids()[0], other.asked], [101, [""]], wrong)
  }
})

test("a past day has its kilometres and their sum, and nothing to cancel", async (t) => {
  const date = "2026-12-29"
  const over = { serviceDate: date }
  const runs = [
    doneTrip("06:00", 9, 14.2, "gps", over),
    doneTrip("06:30", 2, 13.8, "gps_partial", over),
    doneTrip("07:00", 4, null, "no_gps", over),
  ]
  const page = await open(t, { "": anEjeepDay(), [`?date=${date}`]: aDay(date, { runs }) }, `day=${date}`)
  const footer = () =>
    page
      .all(SectionCard)
      .map((el) => textOf(el.props.footer as ReactElement))
      .join("")
  // With the day: the numbers go into a report, and the date field can show something else.
  assert.match(footer(), /^Tuesday, 29 December: ~28\.0 km in 3 trips/)
  assert.match(footer(), /~ means that a part of the way was not measured, a dash that nothing was\./)
  assert.equal(page.button("Cancel several trips"), undefined)
  // Before the first trip of a day there is no sum.
  const morning = await open(t, { "": anEjeepDay({ runs: tripsOn(TODAY) }) })
  assert.deepEqual(
    morning
      .all(SectionCard)
      .map((el) => el.props.footer)
      .filter(Boolean),
    [],
  )
})

test("at midnight the page goes on to the new day by itself", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ now: "2026-12-31T15:59:50.000Z" }) }
  const page = await open(t, answers)
  const buttons = () => page.one(EjeepDayButtons).props as { day: string; days: EjeepDayResponse }
  assert.deepEqual([buttons().day, buttons().days.today], [TODAY, TODAY])
  answers[""] = aDay("2027-01-01", { today: "2027-01-01", lastDay: "2027-01-07", now: "2026-12-31T16:00:05.000Z" })
  await page.refresh()
  assert.deepEqual([buttons().day, buttons().days.today], ["2027-01-01", "2027-01-01"])
  assert.equal(page.one(EjeepTrips).props.isToday, true)
  assert.equal(page.ids()[0], 101)
})

test("what was done yesterday is gone with the day: nobody tells callers that the trip of today does not come", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ now: "2026-12-31T15:59:50.000Z" }) }
  const page = await open(t, answers)
  await act(async () =>
    (page.one(EjeepWindow).props.onDone as (done: object) => void)(
      cancelDone({ cancelled: [108], skipped: [], told: toldSix() }, todaysTrips(), new Date(EJEEP_NOW)),
    ),
  )
  await page.refresh()
  assert.equal(page.all(EjeepDoneBox).length, 1)
  answers[""] = aDay("2027-01-01", { today: "2027-01-01", lastDay: "2027-01-07", now: "2026-12-31T16:00:05.000Z" })
  await page.refresh()
  assert.equal(page.all(EjeepDoneBox).length, 0)
})

test("done just after midnight: the box with its phone numbers stays when the page goes on to the new day", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ now: "2026-12-31T15:59:50.000Z" }) }
  const page = await open(t, answers, "", { clock: true })
  await page.wait(12_000)
  await act(async () =>
    (page.one(EjeepWindow).props.onDone as (done: object) => void)(
      cancelDone({ cancelled: [108], skipped: [], told: toldSix() }, todaysTrips(), new Date(EJEEP_NOW)),
    ),
  )
  answers[""] = aDay("2027-01-01", { today: "2027-01-01", lastDay: "2027-01-07", now: "2026-12-31T16:00:05.000Z" })
  const shown = () => [(page.one(EjeepDayButtons).props.days as EjeepDayResponse).today, page.all(EjeepDoneBox).length]
  assert.deepEqual(shown(), [TODAY, 1])
  await page.wait(3_000)
  assert.deepEqual(shown(), ["2027-01-01", 1])
})

test("trips of another day were cancelled: the box comes up there", async (t) => {
  const page = await open(t, { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }, `day=${SATURDAY}`)
  const [first] = tripsOn(SATURDAY)
  await act(async () =>
    (page.one(EjeepWindow).props.onDone as (done: object) => void)(
      cancelDone({ cancelled: [first!.id], skipped: [], told: toldSix() }, [first!], new Date(EJEEP_NOW)),
    ),
  )
  assert.equal(wordsOf(page.one(EjeepDoneBox))[0], "The 6:00 AM trip to Pudtol on Sat, Jan 2 is cancelled")
  assert.equal(page.one(EjeepDayButtons).props.day, SATURDAY)
})

test("the buttons open their windows, and the refresh of the page leaves an open window alone", async (t) => {
  const page = await open(t, { "": anEjeepDay({ problems: [lateProblem()] }) })
  assert.equal(page.request(), null)
  await page.press(EjeepTrips, "Cancel")
  const first = page.request()
  assert.deepEqual(first, { kind: "cancel", date: TODAY, run: bookedTrip("11:30", 6), only: true })
  await page.refresh()
  assert.equal(page.request(), first, "the very same, or the window would begin again")
  await act(async () => (page.one(EjeepWindow).props.onRequest as (request: null) => void)(null))
  assert.equal(page.request(), null)
  await page.press(EjeepDriverPart, "Change driver")
  assert.deepEqual(page.request(), { kind: "driver" })
  await page.press(EjeepSwitchPart, "Switch off")
  assert.deepEqual(page.request(), { kind: "switch" })
})

test("the earlier trips open and close", async (t) => {
  const page = await open(t, { "": anEjeepDay() })
  await page.press(EjeepTrips, "Show")
  assert.equal(page.one(EjeepTrips).props.showsEarlier, true)
  await page.press(EjeepTrips, "Hide")
  assert.equal(page.one(EjeepTrips).props.showsEarlier, false)
})

test("what was done stays until somebody closes it or does the next thing", async (t) => {
  const went: unknown[] = []
  Object.assign(browser, {
    getElementById: (id: string) => ({ focus: (how?: FocusOptions) => void went.push(id, how) }),
  })
  t.after(() => void Reflect.deleteProperty(browser, "getElementById"))
  const page = await open(t, { "": anEjeepDay({ problems: [lateProblem()] }) })
  const doDone = (done: ReturnType<typeof cancelDone>) =>
    act(async () => (page.one(EjeepWindow).props.onDone as (done: object) => void)(done))
  await page.press(EjeepTrips, "Cancel")
  await doDone(cancelDone({ cancelled: [108], skipped: [], told: toldSix() }, todaysTrips(), new Date(EJEEP_NOW)))
  assert.equal(page.request(), null, "the window closes")
  await page.refresh()
  const box = page.one(EjeepDoneBox)
  assert.equal(wordsOf(box)[0], "The 11:30 AM trip to Luna is cancelled")
  assert.equal(box.props.boxRef, page.one(EjeepWindow).props.focusAfter, "there the keyboard goes on")
  await doDone(
    endDone(
      { endedEarly: true, carried: 14, told: toldSix({ people: 0, told: 0, toCall: [] }) },
      roadTrip(),
      new Date(EJEEP_NOW),
    ),
  )
  assert.equal(wordsOf(page.one(EjeepDoneBox))[0], "The 11:00 AM trip to Pudtol could not go on")
  // The e-jeep is broken: the next trips are one press away, and nothing is chosen yet.
  await page.press(EjeepDoneBox, "Cancel the next trips")
  assert.deepEqual(page.request(), { kind: "cancel", date: TODAY, run: bookedTrip("11:30", 6) })
  await page.press(EjeepDoneBox, "Close")
  assert.equal(page.all(EjeepDoneBox).length, 0)
  assert.deepEqual(went, ["main-content", { preventScroll: true }], "the pressed button is gone, the keyboard stays")
})

test("after the last trip of the day there are no next trips to cancel", async (t) => {
  const page = await open(t, { "": anEjeepDay({ runs: [roadTrip()] }) })
  await act(async () =>
    (page.one(EjeepWindow).props.onDone as (done: object) => void)(
      endDone(
        { endedEarly: true, carried: 14, told: toldSix({ people: 0, told: 0, toCall: [] }) },
        roadTrip(),
        new Date(EJEEP_NOW),
      ),
    ),
  )
  assert.equal(buttonIn(page.one(EjeepDoneBox), "Cancel the next trips"), undefined)
})

test("switched off: the page says so, and there is nothing to cancel", async (t) => {
  const runs = tripsOn(TODAY).map((trip) =>
    cancelledTrip("16:00", 0, { id: trip.id, departureAt: trip.departureAt, cancelledBy: "switch" }),
  )
  const past = "2026-12-29"
  const page = await open(t, {
    "": anEjeepDay({ enabled: false, runs }),
    [`?date=${SATURDAY}`]: aDay(SATURDAY, { enabled: false, runs: [] }),
    [`?date=${past}`]: aDay(past, { enabled: false, runs: [] }),
  })
  assert.deepEqual([page.one(EjeepSwitchPart).props.isOn, page.one(EjeepTrips).props.isOff], [false, true])
  assert.equal(page.button("Cancel several trips"), undefined)
  await page.choose(SATURDAY)
  assert.deepEqual(wordsOf(page.one(EjeepTrips)), ["No trips are planned: the e-jeep is switched off"])
  // A past day without trips has another reason.
  await page.choose(past)
  assert.deepEqual(wordsOf(page.one(EjeepTrips)), ["No e-jeep trips on this day"])
})

test("nobody may drive the e-jeep: the card of the switch knows it", async (t) => {
  const card = async (problem: EjeepDayResponse["driver"]["problem"]) => {
    const page = await open(t, { "": anEjeepDay({ driver: { ...anEjeepDay().driver, problem } }) })
    const { isOn, mayDrive } = page.one(EjeepSwitchPart).props
    return [isOn, mayDrive]
  }
  assert.deepEqual(
    [await card(null), await card("not_approved")],
    [
      [true, true],
      [true, false],
    ],
  )
})

// --- the server is away ---------------------------------------------------------------------

/** What somebody sees who comes back to the page: the alarm, grey lines, the trips, the driver. */
const seen = (page: Awaited<ReturnType<typeof open>>) =>
  [NotUpToDate, LoadingState, EjeepTrips, EjeepDriverPart].map((type) => page.all(type).length)

test("back after some minutes: grey lines until the answer is there, no alarm for what is asked just now", async (t) => {
  let answer!: (day: EjeepDayResponse) => void
  const slow = () => new Promise<EjeepDayResponse>((resolve) => (answer = resolve))
  const page = await open(t, { "": slow() }, "", { before: { "": anEjeepDay() } })
  assert.deepEqual(seen(page), [0, 1, 0, 0])
  answer(anEjeepDay())
  await page.settle()
  assert.deepEqual(seen(page), [0, 0, 1, 1])

  // Another day that was looked at before: only its list waits.
  const other = await open(t, { "": anEjeepDay(), [`?date=${SATURDAY}`]: slow() }, "", {
    before: { [`?date=${SATURDAY}`]: aDay(SATURDAY) },
  })
  await other.choose(SATURDAY)
  assert.deepEqual(seen(other), [0, 1, 0, 1])
  assert.equal(other.button("Cancel several trips"), undefined, "nobody knows which")
  answer(aDay(SATURDAY))
  await other.settle()
  assert.deepEqual([seen(other), other.ids()[0]], [[0, 0, 1, 1], 201])
})

test("back a little earlier, and the line hangs: the list that is there stays, and an open window with it", async (t) => {
  const before = { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }
  const hangs = new Promise<never>(() => {})
  const page = await open(t, { "": hangs, [`?date=${SATURDAY}`]: hangs }, "", { clock: true, before, ago: 100_000 })
  await page.press(EjeepSwitchPart, "Switch off")
  assert.deepEqual([seen(page), page.one(EjeepWindow).props.request], [[0, 0, 1, 1], { kind: "switch" }])
  await page.wait(30_000)
  assert.deepEqual([seen(page), page.one(EjeepWindow).props.request], [[1, 0, 1, 1], { kind: "switch" }])
  // Two minutes after its answer another day is too old to begin with.
  await page.choose(SATURDAY)
  assert.deepEqual(seen(page), [1, 1, 0, 1])
})

test("back after some minutes without internet: the old list with its phone numbers, and the alarm", async (t) => {
  const page = await open(t, { "": "away" }, "", { before: { "": anEjeepDay() } })
  assert.deepEqual(seen(page), [1, 0, 1, 1])
})

test("back while the server starts again: the old list and the alarm after the first try, not some tries later", async (t) => {
  const before = { "": anEjeepDay() }
  const page = await open(t, { "": "broken" }, "", { clock: true, before, client: newQueryClient() })
  assert.deepEqual([page.asked.length, seen(page)], [1, [1, 0, 1, 1]])
})

test("back after a failure, and now the server answers: grey lines, no alarm and no failure", async (t) => {
  let answer!: (day: EjeepDayResponse) => void
  const slow = new Promise<EjeepDayResponse>((resolve) => (answer = resolve))
  const before = { "": anEjeepDay() }
  const page = await open(t, { "": slow }, "", { before, failed: true, client: newQueryClient() })
  assert.deepEqual([seen(page), page.all(ErrorState).length], [[0, 1, 0, 0], 0])
  answer(anEjeepDay())
  await page.settle()
  assert.deepEqual(seen(page), [0, 0, 1, 1])
})

test("an old list that is shown stays when the page asks once more, and an open window with what it says", async (t) => {
  const hangs = new Promise<never>(() => {})
  const answers: Record<string, Answer> = { "": "away", [`?date=${SATURDAY}`]: hangs }
  const before = { "": anEjeepDay({ enabled: false }), [`?date=${SATURDAY}`]: aDay(SATURDAY) }
  const page = await open(t, answers, "", { clock: true, before, client: newQueryClient() })
  await page.press(EjeepSwitchPart, "Switch on")
  assert.deepEqual([seen(page), page.request()], [[1, 0, 1, 1], { kind: "switch" }])
  // The press got no answer. The window says so, and everything is asked from the beginning.
  answers[""] = hangs
  await page.again()
  assert.deepEqual([seen(page), page.all(EjeepWindow).length], [[1, 0, 1, 1], 1])
})

test("another day waits for its own first try, and what is shown of it stays", async (t) => {
  const days = [SATURDAY, "2027-01-03"]
  const answers: Record<string, Answer> = { "": anEjeepDay() }
  const before = Object.fromEntries(days.map((day) => [`?date=${day}`, aDay(day)]))
  const page = await open(t, answers, "", { clock: true, before, client: newQueryClient() })
  for (const day of days) {
    answers[`?date=${day}`] = new Promise<never>(() => {})
    await page.choose(day)
    assert.deepEqual(seen(page), [0, 1, 0, 1], day)
    answers[`?date=${day}`] = "away"
    await page.again()
    assert.deepEqual(seen(page), [1, 0, 1, 1], day)
    answers[`?date=${day}`] = new Promise<never>(() => {})
    await page.again()
    assert.deepEqual(seen(page), [1, 0, 1, 1], day)
  }
})

test("without internet nobody waits twice: when today could not be asked, the old list of the open day comes too", async (t) => {
  const answers: Record<string, Answer> = { "": "away", [`?date=${SATURDAY}`]: new Promise<never>(() => {}) }
  const before = { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }
  const page = await open(t, answers, `day=${SATURDAY}`, { clock: true, before, client: newQueryClient() })
  assert.deepEqual([seen(page), page.ids()[0]], [[1, 0, 1, 1], 201])
})

test("the server goes away: everything stays, the page says from when it is, and nothing is counted on", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ problems: [lateProblem()] }) }
  const page = await open(t, answers, "", { clock: true })
  answers[""] = "away"
  await page.wait(15_000)
  const says = "What you see is from 11:42 AM. The page keeps trying."
  assert.equal(page.one(NotUpToDate).props.message, says)
  assert.match(wordsOf(page.one(NotUpToDate)).join(" "), /This page is not up to date/)
  await page.wait(45 * 60_000)
  assert.equal(page.one(NotUpToDate).props.message, says)
  // Nobody knows whether it has left meanwhile.
  assert.match(wordsOf(page.one(EjeepProblemBox))[1]!, /^12 minutes late\./)
  assert.ok(wordsOf(page.one(EjeepTrips)).includes("12 minutes late"))
  assert.equal(page.one(EjeepWindow).props.old, says, "every window says it too")

  answers[""] = anEjeepDay({ now: new Date(EJEEP_NOW + 46 * 60_000).toISOString() })
  await page.wait(15_000)
  assert.deepEqual([page.all(NotUpToDate).length, page.one(EjeepWindow).props.old], [0, null])
})

test("the clock of the office computer is 15 minutes fast: the page still says the server's time", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ problems: [lateProblem()] }) }
  const page = await open(t, answers, "", { clock: true, fast: 15 * 60_000 })
  answers[""] = "away"
  await page.wait(15_000)
  assert.equal(page.one(NotUpToDate).props.message, "What you see is from 11:42 AM. The page keeps trying.")
  assert.match(wordsOf(page.one(EjeepProblemBox))[1]!, /^12 minutes late\./)
})

test("after midnight an old answer says its day, also when this computer still shows the morning", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay({ now: "2026-12-31T15:59:50.000Z" }) }
  const page = await open(t, answers, "", { clock: true })
  answers[""] = "away"
  await page.wait(15_000)
  assert.equal(
    page.one(NotUpToDate).props.message,
    "What you see is from 31 Dec 2026, 11:59 PM. The page keeps trying.",
  )
})

test("while another day is open, the page is old as soon as one of the two answers is", async (t) => {
  const answers: Record<string, Answer> = { "": anEjeepDay(), [`?date=${SATURDAY}`]: aDay(SATURDAY) }
  const page = await open(t, answers, `day=${SATURDAY}`)
  assert.equal(page.all(NotUpToDate).length, 0)
  for (const search of ["", `?date=${SATURDAY}`]) {
    const answer = answers[search]!
    answers[search] = "away"
    await page.refresh()
    assert.equal(page.one(NotUpToDate).props.message, "What you see is from 11:42 AM. The page keeps trying.", search)
    answers[search] = answer
    await page.refresh()
    assert.equal(page.all(NotUpToDate).length, 0)
  }
})

test("an answer older than 2 minutes is old, also when no try has failed yet", async (t) => {
  const page = await open(t, { "": anEjeepDay() })
  const [query] = page.client.getQueryCache().getAll()
  const age = async (ms: number) => {
    await act(async () => query!.setState({ dataUpdatedAt: Date.now() - ms }))
    await page.settle()
  }
  await age(110_000)
  assert.equal(page.all(NotUpToDate).length, 0)
  await age(125_000)
  assert.notDeepEqual(wordsOf(page.one(NotUpToDate)), [], "and it is seen")
  assert.equal(page.one(EjeepWindow).props.old, page.one(NotUpToDate).props.message)
})

test("nothing could be loaded: the page says so and offers to try again; the way to the stops stays", async (t) => {
  const answers: Record<string, Answer> = { "": "away" }
  const page = await open(t, answers)
  const { title, message } = page.one(ErrorState).props
  assert.deepEqual(
    [title, message],
    ["The trips could not be loaded", "The server did not answer. Check your connection and try again."],
  )
  assert.deepEqual(
    [EjeepTrips, EjeepDayButtons, EjeepDriverPart, EjeepSwitchPart, EjeepWindow].map((type) => page.all(type).length),
    [0, 0, 0, 0, 0],
  )
  assert.equal(page.all(EjeepStopsPart).length, 1)
  answers[""] = anEjeepDay()
  await act(async () => void (page.one(ErrorState).props.onRetry as () => void)())
  await page.settle()
  assert.equal(page.all(ErrorState).length, 0)
  assert.equal(page.ids().length, 16)
})

test("only the other day could not be loaded: today's driver and problems stay", async (t) => {
  const page = await open(
    t,
    { "": anEjeepDay({ problems: [lateProblem()] }), [`?date=${SATURDAY}`]: "away" },
    `day=${SATURDAY}`,
  )
  assert.equal(page.one(ErrorState).props.title, "The trips could not be loaded")
  assert.equal(page.one(EjeepDayButtons).props.day, SATURDAY)
  assert.deepEqual(
    [page.all(EjeepProblemBox).length, page.all(EjeepDriverPart).length, page.all(EjeepTrips).length],
    [1, 1, 0],
  )
  assert.equal(page.button("Cancel several trips"), undefined, "nobody knows which")
  await page.choose(TODAY)
  assert.equal(page.all(ErrorState).length, 0)
})

test("the server is there, but something is wrong with it: nobody has to look at the internet", async (t) => {
  const answers: Record<string, Answer> = { "": "broken" }
  const page = await open(t, answers)
  const box = () => [page.one(ErrorState).props.retrying, page.one(ErrorState).props.message]
  assert.deepEqual(box(), [false, "The server has a problem. Try again in a moment."])
  // It is still true while the page tries again.
  answers[""] = new Promise<never>(() => {})
  await act(async () => void (page.one(ErrorState).props.onRetry as () => void)())
  await page.settle()
  assert.deepEqual(box(), [true, "The server has a problem. Try again in a moment."])
})

test("until the first answer there are grey lines, and no zero", async (t) => {
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}))
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const view = await run(Loops, (node) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(Router, { hook: () => ["/loops", () => {}], searchHook: () => "" }, node),
    ),
  )
  t.after(async () => {
    await view.end()
    client.clear()
  })
  const all = elementsIn(view.tree())
  assert.equal(all.filter((el) => el.type === LoadingState).length, 1)
  assert.equal(
    partsOf(all.find((el) => el.type === LoadingState)).some((el) => el.props.role === "status"),
    true,
  )
})

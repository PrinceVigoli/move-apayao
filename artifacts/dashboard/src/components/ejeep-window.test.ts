import { textOf } from "../test-support/render"
import { mount, page, pressOn } from "../test-support/mount"
import { buttonIn, isOff, partsOf, pressIn, wordsOf } from "../test-support/ejeep-view"
import {
  BENJIE,
  EJEEP_NOW,
  MARIA,
  NESTOR,
  NOBODY_TOLD,
  ROMY,
  TODAY,
  anEjeepDay,
  bookedTrip,
  cancelledTrip,
  doneTrip,
  roadTrip,
  todaysTrips,
  toldSix,
  tripsOn,
} from "../test-support/ejeep"
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { act, createElement, useState, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import {
  getGetAdminWaitsQueryKey,
  getGetEjeepDayQueryKey,
  type EjeepDayResponse,
  type EjeepDayRun,
} from "@workspace/api-client-react"
import type { Done } from "../lib/ejeep-day"
import type { EjeepRequest } from "./ejeep-window"

const { EjeepWindow } = await import("./ejeep-window")
const { AlertDialog } = await import("@/components/ui/alert-dialog")

type AnyElement = ReactElement<Record<string, unknown>>
type Days = { today: EjeepDayResponse; day: EjeepDayResponse }
type Answer = () => Response | Promise<Response>

/** What was asked, in order: ["POST /cancel", body]. */
let asked: [what: string, body?: unknown][]
let answers: Record<string, Answer>
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const { pathname, search } = new URL(url, "https://x")
  const what = `${init.method ?? "GET"} ${pathname.replace("/api/admin/fixed-loop", "")}${search}`
  asked.push(init.body ? [what, JSON.parse(String(init.body))] : [what])
  const answer = answers[what]
  assert.ok(answer, `nobody expected ${what}`)
  return answer()
}) as typeof fetch
const says =
  (body: unknown, status = 200): Answer =>
  () =>
    Response.json(body, { status })
const noAnswer: Answer = () => Promise.reject(new TypeError("Failed to fetch"))
const hangs: Answer = () => new Promise(() => {})
/** The server is there, but something is wrong with it. */
const broken = says({ error: "Internal server error" }, 500)
const BROKEN = "The server has a problem. Try again in a moment."

let ask: (request: EjeepRequest) => Promise<void>
/** The newest answers of the page, as they come every 15 seconds. */
let refresh: (days: Partial<Days>) => Promise<void>
let done: Done | undefined
let old: string | null
/** The server's clock. It goes on with the next answer of the page. */
let clock: Date
/** The box with what was done. */
let box: { current: HTMLElement | null }
let frame: AnyElement
let view: ReactNode
let client: QueryClient
let end: () => Promise<void>

/** The page around the window. A window has hooks of its own, so it runs in a place of its own. */
function Body({ element }: { element: AnyElement }) {
  view = (element.type as (props: object) => ReactNode)(element.props)
  // React Query draws a window again only for what its parts have read.
  partsOf(view)
  return null
}
function Page() {
  const [request, onRequest] = useState<EjeepRequest | null>(null)
  const [days, setDays] = useState<Days>({ today: anEjeepDay(), day: anEjeepDay() })
  ask = (next) => doing(() => onRequest(next))
  refresh = (next) => doing(() => setDays((last) => ({ ...last, ...next })))
  const onDone = (result: Done) => {
    done = result
    onRequest(null)
  }
  frame = EjeepWindow({ request, onRequest, onDone, days, now: clock, old, focusAfter: box }) as AnyElement
  const body = inFrame(frame).find((el) => typeof el.type === "function" && el.type !== AlertDialog)
  return body ? createElement(Body, { key: body.key, element: body }) : null
}
const inFrame = (node: ReactNode): AnyElement[] => {
  if (Array.isArray(node)) return node.flatMap(inFrame)
  const el = node as AnyElement | null
  return el && typeof el === "object" && "props" in el ? [el, ...inFrame(el.props.children as ReactNode)] : []
}
/** Until nothing is asked or sent any more; an answer that is held back is not waited for. */
const settle = () =>
  act(async () => {
    for (let turn = 0, quiet = 0; turn < 30 && quiet < 3; turn++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      quiet = client.isFetching() + client.isMutating() === 0 ? quiet + 1 : 0
    }
  })
async function doing(what: () => void) {
  await act(async () => what())
  await settle()
}

beforeEach(async () => {
  asked = []
  answers = {}
  done = undefined
  old = null
  clock = new Date(EJEEP_NOW)
  box = { current: null }
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  })
  end = await mount(createElement(QueryClientProvider, { client }, createElement(Page)))
})
afterEach(async () => {
  await end()
  client.clear()
})

const isOpen = () => frame.props.open
/** A part of the frame around the windows, by a name of its props. */
const framePart = (prop: string) => inFrame(frame).find(({ props }) => prop in props)!
const escape = () => doing(() => (frame.props.onOpenChange as (open: boolean) => void)(false))
const words = () =>
  wordsOf(
    createElement(
      Router,
      { hook: () => ["/loops", () => {}] },
      createElement(AlertDialog, { open: true }, view as ReactElement),
    ),
  )
const button = (name: string) => buttonIn(view, name)
const press = (name: string) => doing(() => pressIn(view, name))
/** What has to be done is done already: a press does nothing, and the keyboard keeps its place on the button. */
async function isOver(name: string) {
  const before = asked.length
  const { disabled, "aria-disabled": off, onClick } = button(name)!.props
  await doing(onClick as () => void)
  return Boolean(off) && !disabled && asked.length === before
}
const radios = () =>
  partsOf(view).filter((el) => el.type === "label" && partsOf(el).some(({ props }) => props.type === "radio"))
const radio = (label: string) => {
  const found = radios().find((el) => textOf(el).startsWith(label))
  assert.ok(found, `no choice "${label}"`)
  return partsOf(found).find(({ props }) => props.type === "radio")!
}
const choose = (label: string) => doing(() => (radio(label).props.onChange as () => void)())
const chosen = () =>
  radios()
    .filter((el) => partsOf(el).some(({ props }) => props.type === "radio" && props.checked))
    .map(textOf)
const list = (id: string) => partsOf(view).find((el) => el.type === "select" && el.props.id === id)
const pick = (id: string, value: string) =>
  doing(() => (list(id)!.props.onChange as (event: object) => void)({ target: { value } }))
const optionsOf = (id: string) =>
  partsOf(list(id))
    .filter((el) => el.type === "option")
    .map(textOf)
/** The harmless button: there the keyboard starts. */
const startsAt = () =>
  partsOf(view)
    .filter(({ props }) => props["data-autofocus"])
    .map(textOf)

const REASONS = [
  "Choose a reason",
  "The e-jeep is broken",
  "Bad weather",
  "The road is closed",
  "No driver",
  "Holiday",
  "Another reason",
]
/** A new object for each time: so a window opens. */
const fromRow = (): EjeepRequest => ({ kind: "cancel", date: TODAY, run: bookedTrip("11:30", 6), only: true })
const fromHeader = (): EjeepRequest => ({ kind: "cancel", date: TODAY })
const cancelled = (...ids: number[]) => ({ cancelled: ids, skipped: [], told: toldSix() })
const at = (time: string) => new Date(`2026-12-31T${time}+08:00`)
const saturday = () => tripsOn("2027-01-02", { "16:00": 4 })
/** The same trips after somebody has cancelled those that were left. */
const asCancelled = (runs: EjeepDayRun[], by: EjeepDayRun["cancelledBy"] = "office"): EjeepDayRun[] =>
  runs.map((run) =>
    run.left
      ? {
          ...run,
          state: "cancelled",
          left: false,
          canCancel: false,
          free: null,
          booked: 0,
          waiting: 0,
          lost: run.booked,
          cancelReason: "weather",
          cancelledBy: by,
          comeBack: "same_places",
        }
      : run,
  )

// --- cancel -------------------------------------------------------------------------------

test("from the row of a trip: only this trip is chosen, and nothing else", async () => {
  await ask(fromRow())
  assert.deepEqual(words(), [
    "Cancel e-jeep trips",
    "Choose which trips do not run, and why.",
    "Which trips?",
    ...["Only the 11:30 AM trip to Luna", "The next e-jeep to Luna leaves at 12:30 PM."],
    ...["This trip and the next ones until 12:30 PM", "3 trips, 19 people booked"],
    ...["All trips that are left today", "9 trips, 23 people booked"],
    "All trips of another day",
    "Why?",
    ...REASONS,
    "6 people booked. Choose a reason, then you see the message here.",
    "Keep the trip",
    "Cancel the trip",
  ])
  assert.deepEqual(
    [chosen(), list("ejeep-why")!.props.value],
    [["Only the 11:30 AM trip to LunaThe next e-jeep to Luna leaves at 12:30 PM."], ""],
  )
  assert.equal(isOff(button("Cancel the trip")), true)
  assert.deepEqual(startsAt(), ["Keep the trip"])

  await pick("ejeep-why", "broken")
  assert.deepEqual(words().slice(-4), [
    "6 people booked. Everybody who booked gets this message:",
    "The 11:30 AM e-jeep to Luna does not come. The e-jeep is broken.",
    "Keep the trip",
    "Cancel the trip",
  ])
  answers["POST /cancel"] = says(cancelled(108))
  await press("Cancel the trip")
  assert.deepEqual(asked, [["POST /cancel", { runIds: [108], reason: "broken" }]])
  assert.equal(isOpen(), false)
  assert.equal(done?.title, "The 11:30 AM trip to Luna is cancelled")
})

test("what was chosen in a window that is closed again is gone: it does not keep an old version of the page", async () => {
  await ask(fromRow())
  assert.ok(framePart("data-typed-for-now"))
})

test("from the button above the list: two choices, and nothing is chosen", async () => {
  await ask(fromHeader())
  assert.deepEqual(radios().map(textOf), [
    "All trips that are left today9 trips, 23 people booked",
    "All trips of another day",
  ])
  assert.deepEqual([chosen(), startsAt()], [[], ["Keep the trips"]])
  assert.ok(words().includes("Choose which trips and why, then you see the message here."))
  await pick("ejeep-why", "weather")
  assert.equal(isOff(button("Cancel the trips")), true, "it is not known which")

  await choose("All trips that are left today")
  assert.deepEqual(words().slice(-4), [
    "23 people booked. Everybody who booked gets a message like this:",
    "The 11:30 AM e-jeep to Luna does not come. The weather is too bad. No more e-jeep trips today.",
    "Keep the trips",
    "Cancel 9 trips",
  ])
  const ids = [108, 109, 110, 111, 112, 113, 114, 115, 116]
  answers["POST /cancel"] = says(cancelled(...ids))
  await press("Cancel 9 trips")
  assert.deepEqual(asked, [["POST /cancel", { runIds: ids, reason: "weather" }]])
})

test("this trip and the next ones until the long break: exactly these", async () => {
  await ask(fromRow())
  await choose("This trip and the next ones until 12:30 PM")
  await pick("ejeep-why", "road_closed")
  answers["POST /cancel"] = says(cancelled(108, 109, 110))
  await press("Cancel 3 trips")
  assert.deepEqual(asked, [["POST /cancel", { runIds: [108, 109, 110], reason: "road_closed" }]])
})

test("another day: its trips are asked from the server when it is chosen, and the red button names the day", async () => {
  await ask(fromHeader())
  await choose("All trips of another day")
  assert.deepEqual(optionsOf("ejeep-other-day"), [
    "Choose a day",
    "Friday, 1 January",
    "Saturday, 2 January",
    "Sunday, 3 January",
    "Monday, 4 January",
    "Tuesday, 5 January",
    "Wednesday, 6 January",
  ])
  assert.deepEqual(asked, [], "no day is chosen yet")

  let answer!: (response: Response) => void
  answers["GET /day?date=2027-01-02"] = () => new Promise((resolve) => (answer = resolve))
  await pick("ejeep-other-day", "2027-01-02")
  await pick("ejeep-why", "weather")
  assert.ok(words().includes("Loading the trips of this day…"))
  assert.equal(isOff(button("Cancel the trips")), true)

  const runs = tripsOn("2027-01-02", { "16:00": 4 })
  answer(Response.json(anEjeepDay({ date: "2027-01-02", runs })))
  await settle()
  assert.ok(words().includes("16 trips, 4 people booked"))
  assert.deepEqual(words().slice(-3), [
    "The 4:00 PM e-jeep to Pudtol on Sat, Jan 2 does not come. The weather is too bad. No e-jeep comes on that day.",
    "Keep the trips",
    "Cancel 16 trips on Sat, Jan 2",
  ])
  answers["POST /cancel"] = says(cancelled(...runs.map(({ id }) => id)))
  await press("Cancel 16 trips on Sat, Jan 2")
  assert.deepEqual(
    asked.filter(([what]) => what.startsWith("POST")),
    [["POST /cancel", { runIds: runs.map(({ id }) => id), reason: "weather" }]],
  )
  assert.equal(done?.title, "16 trips on Sat, Jan 2 are cancelled")
})

test("another day that can't be loaded: the window says so and offers to try again, and nothing can be cancelled", async () => {
  await ask(fromHeader())
  await choose("All trips of another day")
  answers["GET /day?date=2027-01-01"] = noAnswer
  await pick("ejeep-other-day", "2027-01-01")
  await pick("ejeep-why", "weather")
  assert.ok(words().includes("The trips of this day could not be loaded"))
  assert.ok(words().includes("The server did not answer. Check your connection and try again."))
  assert.equal(isOff(button("Cancel the trips")), true)
  answers["GET /day?date=2027-01-01"] = says(anEjeepDay({ date: "2027-01-01", runs: tripsOn("2027-01-01") }))
  await press("Try again")
  assert.ok(words().includes("16 trips, nobody booked"))
  assert.equal(isOff(button("Cancel 16 trips on Fri, Jan 1")), false)
})

test("the server has a problem: the window says that also while it asks again", async () => {
  await ask(fromHeader())
  await choose("All trips of another day")
  answers["GET /day?date=2027-01-01"] = broken
  await pick("ejeep-other-day", "2027-01-01")
  assert.ok(words().includes(BROKEN))
  answers["GET /day?date=2027-01-01"] = hangs
  await press("Try again")
  assert.deepEqual([words().includes("Retrying…"), words().includes(BROKEN)], [true, true])

  answers["GET /drivers"] = broken
  await ask({ kind: "driver" })
  assert.ok(words().includes(BROKEN))
  answers["GET /drivers"] = hangs
  await press("Try again")
  assert.deepEqual([words().includes("Retrying…"), words().includes(BROKEN)], [true, true])
})

test("the trips of another day are asked again every 15 seconds, and the window says when they are old", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const quarter = () => doing(() => t.mock.timers.tick(15_000))
  await ask(fromHeader())
  await choose("All trips of another day")
  answers["GET /day?date=2027-01-02"] = says(anEjeepDay({ date: "2027-01-02", runs: saturday() }))
  await pick("ejeep-other-day", "2027-01-02")
  answers["GET /day?date=2027-01-02"] = says(
    anEjeepDay({ date: "2027-01-02", runs: tripsOn("2027-01-02", { "16:00": 9 }) }),
  )
  await quarter()
  assert.deepEqual(
    [asked.length, words().includes("16 trips, 9 people booked"), words().includes("The list is not up to date")],
    [2, true, false],
  )
  answers["GET /day?date=2027-01-02"] = noAnswer
  await quarter()
  assert.deepEqual(
    [asked.length, words().includes("16 trips, 9 people booked"), words().includes("The list is not up to date")],
    [3, true, true],
  )
  assert.ok(
    words().includes("What you see is from 11:42 AM. The page keeps trying."),
    "by the server's clock, not by the one of this computer",
  )
})

test("while another day is open, its trips stand first, and today is one of the other days", async () => {
  const runs = tripsOn("2027-01-02", { "16:00": 4 })
  await refresh({ day: anEjeepDay({ date: "2027-01-02", runs }) })
  await ask({ kind: "cancel", date: "2027-01-02" })
  assert.deepEqual(radios().map(textOf), [
    "All trips of Saturday, 2 January16 trips, 4 people booked",
    "All trips of another day",
  ])
  answers["GET /day?date=2026-12-31"] = says(anEjeepDay())
  await choose("All trips of another day")
  assert.deepEqual(optionsOf("ejeep-other-day").slice(0, 3), ["Choose a day", "Today", "Friday, 1 January"])
  await pick("ejeep-other-day", TODAY)
  assert.ok(words().includes("9 trips, 23 people booked"))
})

test("a trip that people were getting on yesterday can only be cancelled by itself", async () => {
  const open = bookedTrip("18:30", 2, {
    id: 90,
    serviceDate: "2026-12-30",
    state: "boarding",
    left: false,
    tooLate: 2,
  })
  await refresh({ today: anEjeepDay({ open: [open] }) })
  await ask({ kind: "cancel", date: "2026-12-30", run: open, only: true })
  assert.deepEqual(radios().map(textOf), ["Only the 6:30 PM trip to Luna of Wed, Dec 30"])
  await pick("ejeep-why", "other")
  assert.ok(
    words().includes("2 people booked. The trip should have left more than an hour ago, so they get no message."),
  )
  // Somebody else cancels it: the page has it no more, and there is nothing left to choose or to press.
  await refresh({ today: anEjeepDay() })
  assert.deepEqual(words().slice(-3), ["This trip is over already.", "Keep the trip", "Cancel the trip of Wed, Dec 30"])
  assert.equal(await isOver("Cancel the trip of Wed, Dec 30"), true)

  await refresh({ today: anEjeepDay({ open: [open] }) })
  answers["POST /cancel"] = says(cancelled(90))
  await press("Cancel the trip of Wed, Dec 30")
  assert.deepEqual(asked, [["POST /cancel", { runIds: [90], reason: "other" }]])
})

test("the page reads again while the window is open: the choices stay, only the numbers change, and what is shown is sent", async () => {
  await ask(fromHeader())
  await choose("All trips that are left today")
  await pick("ejeep-why", "weather")
  // The 11:30 AM trip has left, and two more people booked the 12:00 PM trip.
  const runs = todaysTrips().map((run) =>
    run.id === 108
      ? { ...run, state: "on_route" as const, left: false, canCancel: false, canEnd: true }
      : run.id === 109
        ? { ...run, booked: 13, waiting: 13 }
        : run,
  )
  await refresh({ today: anEjeepDay({ runs }) })
  assert.deepEqual(chosen(), ["All trips that are left today8 trips, 19 people booked"])
  assert.equal(list("ejeep-why")!.props.value, "weather")
  answers["POST /cancel"] = says(cancelled(109, 110, 111, 112, 113, 114, 115, 116))
  await press("Cancel 8 trips")
  assert.deepEqual(asked, [["POST /cancel", { runIds: [109, 110, 111, 112, 113, 114, 115, 116], reason: "weather" }]])
})

test("somebody cancels the next trips, or brings them back: no choice comes or goes under the finger", async () => {
  const [all, fewer] = [
    todaysTrips(),
    todaysTrips().map((run) => (run.id === 109 || run.id === 110 ? asCancelled([run])[0]! : run)),
  ]
  await ask(fromRow())
  await refresh({ today: anEjeepDay({ runs: fewer }) })
  assert.deepEqual(radios().slice(1).map(textOf), [
    "This trip and the next ones until 12:30 PM1 trip, 6 people booked",
    "All trips that are left today7 trips, 10 people booked",
    "All trips of another day",
  ])
  await ask(fromRow())
  assert.equal(radios().length, 3, "opened now, this trip and the next ones are only this trip")
  await refresh({ today: anEjeepDay({ runs: all }) })
  assert.equal(radios().length, 3)
})

test("the trip leaves while its window is open: the server says why it was not cancelled, and the box is not green", async () => {
  await ask(fromRow())
  await pick("ejeep-why", "broken")
  await refresh({
    today: anEjeepDay({
      runs: todaysTrips().map((run) =>
        run.id === 108 ? { ...run, state: "on_route" as const, left: false, canCancel: false } : run,
      ),
    }),
  })
  assert.deepEqual(chosen().length, 1)
  answers["POST /cancel"] = says({
    cancelled: [],
    skipped: [{ id: 108, why: "left" }],
    told: toldSix({ people: 0, told: 0, toCall: [], driver: null }),
  })
  await press("Cancel the trip")
  assert.deepEqual(
    [done?.ok, done?.title, done?.text],
    [false, "No trip was cancelled", "The 11:30 AM trip had left already."],
  )
})

test("somebody else cancels the trip while its window is open: nothing is left to press", async () => {
  await ask(fromRow())
  await pick("ejeep-why", "broken")
  await refresh({ today: anEjeepDay({ runs: asCancelled(todaysTrips()) }) })
  assert.deepEqual(words().slice(-3), ["This trip is cancelled already.", "Keep the trip", "Cancel the trip"])
  assert.equal(await isOver("Cancel the trip"), true)

  await refresh({ today: anEjeepDay() })
  await ask(fromHeader())
  await choose("All trips that are left today")
  await pick("ejeep-why", "broken")
  assert.equal(isOff(button("Cancel 9 trips")), false)
  await refresh({ today: anEjeepDay({ runs: asCancelled(todaysTrips()) }) })
  assert.ok(words().includes("There is no trip to cancel."))
  assert.equal(await isOver("Cancel the trips"), true)
})

// --- sending ------------------------------------------------------------------------------

test("the answer gets lost: everything chosen stays, and the next press asks for the same trips again", async () => {
  await ask(fromHeader())
  await choose("All trips that are left today")
  await pick("ejeep-why", "weather")
  answers["POST /cancel"] = noAnswer
  await press("Cancel 9 trips")
  assert.equal(isOpen(), true)
  assert.ok(
    words()
      .join("|")
      .includes(
        "It is not sure that the trips are cancelled|The server did not answer. Check your connection and try again.",
      ),
  )
  // They were cancelled all the same, and the page behind shows it by now.
  clock = at("11:49:00")
  await refresh({ today: anEjeepDay({ now: clock.toISOString(), runs: asCancelled(todaysTrips()) }) })
  assert.deepEqual(chosen(), ["All trips that are left today9 trips, 23 people booked"])
  assert.ok(words().includes("What you see here is from 11:42 AM."))
  answers["POST /cancel"] = says(cancelled(108, 109, 110, 111, 112, 113, 114, 115, 116))
  await press("Cancel 9 trips")
  assert.deepEqual(asked[1], asked[0])
  assert.deepEqual([isOpen(), done?.title], [false, "9 trips are cancelled"])
})

test("the answer about another day gets lost: its trips stay too, and the next press asks for the same ones", async () => {
  await ask(fromHeader())
  await choose("All trips of another day")
  answers["GET /day?date=2027-01-02"] = says(
    anEjeepDay({ date: "2027-01-02", now: at("11:41:00").toISOString(), runs: saturday() }),
  )
  await pick("ejeep-other-day", "2027-01-02")
  await pick("ejeep-why", "weather")
  // They are cancelled all the same, and this day is asked again at once.
  answers["GET /day?date=2027-01-02"] = says(anEjeepDay({ date: "2027-01-02", runs: asCancelled(saturday()) }))
  answers["POST /cancel"] = noAnswer
  await press("Cancel 16 trips on Sat, Jan 2")
  assert.ok(words().includes("It is not sure that the trips are cancelled"))
  assert.ok(words().includes("16 trips, 4 people booked"))
  assert.ok(
    words().includes(
      "The 4:00 PM e-jeep to Pudtol on Sat, Jan 2 does not come. The weather is too bad. No e-jeep comes on that day.",
    ),
  )
  assert.ok(words().includes("What you see here is from 11:41 AM."))

  // Lost once more, and the day can't be read either: from when it is stands there already.
  answers["GET /day?date=2027-01-02"] = noAnswer
  await press("Cancel 16 trips on Sat, Jan 2")
  assert.deepEqual(
    [words().includes("16 trips, 4 people booked"), words().includes("The list is not up to date")],
    [true, false],
  )
  answers["POST /cancel"] = says(cancelled(...saturday().map(({ id }) => id)))
  await press("Cancel 16 trips on Sat, Jan 2")
  const [first, ...next] = asked.filter(([what]) => what === "POST /cancel")
  assert.deepEqual(next, [first, first])
  assert.deepEqual([isOpen(), done?.title], [false, "16 trips on Sat, Jan 2 are cancelled"])
})

test("after a lost answer another choice goes by the newest numbers, also for another day", async () => {
  const isKept = () => words().includes("What you see here is from 11:42 AM.")
  await ask(fromHeader())
  await choose("All trips that are left today")
  await pick("ejeep-why", "weather")
  answers["POST /cancel"] = noAnswer
  await press("Cancel 9 trips")
  await pick("ejeep-why", "broken")
  assert.equal(isKept(), true, "another reason is for the same trips")

  answers["GET /day?date=2027-01-02"] = says(anEjeepDay({ date: "2027-01-02", runs: saturday() }))
  await choose("All trips of another day")
  assert.equal(isKept(), false)
  await pick("ejeep-other-day", "2027-01-02")
  assert.ok(words().includes("16 trips, 4 people booked"))

  await press("Cancel 16 trips on Sat, Jan 2")
  assert.equal(isKept(), true)
  answers["GET /day?date=2027-01-03"] = says(
    anEjeepDay({ date: "2027-01-03", runs: tripsOn("2027-01-03", { "06:00": 1 }) }),
  )
  await pick("ejeep-other-day", "2027-01-03")
  assert.deepEqual([isKept(), words().includes("16 trips, 1 person booked")], [false, true])
})

test("the answer gets lost, but it was done: the box after the next press says so, and whom to call", async () => {
  const box = () => [done?.ok, done?.title, done?.text]
  answers["GET /drivers"] = says({ items: [NESTOR, ROMY] })
  answers["PUT /driver"] = noAnswer
  await ask({ kind: "driver" })
  await choose("Nestor Pagulayan")
  await press("Give it to Nestor")
  await refresh({ today: anEjeepDay({ driver: { ...NESTOR, onDutySince: null, problem: null } }) })
  answers["PUT /driver"] = says({ changed: false, driver: { ...NESTOR, told: true }, before: null })
  await press("Give it to Nestor")
  assert.deepEqual(box(), [
    true,
    "Nestor Pagulayan drives the e-jeep now",
    "It worked the first time. Nestor must press “Start duty” in the app.",
  ])
  assert.deepEqual(
    done?.toCall.map(({ who }) => who),
    ["Nestor Pagulayan", "Benjie Siababa"],
  )

  await refresh({ today: anEjeepDay() })
  answers["PUT /enabled"] = noAnswer
  await ask({ kind: "switch" })
  await pick("ejeep-why", "no_driver")
  await press("Switch it off")
  await refresh({ today: anEjeepDay({ enabled: false }) })
  answers["PUT /enabled"] = says({ enabled: false, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD })
  await press("Switch it off")
  assert.deepEqual(box(), [
    true,
    "The e-jeep is switched off",
    "It worked the first time. Under each trip you see whom to call.",
  ])
  assert.equal(done?.driver?.phone, BENJIE.phone)

  answers["PUT /enabled"] = noAnswer
  await ask({ kind: "switch" })
  await press("Switch it on")
  answers["PUT /enabled"] = says({ enabled: true, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD })
  await press("Switch it on")
  assert.deepEqual(box(), [true, "Passengers can book the e-jeep again", "It worked the first time."])

  const trip = cancelledTrip("11:30", 6, { comeBack: "same_places", toCall: [MARIA] })
  await refresh({ today: anEjeepDay({ runs: [trip] }) })
  answers["POST /restore"] = noAnswer
  await ask({ kind: "restore", runs: [trip] })
  await press("Bring it back")
  await refresh({ today: anEjeepDay({ runs: [bookedTrip("11:30", 6)] }) })
  answers["POST /restore"] = says({ restored: [108], skipped: [], keptPlaces: 0, told: NOBODY_TOLD })
  await press("Bring it back")
  assert.deepEqual(box(), [true, "The 11:30 AM trip to Luna runs again", "It worked the first time."])
  assert.deepEqual([done?.toCall.map(({ who }) => who), done?.driver?.phone], [["Maria Cruz"], BENJIE.phone])
})

test("switching on, and the answer gets lost: whom to call about the trips that run again", async () => {
  const toCall = (name: string, departureAt: string, direction = "to_asc") => [
    { ...MARIA, name, departureAt, direction } as typeof MARIA,
  ]
  const by = { cancelledBy: "switch" } as const
  const runs = [
    // Its time is over, and the e-jeep was off for long: it stays cancelled.
    cancelledTrip("11:30", 1, { ...by, toCall: toCall("Rosa Tamayo", "2026-12-31T03:30:00.000Z") }),
    cancelledTrip("12:00", 1, { ...by, toCall: toCall("Ador Bayan", "2026-12-31T04:00:00.000Z", "to_pudtol") }),
    // The office had cancelled this one before.
    cancelledTrip("12:30", 1, { toCall: toCall("Lito Agbayani", "2026-12-31T04:30:00.000Z") }),
  ]
  const saturday = [
    cancelledTrip("16:30", 1, {
      ...by,
      serviceDate: "2027-01-02",
      toCall: toCall("Maria Cruz", "2027-01-02T08:30:00.000Z"),
    }),
  ]
  const ada = ["Ador Bayan", "12:00 PM to Pudtol, 1 person, stop: Capitol"]
  const maria = ["Maria Cruz", "4:30 PM to Luna on Sat, Jan 2, 1 person, stop: Capitol"]
  const today = anEjeepDay({ enabled: false, runs })
  for (const [day, expected] of [
    [anEjeepDay({ enabled: false, date: "2027-01-02", runs: saturday }), [ada, maria]],
    // The open day is today: nobody is named twice.
    [today, [ada]],
  ] as const) {
    await refresh({ today, day })
    answers["PUT /enabled"] = noAnswer
    await ask({ kind: "switch" })
    await press("Switch it on")
    await refresh({ today: anEjeepDay(), day: anEjeepDay({ ...day, enabled: true, runs: tripsOn(day.date) }) })
    answers["PUT /enabled"] = says({ enabled: true, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD })
    await press("Switch it on")
    assert.equal(done?.text, "It worked the first time.")
    assert.deepEqual(
      done?.toCall.map(({ who, about }) => [who, about]),
      expected,
    )
  }
})

test("what somebody else did meanwhile did not work the first time: without a lost answer, and for another driver", async () => {
  answers["GET /drivers"] = says({ items: [NESTOR, ROMY] })
  const already = says({ changed: false, driver: { ...ROMY, told: true }, before: null })
  answers["PUT /driver"] = already
  await ask({ kind: "driver" })
  await choose("Romy Ventura")
  await press("Give it to Romy")
  assert.deepEqual([done?.ok, done?.text], [false, "Nothing was changed."])

  answers["PUT /driver"] = noAnswer
  await ask({ kind: "driver" })
  await choose("Nestor Pagulayan")
  await press("Give it to Nestor")
  await choose("Romy Ventura")
  answers["PUT /driver"] = already
  await press("Give it to Romy")
  assert.deepEqual([done?.ok, done?.text], [false, "Nothing was changed."])
})

test("the window is closed after a lost answer: the next one goes by the newest numbers", async () => {
  await ask(fromRow())
  await pick("ejeep-why", "broken")
  answers["POST /cancel"] = noAnswer
  await press("Cancel the trip")
  await press("Keep the trip")
  await refresh({
    today: anEjeepDay({ runs: todaysTrips().map((run) => (run.id === 108 ? { ...run, booked: 9, waiting: 9 } : run)) }),
  })
  await ask(fromRow())
  assert.ok(words().includes("9 people booked. Choose a reason, then you see the message here."))
  assert.ok(!words().includes("What you see here is from 11:42 AM."))
})

test("the answer gets lost, and then the server refuses: the window goes by the newest numbers again", async () => {
  await ask(fromRow())
  await pick("ejeep-why", "broken")
  answers["POST /cancel"] = noAnswer
  await press("Cancel the trip")
  await refresh({
    today: anEjeepDay({ runs: todaysTrips().map((run) => (run.id === 108 ? { ...run, booked: 9, waiting: 9 } : run)) }),
  })
  assert.ok(words().includes("6 people booked. Everybody who booked gets this message:"))
  answers["POST /cancel"] = says({ error: "Choose at least one trip." }, 400)
  await press("Cancel the trip")
  assert.ok(words().includes("9 people booked. Everybody who booked gets this message:"))
  assert.ok(!words().includes("What you see here is from 11:42 AM."))
})

test("the server refuses: its own sentence stands in the window, and the choices stay", async () => {
  await ask(fromRow())
  await pick("ejeep-why", "broken")
  answers["POST /cancel"] = says({ error: "Choose at least one trip." }, 400)
  await press("Cancel the trip")
  assert.ok(words().join("|").includes("The trip is not cancelled|Choose at least one trip."))
  assert.deepEqual([isOpen(), chosen().length, list("ejeep-why")!.props.value, done], [true, 1, "broken", undefined])
  // Opened again it begins without the old news.
  await ask(fromRow())
  assert.ok(!words().includes("The trip is not cancelled"))
  assert.equal(list("ejeep-why")!.props.value, "")
})

test("pressed twice, it is sent once, and Escape does nothing until the answer is there", async () => {
  await ask(fromRow())
  await escape()
  assert.equal(isOpen(), false, "before it is sent, Escape closes the window")

  await ask(fromRow())
  await pick("ejeep-why", "broken")
  let answer!: (response: Response) => void
  answers["POST /cancel"] = () => new Promise((resolve) => (answer = resolve))
  const twice = view
  await act(async () => {
    pressIn(twice, "Cancel the trip")
    pressIn(twice, "Cancel the trip")
  })
  assert.deepEqual(
    [isOff(button("Sending…")), isOff(button("Keep the trip")), button("Sending…")!.props.disabled],
    [true, true, false],
  )
  assert.deepEqual(
    [partsOf(view).find((el) => el.type === "fieldset")!.props.disabled, list("ejeep-why")!.props.disabled],
    [true, true],
    "the choices wait too",
  )
  await escape()
  await doing(button("Keep the trip")!.props.onClick as () => void)
  assert.equal(isOpen(), true)
  answer(Response.json(cancelled(108)))
  await settle()
  assert.equal(isOpen(), false)
  assert.equal(asked.length, 1)
})

test("after a press the days and the number in the menu are asked again, also when it did not work", async () => {
  const keys = [getGetEjeepDayQueryKey(), getGetEjeepDayQueryKey({ date: "2027-01-02" }), getGetAdminWaitsQueryKey()]
  for (const answer of [says(cancelled(108)), says({ error: "Choose at least one trip." }, 400), noAnswer]) {
    for (const key of keys) client.setQueryData(key, {})
    await ask(fromRow())
    await pick("ejeep-why", "broken")
    assert.deepEqual(
      keys.map((key) => client.getQueryState(key)!.isInvalidated),
      [false, false, false],
    )
    answers["POST /cancel"] = answer
    await press("Cancel the trip")
    assert.deepEqual(
      keys.map((key) => client.getQueryState(key)!.isInvalidated),
      [true, true, true],
    )
  }
})

test("the page can't reach the server: every window says from when its numbers are", async () => {
  old = "What you see is from 11:40 AM. The page keeps trying."
  await refresh({
    today: anEjeepDay({
      runs: [roadTrip(), bookedTrip("11:30", 6), cancelledTrip("12:00", 2, { comeBack: "same_places" })],
    }),
  })
  const requests: EjeepRequest[] = [
    fromRow(),
    { kind: "restore", runs: [cancelledTrip("12:00", 2)] },
    { kind: "end", run: roadTrip() },
    { kind: "driver" },
    { kind: "switch" },
  ]
  for (const request of requests) {
    await ask(request)
    assert.ok(words().includes(old), request.kind)
  }
})

// --- the keyboard and the mouse --------------------------------------------------------------

test("the keyboard goes to the box after something was done, and to the page without", async (t) => {
  const went: string[] = []
  const place = (name: string) =>
    ({
      focus: (how?: FocusOptions) => void went.push(how?.preventScroll ? name : `${name}, scrolled into view`),
    }) as unknown as HTMLElement
  Object.assign(page, { getElementById: (id: string) => place(id) })
  t.after(() => void Reflect.deleteProperty(page, "getElementById"))
  box.current = place("the box")
  /** What the browser does when a window has come up, and when it is gone. */
  const event = () => ({
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    currentTarget: { querySelector: () => place("the harmless button") },
  })
  const comesUp = () => (framePart("onOpenAutoFocus").props.onOpenAutoFocus as (event: object) => void)(event())
  const isGone = () => (framePart("onCloseAutoFocus").props.onCloseAutoFocus as (event: object) => void)(event())

  await ask(fromRow())
  comesUp()
  await pick("ejeep-why", "broken")
  answers["POST /cancel"] = says(cancelled(108))
  await press("Cancel the trip")
  isGone()
  await ask(fromRow())
  comesUp()
  await press("Keep the trip")
  isGone()
  // A high window on a small phone must begin with its title, not with its last button.
  assert.deepEqual(went, ["the harmless button", "the box, scrolled into view", "the harmless button", "main-content"])
})

test("one window leads to the next: the keyboard starts on its harmless button, and a double click presses nothing in it", async (t) => {
  let time = performance.now() + 10_000
  t.mock.method(performance, "now", () => time)
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "driver" })
  const went: unknown[] = []
  // The browser puts the window there.
  ;(framePart("onOpenAutoFocus").props.ref as { current: object }).current = {
    querySelector: (what: string) => ({ focus: (how?: FocusOptions) => void went.push(what, how) }),
  }
  time += 2_000
  assert.equal(pressOn(framePart("onPointerDownCapture"), 900, 400, time), false)
  await press("End this trip")
  assert.deepEqual(went, ["[data-autofocus]", { preventScroll: true }])
  assert.equal(
    pressOn(framePart("onPointerDownCapture"), 901, 399, time + 250),
    true,
    "the second half of the double click",
  )
  assert.equal(pressOn(framePart("onPointerDownCapture"), 901, 399, time + 2_000), false, "a press of its own")
})

// --- bring back ---------------------------------------------------------------------------

test("bringing back within 15 minutes: people get their places back; later they must book again", async () => {
  const back = (comeBack: "same_places" | "book_again") =>
    anEjeepDay({ runs: [cancelledTrip("11:30", 6, { comeBack }), ...todaysTrips().slice(8)] })
  await refresh({ today: back("same_places") })
  await ask({ kind: "restore", runs: [cancelledTrip("11:30", 6)] })
  assert.deepEqual(words(), [
    "Bring back the 11:30 AM trip to Luna?",
    "Its time was 11:30 AM. Please call the driver, so that it leaves now. In the app it stands under Details, Trips.",
    "6 people had booked. People get their places back. Everybody gets this message:",
    "The 11:30 AM e-jeep to Luna runs after all, but late. Your place is still yours.",
    "Keep it cancelled",
    "Bring it back",
  ])
  assert.deepEqual(startsAt(), ["Keep it cancelled"])
  // The 15 minutes are over while the window is open.
  await refresh({ today: back("book_again") })
  assert.ok(
    words().includes("The 11:30 AM e-jeep to Luna runs again. Your old ticket does not count. Book again in the app."),
  )

  answers["POST /restore"] = says({ restored: [108], skipped: [], keptPlaces: 0, told: toldSix() })
  await press("Bring it back")
  assert.deepEqual(asked, [["POST /restore", { runIds: [108] }]])
  assert.equal(done?.title, "The 11:30 AM trip to Luna runs again")
})

test("somebody else brings the trip back while its window is open: nothing is left to press", async () => {
  await refresh({ today: anEjeepDay({ runs: [cancelledTrip("11:30", 6, { comeBack: "same_places" })] }) })
  await ask({ kind: "restore", runs: [cancelledTrip("11:30", 6)] })
  assert.equal(isOff(button("Bring it back")), false)
  await refresh({ today: anEjeepDay() })
  assert.deepEqual(words().slice(-3), ["This trip runs already.", "Keep it cancelled", "Bring it back"])
  assert.equal(await isOver("Bring it back"), true)

  // Too late for it: the server says so, in its own words.
  await refresh({ today: anEjeepDay({ runs: [cancelledTrip("11:30", 6)] }) })
  assert.equal(isOff(button("Bring it back")), false)
})

test("bringing several trips of another day back: those that still can", async () => {
  const runs = tripsOn("2027-01-02", { "16:00": 4 }).map((run, n) =>
    cancelledTrip("11:30", run.booked, {
      ...run,
      state: "cancelled",
      left: false,
      canCancel: false,
      lost: run.booked,
      comeBack: n === 0 ? null : "book_again",
    }),
  )
  await refresh({ day: anEjeepDay({ date: "2027-01-02", runs }) })
  await ask({ kind: "restore", runs })
  assert.deepEqual(words(), [
    "Bring back 15 trips on Sat, Jan 2?",
    "They then run at their times, and people can book them.",
    "4 people had booked. People must book again. Everybody gets a message like this:",
    "The 4:00 PM e-jeep to Pudtol on Sat, Jan 2 runs again. Your old ticket does not count. Book again in the app.",
    "Keep them cancelled",
    "Bring back 15 trips on Sat, Jan 2",
  ])
  answers["POST /restore"] = says(
    { error: "Nobody may drive the e-jeep now. Choose a driver first.", code: "NOBODY_MAY_DRIVE" },
    409,
  )
  await press("Bring back 15 trips on Sat, Jan 2")
  assert.deepEqual(asked, [["POST /restore", { runIds: runs.slice(1).map(({ id }) => id) }]])
  assert.ok(
    words().join("|").includes("The trips are still cancelled|Nobody may drive the e-jeep now. Choose a driver first."),
  )
})

// --- end ----------------------------------------------------------------------------------

test("ending a trip: nothing is chosen first; it has arrived", async () => {
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "end", run: roadTrip() })
  assert.deepEqual(words(), [
    "End the 11:00 AM trip to Pudtol?",
    "On the road since 11:04 AM. Do this only when the driver can't do it in the app. An ended trip can't be opened again.",
    "The driver's phone was last seen 1 minute ago, near Pudtol terminal, Pudtol. ",
    "© OpenStreetMap",
    " (opens in a new tab)",
    "How did it end?",
    ...["The e-jeep has arrived", "14 people are on board. The trip counts as done."],
    ...["The e-jeep can't go on", "3 people still wait at a stop. They get a message."],
    "Go back",
    "End the trip",
  ])
  assert.deepEqual([chosen(), isOff(button("End the trip")), startsAt()], [[], true, ["Go back"]])
  /** There before the words, or a screen reader does not say them when they come. */
  const outcome = () => {
    const [place, ...more] = partsOf(view).filter(({ props }) => props["aria-live"] === "polite")
    assert.equal(more.length, 0)
    return [textOf(place), /\bsr-only\b/.test(String(place?.props.className))]
  }
  assert.deepEqual(outcome(), ["", true], "nothing for the eye yet")
  await choose("The e-jeep has arrived")
  assert.equal(list("ejeep-why"), undefined, "an arrival needs no reason")
  assert.deepEqual(outcome(), [
    "3 people were not marked as on board. Only people who booked after the e-jeep had arrived get a message.",
    false,
  ])
  answers["POST /runs/107/end"] = says({
    endedEarly: false,
    carried: 14,
    told: toldSix({ people: 0, told: 0, toCall: [] }),
  })
  await press("End the trip")
  assert.deepEqual(asked, [["POST /runs/107/end", { how: "arrived" }]])
  assert.deepEqual([done?.title, done?.cancelNext], ["The 11:00 AM trip to Pudtol is done", undefined])
})

test("ending a trip that can't go on: why, and the message to those who still wait", async () => {
  await refresh({
    today: anEjeepDay({ place: null, open: [roadTrip({ id: 90, serviceDate: "2026-12-30" })], runs: [roadTrip()] }),
  })
  await ask({ kind: "end", run: roadTrip() })
  assert.ok(words().includes("The driver is on duty, but the phone has not sent a place yet."))
  assert.ok(!words().includes("© OpenStreetMap"), "no place, so no name from the map")
  await choose("The e-jeep can't go on")
  assert.ok(words().includes("3 people still wait at a stop. Choose a reason, then you see the message here."))
  assert.equal(isOff(button("End the trip")), true)
  await pick("ejeep-why", "broken")
  assert.ok(words().includes("The 11:00 AM e-jeep to Pudtol can't go on. The e-jeep is broken."))
  answers["POST /runs/107/end"] = says({
    endedEarly: true,
    carried: 14,
    told: toldSix({ people: 3, told: 3, toCall: [] }),
  })
  await press("End the trip")
  assert.deepEqual(asked, [["POST /runs/107/end", { how: "cannot_go_on", reason: "broken" }]])
  assert.equal(done?.cancelNext, true)

  // One that nobody ended yesterday stands beside the trips of today.
  await ask({ kind: "end", run: roadTrip({ id: 90, serviceDate: "2026-12-30" }) })
  assert.equal(words()[0], "End the 11:00 AM trip to Pudtol of Wed, Dec 30?")
})

test("the driver ends the trip while its window is open: the window says so, and nothing is left to press", async () => {
  const ended = () => refresh({ today: anEjeepDay({ runs: [doneTrip("11:00", 14, 14.2, "gps")] }) })
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "end", run: roadTrip() })
  await ended()
  assert.deepEqual(words().slice(-3), ["This trip has ended already.", "Go back", "End the trip"])
  assert.equal(isOff(button("End the trip")), true, "nothing was chosen")

  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await choose("The e-jeep can't go on")
  await pick("ejeep-why", "broken")
  assert.equal(isOff(button("End the trip")), false)
  // The seconds before the page knows it.
  answers["POST /runs/107/end"] = says({ error: "This trip is over already.", code: "TRIP_OVER" }, 409)
  await press("End the trip")
  assert.ok(words().join("|").includes("Nothing was changed|This trip is over already."))
  await ended()
  assert.deepEqual(words().slice(-3), ["This trip is over already.", "Go back", "End the trip"])
  assert.ok(words().includes("This trip has ended already."))
  assert.equal(await isOver("End the trip"), true)
})

test("a trip of yesterday that nobody had ended: when it has ended, the page has it no more", async () => {
  const run = roadTrip({ id: 90, serviceDate: "2026-12-30" })
  await refresh({ today: anEjeepDay({ open: [run] }) })
  await ask({ kind: "end", run })
  await choose("The e-jeep has arrived")
  assert.equal(isOff(button("End the trip")), false)
  await refresh({ today: anEjeepDay() })
  assert.equal(words()[0], "End the 11:00 AM trip to Pudtol of Wed, Dec 30?")
  assert.deepEqual(words().slice(-3), ["This trip has ended already.", "Go back", "End the trip"])
  assert.equal(await isOver("End the trip"), true)
})

test("the answer about the end gets lost: the next press asks for the same again, although the page shows the end", async () => {
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "end", run: roadTrip() })
  await choose("The e-jeep has arrived")
  answers["POST /runs/107/end"] = noAnswer
  await press("End the trip")
  assert.ok(words().includes("It is not sure that the trip has ended"))
  await refresh({ today: anEjeepDay({ runs: [doneTrip("11:00", 14, 14.2, "gps")] }) })
  assert.ok(!words().includes("This trip has ended already."))
  answers["POST /runs/107/end"] = says({ endedEarly: false, carried: 14, told: NOBODY_TOLD })
  await press("End the trip")
  assert.deepEqual(asked[1], asked[0])
  assert.deepEqual([isOpen(), done?.title], [false, "The 11:00 AM trip to Pudtol is done"])
})

// --- the driver ---------------------------------------------------------------------------

test("another driver takes over: what changes for both, and who had it before is sent too", async () => {
  answers["GET /drivers"] = says({ items: [NESTOR, { ...ROMY, onDuty: true }] })
  await ask({ kind: "driver" })
  assert.deepEqual(words(), [
    "Who drives the e-jeep?",
    "Benjie Siababa drives it now.",
    "Who drives it from now on?",
    ...["Nestor Pagulayan", "Not on duty now, 0917 000 1108"],
    ...["Romy Ventura", "On duty now, 0917 000 1109"],
    "Choose a driver, then you see here what changes.",
    "Keep Benjie",
    "Change driver",
  ])
  assert.deepEqual([chosen(), isOff(button("Change driver")), startsAt()], [[], true, ["Keep Benjie"]])

  await choose("Romy Ventura")
  assert.ok(words().includes("Please call both."), "this driver is on duty already")
  await choose("Nestor Pagulayan")
  assert.deepEqual(words().slice(words().indexOf("From now on ")), [
    ...["From now on ", "Nestor", " starts the trips and sees who booked. ", "Benjie", " can't start a trip any more."],
    "Please call both: Nestor must press “Start duty” in the app.",
    "9 trips are left today, 23 people booked them. Only Nestor can drive them.",
    "Keep Benjie",
    "Give it to Nestor",
  ])
  answers["PUT /driver"] = says({
    changed: true,
    driver: { ...NESTOR, told: true },
    before: { ...BENJIE, onDuty: true, told: true },
  })
  await press("Give it to Nestor")
  assert.deepEqual(asked.slice(1), [["PUT /driver", { driverId: NESTOR.id, expectedDriverId: BENJIE.id }]])
  assert.equal(done?.title, "Nestor Pagulayan drives the e-jeep now")
})

test("another driver while the e-jeep is switched off: the window says what comes next, as the driver's phone does", async () => {
  await refresh({ today: anEjeepDay({ enabled: false, runs: asCancelled(todaysTrips(), "switch") }) })
  answers["GET /drivers"] = says({ items: [NESTOR, ROMY] })
  await ask({ kind: "driver" })
  await choose("Nestor Pagulayan")
  assert.deepEqual(words().slice(words().indexOf("From now on ")), [
    ...["From now on ", "Nestor", " starts the trips and sees who booked. ", "Benjie", " can't start a trip any more."],
    "Please call both. The e-jeep is still switched off. Switch it on when Nestor can start.",
    "Keep Benjie",
    "Give it to Nestor",
  ])
  answers["PUT /driver"] = says({
    changed: true,
    driver: { ...NESTOR, told: true },
    before: { ...BENJIE, onDuty: false, told: true },
  })
  await press("Give it to Nestor")
  assert.equal(
    done?.text,
    "Both get a message on their phone. The e-jeep is still switched off. Switch it on when Nestor can start.",
  )
})

test("somebody else changed the driver meanwhile: this window still sends whom it showed", async () => {
  answers["GET /drivers"] = says({ items: [NESTOR, ROMY] })
  await ask({ kind: "driver" })
  await choose("Nestor Pagulayan")
  await refresh({ today: anEjeepDay({ driver: { ...ROMY, onDutySince: null, problem: null } }) })
  assert.ok(words().includes("Benjie Siababa drives it now."))
  answers["PUT /driver"] = says(
    { error: "Romy Ventura has the e-jeep now. Look at the page again.", code: "DRIVER_CHANGED" },
    409,
  )
  await press("Give it to Nestor")
  assert.deepEqual(asked.at(-1), ["PUT /driver", { driverId: NESTOR.id, expectedDriverId: BENJIE.id }])
  assert.ok(
    words().join("|").includes("The driver was not changed|Romy Ventura has the e-jeep now. Look at the page again."),
  )
  assert.deepEqual(chosen(), ["Nestor PagulayanNot on duty now, 0917 000 1108"])
})

test("the list of drivers is asked each time, and the one from before does not stand there meanwhile", async () => {
  answers["GET /drivers"] = says({ items: [NESTOR] })
  await ask({ kind: "driver" })
  await press("Keep Benjie")
  let answer!: (response: Response) => void
  answers["GET /drivers"] = () => new Promise((resolve) => (answer = resolve))
  await ask({ kind: "driver" })
  assert.deepEqual([asked.length, words().includes("Nestor Pagulayan")], [2, false])
  answer(Response.json({ items: [ROMY] }))
  await settle()
  assert.ok(words().includes("Romy Ventura"))
})

test("two drivers with the same first name: the buttons have both names", async () => {
  await refresh({
    today: anEjeepDay({ driver: { ...BENJIE, name: "Nestor Aguinaldo", onDutySince: null, problem: null } }),
  })
  answers["GET /drivers"] = says({ items: [NESTOR, { ...ROMY, phone: null }] })
  await ask({ kind: "driver" })
  assert.ok(button("Keep Nestor Aguinaldo"))
  assert.ok(words().includes("Not on duty now, no phone number is saved"))
  await choose("Nestor Pagulayan")
  assert.ok(button("Keep Nestor Aguinaldo") && button("Give it to Nestor Pagulayan"))
})

test("two drivers on the list with the same first name: the button has both names of the chosen one", async () => {
  answers["GET /drivers"] = says({ items: [{ ...ROMY, name: "Nestor Aguinaldo" }, NESTOR] })
  await ask({ kind: "driver" })
  await choose("Nestor Pagulayan")
  assert.ok(button("Keep Benjie") && button("Give it to Nestor Pagulayan"))
})

test("no other driver yet: how one gets on the list, and the way there", async () => {
  answers["GET /drivers"] = says({ items: [] })
  await ask({ kind: "driver" })
  assert.deepEqual(words(), [
    "Who drives the e-jeep?",
    "Benjie Siababa drives it now.",
    "There is no other approved e-jeep driver yet.",
    "The driver makes an account in the app “MOVE LGU Driver” and chooses “E-jeep”. Then you press “Approve” on the page People, and the name stands here.",
    "Close",
    "Open People",
  ])
  assert.deepEqual(
    partsOf(button("Open People")).flatMap(({ props }) => props.href ?? []),
    ["/drivers?tab=applications"],
  )
  await press("Close")
  assert.equal(isOpen(), false)
})

test("the drivers can't be loaded: the window says so and offers to try again", async () => {
  answers["GET /drivers"] = noAnswer
  await ask({ kind: "driver" })
  assert.ok(words().includes("The drivers could not be loaded"))
  assert.ok(words().includes("The server did not answer. Check your connection and try again."))
  assert.equal(isOff(button("Change driver")), true)
  answers["GET /drivers"] = says({ items: [NESTOR] })
  await press("Try again")
  assert.ok(words().includes("Nestor Pagulayan"))
})

test("while a trip is on the road the driver can't be changed: which trip, and the way to end it", async () => {
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "driver" })
  assert.deepEqual(words(), [
    "Who drives the e-jeep?",
    "Benjie Siababa drives it now.",
    "The 11:00 AM trip to Pudtol is on the road. Another driver can have the e-jeep when it has ended.",
    "Close",
    "End this trip",
  ])
  assert.deepEqual([asked, startsAt()], [[], ["Close"]])
  await press("End this trip")
  assert.deepEqual([isOpen(), words()[0], startsAt()], [true, "End the 11:00 AM trip to Pudtol?", ["Go back"]])
})

// --- the switch ---------------------------------------------------------------------------

test("switching off: why, and the message to everybody who booked", async () => {
  await ask({ kind: "switch" })
  assert.deepEqual(words(), [
    "Switch the e-jeep off?",
    "Passengers can't book any more, and the driver can't start a trip. For one single day, cancel the trips of that day instead.",
    "Why?",
    ...REASONS,
    "27 people booked a trip that is still to come. Choose a reason, then you see the message here.",
    "Keep it on",
    "Switch it off",
  ])
  assert.deepEqual([isOff(button("Switch it off")), startsAt()], [true, ["Keep it on"]])
  await pick("ejeep-why", "no_driver")
  assert.ok(
    words().includes(
      "The 11:30 AM e-jeep to Luna does not come. There is no driver. The e-jeep does not run for some time.",
    ),
  )
  answers["PUT /enabled"] = says({ enabled: false, changed: true, trips: 16, keptPlaces: 0, told: toldSix() })
  await press("Switch it off")
  assert.deepEqual(asked, [["PUT /enabled", { enabled: false, reason: "no_driver" }]])
  assert.equal(done?.title, "The e-jeep is switched off")
})

test("somebody else switches meanwhile: the question stays the same", async () => {
  await ask({ kind: "switch" })
  await refresh({ today: anEjeepDay({ enabled: false }) })
  assert.equal(words()[0], "Switch the e-jeep off?")
  await ask({ kind: "switch" })
  assert.equal(words()[0], "Switch the e-jeep on?")
  await refresh({ today: anEjeepDay() })
  assert.equal(words()[0], "Switch the e-jeep on?")
})

test("switching off waits until the trip on the road has ended", async () => {
  await refresh({ today: anEjeepDay({ runs: [roadTrip()] }) })
  await ask({ kind: "switch" })
  assert.deepEqual(words(), [
    "Switch the e-jeep off?",
    "The 11:00 AM trip to Pudtol is on the road. The e-jeep can be switched off when it has ended.",
    "Close",
    "End this trip",
  ])
})

test("switching on: people can book again, and how many trips come back, of all days", async () => {
  // In the evening no trip of today is left, but those of the coming days come back.
  await refresh({ today: anEjeepDay({ enabled: false, runAgain: 96, runs: asCancelled(todaysTrips(), "switch") }) })
  await ask({ kind: "switch" })
  assert.deepEqual(words(), [
    "Switch the e-jeep on?",
    "Passengers can book again. 96 trips that the switch cancelled run again. People who had booked get a message. When the e-jeep was off for more than 15 minutes, they must book again.",
    "Keep it off",
    "Switch it on",
  ])
  answers["PUT /enabled"] = says({ enabled: true, changed: true, trips: 96, keptPlaces: 0, told: toldSix() })
  await press("Switch it on")
  assert.deepEqual(asked, [["PUT /enabled", { enabled: true }]])
  assert.match(done!.text, /^96 trips run again\./)
})

test("switching on needs somebody who may drive: the window leads to the drivers", async () => {
  await refresh({
    today: anEjeepDay({ enabled: false, driver: { ...BENJIE, onDutySince: null, problem: "account_off" } }),
  })
  answers["GET /drivers"] = says({ items: [NESTOR] })
  await ask({ kind: "switch" })
  assert.deepEqual(words(), [
    "Switch the e-jeep on?",
    "Benjie Siababa has the e-jeep now. This account is switched off, so nobody may drive the e-jeep. Choose another driver first.",
    "Close",
    "Change driver",
  ])
  await press("Change driver")
  assert.deepEqual(words().slice(0, 2), [
    "Who drives the e-jeep?",
    "Benjie Siababa has the e-jeep now. This account is switched off, so nobody may drive the e-jeep.",
  ])
})

test("another driver is chosen while the window leads to the drivers: its button never turns into the one that switches on", async () => {
  const nobody = anEjeepDay({ enabled: false, driver: { ...BENJIE, onDutySince: null, problem: "account_off" } })
  const well = anEjeepDay({ enabled: false })
  const buttons = () => [Boolean(button("Change driver")), Boolean(button("Switch it on"))]
  await refresh({ today: nobody })
  await ask({ kind: "switch" })
  await refresh({ today: well })
  assert.deepEqual(buttons(), [true, false])

  // Opened again it goes by the newest answer, and a driver who loses the right leads to the drivers.
  await ask({ kind: "switch" })
  assert.deepEqual(buttons(), [false, true])
  await refresh({ today: nobody })
  assert.deepEqual(buttons(), [true, false])
  await refresh({ today: well })
  assert.deepEqual(buttons(), [true, false])
})

import { elementsIn, textOf } from "../test-support/render"
import { page, run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, Fragment, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AdminSos, WaitsResponse } from "@workspace/api-client-react"
import { Router } from "wouter"
import { anSos } from "../test-support/sos"

// Monday, 28 December 2026, 6:12 PM in Manila.
const NOW = Date.parse("2026-12-28T10:12:00Z")
const WILMA = anSos({ createdAt: "2026-12-28T10:10:00Z" })

// React keeps the timers that it finds when it is loaded; the page's clock keeps the time.
await import("react-dom/client")
const start = (now: number) => mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now })
start(NOW)
const { ToDoCard, TodayLine } = await import("./to-do-card")
const { useSosFeed } = await import("./sos-feed")
const { ErrorState, NotUpToDate } = await import("./query-state")
const { useWaitsFeed } = await import("../lib/waits-query")
mock.timers.reset()

// The server. Its two answers can be lost, or take long, each on its own.
let items: AdminSos[]
let waiting: Partial<WaitsResponse>
type Ask = "sos" | "waits"
let asked: Record<Ask, number>
let instead: Partial<Record<Ask, (signal: AbortSignal) => Response | Promise<Response>>>
const lost = () => {
  throw new TypeError("Failed to fetch")
}
const never = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
const notFound = () => Response.json({ error: "Not found" }, { status: 404 })

const drivers = (count: number) => ({ applications: { count, oldestAt: count ? "2026-12-22T02:00:00Z" : null } })
const answer = (ask: Ask) => {
  const now = new Date().toISOString()
  const nobody = { count: 0, oldestAt: null }
  return Response.json(
    ask === "sos"
      ? { items, serverTime: now }
      : {
          checkedAt: now,
          municipality: null,
          applications: nobody,
          reports: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
          officePhone: { townsWithout: [] },
          emergencyPhones: { missing: [] },
          ...waiting,
        },
  )
}

let client: QueryClient
let shown: { tree: () => ReactNode; end: () => Promise<void> } | null
/** How often the keyboard was put on the title of the card. */
let toTitle: number

beforeEach(() => {
  start(NOW)
  items = []
  waiting = {}
  asked = { sos: 0, waits: 0 }
  instead = {}
  toTitle = 0
  shown = null
  Object.assign(page, { visibilityState: "visible", activeElement: null })
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const ask: Ask = url.endsWith("/admin/sos/active") ? "sos" : "waits"
    asked[ask]++
    return (instead[ask] ?? (() => answer(ask)))(init.signal!)
  })
})
afterEach(async () => {
  await shown?.end()
  client.clear()
  mock.reset()
  mock.timers.reset()
})

/** Does it and lets everything follow that needs no time. */
async function happens(work: () => void = () => {}) {
  await act(async () => {
    work()
    for (let turn = 0; turn < 4; turn++) {
      await new Promise(setImmediate)
      mock.timers.tick(0)
    }
  })
}
const seconds = async (count: number, step = 1) => {
  for (let past = 0; past < count; past += step) await happens(() => mock.timers.tick(step * 1000))
}

/** The page frame, as far as the card needs it: the red bar asks for SOS, the frame for everything else. */
function Frame() {
  useSosFeed({ drive: true })
  useWaitsFeed(true, "/")
  return null
}
async function open({ frame = true } = {}) {
  client = new QueryClient()
  shown = await run(
    () => createElement(Fragment, null, TodayLine(), ToDoCard()),
    (node) =>
      createElement(
        QueryClientProvider,
        { client },
        createElement(Router, { ssrPath: "/" }, node, frame && createElement(Frame)),
      ),
  )
  const title = card().props.title as ReactElement<{ ref: { current: unknown } }>
  title.props.ref.current = { focus: () => void toTitle++ }
  await happens()
}
const card = () => elementsIn(shown!.tree()).find((element) => element.props.title !== undefined)!

const text = () =>
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/" }, shown!.tree())),
  )
    .replaceAll("&#x27;", "'")
    .replace(/<[^>]*>/g, "|")
    .replace(/\|+/g, "|")
const NOTHING = /Nothing waits/

/** Everything in the card, with the insides of its small parts. */
function parts(node: ReactNode = card()): ReturnType<typeof elementsIn> {
  return elementsIn(node).flatMap((element) => {
    const part = element.type as unknown as { name?: string } & ((props: unknown) => ReactNode)
    const small = part === ErrorState || part === NotUpToDate || /^(Row|\w+Line)$/.test(part.name ?? "")
    return small ? [element, ...parts(part(element.props))] : [element]
  })
}
/** The button with this name, as a screen reader says it. */
function button(name: string) {
  const found = parts().find((part) => part.props.onClick && (part.props["aria-label"] ?? textOf(part)) === name)
  assert.ok(found, `no button "${name}" in ${text()}`)
  return found.props as { onClick: () => void; disabled?: boolean; "aria-disabled"?: boolean }
}
const press = async (name: string) => {
  const { onClick } = button(name)
  // A press puts the keyboard on the button.
  Object.assign(page, { activeElement: { name } })
  await happens(onClick)
}

test("a minute later the card shows what waits then, and it is the page frame that asks, never the card", async () => {
  waiting = drivers(3)
  await open()
  assert.match(text(), /\|3 new drivers wait for your yes\|/)
  waiting = drivers(2)
  await seconds(61)
  assert.match(text(), /\|Updated a moment ago\|2 new drivers wait for your yes\|/)

  await shown!.end()
  asked = { sos: 0, waits: 0 }
  await open({ frame: false })
  await seconds(130, 5)
  assert.deepEqual(asked, { sos: 0, waits: 0 })
})

test("the server is lost and comes back: what was known stays, nothing is called empty, and all is well again by itself", async () => {
  items = [WILMA]
  waiting = drivers(3)
  await open()
  assert.match(
    text(),
    /\|2 minutes ago\. Nobody has taken it yet\.\|.*\|Nothing waits for you: office phone and reports\.\|$/,
  )

  instead = { sos: lost, waits: lost }
  await seconds(61)
  assert.match(
    text(),
    /\|What you see is from 6:12 PM\. The page keeps trying\.\|Try again\|SOS from Wilma Accad, CT-122\|3 minutes ago\. At 6:12 PM nobody had taken it\.\|Open\|3 new drivers wait for your yes\|/,
  )
  assert.doesNotMatch(text(), NOTHING)

  instead = {}
  items = []
  waiting = {}
  await seconds(60)
  assert.match(text(), /\|To do today\|Updated a moment ago\|Nothing waits for you\|Checked: SOS, /)
})

test("all is clear, then nobody can ask any more: the card does not go on saying 'Nothing waits for you'", async () => {
  await open()
  assert.match(text(), /\|Nothing waits for you\|/)
  instead = { sos: lost }
  await seconds(11)
  assert.match(
    text(),
    /\|Could not check for SOS\.\|Try again\|Nothing waits for you: office phone, reports and new drivers\.\|$/,
  )
})

test("the tab was hidden for an hour: the old lines stay, no red box, and nothing is called empty until the new answer", async () => {
  waiting = drivers(3)
  await open()
  Object.assign(page, { visibilityState: "hidden" })
  await seconds(3600, 20)
  assert.equal(asked.waits, 1, "nobody asks in a hidden tab")
  let arrive: (response: Response) => void = () => {}
  instead = { waits: () => new Promise((resolve) => (arrive = resolve)) }
  Object.assign(page, { visibilityState: "visible" })
  await happens(() => void tab.dispatchEvent(new Event("visibilitychange")))
  assert.equal(asked.waits, 2)
  assert.match(text(), /\|To do today\|Updated 1 hour ago\|3 new drivers wait for your yes\|/)
  assert.match(text(), /\|Nothing waits for you: SOS\.\|$/, "the bar has asked for SOS all the time")

  waiting = {}
  await happens(() => arrive(answer("waits")))
  assert.match(text(), /\|Updated a moment ago\|Nothing waits for you\|/)
})

test("the computer slept over night: in the morning nobody reads 'Nothing waits for you' from yesterday", async () => {
  await open()
  assert.match(text(), /^\|Monday, 28 December 2026\|To do today\|Updated a moment ago\|Nothing waits for you\|/)
  instead = { sos: never, waits: never }
  // Nothing runs while it sleeps. 8:00 AM.
  mock.timers.setTime(Date.parse("2026-12-29T00:00:00Z"))
  await seconds(1)
  assert.match(
    text(),
    /^\|Tuesday, 29 December 2026\|To do today\|Updated 13 hours 48 minutes ago\|Could not check for SOS\.\|/,
  )
  assert.doesNotMatch(text(), NOTHING)
})

test("the computer slept over night, and only the SOS are there: the card says that it still checks the rest", async () => {
  items = [WILMA]
  await open()
  assert.match(text(), /\|SOS from Wilma Accad, CT-122\|.*\|Nothing waits for you: [^|]*\.\|$/)
  instead = { waits: never }
  mock.timers.setTime(Date.parse("2026-12-29T00:00:00Z"))
  await seconds(1)
  assert.match(text(), /\|SOS from Wilma Accad, CT-122\|.*\|Checking what waits…\|/)
  assert.doesNotMatch(text(), NOTHING)
})

test("midnight comes while the page is open: the date changes, and 'today' becomes 'yesterday'", async () => {
  mock.timers.setTime(Date.parse("2026-12-28T15:59:30Z"))
  waiting = { reports: { count: 2, oldestAt: "2026-12-28T01:07:00Z", fromPassengers: 2, fromDrivers: 0 } }
  await open()
  assert.match(text(), /^\|Monday, 28 December 2026\|.*\|The oldest is from today, 9:07 AM\.\|/)
  await seconds(31)
  assert.equal(asked.waits, 1, "without a new answer")
  assert.match(text(), /^\|Tuesday, 29 December 2026\|.*\|The oldest is from yesterday, 9:07 AM\.\|/)
})

test("an older server does not know the question (404): the SOS stay, and nobody reads that nothing waits", async () => {
  instead = { waits: notFound }
  items = [WILMA]
  await open()
  await seconds(61)
  assert.match(text(), /\|SOS from Wilma Accad, CT-122\|.*\|It is not known what else waits\|/)
  assert.doesNotMatch(text(), NOTHING)
  assert.doesNotMatch(text(), /Checking what waits/, "a new try does not take the news away for a moment")
})

test("'Try again' at the SOS asks only for the SOS; it stays on, shows that it tries, and gives the keyboard to the title", async () => {
  waiting = drivers(3)
  instead = { sos: lost }
  await open()
  assert.match(text(), /\|Could not check for SOS\.\|/)

  asked = { sos: 0, waits: 0 }
  let arrive: (response: Response) => void = () => {}
  instead = { sos: () => new Promise((resolve) => (arrive = resolve)) }
  await press("Try again: SOS")
  const trying = button("Retrying: SOS")
  assert.deepEqual(
    [trying.disabled, trying["aria-disabled"]],
    [undefined, true],
    "a button that is off loses the keyboard",
  )
  assert.match(text(), /\|Could not check for SOS\.\|Retrying…\|/)
  await happens(trying.onClick)
  assert.deepEqual([asked, toTitle], [{ sos: 1, waits: 0 }, 0])

  await happens(() => arrive(answer("sos")))
  assert.doesNotMatch(text(), /Could not check/)
  assert.equal(toTitle, 1)
})

test("'Try again' where the rest could not be read asks only for that, and the keyboard goes to the title also when it failed", async () => {
  instead = { waits: lost }
  await open()
  asked = { sos: 0, waits: 0 }
  await press("Try again")
  assert.deepEqual(asked, { sos: 0, waits: 2 }, "a lost answer is asked for once more")
  assert.match(text(), /\|It is not known what waits\|/)
  assert.equal(toTitle, 1)

  // There is an old answer now, and the box above it has the same button.
  instead = {}
  waiting = drivers(3)
  await press("Try again")
  assert.match(text(), /\|Updated a moment ago\|3 new drivers wait for your yes\|/)
  assert.equal(toTitle, 2)
  instead = { waits: lost }
  await seconds(61)
  await press("Try again")
  assert.equal(toTitle, 3)
  assert.match(text(), /\|The list is not up to date\|/)
})

test("'Try again' at the parts that the server could not check brings them back", async () => {
  waiting = { ...drivers(3), reports: null }
  await open()
  assert.match(text(), /\|Could not check: reports\.\|Try again\|/)
  waiting = drivers(3)
  asked = { sos: 0, waits: 0 }
  await press("Try again: reports")
  assert.deepEqual([asked, toTitle], [{ sos: 0, waits: 1 }, 1])
  assert.match(text(), /\|Nothing waits for you: SOS, office phone and reports\.\|$/)
})

test("somebody who has gone on to another place while it tried is left there", async () => {
  instead = { sos: lost }
  await open()
  let arrive: (response: Response) => void = () => {}
  instead = { sos: () => new Promise((resolve) => (arrive = resolve)) }
  await press("Try again: SOS")
  Object.assign(page, { activeElement: { name: "the search of another page" } })
  await happens(() => arrive(answer("sos")))
  assert.doesNotMatch(text(), /Could not check/)
  assert.equal(toTitle, 0)
})

test("the question of every minute never moves the keyboard and switches no button off", async () => {
  for (const [before, says] of [
    [lost, "It is not known what waits"],
    [undefined, "The list is not up to date"],
  ] as const) {
    instead = { waits: before }
    await open()
    instead = { waits: lost }
    await seconds(60)
    assert.ok(text().includes(`|${says}|`), text())

    Object.assign(page, { activeElement: { name: "Try again" } })
    instead = { waits: never }
    await seconds(60)
    assert.equal(client.isFetching(), 1)
    assert.equal(button("Try again").disabled, false)
    await seconds(31)
    assert.equal(client.isFetching(), 0)
    assert.ok(text().includes(`|${says}|`), text())
    assert.equal(toTitle, 0)
    await shown!.end()
  }
})

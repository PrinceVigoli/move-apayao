import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { RidesNotEnded } from "../components/rides-not-ended"
import { SearchInput } from "../components/search-input"
import { Select } from "../components/ui/select"
import { Table, TableRow } from "../components/ui/table"
import { WaitsBox } from "../components/waits-box"
import { WAITS_QUERY } from "../lib/waits-query"

async function tripsPage(ssrSearch: string, ids: number[] = [], more: { status?: string; fareAmount?: number } = {}) {
  const { default: Trips } = await import("./trips")
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const trips = ids.map((id) => ({ id, status: "completed", pickupLat: 18, pickupLon: 121, dropoffLat: 18, dropoffLon: 121, pickupAddress: `House ${id}`, dropoffAddress: "Market", createdAt: "2026-12-28T04:00:00.000Z", requestedAt: "2026-12-28T04:00:00.000Z", ...more }))
  client.setQueryData(["list-trips", 50, 0], { trips })
  const page = createElement(Router, { ssrPath: "/trips", ssrSearch }, createElement(Trips))
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, page))
}
const searchField = async (ssrSearch: string) =>
  /<input[^>]*type="search"[^>]*>/.exec(await tripsPage(ssrSearch))?.[0].match(/value="([^"]*)"/)?.[1]
const shownIds = (html: string) => [...html.matchAll(/>#(\d+)<\/td>/g)].map((m) => Number(m[1]))

test("a number with # finds that one ride, a number without it every ride with these digits", async () => {
  const ids = [410, 141, 41]
  assert.deepEqual(shownIds(await tripsPage("find=%2341", ids)), [41])
  assert.deepEqual(shownIds(await tripsPage("find=41", ids)), ids)
})

test("a ride that is too old for this list says so, instead of \"no match\"", async () => {
  const html = await tripsPage("find=%237", [410, 141])
  assert.match(html, />Trip #7 is not among the latest 50 rides</)
  assert.match(html, />Older rides are not listed here\.</)
})

test("the SOS page leads to one ride: its number already stands in the search field", async () => {
  assert.equal(await searchField("find=%23410"), "#410")
  assert.equal(await searchField(""), "")
  assert.equal(await searchField("other=1"), "")
})

test("nobody has paid for a cancelled ride: its fare is empty, also when the server still knows the estimate", async () => {
  const fare = async (more: { status: string; fareAmount?: number }) =>
    /<td[^>]*text-right[^>]*><div[^>]*>([^<]*)</.exec(await tripsPage("", [410], more))?.[1]
  assert.equal(await fare({ status: "completed", fareAmount: 45 }), "₱45.00")
  assert.equal(await fare({ status: "requested" }), "Not known yet")
  assert.equal(await fare({ status: "cancelled", fareAmount: 45 }), "—")
  assert.equal(await fare({ status: "cancelled" }), "—")
})

test("what is only true for the list of all rides is not said above the rides that have not ended", async () => {
  const onlyForAll = ["The e-jeep has its own page.", "Newest first", "The latest 50 rides"]
  const said = (html: string) => onlyForAll.filter((words) => html.includes(words))
  assert.deepEqual(said(await tripsPage("", [410])), onlyForAll)
  const notEnded = await tripsPage("show=not-ended", [410])
  assert.deepEqual(said(notEnded), [])
  assert.match(notEnded, /<h1[^>]*>Rides<\/h1>.*<h2[^>]*>Rides that have not ended<\/h2>/)
})

const at = "2026-12-28T04:00:00.000Z"
const ride = (id: number, status: string, cancelledByRole?: string, cancelReasonCode?: string) => ({
  id, status, cancelledByRole, cancelReasonCode, pickupLat: 18, pickupLon: 121, dropoffLat: 18, dropoffLon: 121, pickupAddress: `House ${id}`, dropoffAddress: "Market", createdAt: at, requestedAt: at,
})
const RIDES = [
  ride(412, "in_progress"),
  ride(411, "completed"),
  ride(410, "cancelled", "driver", "vehicle_problem"),
  ride(309, "cancelled", "driver", "passenger_no_show"),
  ride(308, "cancelled", "passenger", "changed_mind"),
]
const ALL = [412, 411, 410, 309, 308]

Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run) })
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })

/** The page at this address, in front of a server that holds these rides. `waiting` is the number in the menu. */
async function openPage(t: TestContext, address: string, waiting?: number) {
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (question: string) => {
    const { pathname, search, searchParams } = new URL(question, "https://x")
    asked.push(pathname.replace(/^\/api/, "") + search)
    const fits = (row: (typeof RIDES)[number]) =>
      (["status", "cancelledByRole", "cancelReasonCode"] as const).every((name) => [null, row[name]].includes(searchParams.get(name)))
    return Response.json({ trips: RIDES.filter(fits), limit: 50, offset: 0 })
  })
  const { default: Trips } = await import("./trips")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  if (waiting !== undefined) client.setQueryData(WAITS_QUERY.queryKey, { checkedAt: at, municipality: null, rides: { count: waiting, oldestAt: null, oldest: null } })
  const location = memoryLocation({ path: address, record: true })
  /** Where the keyboard was put. */
  const focused: string[] = []
  Object.assign(browser, { getElementById: (id: string) => ({ focus: () => focused.push(id) }) })
  const view = await run(
    () => Trips(),
    (node) => createElement(QueryClientProvider, { client }, createElement(Router, { hook: location.hook, searchHook: location.searchHook }, node)),
  )
  t.after(async () => {
    await view.end()
    client.clear()
  })
  const parts = () => elementsIn(view.tree()).flatMap((el) => [el, ...elementsIn(el.props.toolbar as ReactNode), ...elementsIn(el.props.action as ReactNode)])
  const the = (type: unknown) => parts().find((el) => el.type === type)?.props as Record<string, never> | undefined
  const selects = () => parts().filter((el) => el.type === Select)
  const doing = async (work: () => unknown) => {
    await act(async () => void work())
    await settle()
  }
  await settle()
  return {
    asked,
    focused,
    /** The numbers of the rides in the table; null when there is no table. */
    shown: () => (the(Table) ? parts().filter((el) => el.type === TableRow && el.key).map((el) => Number(el.key)) : null),
    searched: () => the(SearchInput)?.value as string | undefined,
    /** Status, by whom it was cancelled, and why. */
    chosen: () => selects().map((el) => el.props.value),
    notEnded: () => the(RidesNotEnded) as unknown as { onShowAll: () => void } | undefined,
    box: () => {
      const { waiting, href } = (the(WaitsBox) ?? {}) as { waiting?: { label: string } | null; href?: string }
      return waiting ? `${waiting.label} ${href}` : null
    },
    address: () => location.history.at(-1)!,
    /** How many pages "Back" goes through. */
    steps: () => location.history.length,
    doing,
    navigate: (to: string) => doing(() => location.navigate(to)),
    type: (words: string) => doing(() => (the(SearchInput)!.onValueChange as (value: string) => void)(words)),
    choose: (list: string, value: string) =>
      doing(() => (selects().find((el) => elementsIn(el).some((part) => part.props["aria-label"] === list))!.props.onValueChange as (value: string) => void)(value)),
    press: (words: string) => doing(parts().find((el) => el.props.onClick !== undefined && textOf(el) === words)!.props.onClick as () => void),
  }
}

test("the status stands in the address, so the same rides are there after a reload, and \"Back\" leaves the page", async (t) => {
  const page = await openPage(t, "/trips")
  assert.deepEqual(page.shown(), ALL)
  await page.choose("Status of the ride", "completed")
  await page.choose("Status of the ride", "cancelled")
  assert.deepEqual([page.address(), page.shown(), page.steps()], ["/trips?show=cancelled", [410, 309, 308], 1])

  const loadedAgain = await openPage(t, page.address())
  assert.deepEqual([loadedAgain.chosen(), loadedAgain.shown()], [["cancelled", "all", "all"], [410, 309, 308]])
})

test("a word in the address that nobody knows shows all rides and does not reach the server", async (t) => {
  const page = await openPage(t, "/trips?show=deleted")
  assert.deepEqual([page.chosen(), page.shown(), page.asked], [["all", "all", "all"], ALL, ["/trips?limit=50&offset=0"]])
})

test("\"Cancelled by driver\", and then the entry in the menu: all rides are there, and the filter does not come back", async (t) => {
  const page = await openPage(t, "/trips")
  await page.choose("Cancelled by", "driver")
  assert.deepEqual([page.address(), page.chosen(), page.shown()], ["/trips?show=cancelled", ["cancelled", "driver", "all"], [410, 309]])
  await page.choose("Cancel reason", "vehicle_problem")
  assert.deepEqual(page.shown(), [410])

  await page.navigate("/trips")
  assert.deepEqual([page.chosen(), page.shown()], [["all", "all", "all"], ALL])
  await page.choose("Status of the ride", "cancelled")
  assert.deepEqual([page.chosen(), page.shown()], [["cancelled", "all", "all"], [410, 309, 308]])

  await page.choose("Status of the ride", "completed")
  await page.choose("Cancel reason", "changed_mind")
  assert.deepEqual([page.address(), page.chosen(), page.shown()], ["/trips?show=cancelled", ["cancelled", "all", "changed_mind"], [308]])
  await page.choose("Status of the ride", "completed")
  assert.deepEqual([page.chosen(), page.shown()], [["completed", "all", "all"], [411]])
})

test("the number of a ride comes and goes with the address; what somebody has typed stays until then", async (t) => {
  const page = await openPage(t, "/trips?find=%23410")
  assert.deepEqual([page.searched(), page.shown()], ["#410", [410]])
  await page.navigate("/trips")
  assert.deepEqual([page.searched(), page.shown()], ["", ALL])

  await page.type("House 4")
  await page.choose("Status of the ride", "cancelled")
  assert.deepEqual([page.searched(), page.shown()], ["House 4", [410]])
  await page.navigate("/trips?find=%23309")
  assert.deepEqual([page.searched(), page.shown()], ["#309", [309]])
})

test("\"Clear search and filters\" clears the address too: a reload does not bring them back", async (t) => {
  const page = await openPage(t, "/trips?find=%237&show=cancelled")
  assert.deepEqual(page.shown(), [])
  await page.press("Clear search and filters")
  assert.deepEqual([page.searched(), page.chosen(), page.shown()], ["", ["all", "all", "all"], ALL])
  assert.deepEqual([page.address(), page.steps()], ["/trips", 1])
  assert.deepEqual(page.focused, ["main-content"], "the pressed button is gone, but not the keyboard")

  const loadedAgain = await openPage(t, page.address())
  assert.deepEqual([loadedAgain.searched(), loadedAgain.shown()], ["", ALL])

  await loadedAgain.type("nowhere")
  await loadedAgain.press("Clear search and filters")
  assert.deepEqual([loadedAgain.searched(), loadedAgain.shown()], ["", ALL], "also what was only typed")
})

test("while a ride has not ended, a box above every other list leads to it", async (t) => {
  for (const [address, waiting, box] of [
    ["/trips", 1, "1 ride has not ended /trips?show=not-ended"],
    ["/trips?show=in_progress", 3, "3 rides have not ended /trips?show=not-ended"],
    ["/trips?show=not-ended", 1, null],
    ["/trips", 0, null],
    ["/trips", undefined, null],
  ] as const) assert.equal((await openPage(t, address, waiting)).box(), box, `${address} ${waiting}`)
})

test("\"Not ended\" shows only those rides: no table, no search, no filters, and nobody asks for them", async (t) => {
  const page = await openPage(t, "/trips?show=not-ended", 1)
  assert.ok(page.notEnded())
  assert.deepEqual([page.shown(), page.searched(), page.chosen(), page.asked], [null, undefined, [], []])

  await page.doing(page.notEnded()!.onShowAll)
  assert.equal(page.notEnded(), undefined)
  assert.deepEqual([page.address(), page.steps(), page.shown()], ["/trips", 1, ALL])
  assert.deepEqual(page.focused, ["main-content"])
})

test("\"Show all rides\" shows all of them, also when somebody had searched before", async (t) => {
  const page = await openPage(t, "/trips?find=%23410")
  await page.type("House 41")
  const before = [...page.asked]
  await page.choose("Status of the ride", "not-ended")
  assert.ok(page.notEnded())
  assert.deepEqual([page.asked, page.focused], [before, ["main-content"]], "the list that was pressed is gone, but not the keyboard")
  await page.doing(page.notEnded()!.onShowAll)
  assert.deepEqual([page.address(), page.searched(), page.chosen(), page.shown()], ["/trips", "", ["all", "all", "all"], ALL])
})

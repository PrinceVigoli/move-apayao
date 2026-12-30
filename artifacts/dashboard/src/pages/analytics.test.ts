import { elementsIn, textOf } from "../test-support/render"
import { page, run } from "../test-support/mount"
import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const aDay = {
  date: "2026-12-27", tripCount: 4, completedCount: 2, cancelledCount: 1, uniquePassengers: 1, totalPassengers: 6,
  totalFareCollected: 120, avgTripDurationMinutes: 11.6,
}
/** Booked and cancelled only. The server sends 0 as the average of no trip. */
const aDayWithoutARide = {
  date: "2026-12-28", tripCount: 1, completedCount: 0, cancelledCount: 1, uniquePassengers: 1, totalPassengers: 0,
  totalFareCollected: 0, avgTripDurationMinutes: 0,
}
const aDistance = {
  date: "2026-12-27", ejeepKm: 14.2, etrikeKm: 0, ctrikeKm: 3.1, ejeepPartialRuns: 1, ejeepNoGpsRuns: 0, ejeepUnmeasuredRuns: 0,
  trikeKmEstimatedTrips: 1, trikeKmPartialTrips: 1,
}
/** A server that knows these days and these numbers of all time. It has nothing on the environment. */
const server = (days: object, allTime: object) => async (url: string) =>
  url.startsWith("/api/admin/environment/") ? new Response("", { status: 502 }) : Response.json(url.startsWith("/api/analytics/daily") ? days : { trips: allTime })
const withNumbers = server(
  { dailyTrips: [aDay, aDayWithoutARide], dailyDistance: [aDistance], etrikeGpsKmFrom: null },
  { total: 5, completed: 2, cancelled: 2, inProgress: 1, totalRevenue: 120 },
)
globalThis.fetch = withNumbers as typeof fetch

/** The page, and the card on it that asks the server itself. */
async function openPage() {
  const { default: Analytics } = await import("./analytics")
  const { EnvironmentImpactCard } = await import("../components/environment-impact-card")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = await run(
    () => [Analytics(), EnvironmentImpactCard({ startDate: "2026-12-15", endDate: "2026-12-28" })],
    (node) => createElement(QueryClientProvider, { client }, node),
  )
  await act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  return { tree: view.tree, end: () => view.end().then(() => client.clear()) }
}

/** Presses "Download table (CSV)" and reads the file. */
async function downloadedTable(): Promise<string[]> {
  const view = await openPage()
  let file: Blob | undefined
  mock.method(URL, "createObjectURL", (blob: Blob) => {
    file = blob
    return "blob:table"
  })
  Object.assign(page, { createElement: () => ({ click() {} }) })
  const buttons = elementsIn(view.tree()).flatMap((element) => elementsIn(element.props.actions as ReactNode))
  const download = buttons.find((element) => element.props.onClick !== undefined && textOf(element) === "Download table (CSV)")!
  await act(async () => (download.props.onClick as () => void)())
  mock.restoreAll()
  await view.end()
  return (await file!.text()).split("\n")
}

test("the downloaded table: a group of five counts as five passengers, so the heading does not say that they are different people", async () => {
  const [headings, row] = await downloadedTable()
  assert.equal(headings, "Date,Trips,Completed,Cancelled,Passengers,Recorded fare (PHP),Avg Duration (min)")
  assert.equal(row, "2026-12-27,4,2,1,6,120,12")
})

test("the downloaded table: a day without a completed trip has no average length, not one of 0 minutes", async () => {
  assert.equal((await downloadedTable())[2], "2026-12-28,1,0,1,0,0,")
})

/** What stands on the page, with the names of its cards, numbers and charts. */
function wordsOn(tree: ReactNode): string[] {
  return elementsIn(tree).flatMap(({ props }) => [
    ...[props.title, props.description, props.label, props.name, props.hint, props.children].map((part) => textOf(part as ReactNode)),
    ...(typeof props.formatter === "function" ? [props.formatter(5)].flat() : []),
  ])
}
const away = async () => new Response("", { status: 502 })
const moments = {
  "with numbers": withNumbers,
  "before the first ride": server({ dailyTrips: [], dailyDistance: [], etrikeGpsKmFrom: null }, { total: 0, completed: 0, cancelled: 0, inProgress: 0, totalRevenue: 0 }),
  "while the numbers load": () => new Promise<Response>(() => {}),
  "when they could not be loaded": away,
}
for (const [moment, answer] of Object.entries(moments)) {
  test(`the page and its charts speak of rides, like the menu: ${moment}`, async (t) => {
    t.mock.method(globalThis, "fetch", answer)
    const view = await openPage()
    t.after(view.end)
    const words = wordsOn(view.tree())
    assert.ok(words.includes("Rides by status"), words.join("|"))
    // "Trip GPS" is how the kilometres are measured.
    assert.deepEqual(words.filter((text) => /\btrips?\b/i.test(text.replaceAll("trip GPS", ""))), [])
  })
}

test("a number that could not be loaded says in which card to look, and there is a card with this name", async (t) => {
  t.mock.method(globalThis, "fetch", away)
  const view = await openPage()
  t.after(view.end)
  const cards = elementsIn(view.tree()).map((element) => element.props.title)
  const named = elementsIn(view.tree()).flatMap((element) => /^Not loaded · see (?!Try again)(.+) below$/.exec(String(element.props.hint))?.[1] ?? [])
  assert.equal(named.length, 2)
  for (const card of named) assert.ok(cards.includes(card), card)
})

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
globalThis.fetch = (async (url: string) =>
  Response.json(
    url.startsWith("/api/analytics/daily")
      ? { dailyTrips: [aDay, aDayWithoutARide], dailyDistance: [], etrikeGpsKmFrom: null }
      : { trips: { total: 5, completed: 2, cancelled: 2, inProgress: 1, totalRevenue: 120 } },
  )) as typeof fetch

/** Presses "Download table (CSV)" and reads the file. */
async function downloadedTable(): Promise<string[]> {
  const { default: Analytics } = await import("./analytics")
  const client = new QueryClient()
  const view = await run(() => Analytics(), (node) => createElement(QueryClientProvider, { client }, node))
  await act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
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
  client.clear()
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

import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { StuckEjeepRun, StuckTrip, StuckWalkUp, StuckWorkResponse } from "@workspace/api-client-react"
import { Router } from "wouter"
import { WAITS_QUERY } from "../lib/waits-query"

// React keeps the timers that it finds when it is loaded.
await import("react-dom/client")
const { RidesNotEnded } = await import("./rides-not-ended")

/** A moment in December 2026, by the clocks in Manila. */
const at = (day: number, time: string) => new Date(`2026-12-${day}T${time}:00+08:00`).toISOString()
/** Monday, 28 December 2026, 6:12 PM. */
const NOW = Date.parse(at(28, "18:12"))
const HOUR_MS = 3_600_000

const trip = (change: Partial<StuckTrip> = {}): StuckTrip => ({
  id: 409,
  status: "in_progress",
  passengerId: "p1",
  driverId: "d1",
  driverName: "Danilo Agbayani",
  since: at(28, "10:45"),
  ...change,
})
const fromTheRoad = (change: Partial<StuckWalkUp> = {}): StuckWalkUp => ({
  id: 7,
  status: "in_progress",
  driverId: "d2",
  driverName: "Wilma Accad",
  since: at(27, "16:20"),
  ...change,
})
const ejeep = (change: Partial<StuckEjeepRun> = {}): StuckEjeepRun => ({
  id: 12,
  status: "on_route",
  unitLabel: "Unit 1",
  driverId: "d3",
  driverName: "Romy Ventura",
  since: at(28, "07:00"),
  ...change,
})

const OPEN = "These rides have been open for more than 3 hours, and nobody has ended them."
const WHAT_TO_DO =
  "Press the driver's name to see the phone number. Ask the driver to end the ride in the app. If that does not work, or if there is no driver yet, ask the technical team to close it."
const NOBODY = "No ride has been open for more than 3 hours"
const GONE = "The driver can't see this trip in the app any more."
/** The office can end an e-jeep trip itself, but only cancel one that nobody has started. */
const END_IT = "You can end it on the page E-jeep."
const CANCEL_IT = "You can cancel it on the page E-jeep."

/** The card in front of a server that sends this; null: no answer comes. `computer` is the clock of the office computer. */
async function open(t: TestContext, answer: Partial<StuckWorkResponse> | null, computer = NOW) {
  const server = { answer, asked: 0, reading: () => Promise.resolve() }
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: computer })
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/admin/trips/stuck")
    server.asked++
    await server.reading()
    if (!server.answer) throw new TypeError("Failed to fetch")
    return Response.json({ trips: [], walkUps: [], ejeepRuns: [], stuckAfterMinutes: 180, ...server.answer })
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  client.setQueryData(WAITS_QUERY.queryKey, { checkedAt: new Date(NOW).toISOString() })
  /** Does it and lets everything follow that needs no time. */
  const happens = (work: () => void = () => {}) =>
    act(async () => {
      work()
      for (let turn = 0; turn < 4; turn++) {
        await new Promise(setImmediate)
        t.mock.timers.tick(0)
      }
    })
  let backToAll = 0
  const around = (node: ReactNode) =>
    createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/trips" }, node))
  const card = await run(() => RidesNotEnded({ onShowAll: () => void backToAll++ }), around)
  t.after(async () => {
    await card.end()
    client.clear()
  })
  const html = () => renderToStaticMarkup(around(card.tree())).replaceAll("&#x27;", "'")
  const text = () =>
    html()
      .replace(/<[^>]*>/g, "|")
      .replace(/\|+/g, "|")
  assert.match(text(), /\|Rides that have not ended\|Show all rides\|Loading the rides that have not ended…\|/)
  await happens()
  return {
    server,
    text,
    /** Every link as a screen reader says it, and where it leads. */
    links: () =>
      [...html().matchAll(/<a [^>]*>/g)].map(([a]) => [/aria-label="(.*?)"/.exec(a)?.[1], /href="(.*?)"/.exec(a)?.[1]]),
    seconds: (count: number) => happens(() => t.mock.timers.tick(count * 1000)),
    happens,
    /** The number in the menu, read a moment after the list. */
    menuSays: (count: number) =>
      happens(() => {
        const answer = { checkedAt: new Date(NOW).toISOString(), rides: { count, oldestAt: null, oldest: null } }
        client.setQueryData(WAITS_QUERY.queryKey, answer, { updatedAt: Date.now() + 1000 })
      }),
    numberIsAskedAgain: () => client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated,
    press: (words: string) => {
      const parts = elementsIn(card.tree()).flatMap((el) => [el, ...elementsIn(el.props.actions as ReactNode)])
      return happens(
        parts.find((el) => el.props.onClick !== undefined && textOf(el) === words)!.props.onClick as () => void,
      )
    },
    backToAll: () => backToAll,
  }
}

test("all rides that have not ended stand in one list, the oldest on top, with the way to the driver's phone number", async (t) => {
  const card = await open(t, {
    trips: [trip(), trip({ id: 415, status: "requested", driverId: null, driverName: null, since: at(28, "13:05") })],
    walkUps: [fromTheRoad()],
    ejeepRuns: [ejeep({ status: "boarding" })],
  })
  assert.deepEqual(card.text().split("|").slice(1, -1), [
    "Rides that have not ended",
    OPEN,
    "Show all rides",
    ...["A ride from the road", "In progress since yesterday, 4:20 PM", "Wilma Accad"],
    ...["E-jeep trip #12", "It should have left at 7:00 AM", CANCEL_IT, "Romy Ventura"],
    ...["Trip #409", "In progress since 10:45 AM", "Danilo Agbayani"],
    ...["Trip #415", "Looking for a driver since 1:05 PM", "No driver yet"],
    WHAT_TO_DO,
  ])
  assert.deepEqual(card.links(), [
    ["Wilma Accad: A ride from the road", "/drivers/d2"],
    ["You can cancel it on the page E-jeep: E-jeep trip #12", "/loops"],
    ["Romy Ventura: E-jeep trip #12", "/drivers/d3"],
    ["Danilo Agbayani: Trip #409", "/drivers/d1"],
  ])
})

test("a driver whose name is not saved, or not sent by an older server, can be reached all the same", async (t) => {
  const { driverName: _, ...sentWithoutName } = fromTheRoad()
  const card = await open(t, {
    trips: [trip({ driverName: null })],
    walkUps: [sentWithoutName],
    ejeepRuns: [ejeep({ driverName: " " })],
  })
  assert.deepEqual(card.links(), [
    ["The driver: A ride from the road", "/drivers/d2"],
    ["You can end it on the page E-jeep: E-jeep trip #12", "/loops"],
    ["The driver: E-jeep trip #12", "/drivers/d3"],
    ["The driver: Trip #409", "/drivers/d1"],
  ])
  assert.doesNotMatch(card.text(), /No driver yet/)
})

test("nobody calls the driver of an e-jeep trip that the app no longer shows, also when the page stays open over midnight", async (t) => {
  const card = await open(t, {
    trips: [trip({ since: at(26, "17:00") })],
    ejeepRuns: [ejeep({ since: at(26, "23:55") }), ejeep({ id: 13, since: at(27, "00:05") })],
  })
  const lines = () => card.text().split("|").slice(4, -2)
  assert.deepEqual(lines(), [
    ...["Trip #409", "In progress since 26 December", "Danilo Agbayani"],
    ...["E-jeep trip #12", "On the road since 26 December", GONE, END_IT, "Romy Ventura"],
    ...["E-jeep trip #13", "On the road since yesterday, 12:05 AM", END_IT, "Romy Ventura"],
  ])
  await card.seconds(6 * 3600)
  assert.deepEqual(lines().slice(-5), ["E-jeep trip #13", "On the road since 27 December", GONE, END_IT, "Romy Ventura"])
})

test("nobody asks the technical team for an e-jeep trip: the words below the list are about the other rides", async (t) => {
  const card = await open(t, { ejeepRuns: [ejeep()] })
  assert.deepEqual(card.text().split("|").slice(1, -1), [
    "Rides that have not ended",
    OPEN,
    "Show all rides",
    ...["E-jeep trip #12", "On the road since 7:00 AM", END_IT, "Romy Ventura"],
  ])
  card.server.answer = { ejeepRuns: [ejeep()], walkUps: [fromTheRoad()] }
  await card.seconds(30)
  assert.ok(card.text().endsWith(`|${WHAT_TO_DO}|`), card.text())
})

test("the clock of the office computer is wrong: the times are right", async (t) => {
  const card = await open(t, { trips: [trip()], ejeepRuns: [ejeep()] }, NOW + 40 * HOUR_MS)
  assert.match(card.text(), /\|On the road since 7:00 AM\|You can end it on the page E-jeep\.\|Romy Ventura\|Trip #409\|In progress since 10:45 AM\|/)
})

test("every ride has ended: that is said, and nothing else", async (t) => {
  const card = await open(t, {})
  assert.equal(card.text(), `|Rides that have not ended|Show all rides|${NOBODY}|`)
})

test("an older server did not look at the e-jeep trips: the page says so and never that all have ended", async (t) => {
  const card = await open(t, { trips: [trip()], ejeepRuns: undefined })
  const NOT_CHECKED = "Could not check the e-jeep trips."
  assert.ok(card.text().includes(`|${NOT_CHECKED}|Try again|Trip #409|`), card.text())
  card.server.answer = { ejeepRuns: undefined }
  await card.seconds(30)
  assert.equal(card.text(), `|Rides that have not ended|Show all rides|${NOT_CHECKED}|Try again|`)
  card.server.answer = {}
  await card.seconds(30)
  assert.equal(card.text(), `|Rides that have not ended|Show all rides|${NOBODY}|`)
})

test("the office calls the driver, and half a minute after the driver has ended the ride its line is gone", async (t) => {
  const card = await open(t, { trips: [trip()], walkUps: [fromTheRoad()] })
  card.server.answer = { walkUps: [fromTheRoad()] }
  await card.seconds(29)
  assert.match(card.text(), /Trip #409/)
  await card.seconds(1)
  assert.doesNotMatch(card.text(), /Trip #409/)
  assert.match(card.text(), /\|A ride from the road\|/)
  assert.equal(card.server.asked, 2)
})

test("the menu knows first that a ride has not ended: the list is read again at once, and until then it does not say that all have", async (t) => {
  const card = await open(t, {})
  card.server.answer = { ejeepRuns: [ejeep()] }
  let read = () => {}
  card.server.reading = () => new Promise((resolve) => (read = resolve))
  await card.menuSays(1)
  assert.equal(card.text(), "|Rides that have not ended|Show all rides|Loading the rides that have not ended…|")
  await card.happens(() => read())
  assert.match(card.text(), /\|E-jeep trip #12\|/)
  assert.equal(card.server.asked, 2)
})

test("the list knows first that the ride has ended: the number in the menu is asked for at once", async (t) => {
  const card = await open(t, { trips: [trip()] })
  await card.menuSays(1)
  assert.equal(card.numberIsAskedAgain(), false)
  card.server.answer = {}
  await card.seconds(30)
  assert.ok(card.text().includes(NOBODY), card.text())
  assert.equal(card.numberIsAskedAgain(), true)
})

test("no answer: the page does not call that empty, and has the rides by itself when the server is back", async (t) => {
  const card = await open(t, null)
  assert.equal(
    card.text(),
    "|Rides that have not ended|Show all rides|The rides could not be loaded|This does not mean that every ride has ended. The page keeps trying.|Try again|",
  )
  card.server.answer = { trips: [trip()] }
  await card.seconds(30)
  assert.match(card.text(), new RegExp(`\\|${OPEN}\\|Show all rides\\|Trip #409\\|`))
})

test('"Show all rides" is there in every state and leads back', async (t) => {
  const card = await open(t, null)
  await card.press("Show all rides")
  card.server.answer = { trips: [trip()] }
  await card.seconds(30)
  await card.press("Show all rides")
  assert.equal(card.backToAll(), 2)
})

import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { SOS_NOW, aPlace, anSos, closedSos, fromOlderServer } from "../test-support/sos"

const { CopyPlaceView, SosPlaceCard, copyText } = await import("./sos-place-card")
const { SosMap } = await import("./sos-map")
const { Button } = await import("@/components/ui/button")

type Props = ComponentProps<typeof SosPlaceCard>
const point = (capturedAt: string, accuracyM: number | null = null) => ({ capturedAt, lat: 18.3, lon: 121.36, accuracyM })
const card = (over: Partial<Props> = {}): Props => ({
  sos: anSos(),
  points: [point("2026-12-28T10:05:00.000Z", 30), point("2026-12-28T10:06:40.000Z", 12)],
  trailFailed: false,
  now: new Date(SOS_NOW),
  sinceRead: 0,
  mayOpenTrip: true,
  ...over,
})
const html = (props: Props) =>
  renderToStaticMarkup(createElement(Router, { ssrPath: "/sos/7" }, createElement(SosPlaceCard, props))).replace(/&#x27;/g, "'")
const text = (props: Props) => html(props).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")

function inOrder(shown: string, order: string[]) {
  let at = -1
  for (const words of order) {
    const next = shown.indexOf(words, at + 1)
    assert.ok(next > at, `"${words}" is missing or in the wrong place: ${shown}`)
    at = next
  }
}

test("the place in words comes first, then its age, the copy button and the small facts", () => {
  inOrder(text(card()), [
    "|Where Wilma is|",
    "|About 1.8 km southwest of Tumog, Luna|",
    "|The phone sent this place 20 seconds ago.|",
    "|Copy the place|",
    "18.30980, 121.36600",
    "exact to about 12 m",
    "Open in Google Maps",
    "The phone sent 2 places since 6:05 PM.",
    "© OpenStreetMap",
    "|C-trike CT-122|",
    "|Trip #410 with 3 people, ordered by Carla Bangayan|",
  ])
  assert.match(html(card()), /href="https:\/\/www\.google\.com\/maps\?q=18\.3098,121\.366"/)
  assert.match(html(card()), /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
})

test("an old place is called old in words and in the warning colour", () => {
  const props = card({ sos: anSos({ latestLocation: aPlace({ ageSeconds: 7_200, stale: true }) }) })
  assert.match(html(props), /<p class="[^"]*text-warning[^"]*">This place is old: the phone sent it 2 hours ago\.<\/p>/)
  assert.doesNotMatch(html(card()), /text-warning/)
  // The server has been away for two minutes: the place on the screen has grown old meanwhile.
  assert.match(text(card({ sinceRead: 120 })), /This place is old: the phone sent it 2 minutes ago\./)
})

test("no known place near: the page says so, and the numbers and the map stay", () => {
  for (const sos of [anSos({ latestLocation: aPlace({ near: null }) }), fromOlderServer(anSos())]) {
    const shown = text(card({ sos }))
    inOrder(shown, [
      "|No known place is near. Read the numbers below, or open the map.|",
      "|Copy the place|",
      "18.30980, 121.36600",
      "Open in Google Maps",
    ])
    assert.doesNotMatch(shown, /OpenStreetMap/, "none of our place names is shown")
  }
})

test("no position at all: one honest sentence and nothing to copy", () => {
  const shown = text(card({ sos: anSos({ latestLocation: null }), points: [] }))
  assert.match(shown, /\|The phone has not sent a place\.\|/)
  assert.doesNotMatch(shown, /Copy the place|Google Maps|map can't be shown|OpenStreetMap/)
  assert.match(shown, /\|C-trike CT-122\|/, "what is known stays")
})

test("a closed SOS shows the last place without an alarm about its age", () => {
  const shown = html(card({ sos: closedSos({ latestLocation: aPlace({ ageSeconds: 7_200, stale: true }) }) }))
  assert.match(shown, /This is the last place the phone sent: Today, 6:06 PM\./)
  assert.match(shown, />Where Wilma was</)
  assert.doesNotMatch(shown, /This place is old|text-warning/)
})

test("the way of the phone begins with the SOS, not with the last place from hours before it", async () => {
  const before = point("2026-12-28T08:02:00.000Z")
  const withOld = card({ points: [before, ...card().points] })
  assert.match(text(withOld), /The phone sent 2 places since 6:05 PM\./)
  const drawn = await run(() => SosPlaceCard(withOld))
  const map = elementsIn(drawn.tree()).find((el) => el.type === SosMap)!
  assert.equal((map.props.path as unknown[]).length, 2)
  await drawn.end()
  // Pressed a little before the server heard of it: those places belong to the SOS.
  const early = card({ points: [point("2026-12-28T10:03:30.000Z"), ...card().points] })
  assert.match(text(early), /The phone sent 3 places since 6:03 PM\./)
  assert.doesNotMatch(text(card({ points: [before, point("2026-12-28T10:06:40.000Z", 12)] })), /The phone sent \d+ places/)
})

test("the way of the phone that could not be loaded is not called empty", () => {
  assert.match(text(card({ points: [], trailFailed: true })), /The way of the phone could not be loaded\./)
  assert.doesNotMatch(text(card({ points: [] })), /way of the phone/)
})

test("the province can open the ride; a town admin can't, and an e-jeep has its number", () => {
  // With the #, so that Trips finds this ride and not also 4100.
  assert.match(html(card()), /<a[^>]*href="\/trips\?find=%23410"[^>]*>Show the ride/)
  assert.doesNotMatch(html(card({ mayOpenTrip: false })), /Show the ride/)
  assert.doesNotMatch(html(card({ sos: anSos({ trip: null, people: null }) })), /Show the ride/)
  const ejeep = anSos({ service: "ejeep", plate: "NAA 1234", trip: null, orderedBy: null, people: { count: 7, state: "on_board" }, run: { id: 12, unitLabel: "Unit 4", status: "on_route" } })
  assert.match(text(card({ sos: ejeep })), /\|E-jeep NAA 1234, Unit 4\|.*\|E-jeep trip #12 with 7 people, as the driver marked them\|/)
})

test("what the driver wrote is shown, and only when there is something", () => {
  assert.match(text(card({ sos: anSos({ note: "Two men follow me." }) })), /\|Message of the driver\|Two men follow me\.\|/)
  for (const note of [null, "  "]) assert.doesNotMatch(text(card({ sos: anSos({ note }) })), /Message of the driver/)
})

test("the copy button says that it worked; when it can't, the text stands in a field to copy by hand", () => {
  let pressed = 0
  const view = (over: Partial<ComponentProps<typeof CopyPlaceView>>) => CopyPlaceView({ copied: false, byHand: null, onCopy: () => (pressed += 1), ...over })
  const button = (node: ReturnType<typeof view>) => elementsIn(node).find((el) => el.type === Button)!
  assert.equal(textOf(button(view({}))), "Copy the place")
  assert.equal(textOf(button(view({ copied: true }))), "Copied")
  ;(button(view({})).props.onClick as () => void)()
  assert.equal(pressed, 1)

  const byHand = renderToStaticMarkup(view({ byHand: "Near Tumog, Luna\n18.30980, 121.36600" }))
  assert.match(byHand, /The browser did not copy it\. Copy it from here\./)
  assert.match(byHand, /<textarea[^>]*readOnly=""[^>]*>Near Tumog, Luna\n18\.30980, 121\.36600<\/textarea>/)
  assert.doesNotMatch(renderToStaticMarkup(view({})), /<textarea/)
})

test("copying: worked, refused by the browser, or not there at all", async (t) => {
  const written: string[] = []
  withClipboard(t, { writeText: async (words: string) => void written.push(words) })
  assert.equal(await copyText("Near Tumog"), true)
  assert.deepEqual(written, ["Near Tumog"])
  withClipboard(t, { writeText: () => Promise.reject(new Error("NotAllowedError")) })
  assert.equal(await copyText("Near Tumog"), false)
  withClipboard(t, undefined)
  assert.equal(await copyText("Near Tumog"), false)
})

function withClipboard(t: TestContext, clipboard: unknown) {
  const before = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard } })
  t.after(() => before && Object.defineProperty(globalThis, "navigator", before))
}

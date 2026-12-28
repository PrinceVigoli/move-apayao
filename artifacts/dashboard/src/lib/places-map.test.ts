import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { arrowStep, circleRing, dotStyle, pinToOpen, pinsAt } from "./places-map"

test("a tap opens the nearest pin, a second tap the next one at the same point", () => {
  const pins = [{ id: "a", x: 10, y: 10 }, { id: "b", x: 14, y: 10 }, { id: "c", x: 200, y: 10 }]
  assert.deepEqual(pinsAt(pins, 11, 10, 18), ["a", "b"])
  assert.deepEqual(pinsAt(pins, 100, 10, 18), [])
  assert.equal(pinToOpen(["a", "b"], null), "a")
  assert.equal(pinToOpen(["a", "b"], "a"), "b")
  assert.equal(pinToOpen(["a", "b"], "b"), "a")
  assert.equal(pinToOpen(["a"], "a"), "a")
  assert.equal(pinToOpen([], "a"), null)
})

test("every point of the ring lies 20 km from the centre", () => {
  const rad = Math.PI / 180
  const km = (lat: number, lon: number) => {
    const s = Math.sin(((lat - 18.283) * rad) / 2) ** 2 + Math.cos(18.283 * rad) * Math.cos(lat * rad) * Math.sin(((lon - 121.372) * rad) / 2) ** 2
    return 2 * 6371.0088 * Math.asin(Math.sqrt(s))
  }
  for (const [lat, lon] of circleRing(18.283, 121.372, 20_000)) assert.ok(Math.abs(km(lat, lon) - 20) < 1e-6)
})

test("arrow keys move ten pixels, with Shift one", () => {
  assert.deepEqual(arrowStep("ArrowUp", false), [0, -10])
  assert.deepEqual(arrowStep("ArrowRight", true), [1, 0])
  assert.equal(arrowStep("Enter", false), null)
})

test("the four tones differ and the open place stands out", () => {
  const tones = ["barangay", "school", "other", "hidden"] as const
  assert.equal(new Set(tones.map((t) => dotStyle(t, false).fillColor)).size, 4)
  assert.ok(dotStyle("school", true).radius > dotStyle("school", false).radius)
})

test("the map renders without a browser: box, zoom buttons, no note", async () => {
  const { PlacesMap } = await import("../components/places-map")
  const html = renderToStaticMarkup(createElement(PlacesMap, {
    pins: [], openId: null, draft: null, placing: false, goTo: null,
    area: { lat: 18.283, lon: 121.372, radiusKm: 20 }, onOpen() {}, onPlace() {},
  }))
  assert.match(html, /aria-label="Map\./)
  assert.match(html, /aria-label="Zoom in".*aria-label="Zoom out"/)
  assert.doesNotMatch(html, /do not load/)
})

import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AdminFixedLoopService, FixedLoopRoadLineView } from "@workspace/api-client-react"
import {
  asksFirst,
  pinnedRouteStops,
  roadLineErrorText,
  roadLineFailure,
  roadLineFailureText,
  roadLineState,
  runRoadLineAction,
  withRoadLineAnswer,
  type RoadLineAction,
  type RoadLines,
} from "./ejeep-road-line"

// Google's documented example: three points.
const POLYLINE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"

function line(over: Partial<FixedLoopRoadLineView> = {}): FixedLoopRoadLineView {
  return {
    status: "none",
    polyline: null,
    lengthM: null,
    source: null,
    builtAt: null,
    confirmedAt: null,
    missingStops: [],
    farStops: [],
    stopsReady: false,
    ...over,
  }
}
const made: Partial<FixedLoopRoadLineView> = {
  polyline: POLYLINE,
  lengthM: 14230,
  source: "saved_loop",
  builtAt: "2026-12-24T02:00:00.123456Z",
}
const NEEDS_CHECK = line({ ...made, status: "needs_check" })
// 17:00 UTC on the 24th is 01:00 on the 25th in Manila.
const CONFIRMED = line({ ...made, status: "confirmed", confirmedAt: "2026-12-24T17:00:00Z" })
const DOES_NOT_FIT = line({ ...made, status: "does_not_fit" })

function service(roadLines?: RoadLines): AdminFixedLoopService {
  return {
    id: 1,
    name: "E-jeep",
    unitLabel: "E-Jeep 1",
    enabled: true,
    version: "v1",
    outboundStops: [
      { key: "pudtol_market", name: "Pudtol Public Market" },
      { key: "capitol", name: "Capitol", lat: 18.33, lon: 121.37 },
      { key: "asc", name: "Apayao State College", lat: 18.34, lon: 121.38 },
    ],
    returnStops: [
      { key: "asc", name: "Apayao State College", lat: 18.34, lon: 121.38 },
      { key: "pudtol_market", name: "Pudtol Public Market" },
    ],
    ...(roadLines ? { roadLines } : {}),
  }
}

const labels = (view: FixedLoopRoadLineView) => roadLineState(view).buttons.map((b) => b.label)

// ---------------------------------------------------------------- texts (contract 9.6)

test("none: the text, and Build from stops only when the stops are ready", () => {
  assert.equal(roadLineState(line()).text, "No road line yet. Passengers can still choose a stop.")
  assert.deepEqual(labels(line()), ["Use the saved loop road"])
  assert.deepEqual(labels(line({ stopsReady: true })), ["Use the saved loop road", "Build from stops"])
})

test("needs_check: asks if this is the road", () => {
  assert.equal(
    roadLineState(NEEDS_CHECK).text,
    "Is this the road the e-jeep takes? Passengers can't pick a spot on the road until you confirm.",
  )
  assert.deepEqual(labels(NEEDS_CHECK), ["Yes, this is the road", "Use the saved loop road"])
  // Nothing to look at: nothing to say yes to.
  assert.deepEqual(labels(line({ status: "needs_check" })), ["Use the saved loop road"])
})

test("confirmed: Manila date and km", () => {
  assert.equal(
    roadLineState(CONFIRMED).text,
    "Confirmed 25 Dec 2026. 14.2 km. Passengers can be picked up anywhere on this line.",
  )
  assert.deepEqual(labels({ ...CONFIRMED, stopsReady: true }), ["Build from stops"])
  // The server refuses a build while pins are missing, so it is not offered.
  assert.deepEqual(labels(CONFIRMED), [])
})

test("does_not_fit: use the saved loop again", () => {
  assert.equal(
    roadLineState(DOES_NOT_FIT).text,
    "The stops no longer match this road. Check the pins, or make the line again.",
  )
  assert.deepEqual(labels({ ...DOES_NOT_FIT, stopsReady: true }), ["Use the saved loop road"])
})

test("notes: missing pins and far pins", () => {
  const pins = {
    missingStops: ["Pudtol Public Market", "Luna NHS"],
    farStops: [{ name: "Capitol", distanceM: 140.6 }],
  }
  const missing = "No map pin yet: Pudtol Public Market, Luna NHS. The line still works."
  const far = "Capitol's pin is 141 m from the road. Check the pin."
  assert.deepEqual(roadLineState({ ...NEEDS_CHECK, ...pins }).notes, [missing, far])
  assert.deepEqual(roadLineState({ ...CONFIRMED, ...pins }).notes, [missing, far])
  // "The line still works" is only said of a line that does.
  assert.deepEqual(roadLineState({ ...DOES_NOT_FIT, ...pins }).notes, [far])
  assert.deepEqual(roadLineState(line(pins)).notes, [])
})

test("refusals are told by status and code", async (t) => {
  // The real client's error for that answer.
  const text = async (action: RoadLineAction, status: number, code?: string, sentence: string | null = "x") => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ ...(sentence === null ? {} : { error: sentence }), ...(code ? { code } : {}) }, { status }))
    const error = await runRoadLineAction(action, "outbound", NEEDS_CHECK).then(() => null, (e: unknown) => e)
    assert.ok(error)
    return roadLineErrorText(error)
  }
  assert.equal(await text("saved_loop", 409, "SAVED_LOOP_NOT_FOUND"), "The saved loop was not found.")
  // One code for two reasons: only the server's sentence tells them apart.
  const twoLoops = "More than one saved loop passes the stops."
  const askPin = "The saved loop does not match the stops. Check the ASC pin."
  assert.equal(await text("saved_loop", 409, "SAVED_LOOP_UNCLEAR", twoLoops), twoLoops)
  assert.equal(await text("saved_loop", 409, "SAVED_LOOP_UNCLEAR", askPin), askPin)
  assert.equal(await text("saved_loop", 409, "SAVED_LOOP_UNCLEAR", null), askPin)
  assert.equal(await text("saved_loop", 409, "SAVED_LOOP_UNCLEAR", " "), askPin)
  assert.equal(
    await text("build", 503, "ROAD_SERVICE_UNAVAILABLE"),
    "The road service did not answer. Nothing was changed. Try again in a minute.",
  )
  // A 503 from anything but the road service (a proxy, say) does not prove that nothing changed.
  assert.doesNotMatch(await text("build", 503), /Nothing was changed/)
  assert.match(await text("build", 409, "STOPS_NEED_PINS"), /map pin/)
  assert.match(await text("confirm", 409, "LINE_CHANGED"), /line changed/)
  assert.match(await text("confirm", 403), /provincial admins/)
  // A code under another status, or a lost connection, promises nothing.
  assert.equal(await text("saved_loop", 500, "SAVED_LOOP_NOT_FOUND"), roadLineErrorText(new TypeError("offline")))
  assert.doesNotMatch(roadLineErrorText(new TypeError("offline")), /Nothing was changed/)
})

test("replacing a confirmed line asks first, also when it is the other direction's", () => {
  const ready = { ...CONFIRMED, stopsReady: true }
  assert.equal(asksFirst("build", { outbound: ready, return: line() }), true)
  assert.equal(asksFirst("build", { outbound: line({ stopsReady: true }), return: ready }), true)
  assert.equal(asksFirst("build", { outbound: line({ stopsReady: true }), return: line() }), false)
  // Not all pins there, so a build leaves that line alone.
  assert.equal(asksFirst("build", { outbound: line({ stopsReady: true }), return: CONFIRMED }), false)
  // The same loop again keeps the confirmation; over a line built from the stops it does not.
  assert.equal(asksFirst("saved_loop", { outbound: NEEDS_CHECK, return: CONFIRMED }), false)
  assert.equal(asksFirst("saved_loop", { outbound: NEEDS_CHECK, return: { ...CONFIRMED, source: "osrm" } }), true)
  // Stops moved since that line was made, so the loop may be cut elsewhere now.
  assert.equal(asksFirst("saved_loop", { outbound: DOES_NOT_FIT, return: CONFIRMED }), true)
  assert.equal(asksFirst("confirm", { outbound: NEEDS_CHECK, return: ready }), false)
})

test("each action makes its one call; confirm sends the builtAt that was on screen", async (t) => {
  const calls: { url: string; method?: string; body: unknown }[] = []
  const answer = service({ outbound: CONFIRMED, return: NEEDS_CHECK })
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return Response.json({ service: answer })
  })
  assert.deepEqual(await runRoadLineAction("saved_loop", "outbound", line()), answer)
  await runRoadLineAction("build", "outbound", line())
  await runRoadLineAction("confirm", "return", NEEDS_CHECK)
  const base = "/api/admin/fixed-loop/service/road-line"
  assert.deepEqual(calls, [
    { url: `${base}/from-saved-loop`, method: "POST", body: undefined },
    { url: `${base}/rebuild`, method: "POST", body: undefined },
    { url: `${base}/confirm`, method: "POST", body: { direction: "return", builtAt: "2026-12-24T02:00:00.123456Z" } },
  ])
})

test("a road answer never puts older stops back over a save made meanwhile", () => {
  const answer = service({ outbound: CONFIRMED, return: NEEDS_CHECK })
  const cached = (version: string) => ({
    service: { ...service({ outbound: NEEDS_CHECK, return: NEEDS_CHECK }), version },
    marker: "kept",
  })
  const same = cached("v1")
  assert.deepEqual(withRoadLineAnswer(same, answer), { ...same, service: answer })
  const newer = cached("v2")
  assert.equal(withRoadLineAnswer(newer, answer), newer)
  assert.equal(withRoadLineAnswer(undefined, answer), undefined)
})

test("an error goes away when a lost answer turns out to have worked", () => {
  const before = service({ outbound: NEEDS_CHECK, return: line() })
  const after = service({ outbound: CONFIRMED, return: line() })
  for (const lost of [new TypeError("offline"), { status: 504, data: null }]) {
    const failure = roadLineFailure(lost, before)
    assert.match(roadLineFailureText(failure, before)!, /did not work/)
    assert.equal(roadLineFailureText(failure, after), null)
  }
  // A refusal still holds: the reload after it brings the line it talks about.
  const refused = roadLineFailure({ status: 409, data: { code: "LINE_CHANGED" } }, before)
  const other = service({ outbound: { ...NEEDS_CHECK, builtAt: "2026-12-24T03:00:00Z" }, return: line() })
  assert.equal(roadLineFailureText(refused, other), "The line changed. Check the map again.")
  // New stops end every message.
  assert.equal(roadLineFailureText(refused, { ...other, version: "v2" }), null)
  assert.equal(roadLineFailureText(null, before), null)
})

// ---------------------------------------------------------------- map

test("the map shows only pinned stops, numbered as in the list", () => {
  assert.deepEqual(
    pinnedRouteStops(service().outboundStops).map((s) => [s.sequence, s.name]),
    [[2, "Capitol"], [3, "Apayao State College"]],
  )
})

test("requireLine: no straight line between the stops when there is no polyline", async () => {
  const { routeMapPaths } = await import("../components/route-map-picker")
  const stops = pinnedRouteStops(service().outboundStops)
  const pins = [{ lat: 18.33, lng: 121.37 }, { lat: 18.34, lng: 121.38 }]
  for (const none of [null, undefined, ""]) {
    assert.deepEqual(routeMapPaths(stops, none, true), { line: [], view: pins })
  }
  // "Check the pins": a pin far from the road must be on the map too.
  const drawn = routeMapPaths(stops, POLYLINE, true)
  assert.equal(drawn.line.length, 3)
  assert.deepEqual(drawn.view, [...drawn.line, ...pins])
  assert.equal(routeMapPaths(stops, POLYLINE, false).view.length, 3)
  // The e-trike page keeps its straight-line fallback.
  assert.deepEqual(routeMapPaths(stops, null, false), { line: pins, view: pins })
})

// ---------------------------------------------------------------- card

type ViewProps = Parameters<typeof import("../components/ejeep-road-line-card").RoadLineCardView>[0]

async function viewProps(lines: RoadLines, over: Partial<ViewProps> = {}): Promise<ViewProps> {
  return {
    lines,
    stops: [],
    direction: "outbound",
    unsaved: false,
    busy: null,
    error: null,
    asking: null,
    onDirection: () => {},
    onAction: () => {},
    onAnswer: () => {},
    ...over,
  }
}

async function card(lines: RoadLines, over: Partial<ViewProps> = {}) {
  const { RoadLineCardView } = await import("../components/ejeep-road-line-card")
  const { Button } = await import("../components/ui/button")
  const props = await viewProps(lines, over)
  const buttons = elementsIn(RoadLineCardView(props)).filter((e) => (e.type as unknown) === Button)
  return {
    html: renderToStaticMarkup(createElement(RoadLineCardView, props)).replaceAll("&#x27;", "'"),
    buttons: buttons.map((b) => ({
      label: textOf(b),
      disabled: Boolean(b.props.disabled),
      click: b.props.onClick as () => void,
    })),
  }
}

test("card: each state shows its text and buttons, and a click names the action", async () => {
  for (const view of [line({ stopsReady: true }), NEEDS_CHECK, { ...CONFIRMED, stopsReady: true }, DOES_NOT_FIT]) {
    const actions: RoadLineAction[] = []
    const state = roadLineState(view)
    const shown = await card({ outbound: view, return: line() }, { onAction: (a) => actions.push(a) })
    assert.ok(shown.html.includes(state.text), state.text)
    const main = shown.buttons.filter((b) => state.buttons.some((s) => s.label === b.label))
    assert.deepEqual(main.map((b) => [b.label, b.disabled]), state.buttons.map((b) => [b.label, false]))
    main.forEach((b) => b.click())
    assert.deepEqual(actions, state.buttons.map((b) => b.action))
  }
})

test("card: the chosen tab decides the line; the map is credited only when our line is drawn", async () => {
  const lines = { outbound: NEEDS_CHECK, return: line() }
  const outbound = await card(lines)
  assert.match(outbound.html, /Pudtol → ASC/)
  assert.match(outbound.html, /ASC → Pudtol/)
  assert.match(outbound.html, /© OpenStreetMap contributors/)
  const back = await card(lines, { direction: "return" })
  assert.match(back.html, /No road line yet/)
  assert.doesNotMatch(back.html, /OpenStreetMap/)
})

test("card: unsaved stops or a running call turn every button off", async () => {
  const lines = { outbound: NEEDS_CHECK, return: line() }
  const unsaved = await card(lines, { unsaved: true })
  assert.match(unsaved.html, /Save or discard your stop changes first\./)
  assert.ok(unsaved.buttons.length >= 2)
  assert.ok(unsaved.buttons.every((b) => b.disabled))
  const busy = await card(lines, { busy: "confirm" })
  assert.ok(busy.buttons.filter((b) => b.label !== "Build it").every((b) => b.disabled))
})

test("card: the question before a confirmed line is replaced", async () => {
  const answers: boolean[] = []
  const shown = await card(
    { outbound: { ...CONFIRMED, stopsReady: true }, return: line() },
    { asking: "build", onAnswer: (yes) => answers.push(yes) },
  )
  shown.buttons.find((b) => b.label === "Build it")!.click()
  assert.deepEqual(answers, [true])
  const { ASK_TEXT } = await import("./ejeep-road-line")
  assert.equal(ASK_TEXT, "Passengers can't pick a spot until you check the new line. Build it?")
})

test("card: an error is shown as an alert", async () => {
  const shown = await card({ outbound: line(), return: line() }, { error: "The saved loop was not found." })
  assert.match(shown.html, /role="alert"[^>]*>The saved loop was not found\./)
})

test("old server: no roadLines, no card", async () => {
  const { EjeepRoadLineCard } = await import("../components/ejeep-road-line-card")
  const html = (value: AdminFixedLoopService) =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(EjeepRoadLineCard, { service: value, unsaved: false }),
      ),
    )
  assert.equal(html(service()), "")
  assert.match(html(service({ outbound: line(), return: line() })), /Road line/)
})

test("wiring: the editor gives the card the server's stops and its unsaved state", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8")
  assert.match(
    read("../components/ejeep-stops-editor.tsx"),
    /<EjeepRoadLineCard service=\{query\.data\.service\} unsaved=\{dirty \|\| stale\} \/>/,
  )
  assert.match(read("../components/ejeep-road-line-card.tsx"), /<RouteStopsMap[^>]*requireLine/)
  assert.match(read("../components/ejeep-road-line-card.tsx"), /withRoadLineAnswer\(old, next\)/)
})

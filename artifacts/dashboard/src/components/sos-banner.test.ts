import { elementsIn, textOf } from "../test-support/render"
import { page, run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"
import { Router } from "wouter"
import { SOS_MUTE_KEY } from "@/lib/sos"
import { fakeAudio } from "../test-support/audio"
import { SOS_NOW, anSos, fromOlderServer, takenSos } from "../test-support/sos"

const PLACE = "About 1.8 km southwest of Tumog, Luna"
const RINGS = "This computer rings when an SOS comes. Keep this page open and the computer awake."
const NOT_YET = "This computer can't ring for an SOS yet."
const OFF = "The SOS sound is switched off on this computer."
const REFUSED = "The browser did not allow the sound. Click the button once more."
const HEARD = "You should hear the alarm now. No sound? Turn up the volume of this computer."
const HINT = /Click anywhere or press any key to turn the sound on<\/span><\/span>/
const TITLE = "MOVE Apayao"

const from = (id: number, name: string | null, over: Partial<AdminSos> = {}) =>
  anSos({ id, driver: { ...anSos().driver, name }, ...over })

// The browser, as far as the bar asks it.
let audio: ReturnType<typeof fakeAudio>
let saved: Map<string, string>
let touch: boolean
let locks: number
/** The page that is open. */
let path: string
const switchedOff = () => saved.get(SOS_MUTE_KEY) === "1"
Object.assign(tab, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  },
  matchMedia: (query: string) => ({ matches: touch && query === "(pointer: coarse)" }),
  setTimeout: (work: () => void, ms: number) => setTimeout(work, ms),
  clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
  setInterval: (work: () => void, ms: number) => setInterval(work, ms),
  clearInterval: (id: NodeJS.Timeout) => clearInterval(id),
})
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    async request(_name: string, _options: unknown, whileHeld: () => Promise<void>) {
      locks++
      await whileHeld()
      locks--
    },
  },
})

// The server.
let items: AdminSos[]
/** So many of the next questions get no answer: at once, or after a long wait. */
let lost: number
let hanging: number
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  if (hanging > 0) {
    hanging--
    return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))
  }
  if (lost > 0) {
    lost--
    throw new TypeError("Failed to fetch")
  }
  return Response.json({ items, serverTime: new Date().toISOString() })
}) as typeof fetch

// React keeps the timers that it finds when it is loaded; the bar's clock keeps the time.
await import("react-dom/client")
const stopTheClock = () => mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: SOS_NOW })
stopTheClock()
const { SosBanner } = await import("./sos-banner")
const { useSosAttention, useSosFeedOk } = await import("./attention")
mock.timers.reset()

let bar: { tree: () => ReactNode; end: () => Promise<void> } | null = null
beforeEach(() => {
  stopTheClock()
  audio = fakeAudio(false)
  Object.assign(tab, { AudioContext: audio.AudioContext })
  Object.assign(page, { title: TITLE, visibilityState: "visible" })
  saved = new Map()
  touch = false
  locks = 0
  items = []
  lost = 0
  hanging = 0
  path = "/"
})
afterEach(async () => {
  await bar?.end()
  bar = null
  onlineManager.setOnline(true)
  mock.timers.reset()
})

const markup = (node: ReactNode, client = new QueryClient()) =>
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: path }, node)),
  ).replaceAll("&#x27;", "'")
const soundLineIn = (html: string) => /aria-label="SOS sound".*?role="status"[^>]*>([^<]*)</s.exec(html)?.[1] ?? null

// --- the first paint -------------------------------------------------------------

/** `answer` null: the server has not answered yet. */
function firstPaint(answer: AdminSos[] | null, { secondsOld = 0 } = {}) {
  const client = new QueryClient()
  const known = { items: answer, serverTime: new Date().toISOString() }
  if (answer) client.setQueryData(getListActiveSosQueryKey(), known, { updatedAt: Date.now() - secondsOld * 1000 })
  const html = markup(createElement(SosBanner), client)
  return { html, soundLine: soundLineIn(html) }
}

test("an SOS that waits: who, which vehicle, since when, where, and the two buttons", () => {
  const { html, soundLine } = firstPaint([anSos()])
  assert.match(html, />SOS: Wilma Accad · CT-122 · 2 min ago</)
  assert.ok(html.includes(`>${PLACE}<`))
  assert.match(html, /<a[^>]*href="\/sos\/7"[^>]*>Open</)
  assert.match(html, /<button[^>]*>I take it</)
  assert.doesNotMatch(html, /acknowledge|resolve/i)
  assert.equal(soundLine, null, "the line about the sound is for quiet days")
  assert.match(html, /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
})

test("on the page of an SOS that is taken the yellow line has no button that leads to the same page", () => {
  const link = /<a[^>]*href="\/sos\/7"[^>]*>Open</
  assert.match(firstPaint([takenSos()]).html, link)
  path = "/sos/7"
  const { html } = firstPaint([takenSos()])
  assert.match(html, /takes care of the SOS from Wilma Accad\./)
  assert.doesNotMatch(html, /<a /)
  path = "/sos/70"
  assert.match(firstPaint([takenSos()]).html, link)
})

test("the loud button of the bar is the next thing to do, and on the page of that SOS there is nothing to open", () => {
  const loud = (html: string) => [...html.matchAll(/<(?:a|button)[^>]*class="[^"]*\bbg-secondary\b[^"]*"[^>]*>([^<]*)</g)].map((m) => m[1])
  assert.deepEqual(loud(firstPaint([anSos()]).html), ["I take it"])
  path = "/sos/7"
  const { html } = firstPaint([anSos(), from(1, "Ben Uy")])
  assert.doesNotMatch(html, /href="\/sos\/7"/)
  assert.match(html, /href="\/sos\/1"/)
})

test("without a known place the bar says nothing about it", () => {
  for (const sos of [anSos({ latestLocation: null }), fromOlderServer(anSos())]) {
    const { html } = firstPaint([sos])
    assert.match(html, /SOS: Wilma Accad/)
    assert.doesNotMatch(html, /unknown|undefined|About|Near|openstreetmap/)
  }
})

test("several SOS: each has its place and its own buttons, also for somebody who only hears them", () => {
  const { html } = firstPaint([anSos({ id: 3 }), takenSos({ id: 2 }), from(1, null)])
  assert.match(html, />2 SOS are waiting</)
  assert.equal(html.split(`>${PLACE}<`).length - 1, 2)
  for (const name of ["Wilma Accad", "a driver"]) {
    assert.ok(html.includes(`aria-label="Open the SOS from ${name}"`), name)
    assert.ok(html.includes(`aria-label="I take it: the SOS from ${name}"`), name)
  }
  assert.ok(html.indexOf("Rosa Tamayo takes care of the SOS from Wilma Accad.") > html.indexOf("2 SOS are waiting"), "the one that is taken care of stays in sight, below")
})

test("while somebody takes care of an SOS and none waits, one line says who, and leads there", () => {
  const one = firstPaint([takenSos()])
  assert.match(one.html, />Rosa Tamayo takes care of the SOS from Wilma Accad\.</)
  assert.match(one.html, /<a[^>]*href="\/sos\/7"[^>]*>Open</)
  assert.notEqual(one.soundLine, null, "the next SOS must still be heard")

  const two = firstPaint([takenSos(), from(8, null, { status: "reviewing" })])
  assert.match(two.html, />2 SOS are being taken care of\.</)
  assert.match(two.html, /<a[^>]*href="\/sos"[^>]*>Open</)
})

test("the first paint promises nothing that is not known yet", () => {
  assert.equal(firstPaint(null).soundLine, "", "no answer from the server")
  assert.equal(firstPaint([]).soundLine, "", "the browser has not said yet whether it plays a sound")
  saved.set(SOS_MUTE_KEY, "1")
  assert.equal(firstPaint(null).soundLine, "")
  assert.equal(firstPaint([]).soundLine, OFF)
  touch = true
  assert.equal(firstPaint([]).soundLine, "The SOS sound is switched off on this phone.")
})

test("while the page can't ask for SOS, its warning stands there and no word about the sound", () => {
  const { html, soundLine } = firstPaint([], { secondsOld: 60 })
  assert.equal(soundLine, null)
  assert.match(html, /role="alert"[^>]*><div[^>]*><svg[^>]*lucide-wifi-off/)
  // Somebody who signs out now can't sign in again, and then this computer stays silent when the line is back.
  assert.ok(html.includes("An SOS may be missing here. This page keeps trying by itself. If this stays, check your internet connection. Do not sign out: without a connection you cannot sign in again."), html)
})

test("everything that is read out has its place from the start, so that an open question does not silence it", () => {
  // Radix hides the page behind a window from screen readers, except what has `aria-live` when the window opens.
  const regions = (html: string) => [...html.matchAll(/<div role="(?:alert|status)"[^>]*>/g)].map(([tag]) => tag)
  const quiet = regions(firstPaint([]).html)
  assert.equal(quiet.length, 4, quiet.join())
  for (const tag of quiet) assert.match(tag, /aria-live="(assertive|polite)"/)
  assert.deepEqual(regions(firstPaint([anSos(), takenSos({ id: 2 })], { secondsOld: 60 }).html), quiet)
})

// --- the alarm, with time and clicks -----------------------------------------------

/** Does it and lets everything follow that needs no time. */
async function happens(work: () => void) {
  await act(async () => {
    work()
    for (let turn = 0; turn < 4; turn++) {
      await new Promise(setImmediate)
      mock.timers.tick(0)
    }
  })
}
async function seconds(count: number) {
  for (let past = 0; past < count; past += 0.5) await happens(() => mock.timers.tick(500))
}
let client: QueryClient
/** The box "Needs attention" of the first page: it reads the bar's list and asks nothing itself. */
function FirstPage() {
  useSosAttention()
  useSosFeedOk()
  return null
}
async function openBar({ firstPage = false } = {}) {
  client = new QueryClient()
  bar = await run(SosBanner, (node) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(Router, { hook: () => [path, () => {}] }, node, firstPage && createElement(FirstPage)),
    ),
  )
  await happens(() => {})
}

/** Everything the bar shows, with the insides of its two small parts. */
function parts(node: ReactNode = bar!.tree()): ReturnType<typeof elementsIn> {
  return elementsIn(node).flatMap((element) => {
    const part = element.type as unknown as { name?: string } & ((props: unknown) => ReactNode)
    const small = part.name === "SosSoundLine" || part.name === "SosRowActions"
    return small ? [element, ...parts(part(element.props))] : [element]
  })
}
const html = () => markup(bar!.tree())
const soundLine = () => soundLineIn(html())
/** When it rang, in seconds after the page was opened. */
const rings = () => audio.rings().map((at) => (at - SOS_NOW) / 1000)

const pointerDown = () => happens(() => void page.dispatchEvent(new Event("pointerdown")))
const buttons = () => parts().filter((part) => part.props.onClick)
async function clickElsewhere() {
  await pointerDown()
  await happens(() => void page.dispatchEvent(new Event("click")))
}
async function click(words: string, { nth = 0, detail = 1 } = {}) {
  const place = [...buttons().keys()].filter((i) => textOf(buttons()[i]).endsWith(words))[nth]
  assert.ok(place !== undefined, `no button "${words}"`)
  // The mouse goes down first. That starts the sound, and the button can have other words before it is clicked.
  await pointerDown()
  await happens(() => {
    page.dispatchEvent(new Event("click"))
    ;(buttons()[place]!.props.onClick as (event: unknown) => void)({ detail })
  })
}

test("an SOS rings at once and every 20 seconds, until somebody takes it", async () => {
  audio.allowed = true
  await openBar()
  assert.equal(soundLine(), RINGS)
  items = [anSos()]
  await seconds(71)
  assert.deepEqual(rings(), [10, 30, 50, 70], "first with the next question to the server")

  // Taken on this computer: the page knows it before it asks again.
  items = [takenSos()]
  assert.ok(audio.heard().length > 0)
  await happens(() => client.setQueryData(getListActiveSosQueryKey(), { items, serverTime: new Date().toISOString() }))
  assert.equal(audio.heard().length, 0, "the tone stops in the middle")
  await seconds(60)
  assert.equal(rings().length, 4)
  assert.match(html(), /Rosa Tamayo takes care of the SOS from Wilma Accad\./)
  assert.equal(soundLine(), RINGS)
})

test("an SOS that is open again, because the account of the one who took it was switched off, rings and is said like a new one", async () => {
  audio.allowed = true
  items = [anSos()]
  await openBar()
  await seconds(1)
  items = [takenSos()]
  await seconds(10)
  // The last ring was a while ago.
  await seconds(60)
  assert.deepEqual(rings(), [0])
  items = [anSos()]
  await seconds(10)
  assert.equal(rings().length, 2, String(rings()))
  assert.match(html(), /New SOS from Wilma Accad/)
})

test("while nobody looks at the page, a lost answer silences no SOS and keeps no tone going", async () => {
  audio.allowed = true
  await openBar()
  Object.assign(page, { visibilityState: "hidden" })
  lost = 1
  items = [anSos()]
  await seconds(31)
  assert.deepEqual(rings(), [10, 30], "it is asked again at once")

  // Two lost answers, one after the other: the next question comes 10 seconds later.
  lost = 2
  await seconds(10)
  assert.match(html(), /The SOS list is from 6:07 PM/)
  items = [takenSos()]
  await seconds(10)
  assert.doesNotMatch(html(), /The SOS list is from/)
  const before = rings().length
  await seconds(60)
  assert.equal(rings().length, before, "a colleague has taken it")
})

test("with the first page open the alarm goes on too, whatever happens to the question behind \"I take it\"", async () => {
  audio.allowed = true
  for (const trouble of ["hangs", "is lost while nobody looks"]) {
    items = [anSos()]
    await openBar({ firstPage: true })
    await seconds(12)
    items = [takenSos()]
    if (trouble === "hangs") hanging = 1
    else {
      lost = 1
      Object.assign(page, { visibilityState: "hidden" })
    }
    // What the press does after its answer (lib/sos-send.ts).
    await happens(() => void client.invalidateQueries({ queryKey: getListActiveSosQueryKey() }))
    await seconds(30)
    assert.match(html(), /takes care of the SOS from Wilma Accad\./, `${trouble}: the first one goes on ringing`)
    const before = rings().length
    items = [from(8, "Ben Uy", { createdAt: new Date().toISOString() }), takenSos()]
    await seconds(31)
    assert.match(html(), /SOS: Ben Uy/, `${trouble}: the second one is not seen`)
    assert.equal(rings().length - before, 2)
    await bar!.end()
    bar = null
  }
})

test("a refusal is not asked again at once: only a question without an answer is", async () => {
  await openBar()
  let asked = 0
  const usual = globalThis.fetch
  globalThis.fetch = (async () => {
    asked++
    return Response.json({ error: "Too many requests" }, { status: 429 })
  }) as typeof fetch
  await seconds(35)
  globalThis.fetch = usual
  assert.equal(asked, 3)
})

test("an SOS that ends before anybody took it does not vanish without a word", async () => {
  audio.allowed = true
  await openBar()
  items = [anSos()]
  await seconds(11)
  assert.doesNotMatch(html(), /has ended/)
  items = []
  await seconds(10)
  assert.match(html(), />The SOS from Wilma Accad, CT-122, has ended\.<.*<a[^>]*href="\/sos\/7"[^>]*>Open</)
  assert.doesNotMatch(html(), /New SOS from/, "nobody is told that it is new")
  assert.equal(soundLine(), RINGS)

  // On its own page the end stands in full, and a next SOS matters more.
  path = "/sos/7"
  await seconds(1)
  assert.doesNotMatch(html(), /has ended/)
  path = "/"
  items = [anSos({ id: 9 })]
  await seconds(10)
  assert.doesNotMatch(html(), /has ended/)
  // That one is taken: the yellow line says so, and nothing has ended.
  items = [takenSos({ id: 9 })]
  await seconds(10)
  assert.match(html(), /takes care of the SOS from Wilma Accad\./)
  assert.doesNotMatch(html(), /has ended/)
  await seconds(600)
  assert.doesNotMatch(html(), /has ended/)
})

test("one SOS ended, and another driver sends one: the end of the first stays in sight when the second is taken", async () => {
  audio.allowed = true
  await openBar()
  items = [anSos()]
  await seconds(11)
  items = [takenSos({ id: 9, driver: { ...anSos().driver, id: "driver-2", name: "Ben Agustin" } })]
  await seconds(10)
  assert.match(html(), /takes care of the SOS from Ben Agustin\./)
  assert.match(html(), />The SOS from Wilma Accad, CT-122, has ended\.</)
})

test("a browser that thinks it has no internet asks all the same: some are wrong about it", async () => {
  audio.allowed = true
  await openBar()
  onlineManager.setOnline(false)
  items = [anSos()]
  await seconds(31)
  assert.deepEqual(rings(), [10, 30])
})

test("on a quiet day: the button starts the sound, so that it is heard once, and Test plays it again", async () => {
  await openBar()
  assert.equal(soundLine(), "", "the browser still thinks")
  await seconds(1)
  assert.equal(soundLine(), NOT_YET)
  audio.allowed = true
  await click("Turn the sound on")
  assert.equal(soundLine(), HEARD)
  assert.equal(rings().length, 1)
  await seconds(60)
  assert.equal(soundLine(), RINGS)
  await click("Test the SOS sound")
  assert.equal(soundLine(), HEARD, "a computer without a loudspeaker plays it too, and only the person can tell")
  await seconds(60)
  assert.equal(soundLine(), RINGS)
  assert.equal(rings().length, 2)
})

test("a click elsewhere starts the sound too, without a tone on a quiet day", async () => {
  await openBar()
  await seconds(1)
  audio.allowed = true
  await clickElsewhere()
  assert.equal(soundLine(), RINGS)
  assert.deepEqual(rings(), [])
})

test("an SOS that waits in a silent browser rings with the first click or key, then every 20 seconds", async () => {
  items = [anSos()]
  await openBar()
  await seconds(30)
  assert.match(html(), HINT)
  assert.deepEqual(rings(), [])
  audio.allowed = true
  await clickElsewhere()
  assert.deepEqual(rings(), [30])
  assert.doesNotMatch(html(), HINT)
  await seconds(21)
  assert.equal(rings().length, 2)

  // The laptop was closed and opened again.
  audio.allowed = false
  await happens(() => audio.turn("interrupted"))
  await seconds(30)
  assert.match(html(), HINT)
  assert.equal(rings().length, 2)
  audio.allowed = true
  await happens(() => void page.dispatchEvent(new Event("keydown")))
  assert.equal(rings().length, 3)
})

test("on a phone one tap is enough, although the browser counts only the end of it", async () => {
  touch = true
  items = [anSos()]
  await openBar()
  await seconds(1)
  assert.match(html(), /Tap the screen to turn the sound on<\/span><\/span>/)
  await pointerDown()
  assert.deepEqual(rings(), [])
  audio.allowed = true
  await happens(() => void page.dispatchEvent(new Event("click")))
  assert.equal(rings().length, 1)
})

test("when the browser refuses the button, the line says so until the sound works", async () => {
  await openBar()
  await seconds(1)
  const refused = async () => {
    audio.allowed = false
    await click("Turn the sound on")
    await seconds(30)
    assert.equal(soundLine(), REFUSED)
    audio.allowed = true
  }
  await refused()
  await click("Turn the sound on")
  assert.equal(soundLine(), HEARD)
  assert.equal(rings().length, 1)

  await happens(() => audio.turn("suspended"))
  await refused()
  await clickElsewhere()
  assert.equal(soundLine(), RINGS)
  await happens(() => audio.turn("suspended"))
  assert.equal(soundLine(), NOT_YET, "a new stop is not the old refusal")
})

test("switched off on purpose: no tone for an SOS; one press brings it back, now and for the next day", async () => {
  audio.allowed = true
  items = [anSos()]
  await openBar()
  await click("Mute sound")
  assert.equal(audio.heard().length, 0, "the tone that is playing stops")
  // Many people click twice, and the second click lands on the same button with its new words.
  await click("Turn the sound on", { detail: 2 })
  assert.ok(switchedOff())
  await seconds(60)
  assert.equal(rings().length, 1)

  await click("Turn the sound on")
  await click("Mute sound", { detail: 2 })
  assert.equal(switchedOff(), false)
  assert.equal(rings().length, 2)
  await seconds(41)
  assert.equal(rings().length, 4)
})

test("switched off while the browser still thinks: no late tone", async () => {
  saved.set(SOS_MUTE_KEY, "1")
  items = [anSos()]
  await openBar()
  await seconds(1)
  await click("Turn the sound on")
  await click("Mute sound")
  await happens(() => audio.allow())
  assert.deepEqual(rings(), [])
  assert.ok(switchedOff())
})

test("the switch is for the whole computer: the other tabs follow", async () => {
  audio.allowed = true
  await openBar()
  const inAnotherTab = (value: string) => {
    saved.set(SOS_MUTE_KEY, value)
    return happens(() => void tab.dispatchEvent(Object.assign(new Event("storage"), { key: SOS_MUTE_KEY })))
  }
  await inAnotherTab("1")
  assert.equal(soundLine(), OFF)
  await inAnotherTab("0")
  assert.equal(soundLine(), RINGS)
  assert.deepEqual(rings(), [])
})

test("a screen reader says an SOS once, not with every question to the server", async () => {
  // The same words are read again when their element is a new one, and then it has a new key.
  const spoken = () =>
    parts()
      .filter((part) => part.props.role === "alert" || part.props.role === "status")
      .flatMap((region) => elementsIn(region.props.children as ReactNode).map((part) => [part.key, textOf(part)]))
  items = [anSos(), takenSos({ id: 2 })]
  await openBar()
  await seconds(1)
  const once = spoken()
  assert.match(JSON.stringify(once), new RegExp(`New SOS from Wilma Accad, CT-122\\. ${PLACE}\\.`))
  await seconds(40)
  assert.deepEqual(spoken(), once)
  items = [anSos({ id: 9 }), ...items]
  await seconds(10)
  assert.notDeepEqual(spoken(), once, "a second SOS from the same driver is said too")
})

test("\"I take it\" asks about the SOS of its own row", async () => {
  items = [from(3, "Wilma Accad"), from(1, "Ben Uy")]
  await openBar()
  const question = () => parts().find((part) => "request" in part.props)!.props
  assert.equal(question().request, null)
  await click("I take it", { nth: 1 })
  assert.deepEqual(question().request, { id: 1, action: "acknowledge", label: "SOS: Ben Uy · CT-122 · 2 min ago" })
  await happens(question().onClose as () => void)
  assert.equal(question().request, null)
})

test("the tab calls with its title while an SOS waits, and holds the lock that keeps it awake", async () => {
  items = [anSos()]
  await openBar()
  assert.equal(locks, 1)
  const titles = new Set<string>()
  for (let i = 0; i < 6; i++) {
    await seconds(0.5)
    titles.add((page as unknown as { title: string }).title)
  }
  assert.deepEqual([...titles].sort(), [`(1) SOS! ${TITLE}`, TITLE])
  items = [takenSos()]
  await seconds(10)
  assert.equal((page as unknown as { title: string }).title, TITLE)

  await bar!.end()
  bar = null
  assert.equal(locks, 0)
})

import "../test-support/render"
import { mount, page, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { newQueryClient } from "@/lib/query-client"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"

const { useNewVersion } = await import("./use-new-version")

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const html = (version: string) =>
  `<html><head><script type="module" crossorigin src="/assets/index-${version}.js"></script><link rel="stylesheet" href="/assets/index-css.css"></head></html>`
/** Until the answers are there, and what follows from them is done. */
const settle = () =>
  act(async () => {
    for (let round = 0; round < 8; round++) await new Promise<void>((done) => setImmediate(done))
  })
/** A file of a version, as the server gives it. */
const fileOf = (
  url: string,
  body: BodyInit = "the file",
  type = url.endsWith(".css") ? "text/css" : "text/javascript",
) => new Response(body, { headers: { "Content-Type": `${type}; charset=utf-8` } })
const noInternet = () => Promise.reject(new TypeError("Failed to fetch"))
/** An answer that never comes: it ends only when it is given up. */
const never = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))

/** Something that is on the page, and how: a window that fades out is "closed". */
type Open = Partial<
  Record<
    | "role"
    | "type"
    | "data-swipe-direction"
    | "data-state"
    | "data-keeps-page"
    | "data-typed-for-now"
    | "data-page-lost",
    string
  >
>
/** As a browser does it, for the kind of question that is asked here. */
const fits = (open: Open, selector: string) =>
  selector.split(",").some((one) => {
    const [is = "", not = ""] = one.trim().split(":not")
    const all = (part: string) => [...part.matchAll(/\[([\w-]+)(?:="([\w-]+)")?\]/g)]
    const has = ([, name, value]: RegExpMatchArray) =>
      name! in open && (value === undefined || open[name as keyof Open] === value)
    assert.ok(all(is).length, `a question that this test does not know: ${one}`)
    return all(is).every(has) && !(not && all(not).some(has))
  })

/** Chrome and Edge tell `userAgentData`, Firefox and Safari don't. */
const isBrowser = (what: { userAgentData?: object; userActivation?: { hasBeenActive: boolean } }) =>
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: what })

/** An office page with version `own`; the server has `newest`. */
async function open(
  t: TestContext,
  {
    own = "old",
    newest = "new",
    path = "/drivers",
    memory = new Map<string, string>(),
    isHidden = false,
    isBehind = false,
  } = {},
) {
  const seen = { loads: 0, asked: [] as unknown[], files: [] as unknown[] }
  const state = {
    newest,
    now: Date.UTC(2027, 0, 1),
    open: [] as Open[],
    answer: null as null | ((signal?: AbortSignal | null) => Promise<Response>),
    /** How a file of a version comes, when it is not simply there. */
    file: null as null | ((signal: AbortSignal | null | undefined, url: string) => Promise<Response>),
    signOut: () => Promise.resolve(Response.json({})),
  }
  t.mock.method(Date, "now", () => state.now)
  t.mock.method(globalThis, "fetch", (url: string, { cache, signal }: RequestInit) => {
    if (url.includes("/auth/")) return state.signOut()
    if (url.startsWith("/assets/")) {
      seen.files.push([url, cache])
      return state.file ? state.file(signal, url) : Promise.resolve(fileOf(url))
    }
    seen.asked.push([url, cache])
    return state.answer ? state.answer(signal) : Promise.resolve(new Response(html(state.newest)))
  })
  isBrowser({ userAgentData: {} })
  Object.assign(page, {
    visibilityState: isHidden ? "hidden" : "visible",
    hasFocus: () => !isBehind,
    head: { outerHTML: html(own) },
    querySelector: (selector: string) => state.open.find((one) => fits(one, selector)) ?? null,
  })
  Object.assign(tab, {
    location: { reload: () => seen.loads++ },
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
    },
  })
  const client = newQueryClient()
  const { hook, navigate } = memoryLocation({ path })
  const Page = () => (useNewVersion(), null)
  const end = await mount(
    createElement(QueryClientProvider, { client }, createElement(Router, { hook }, createElement(Page))),
  )
  let isOpen = true
  const close = async () => {
    if (isOpen) await end()
    isOpen = false
    client.clear()
  }
  t.after(close)
  await settle()
  /** Only the tab tells of it. */
  async function turn(to: DocumentVisibilityState) {
    page.visibilityState = to
    page.dispatchEvent(new Event("visibilitychange"))
  }
  return {
    seen,
    state,
    client,
    memory,
    close,
    /** What the list of SOS says from now on. */
    sos: (...items: { status: "open" | "reviewing"; takenAt?: number }[]) =>
      client.setQueryData(SOS_LIST_QUERY.queryKey, {
        serverTime: new Date(state.now).toISOString(),
        items: items.map(({ status, takenAt }) => ({
          id: 7,
          status,
          createdAt: new Date(state.now - 72 * HOUR).toISOString(),
          acknowledgedAt: takenAt === undefined ? null : new Date(takenAt).toISOString(),
        })),
      } as never),
    async go(to: string) {
      await act(async () => navigate(to))
      await settle()
    },
    /** Somebody types or chooses in `field`; without one it is a field of a form. */
    async type(kind = "input", field: Open = { type: "text" }) {
      const event = new Event(kind)
      Object.defineProperty(event, "target", {
        value: { closest: (where: string) => (fits(field, where) ? field : null) },
      })
      await act(async () => void page.dispatchEvent(event))
    },
    /** Another tab or another program is in front for so long. */
    async away(ms: number, how: "tab" | "program" = "tab") {
      if (how === "tab") await turn("hidden")
      tab.dispatchEvent(new Event("blur"))
      state.now += ms
      if (how === "tab") await turn("visible")
      tab.dispatchEvent(new Event("focus"))
      await settle()
    },
    turn,
    /** The browser has internet again. */
    async online() {
      tab.dispatchEvent(new Event("online"))
      await settle()
    },
  }
}

test("a tab that the browser shows out of its own store loads the newest version at once", async (t) => {
  const office = await open(t)
  assert.deepEqual(office.seen, {
    loads: 1,
    asked: [["/", "no-store"]],
    files: [
      ["/assets/index-new.js", undefined],
      ["/assets/index-css.css", undefined],
    ],
  })
})

test("a new version is loaded only when its files are there: without them the page stays white, and nothing rings", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  const halfAFile = new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode("half a"))
      stream.error(new TypeError("network error"))
    },
  })
  const weak = {
    "no internet": noInternet,
    "not there": async () => new Response("", { status: 404, headers: { "Content-Type": "text/javascript" } }),
    "breaks off in the middle": async (_: unknown, url: string) => fileOf(url, halfAFile),
    "a filter on the way says that it is blocked": async (_: unknown, url: string) =>
      fileOf(url, "<h1>This file was blocked</h1>", "text/html"),
  }
  for (const [what, file] of Object.entries(weak)) {
    office.state.file = file
    await office.go(`/drivers/${what.length}`)
    assert.equal(office.seen.loads, 0, what)
  }
  assert.equal(office.seen.asked.length, 5)
  office.state.file = null
  await office.away(5000)
  assert.equal(office.seen.loads, 1, "the next look at the page brings it, however short somebody was away")
})

test("files that took long are kept for the next look: the page does not begin anew under the eyes of somebody who reads", async (t) => {
  for (const [seconds, loads] of [
    [10, 1],
    [11, 0],
  ] as const) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    office.state.file = async (_, url) => {
      if (url.endsWith(".js")) office.state.now += seconds * 1000
      return fileOf(url)
    }
    await office.go("/rides")
    assert.equal(office.seen.loads, loads, `${seconds} seconds`)
    office.state.file = null
    await office.away(3000)
    assert.equal(office.seen.loads, 1, "they are in the browser's own store now")
    await office.close()
  }
})

test("a page that could not be opened says only that: nobody reads, so the new version comes as soon as its files are there", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.open = [{ "data-page-lost": "true" }]
  office.state.file = async (_, url) => {
    office.state.now += 7000
    return fileOf(url)
  }
  await office.go("/fare-policy")
  assert.equal(office.seen.loads, 1)
})

test("files that don't come are given up after a minute, and asked for again later", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.file = never
  t.mock.timers.enable({ apis: ["setTimeout"] })
  await office.go("/rides")
  t.mock.timers.tick(MINUTE - 1)
  await settle()
  await office.go("/drivers")
  assert.equal(office.seen.asked.length, 2, "still on their way")
  t.mock.timers.tick(1)
  await settle()
  office.state.file = null
  await office.go("/sos")
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [1, 3])
})

test("what begins while the files are on their way counts as well", async (t) => {
  for (const what of ["typing", "typing in a search field", "an SOS"]) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    let arrive!: (file: Response) => void
    office.state.file = () => new Promise((resolve) => (arrive = resolve))
    await office.go("/rides")
    office.state.file = null
    if (what === "typing") await office.type()
    else if (what === "an SOS") office.sos({ status: "open" })
    else await office.type("input", { type: "search" })
    arrive(fileOf("index.js"))
    await settle()
    assert.equal(office.seen.files.length, 2)
    assert.equal(office.seen.loads, 0, what)
    await office.close()
  }
})

test("with the newest version nothing is loaded again", async (t) => {
  const office = await open(t, { own: "new" })
  await office.go("/rides")
  await office.away(10 * MINUTE)
  assert.equal(office.seen.loads, 0)
  assert.equal(office.seen.asked.length, 3)
})

test("an update while the page is open: it comes with the next page that somebody opens", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  await settle()
  assert.equal(
    office.seen.asked.length,
    1,
    "while nobody is there nothing is asked and nothing loaded: a new page may not ring before a click",
  )
  await office.go("/rides")
  assert.equal(office.seen.loads, 1)
})

test("an update while somebody does something else: it is there when they come back", async (t) => {
  for (const how of ["tab", "program"] as const) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    await office.away(MINUTE - 1, how)
    assert.equal(office.seen.loads, 0, "a short look at something else: the page stays as it was left")
    await office.away(MINUTE, how)
    assert.equal(office.seen.loads, 1, how)
    assert.equal(office.seen.asked.length, 2, "one question, though the browser tells of both the tab and the window")
    await office.away(1000, how)
    assert.equal(office.seen.asked.length, 2, "and a short look at something else is short also after a long one")
    await office.close()
  }
})

test("a page that was opened behind another tab asks when somebody comes to it much later", async (t) => {
  const office = await open(t, { own: "new", isHidden: true })
  office.state.now += MINUTE
  await office.turn("visible")
  await settle()
  assert.equal(office.seen.asked.length, 2)
})

test("a page that began while another program was in front asks when somebody comes to it much later", async (t) => {
  const office = await open(t, { own: "new", isBehind: true })
  office.state.now += 72 * HOUR
  tab.dispatchEvent(new Event("focus"))
  await settle()
  assert.equal(office.seen.asked.length, 2)
})

test("the clock of a computer that wakes up is set back: somebody was away all the same", async (t) => {
  const office = await open(t, { own: "new" })
  await office.away(-HOUR)
  assert.equal(office.seen.asked.length, 2)
})

test("how long somebody was away counts from the first sign, and the tab alone is enough", async (t) => {
  const office = await open(t, { own: "new" })
  tab.dispatchEvent(new Event("blur"))
  office.state.now += MINUTE
  await office.turn("hidden")
  office.state.now += 1000
  await office.turn("visible")
  await settle()
  assert.equal(office.seen.asked.length, 2, "first another window was in front, then another tab")
  await office.turn("hidden")
  office.state.now += MINUTE
  await office.turn("visible")
  await settle()
  assert.equal(office.seen.asked.length, 3)
})

test("nothing is loaded while nobody sees the page; who comes to it finds the new version, also after some seconds", async (t) => {
  const behind = await open(t, { isHidden: true })
  assert.equal(behind.seen.loads, 0, "the browser opened this tab behind another one")
  behind.state.now += 5000
  await behind.turn("visible")
  await settle()
  assert.equal(behind.seen.loads, 1)
  await behind.close()

  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  let answer!: (page: Response) => void
  office.state.answer = () => new Promise((resolve) => (answer = resolve))
  await office.go("/rides")
  office.state.answer = null
  await office.turn("hidden")
  answer(new Response(html("newer")))
  await settle()
  assert.equal(office.seen.loads, 0, "gone before the answer came")
  office.state.now += 5000
  await office.turn("visible")
  await settle()
  assert.equal(office.seen.loads, 1)
})

test("a computer that wakes up has no internet for a moment: the new version comes as soon as it is there", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.answer = noInternet
  await office.away(600 * MINUTE)
  assert.equal(office.seen.loads, 0)
  office.state.answer = null
  office.state.now += 5000
  await office.online()
  assert.equal(office.seen.loads, 1)
})

test("the internet goes while the files are on their way: they are fetched as soon as it is there again", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.file = noInternet
  await office.away(HOUR)
  office.state.file = null
  office.state.now += 5000
  await office.online()
  assert.equal(office.seen.loads, 1)
})

test("after a sleep the first question can get lost without a word: it is asked once more", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  t.mock.timers.enable({ apis: ["setTimeout"] })
  office.state.answer = (signal) => {
    office.state.answer = null
    return never(signal)
  }
  await office.away(600 * MINUTE)
  await office.online()
  assert.equal(office.seen.loads, 0)
  t.mock.timers.tick(10_000)
  await settle()
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [1, 3])
})

test("after a sleep the internet comes while a question that gets lost is still out: it is asked once more", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  t.mock.timers.enable({ apis: ["setTimeout"] })
  // The first ends at once, the second is never answered.
  office.state.answer = () => {
    office.state.answer = (signal) => {
      office.state.answer = null
      return never(signal)
    }
    return noInternet()
  }
  await office.away(600 * MINUTE)
  await office.online()
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [0, 3])
  t.mock.timers.tick(10_000)
  await settle()
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [1, 4])
})

test("the internet that came during a question counts once, and only for a question that got lost", async (t) => {
  const office = await open(t, { own: "new" })
  let answer!: (page: Response) => void
  office.state.answer = () => new Promise((resolve) => (answer = resolve))
  await office.away(HOUR)
  await office.online()
  office.state.answer = noInternet
  answer(new Response(html("new")))
  await settle()
  assert.equal(office.seen.asked.length, 2, "it got its answer")
  await office.away(HOUR)
  assert.equal(office.seen.asked.length, 4, "twice without an answer, and nobody said that the internet is back")
})

test("the internet goes and comes while somebody reads: the page does not begin anew under their eyes", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.now += 5000
  await office.online()
  assert.deepEqual([office.seen.asked.length, office.seen.loads], [1, 0], "nothing was missed")
  office.state.file = async (_, url) => {
    if (url.endsWith(".js")) office.state.now += 14_000
    return fileOf(url)
  }
  await office.away(HOUR)
  office.state.file = null
  office.state.now += 16_000
  await office.online()
  assert.deepEqual([office.seen.asked.length, office.seen.loads], [2, 0], "the files came, only too late for now")
  await office.away(3000)
  assert.equal(office.seen.loads, 1, "the next look brings it")
})

test("at night the internet goes and comes: nothing is loaded while nobody is there", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  tab.dispatchEvent(new Event("blur"))
  office.state.now += 600 * MINUTE
  await office.online()
  assert.equal(office.seen.asked.length, 1, "the window stands in sight, but nobody works in it")
  tab.dispatchEvent(new Event("focus"))
  await settle()
  assert.equal(office.seen.loads, 1)
  await office.close()

  const evening = await open(t, { own: "new" })
  evening.state.newest = "newer"
  evening.state.answer = noInternet
  await evening.go("/rides")
  evening.state.now += MINUTE / 2
  await evening.online()
  assert.equal(evening.seen.asked.length, 5, "the last click of the day got no answer, twice: asked again")
  evening.state.answer = null
  evening.state.now += MINUTE / 2
  await evening.online()
  assert.equal(evening.seen.loads, 0, "the minute counts from the click, however often the internet goes and comes")
  evening.state.now -= HOUR
  await evening.online()
  assert.equal(evening.seen.loads, 0, "also when the clock is set back")
  await evening.away(5000)
  assert.equal(evening.seen.loads, 1, "the next look at the page brings it")
})

test("an older version after the office went back to it is loaded too", async (t) => {
  const office = await open(t, { own: "new", memory: new Map() })
  office.state.newest = "old"
  await office.go("/rides")
  assert.equal(office.seen.loads, 1)
})

test("nothing is taken away from somebody who types; the next page brings the new version", async (t) => {
  for (const kind of ["input", "change"]) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    await office.type(kind)
    await office.away(10 * MINUTE)
    assert.equal(office.seen.loads, 0, `${kind}: what was typed would be gone`)
    await office.go("/rides")
    assert.equal(office.seen.loads, 1)
    await office.close()
  }
})

test("typing that begins before the answer is there counts as well", async (t) => {
  const office = await open(t, { own: "new" })
  let answer!: (page: Response) => void
  office.state.answer = () => new Promise((resolve) => (answer = resolve))
  await office.go("/rides")
  await office.type()
  answer(new Response(html("newer")))
  await settle()
  assert.equal(office.seen.loads, 0)
})

test("what is typed only to look for something keeps the page for a minute, not until another page is opened", async (t) => {
  for (const field of [{ type: "search" }, { "data-typed-for-now": "true" }]) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    await office.type("input", field)
    await office.away(MINUTE)
    assert.equal(office.seen.loads, 1)
    await office.close()

    const form = await open(t, { own: "new" })
    form.state.newest = "newer"
    await form.type()
    await form.type("change", field)
    await form.away(600 * MINUTE)
    assert.equal(form.seen.loads, 0, "what was typed in a form before still counts")
    await form.close()
  }
})

test("an open window or message stays; one that is just closing does not count", async (t) => {
  const roles = ["dialog", "alertdialog", "listbox", "menu"].map((role) => ({ role }))
  for (const thing of [...roles, { "data-swipe-direction": "right" }]) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    office.state.open = [{ ...thing, "data-state": "open" }]
    await office.go("/rides")
    assert.equal(office.seen.loads, 0, JSON.stringify(thing))
    office.state.open = [{ ...thing, "data-state": "closed" }]
    await office.go("/drivers")
    assert.equal(
      office.seen.loads,
      1,
      `${JSON.stringify(thing)} fades out: on a phone the menu does so after every choice`,
    )
    await office.close()
  }
})

test("Google keeps small menus hidden in its map: they are not open", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.open = [{ role: "menu" }]
  await office.away(10 * MINUTE)
  assert.equal(office.seen.loads, 1)
})

test("what says that it must be read stays", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.open = [{ "data-keeps-page": "true" }]
  await office.away(10 * MINUTE)
  assert.equal(office.seen.loads, 0)
  office.state.open = []
  await office.away(10 * MINUTE)
  assert.equal(office.seen.loads, 1)
})

test("an SOS comes first: while one waits nothing is loaded, and behind a weak line nothing else is fetched", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.sos({ status: "open" })
  await office.go("/sos/7")
  await office.away(10 * MINUTE)
  assert.deepEqual([office.seen.loads, office.seen.files.length], [0, 0])
  office.sos()
  await office.go("/sos")
  assert.equal(office.seen.loads, 1)
})

test("an SOS that somebody takes care of keeps the page; one that was forgotten doesn't, or no office would get a new version for days", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.sos({ status: "reviewing", takenAt: office.state.now - 2 * HOUR + 1 })
  await office.go("/sos/7")
  assert.equal(office.seen.loads, 0)
  office.sos({ status: "reviewing", takenAt: office.state.now - 2 * HOUR }, { status: "open" })
  await office.go("/sos")
  assert.equal(office.seen.loads, 0, "beside it another one waits")
  office.sos({ status: "reviewing", takenAt: office.state.now - 2 * HOUR })
  await office.go("/rides")
  assert.equal(office.seen.loads, 1)
})

test("words that somebody typed to close an SOS are only here: they keep the page over a long weekend, however long ago it was taken", async (t) => {
  const { typedToClose } = await import("@/lib/sos-draft")
  t.after(() => typedToClose.clear())
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.sos({ status: "reviewing", takenAt: office.state.now - 72 * HOUR })
  typedToClose.set("admin-1 7", {
    draft: { result: null, note: "A dog ran in front of the c-trike." },
    at: office.state.now,
  })
  await office.go("/rides")
  office.state.now += 96 * HOUR - 1 // from Friday evening to Tuesday morning are 87 hours
  await office.go("/reports")
  assert.equal(office.seen.loads, 0)
  office.state.now += 1
  await office.go("/drivers")
  assert.equal(office.seen.loads, 1, "four days without a letter: the words are forgotten like the SOS")
})

test("what is no loss does not keep the page for an SOS that was forgotten", async (t) => {
  const { typedToClose } = await import("@/lib/sos-draft")
  t.after(() => typedToClose.clear())
  const note = "A dog ran in front of the c-trike."
  for (const [what, key, draft, at] of [
    ["a choice is one press", "admin-1 7", { result: "driver_safe", note: " " }, 0],
    ["words for another SOS", "admin-1 17", { result: "driver_safe", note }, 0],
    ["the clock was wrong when they were typed", "admin-1 7", { result: null, note }, 96 * HOUR],
  ] as const) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    office.sos({ status: "reviewing", takenAt: office.state.now - 72 * HOUR })
    typedToClose.clear()
    typedToClose.set(key, { draft, at: office.state.now + at })
    await office.go("/rides")
    assert.equal(office.seen.loads, 1, what)
    await office.close()
  }
})

test("a list of SOS in a form that only a newer page can read does not keep the old page: the new one is the cure", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.client.setQueryData(SOS_LIST_QUERY.queryKey, { alarms: [] } as never)
  await office.go("/rides")
  assert.equal(office.seen.loads, 1)
})

test("an error on the way does not stop the next question", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  const { querySelector } = page as unknown as { querySelector: unknown }
  Object.assign(page, {
    querySelector() {
      throw new Error("something went wrong")
    },
  })
  await office.go("/rides")
  Object.assign(page, { querySelector })
  await office.go("/drivers")
  assert.equal(office.seen.loads, 1)
})

test("in a browser that forgets the click, a page that somebody clicked stays: it would not ring any more", async (t) => {
  for (const [userActivation, loads, why] of [
    [{ hasBeenActive: true }, 0, "clicked"],
    [{ hasBeenActive: false }, 1, "nobody clicked yet: nothing is lost"],
    [undefined, 0, "the browser can't say it"],
  ] as const) {
    const office = await open(t, { own: "new" })
    office.state.newest = "newer"
    isBrowser({ userActivation })
    await office.go("/rides")
    await office.away(MINUTE)
    assert.equal(office.seen.loads, loads, why)
    await office.close()
  }
  const edge = await open(t, { own: "new" })
  edge.state.newest = "newer"
  isBrowser({ userAgentData: {}, userActivation: { hasBeenActive: true } })
  await edge.go("/rides")
  assert.equal(edge.seen.loads, 1, "Chrome and Edge let the next page ring too")
})

test("a file that somebody waits for is not cut off", async (t) => {
  const { downloadFile } = await import("@/lib/file-download")
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  for (const isGood of [true, false]) {
    let ready!: (file: Response) => void
    const file = downloadFile({
      url: "/api/reports",
      fallbackFilename: "trips.xlsx",
      errorMessage: () => "no",
      getToken: async () => null,
      fetchFn: () => new Promise((resolve) => (ready = resolve)),
    }).catch(() => null)
    await office.go(`/reports/${isGood}`)
    assert.equal(office.seen.loads, isGood ? 0 : 1, "the file would never come, and nobody would say so")
    ready(new Response("the file", { status: isGood ? 200 : 500 }))
    await file
    await office.go(`/drivers/${isGood}`)
    assert.equal(office.seen.loads, isGood ? 1 : 2)
    office.state.newest = "newest"
  }
})

test("changes that are not saved, or are being saved, stay", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  const guard = (event: Event) => event.preventDefault()
  tab.addEventListener("beforeunload", guard)
  await office.go("/office-phone")
  assert.equal(office.seen.loads, 0, "the browser would ask about leaving the page")
  tab.removeEventListener("beforeunload", guard)

  let saved!: () => void
  const change = office.client
    .getMutationCache()
    .build(office.client, { gcTime: 0, mutationFn: () => new Promise<void>((done) => (saved = done)) })
  const saving = change.execute(undefined)
  await office.go("/rides")
  assert.equal(office.seen.loads, 0, "the answer would be lost")
  saved()
  await saving
  await office.go("/drivers")
  assert.equal(office.seen.loads, 1)
})

test("while a sign-out is on its way to the server the page stays: else the session would go on there", async (t) => {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } })
  const { signOut } = await import("@/lib/session")
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  let told!: (answer: Response) => void
  office.state.signOut = () => new Promise((resolve) => (told = resolve))
  const over = signOut()
  await office.go("/login")
  assert.equal(office.seen.loads, 0)
  told(Response.json({}))
  await over
  await office.go("/")
  assert.equal(office.seen.loads, 1)
})

test("a sign-in page that was open over night is new in the morning", async (t) => {
  const office = await open(t, { path: "/login" })
  assert.equal(office.seen.loads, 1)
  await office.close()
  const night = await open(t, { path: "/login", own: "new" })
  night.state.newest = "newer"
  await night.away(600 * MINUTE)
  assert.equal(night.seen.loads, 1)
})

test("without a good answer the page stays: the browser would show its own page about the internet, and nothing would ring", async (t) => {
  const answers = [
    noInternet,
    async () => new Response(html("newer"), { status: 502 }),
    async () => new Response("<html><body>Sign in to the Wi-Fi</body></html>"),
  ]
  const office = await open(t, { own: "new" })
  for (const [number, answer] of answers.entries()) {
    office.state.answer = answer
    await office.go(`/drivers/${number}`)
    assert.equal(office.seen.loads, 0)
  }
  office.state.answer = null
  office.state.newest = "newer"
  await office.go("/rides")
  assert.equal(office.seen.loads, 1, "and the next good answer counts")
})

test("when something on the way keeps giving the old page, it does not load itself over and over", async (t) => {
  const first = await open(t)
  assert.equal(first.seen.loads, 1)
  await first.close()
  const again = await open(t, { memory: first.memory })
  again.state.now += 10 * MINUTE - 1
  await again.go("/rides")
  assert.equal(again.seen.loads, 0, "the same version was loaded a moment ago, and the page is still the old one")
  again.state.now += 1
  await again.go("/sos")
  assert.equal(again.seen.loads, 1, "after ten minutes it is tried again")
  again.state.newest = "newest"
  await again.go("/drivers")
  assert.equal(again.seen.loads, 2, "another version is another matter")
  again.state.now -= HOUR
  await again.go("/rides")
  assert.equal(again.seen.loads, 3, "a clock that is set back does not keep the old page for an hour")
})

test("a question that gets no answer is given up after ten seconds and asked once more; then the next look asks", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.state.answer = never
  t.mock.timers.enable({ apis: ["setTimeout"] })
  await office.go("/rides")
  for (const asked of [2, 3]) {
    assert.equal(office.seen.asked.length, asked)
    t.mock.timers.tick(10_000)
    await settle()
  }
  assert.equal(office.seen.asked.length, 3, "not over and over")
  office.state.answer = null
  await office.go("/drivers")
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [1, 4])
})

test("a browser that keeps nothing: then it is not loaded, for nobody could stop it", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  Object.assign(tab, {
    sessionStorage: {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("The quota has been exceeded.")
      },
    },
  })
  await office.go("/rides")
  assert.equal(office.seen.loads, 0)
})

test("when the page is closed it asks no more, and a late answer does nothing", async (t) => {
  const office = await open(t, { own: "new" })
  let answer!: (page: Response) => void
  office.state.answer = () => new Promise((resolve) => (answer = resolve))
  await office.go("/rides")
  await office.close()
  answer(new Response(html("newer")))
  await office.away(10 * MINUTE)
  assert.deepEqual([office.seen.loads, office.seen.asked.length], [0, 2])
  await office.close()

  const missed = await open(t, { own: "new" })
  missed.state.answer = noInternet
  await missed.go("/rides")
  await missed.close()
  await missed.online()
  await missed.away(10 * MINUTE, "program")
  assert.equal(missed.seen.asked.length, 3)
})

test("on the computer of a developer nothing is asked", async (t) => {
  const office = await open(t, { own: "new" })
  await office.close()
  const before = page as unknown as { head: { outerHTML: string } }
  const asked = office.seen.asked.length
  before.head.outerHTML = `<head><script type="module" src="/src/main.tsx"></script></head>`
  const end = await mount(
    createElement(
      QueryClientProvider,
      { client: office.client },
      createElement(
        Router,
        { hook: memoryLocation({ path: "/" }).hook },
        createElement(() => (useNewVersion(), null)),
      ),
    ),
  )
  await settle()
  await end()
  assert.equal(office.seen.asked.length, asked)
})

test("a field for a day that only chooses what to look at says so, or its page would never take a new version", () => {
  const src = new URL("../", import.meta.url)
  const pages = readdirSync(src, { recursive: true, encoding: "utf8" }).map((file) => file.replaceAll("\\", "/"))
  const keeping = pages
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) =>
      (readFileSync(new URL(file, src), "utf8").match(/<input\b[^]*?\/>/gi) ?? [])
        .filter((field) => field.includes('type="date"') && !field.includes("data-typed-for-now"))
        .map(() => file),
    )
  // In these a day is part of a form or of a download.
  assert.deepEqual(keeping.sort(), [
    "components/driver-trip-export.tsx",
    "components/driver-trip-export.tsx",
    "pages/account-deletion.tsx",
    "pages/environment.tsx",
    "pages/reports.tsx",
    "pages/reports.tsx",
  ])
})

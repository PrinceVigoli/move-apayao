import "../test-support/render"
import { mount, page, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { newQueryClient } from "@/lib/query-client"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"

const { useNewVersion } = await import("./use-new-version")

const MINUTE = 60_000
const html = (version: string) =>
  `<html><head><script type="module" crossorigin src="/assets/index-${version}.js"></script><link rel="stylesheet" href="/assets/index-css.css"></head></html>`
const settle = () => act(() => new Promise<void>((done) => setImmediate(done)))

/** Something that is open on the page, and how: a window that fades out is "closed". */
type Open = { role?: string; "data-swipe-direction"?: string; "data-state": string }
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

/** An office page with version `own`; the server has `newest`. */
async function open(
  t: TestContext,
  { own = "old", newest = "new", path = "/drivers", memory = new Map<string, string>() } = {},
) {
  const seen = { loads: 0, asked: [] as unknown[] }
  const state = {
    newest,
    now: Date.UTC(2027, 0, 1),
    open: [] as Open[],
    answer: null as null | (() => Promise<Response>),
    signOut: () => Promise.resolve(Response.json({})),
  }
  t.mock.method(Date, "now", () => state.now)
  t.mock.method(globalThis, "fetch", (url: string, { cache }: RequestInit) => {
    if (url.includes("/auth/")) return state.signOut()
    seen.asked.push([url, cache])
    return state.answer ? state.answer() : Promise.resolve(new Response(html(state.newest)))
  })
  Object.assign(page, {
    visibilityState: "visible",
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
  return {
    seen,
    state,
    client,
    memory,
    close,
    async go(to: string) {
      await act(async () => navigate(to))
      await settle()
    },
    async type(kind = "input") {
      await act(async () => void page.dispatchEvent(new Event(kind)))
    },
    /** Another tab or another program is in front for so long. */
    async away(ms: number, how: "tab" | "program" = "tab") {
      if (how === "tab") {
        page.visibilityState = "hidden"
        page.dispatchEvent(new Event("visibilitychange"))
      }
      tab.dispatchEvent(new Event("blur"))
      state.now += ms
      if (how === "tab") {
        page.visibilityState = "visible"
        page.dispatchEvent(new Event("visibilitychange"))
      }
      tab.dispatchEvent(new Event("focus"))
      await settle()
    },
  }
}

test("a tab that the browser shows out of its own store loads the newest version at once", async (t) => {
  const office = await open(t)
  assert.deepEqual(office.seen, { loads: 1, asked: [["/", "no-store"]] })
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
    await office.close()
  }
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

test("an SOS comes first: while one is on the list nothing is loaded", async (t) => {
  const office = await open(t, { own: "new" })
  office.state.newest = "newer"
  office.client.setQueryData(SOS_LIST_QUERY.queryKey, { items: [{ id: 7 }] } as never)
  await office.go("/sos/7")
  await office.away(10 * MINUTE)
  assert.equal(office.seen.loads, 0)
  office.client.setQueryData(SOS_LIST_QUERY.queryKey, { items: [] } as never)
  await office.go("/sos")
  assert.equal(office.seen.loads, 1)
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
    () => Promise.reject(new TypeError("Failed to fetch")),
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
  await again.go("/rides")
  assert.equal(again.seen.loads, 0, "the same version was loaded a moment ago, and the page is still the old one")
  again.state.newest = "newest"
  await again.go("/drivers")
  assert.equal(again.seen.loads, 1, "another version is another matter")
  again.state.newest = "new"
  again.state.now += 10 * MINUTE
  await again.go("/rides")
  assert.equal(again.seen.loads, 2, "after ten minutes it is tried again")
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

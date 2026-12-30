import { elementsIn, textOf } from "../test-support/render"
import { page, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { Router, useLocation } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { MenuNumbers } from "@/lib/what-waits"
import { navPathsFor } from "../lib/admin-access"
import { menuFor } from "../lib/nav"

const menu = menuFor("admin", [...navPathsFor("admin"), "/help"])
const NUMBERS: MenuNumbers = {
  "/trips": { count: 1, tone: "warning", label: "1 ride has not ended" },
  "/account-deletion": { count: 2, tone: "warning", label: "2 people want their account deleted" },
  "/feedback": { count: 2, tone: "warning", label: "2 new messages about the app" },
}
const CLOSED = ["More 4 things wait here", "Help"]
const OPEN = [
  "More",
  "Trackers",
  "Account deletion 2 people want their account deleted",
  "App feedback 2 new messages about the app",
  "Charging stations",
  "Subscriptions",
  "Environmental factors",
  "Audit logs",
  "Help",
]

/** Every line of the pretend menu is so high, and so much stands above the part that scrolls. */
const LINE = 36
const TOP = 60

/** As much of a browser's page as React needs for the menu. More and Help stand at the bottom when there is room. */
class Part {
  nodeType = 1
  ownerDocument = page
  parentNode: Part | null = null
  childNodes: Part[] = []
  nodeValue: string | null = null
  style = {}
  scrollTop = 0
  readonly attributes = new Map<string, string>()
  readonly heard: { type: string; capture: boolean; listener: (event: object) => void }[] = []
  constructor(
    readonly nodeName: string,
    readonly height = 0,
  ) {}
  get tagName() {
    return this.nodeName
  }

  addEventListener(type: string, listener: (event: object) => void, options?: boolean | { capture?: boolean }) {
    this.heard.push({
      type,
      capture: typeof options === "object" ? options.capture === true : options === true,
      listener,
    })
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }
  set textContent(text: string) {
    this.childNodes = []
    if (text) this.appendChild(Object.assign(new Part("#text"), { nodeType: 3, nodeValue: text }))
  }
  appendChild(child: Part) {
    return this.insertBefore(child, null)
  }
  insertBefore(child: Part, before: Part | null) {
    child.parentNode?.removeChild(child)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: Part) {
    if (child.contains(page.activeElement)) Object.assign(page, { activeElement: null })
    this.childNodes = this.childNodes.filter((one) => one !== child)
    child.parentNode = null
    return child
  }
  contains(other: Part | null) {
    let one = other
    while (one && one !== this) one = one.parentNode
    return one === this
  }
  all(): Part[] {
    return this.childNodes.flatMap((child) => [child, ...child.all()])
  }
  closest(name: string): Part | null {
    return this.nodeName === name.toUpperCase() ? this : (this.parentNode?.closest(name) ?? null)
  }
  querySelector(selector: string) {
    return this.all().find(({ attributes }) => attributes.has(selector.slice(1, -1))) ?? null
  }
  focus() {
    const before = page.activeElement as Part | null
    Object.assign(page, { activeElement: this })
    before?.send("focusout")
    this.send("focusin")
  }
  /** Something happens here; React hears it at the frame, on the way down and on the way up. */
  send(type: string, fields: object = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault: () => (event.defaultPrevented = true),
      stopPropagation: () => (stopped = true),
      ...fields,
    }
    let stopped = false
    let frame: Part = this
    while (frame.parentNode) frame = frame.parentNode
    for (const phase of [true, false]) {
      for (const { type: heard, capture, listener } of frame.heard) {
        if (heard === type && capture === phase && !stopped) listener(event)
      }
    }
  }
  getBoundingClientRect() {
    const nav = this.closest("nav")!
    const frame = nav.parentNode!.height - TOP
    if (this === nav) return { top: TOP, bottom: TOP + frame }
    const lines = linesIn(nav)
    const spare = Math.max(0, frame - lines.length * LINE)
    const more = lines.findIndex(({ nodeName }) => nodeName === "BUTTON")
    const topOf = (line: Part) => {
      const index = lines.indexOf(line)
      return TOP + index * LINE + (index >= more ? spare : 0) - nav.scrollTop
    }
    const mine = lines.filter((line) => this.contains(line))
    return { top: topOf(mine[0]!), bottom: topOf(mine.at(-1)!) + LINE }
  }
}
Object.assign(page, {
  createElement: (type: string) => new Part(type.toUpperCase()),
  createElementNS: (_space: string, type: string) => new Part(type),
  createTextNode: (text: string) => Object.assign(new Part("#text"), { nodeType: 3, nodeValue: text }),
})

const linesIn = (nav: Part) => nav.all().filter(({ nodeName }) => nodeName === "A" || nodeName === "BUTTON")

/** What a screen reader says. */
const nameOf = (part: Part): string =>
  part.nodeValue ??
  part.getAttribute("aria-label") ??
  (part.getAttribute("aria-hidden") ? "" : part.childNodes.map(nameOf).filter(Boolean).join(" "))

/** The side bar of the office, in a window of this height. */
async function menuAt(t: TestContext, path: string, { height = 1000, numbers = NUMBERS, collapsed = false } = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  const user = { id: "a1", email: "office@example.ph", role: "admin", municipality: null }
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify(user) },
    configurable: true,
  })
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}))
  const { createRoot } = await import("react-dom/client")
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const { SidebarBody } = await import("./shell")
  const { AuthProvider } = await import("../lib/auth-context")
  const { TooltipProvider } = await import("./ui/tooltip")
  const at = memoryLocation({ path, record: true })
  const SideBar = () =>
    createElement(SidebarBody, { menu, location: useLocation()[0], collapsed, numbers, envLabel: null })
  const client = new QueryClient()
  const frame = new Part("DIV", height)
  const root = createRoot(frame as unknown as Element)
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          AuthProvider,
          null,
          createElement(TooltipProvider, null, createElement(Router, { hook: at.hook }, createElement(SideBar))),
        ),
      ),
    ),
  )
  t.after(async () => {
    await act(async () => root.unmount())
    client.clear()
  })

  const nav = frame.all().find(({ nodeName }) => nodeName === "NAV")!
  const line = (word: string) => linesIn(nav).find((one) => nameOf(one).startsWith(word))!
  const middleOf = (word: string) => line(word).getBoundingClientRect().top + LINE / 2
  /** Presses what stands at this height, so many milliseconds from now. */
  const clickAt = async (y: number, later = 0) => {
    const target = linesIn(nav).find((one) => {
      const { top, bottom } = one.getBoundingClientRect()
      return top <= y && y < bottom
    })
    assert.ok(target, "nothing stands there")
    const press = { timeStamp: performance.now() + later, button: 0, clientX: 100, clientY: y }
    await act(async () => target.send("pointerdown", { ...press, detail: 0 }))
    await act(async () => target.send("click", { ...press, detail: 1 }))
    return nameOf(target)
  }
  return {
    nav,
    line,
    clickAt,
    middleOf,
    press: (word: string) => clickAt(middleOf(word)),
    /** Another page is shown, from a link on the page or with the Back of the browser. */
    go: (to: string) => act(async () => at.navigate(to)),
    shown: () => at.history.at(-1),
    /** The end of the menu, from More on. */
    end: () => linesIn(nav).slice(14).map(nameOf),
    /** The lines that can be seen without scrolling. */
    inSight: () => {
      const edge = nav.getBoundingClientRect()
      const seen = (one: Part) =>
        one.getBoundingClientRect().top >= edge.top && one.getBoundingClientRect().bottom <= edge.bottom
      return linesIn(nav).filter(seen).map(nameOf)
    },
  }
}

test("closed, More says how much waits behind it; opened, every page says it for itself", async (t) => {
  const { line, end, press, nav } = await menuAt(t, "/")
  assert.deepEqual(end(), CLOSED)
  const more = line("More")
  assert.deepEqual([more.getAttribute("aria-expanded"), more.getAttribute("aria-controls")], ["false", null])

  await press("More")
  assert.deepEqual(end(), OPEN)
  assert.equal(more.getAttribute("aria-expanded"), "true")
  const list = nav.all().find(({ attributes }) => attributes.get("id") === more.getAttribute("aria-controls"))!
  assert.deepEqual(linesIn(list).map(nameOf), OPEN.slice(1, -1))

  await press("More")
  assert.deepEqual(end(), CLOSED)
  assert.equal(more.getAttribute("aria-controls"), null)
})

test("one red number behind More makes its number red", async (t) => {
  const late = {
    ...NUMBERS,
    "/account-deletion": { count: 1, tone: "danger", label: "1 person wants the account deleted" },
  } as const
  const { line, end } = await menuAt(t, "/", { numbers: late })
  assert.equal(end()[0], "More 3 things wait here")
  assert.match(line("More").querySelector("[aria-label]")!.getAttribute("class")!, /\bbg-destructive-strong\b/)
})

test("More is open while a page behind it is shown, and what somebody presses counts until the next page", async (t) => {
  const { line, end, press, go } = await menuAt(t, "/feedback")
  assert.deepEqual(end(), OPEN)
  assert.equal(line("App feedback").getAttribute("aria-current"), "page")

  await press("More")
  assert.deepEqual(end(), CLOSED)
  await go("/")
  assert.deepEqual(end(), CLOSED)
  await go("/feedback")
  assert.deepEqual(end(), OPEN, "open by itself again")

  await go("/")
  await press("More")
  assert.deepEqual(end(), OPEN)
  await go("/trips")
  assert.deepEqual(end(), CLOSED)
  await go("/")
  assert.deepEqual(end(), CLOSED, "nothing is remembered")
})

test("closed by hand while its page is shown, More itself looks like the entry of that page", async (t) => {
  const { line, press, go } = await menuAt(t, "/")
  const lookOf = (word: string) =>
    [line(word), line(word).childNodes[0]!].map((part) => part.getAttribute("class")!.replace(/lucide-\S+/, "its sign"))
  const [current, other] = [lookOf("Overview"), lookOf("SOS")]
  assert.notDeepEqual(current, other)

  await go("/feedback")
  assert.deepEqual([lookOf("App feedback"), lookOf("More")], [current, other])
  await press("More")
  assert.deepEqual(lookOf("More"), current)
  assert.equal(line("More").getAttribute("aria-current"), null, "it is not the page")
})

test("a double click on More opens nothing that slid under the pointer", async (t) => {
  const { end, clickAt, middleOf, shown } = await menuAt(t, "/")
  const spot = middleOf("More")
  await clickAt(spot)
  assert.deepEqual(end(), OPEN)
  assert.equal(await clickAt(spot), "Audit logs", "that stands there now")
  assert.equal(shown(), "/")
  assert.deepEqual(end(), OPEN)
  await clickAt(spot, 1000)
  assert.equal(shown(), "/audit-logs", "a click of its own")
})

test("in a low window the entries come into sight as soon as More opens", async (t) => {
  const { nav, press, inSight } = await menuAt(t, "/", { height: 460 })
  assert.ok(!inSight().some((name) => name.startsWith("More")))
  nav.scrollTop = 16 * LINE - 400
  await press("More")
  assert.deepEqual(inSight().slice(-8), OPEN.slice(0, -1))
})

test("in a very low window More stays in sight above its entries", async (t) => {
  const { nav, press, inSight } = await menuAt(t, "/", { height: 260 })
  nav.scrollTop = 16 * LINE - 200
  await press("More")
  assert.deepEqual(inSight(), OPEN.slice(0, 5))
})

test("opened by itself, the menu moves only as far as the entry of the page needs", async (t) => {
  const { nav, go, inSight } = await menuAt(t, "/audit-logs", { height: 460 })
  assert.equal(inSight().at(-1), "Audit logs")
  await go("/")
  nav.scrollTop = 0
  await go("/trackers")
  assert.equal(inSight().at(-1), "Trackers")
  nav.scrollTop = 0
  await go("/environment")
  assert.equal(inSight().at(-1), "Environmental factors", "from one page behind More to another")
  await go("/")
  const before = nav.scrollTop
  await go("/trips")
  assert.equal(nav.scrollTop, before, "a page in front of it moves nothing")
})

test("the browser's Back takes the entry away that has the focus: the keyboard stays in the menu", async (t) => {
  const { line, go } = await menuAt(t, "/feedback")
  const focused = () => page.activeElement && nameOf(page.activeElement)
  await act(async () => line("App feedback").focus())
  await go("/")
  assert.equal(focused(), CLOSED[0])

  await go("/feedback")
  await act(async () => line("App feedback").focus())
  await act(async () => line("SOS").focus())
  await go("/")
  assert.equal(focused(), "SOS", "it has left the list before, and stays where it is")
})

test("in the narrow menu More opens, scrolls and closes in the same way", async (t) => {
  const { nav, press, end, inSight } = await menuAt(t, "/", { height: 460, collapsed: true })
  nav.scrollTop = 16 * LINE - 400
  await press("More")
  assert.deepEqual(end(), OPEN)
  assert.deepEqual(inSight().slice(-8), OPEN.slice(0, -1))
  await press("More")
  assert.deepEqual(end(), CLOSED)
})

test("in the narrow menu the words of a sign and of its number stand in its tooltip", async () => {
  const { NavRow, NavLineTooltip } = await import("./nav-row")
  const { NavMore } = await import("./nav-more")
  const { TooltipContent } = await import("./ui/tooltip")
  const tipOf = (line: React.ReactNode) => {
    const { props } = elementsIn(line).find(({ type }) => type === NavLineTooltip)!
    return textOf(elementsIn(NavLineTooltip(props as never)).find(({ type }) => type === TooltipContent))
  }
  const people = { href: "/drivers", label: "People", Icon: "i", isActive: false, collapsed: true }
  assert.equal(tipOf(NavRow(people)), "People")
  const number = { count: 3, tone: "warning", label: "3 new drivers wait for your yes" } as const
  assert.equal(tipOf(NavRow({ ...people, number })), "People. 3 new drivers wait for your yes")

  const more = await run(() => NavMore({ items: menu.more, location: "/", collapsed: true, numbers: NUMBERS }))
  assert.equal(tipOf(more.tree()), "More. 4 things wait here")
  await more.end()
})

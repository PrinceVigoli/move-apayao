import "../test-support/render"
import { page as browser } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { Router, useLocation } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { WaitsResponse } from "@workspace/api-client-react"
import { WAITS_QUERY } from "@/lib/waits-query"

/** As much of a browser's page as React needs for the row of tabs. */
class Part {
  nodeType = 1
  ownerDocument = browser
  parentNode: Part | null = null
  childNodes: Part[] = []
  nodeValue: string | null = null
  style = {}
  readonly attributes = new Map<string, string>()
  readonly heard: { type: string; capture: boolean; listener: (event: object) => void }[] = []
  constructor(readonly nodeName: string) {}
  get tagName() {
    return this.nodeName
  }

  addEventListener(type: string, listener: (event: object) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "object" ? options.capture === true : options === true
    this.heard.push({ type, capture, listener })
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  set textContent(text: string) {
    this.childNodes = []
    if (text) this.appendChild(textPart(text))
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
  /** What goes away can't keep the keyboard. */
  removeChild(child: Part) {
    if (child.all().includes(browser.activeElement!)) Object.assign(browser, { activeElement: null })
    this.childNodes = this.childNodes.filter((one) => one !== child)
    child.parentNode = null
    return child
  }
  all(): Part[] {
    return [this, ...this.childNodes.flatMap((child) => child.all())]
  }
  focus() {
    Object.assign(browser, { activeElement: this })
  }
  /** React hears a click at the frame, on the way down and on the way up. */
  click(keys: object) {
    const event = {
      type: "click",
      target: this,
      button: 0,
      defaultPrevented: false,
      preventDefault: () => (event.defaultPrevented = true),
      ...keys,
    }
    let frame: Part = this
    while (frame.parentNode) frame = frame.parentNode
    for (const phase of [true, false]) {
      for (const { type, capture, listener } of frame.heard) if (type === "click" && capture === phase) listener(event)
    }
  }
}
const textPart = (text: string) => Object.assign(new Part("#text"), { nodeType: 3, nodeValue: text })
Object.assign(browser, { createElement: (type: string) => new Part(type.toUpperCase()), createTextNode: textPart })

/** What a screen reader says. */
const nameOf = (part: Part): string =>
  part.nodeValue ?? part.attributes.get("aria-label") ?? part.childNodes.map(nameOf).join(" ")
const classesOf = (part: Part) => part.attributes.get("class")!.split(" ")

const office = { id: "a1", email: "office@example.ph", role: "admin", municipality: null as string | null }
const luna = { ...office, id: "m1", role: "municipal_admin", municipality: "Luna" }

const answer = (applications: WaitsResponse["applications"]): WaitsResponse => ({
  checkedAt: "2026-12-30T02:00:00Z",
  municipality: null,
  applications,
  officePhone: { townsWithout: [] },
  emergencyPhones: null,
})
const waiting = (count: number) => answer({ count, oldestAt: "2026-12-22T02:00:00Z" })

/** The row at this address, on a page that is built anew for another path, as the frame around all pages does it. */
async function rowAt(
  t: TestContext,
  path: string,
  { user = office, waits }: { user?: typeof office; waits?: WaitsResponse } = {},
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify(user) },
    configurable: true,
  })
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}))
  const { createRoot } = await import("react-dom/client")
  // The sign-in has a clock that would keep the test waiting.
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const { PeopleTabs } = await import("./people-tabs")
  const { AuthProvider } = await import("../lib/auth-context")

  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  if (waits) client.setQueryData(WAITS_QUERY.queryKey, waits)
  const at = memoryLocation({ path, record: true })
  let loading = false
  const Pages = () => {
    const [page] = useLocation()
    return loading || page === "/fleet" ? null : createElement("main", { key: page }, createElement(PeopleTabs))
  }
  Object.assign(browser, { activeElement: null })
  const frame = new Part("DIV")
  const root = createRoot(frame as unknown as Element)
  const show = () =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            AuthProvider,
            null,
            createElement(Router, { hook: at.hook, searchHook: at.searchHook }, createElement(Pages)),
          ),
        ),
      ),
    )
  await show()
  t.after(async () => {
    await act(async () => root.unmount())
    client.clear()
  })

  const links = () => frame.all().filter(({ nodeName }) => nodeName === "A")
  return {
    links,
    list: () => frame.all().find(({ nodeName }) => nodeName === "UL")!,
    row: () => frame.all().find(({ nodeName }) => nodeName === "NAV")!,
    names: () => links().map(nameOf),
    current: () =>
      links()
        .filter((link) => link.attributes.get("aria-current") === "page")
        .map(nameOf),
    /** With the mouse or with Enter: the keyboard stands on the link then. */
    press: async (word: string, keys = {}) => {
      const link = links().find((one) => nameOf(one).startsWith(word))!
      link.focus()
      await act(async () => link.click(keys))
    },
    /** Another page is shown, from the menu or with the Back of the browser. */
    go: (to: string) => act(async () => at.navigate(to)),
    /** The file of the next page is still on its way. */
    loads: () => void (loading = true),
    loaded: async () => {
      loading = false
      await show()
    },
    history: () => at.history,
    focused: () => browser.activeElement && nameOf(browser.activeElement),
  }
}

test("the province has three tabs, a town only the two about drivers", async (t) => {
  const tabsOf = async (user: typeof office) =>
    (await rowAt(t, "/drivers", { user })).links().map((link) => [nameOf(link), link.attributes.get("href")])
  const drivers = [
    ["Drivers", "/drivers"],
    ["New drivers", "/drivers?tab=applications"],
  ]
  assert.deepEqual(await tabsOf(office), [...drivers, ["All accounts", "/users"]])
  assert.deepEqual(await tabsOf(luna), drivers)
  assert.equal((await rowAt(t, "/drivers")).row().attributes.get("aria-label"), "People")
})

test("at every address of these pages exactly one tab is the current one", async (t) => {
  for (const [address, word] of [
    ["/drivers", "Drivers"],
    ["/drivers?tab=applications", "New drivers"],
    ["/drivers?tab=applications&status=rejected", "New drivers"],
    ["/drivers?tab=something", "Drivers"],
    ["/users", "All accounts"],
  ] as const) {
    assert.deepEqual((await rowAt(t, address)).current(), [word], address)
  }
})

test("New drivers has the number of the menu on every tab, and says it in words; without one there is no 0", async (t) => {
  for (const address of ["/drivers", "/drivers?tab=applications", "/users"]) {
    const { names } = await rowAt(t, address, { waits: waiting(3) })
    assert.deepEqual(names(), ["Drivers", "New drivers 3 new drivers wait for your yes", "All accounts"], address)
  }
  const nameWith = async (waits?: WaitsResponse) => (await rowAt(t, "/drivers", { waits })).names()[1]
  assert.equal(await nameWith(waiting(1)), "New drivers 1 new driver waits for your yes")
  assert.equal(await nameWith(waiting(0)), "New drivers", "nobody waits")
  assert.equal(await nameWith(answer(null)), "New drivers", "it could not be checked")
  assert.equal(await nameWith(), "New drivers", "no answer yet")
})

test("after a press the keyboard stands on the tab that is shown now, also when its page is built anew", async (t) => {
  const { press, focused, current } = await rowAt(t, "/drivers")
  for (const word of ["New drivers", "All accounts", "New drivers", "Drivers", "All accounts", "Drivers"]) {
    await press(word)
    assert.deepEqual([focused(), current()], [word, [word]])
  }
})

test("only a press does that, and only once: the menu and Back leave the keyboard alone", async (t) => {
  const { press, go, focused } = await rowAt(t, "/drivers")
  await go("/users")
  assert.equal(focused(), null)
  await go("/drivers")
  await press("All accounts")
  await go("/drivers")
  await go("/users")
  assert.equal(focused(), null, "the press from before does not count again")

  await press("All accounts")
  await go("/fleet")
  await go("/users")
  assert.equal(focused(), null, "nor one that changed nothing")

  await go("/drivers")
  await press("All accounts", { ctrlKey: true })
  await go("/users")
  assert.equal(focused(), null, "nor one that opened another window")
})

test("whoever goes on with the keyboard while the page loads is not called back", async (t) => {
  const { press, loads, loaded, focused, current } = await rowAt(t, "/drivers")
  loads()
  await press("All accounts")
  assert.equal(focused(), null)
  await loaded()
  assert.equal(focused(), "All accounts")

  loads()
  await press("Drivers")
  const menu = new Part("A")
  menu.setAttribute("aria-label", "Map")
  menu.focus()
  await loaded()
  assert.deepEqual([focused(), current()], ["Map", ["Drivers"]])
})

test("a press on the current tab shows again what it shows normally, and Back does not become longer", async (t) => {
  const { press, history } = await rowAt(t, "/drivers?tab=applications&status=rejected")
  await press("New drivers")
  assert.deepEqual(history(), ["/drivers?tab=applications"])
  await press("Drivers")
  await press("All accounts")
  await press("All accounts")
  assert.deepEqual(history(), ["/drivers?tab=applications", "/drivers", "/users"])
})

test("on a phone each tab is 44 px high, and a row without room goes on in the next line, not sideways", async (t) => {
  const { links, list } = await rowAt(t, "/drivers", { waits: waiting(3) })
  for (const link of links()) assert.ok(classesOf(link).includes("min-h-11"), nameOf(link))
  assert.ok(classesOf(list()).includes("flex-wrap"))
})

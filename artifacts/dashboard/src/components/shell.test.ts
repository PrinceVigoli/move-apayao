import { elementsIn } from "../test-support/render"
import { run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetAdminWaitsQueryKey, getListActiveSosQueryKey, type AdminSos, type WaitsResponse } from "@workspace/api-client-react"
import { menuNumbers } from "@/lib/what-waits"
import { navPathsFor } from "../lib/admin-access"
import { menuFor } from "../lib/nav"

Object.assign(tab, { location: { hostname: "admin.example.ph" } })

const sos = (id: number, status: AdminSos["status"]) => ({
  id,
  status,
  createdAt: "2026-12-28T04:00:00.000Z",
  driver: { name: "Wilma Accad" },
  plate: null,
  acknowledgedBy: null,
  cancelledByReporter: false,
})

/** What waits in the drawing. */
const DRAWN: WaitsResponse = {
  checkedAt: "2026-12-28T04:00:00Z",
  municipality: null,
  reports: { count: 2, oldestAt: "2026-12-28T01:07:00Z", fromPassengers: 2, fromDrivers: 0 },
  rides: { count: 1, oldestAt: "2026-12-28T02:45:00Z", oldest: { kind: "trip", id: 409, status: "in_progress" } },
  applications: { count: 3, oldestAt: "2026-12-22T02:00:00Z" },
  deletions: { count: 2, oldestAt: "2026-12-22T02:00:00Z" },
  feedback: { count: 2, oldestAt: "2026-12-27T02:00:00Z", fromPassengers: 2, fromDrivers: 0 },
  trackers: { count: 0, oldestAt: null },
  officePhone: { townsWithout: [] },
  emergencyPhones: null,
}

/** Something of the page as the given account sees it, with what was read from the server. */
async function markupFor(
  t: TestContext,
  user: Record<string, unknown>,
  node: ReactNode,
  alerts: ReturnType<typeof sos>[] = [],
  waits?: WaitsResponse,
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => JSON.stringify(user) }, configurable: true })
  const { AuthProvider } = await import("../lib/auth-context")
  const { TooltipProvider } = await import("./ui/tooltip")
  const client = new QueryClient()
  t.after(() => client.clear())
  client.setQueryData(getListActiveSosQueryKey(), { items: alerts, serverTime: new Date().toISOString() })
  if (waits) client.setQueryData(getGetAdminWaitsQueryKey(), waits)
  const page = createElement(Router, { ssrPath: "/drivers" }, node)
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(TooltipProvider, null, page))),
  )
}

/** The frame around every page. */
async function frameFor(t: TestContext, user: Record<string, unknown>, alerts?: ReturnType<typeof sos>[], waits?: WaitsResponse) {
  const { Shell } = await import("./shell")
  return markupFor(t, user, createElement(Shell, null, "The page"), alerts, waits)
}

const luna = { id: "m1", email: "luna@example.ph", role: "municipal_admin", municipality: "Luna" }
const office = { id: "a1", email: "office@example.ph", role: "admin", municipality: null }
const developer = { id: "d1", email: "developer@example.ph", role: "developer", municipality: null }
const classesOf = (html: string, tag: RegExp) => (html.match(tag)?.[0].match(/class="([^"]*)"/)?.[1] ?? "").split(" ")

interface Tag {
  name: string
  attributes: Record<string, string>
  children: (Tag | string)[]
}

/** The elements in markup that React wrote. */
function read(html: string): Tag {
  const top: Tag = { name: "", attributes: {}, children: [] }
  const open = [top]
  for (const [, end, name = "", attributes = "", text] of html.matchAll(/<(\/?)([\w-]+)([^>]*)>|([^<]+)/g)) {
    const around = open.at(-1)!
    if (text) around.children.push(text)
    else if (end) open.pop()
    else {
      const pairs = [...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])
      const tag: Tag = { name, attributes: Object.fromEntries(pairs), children: [] }
      around.children.push(tag)
      if (!attributes.endsWith("/")) open.push(tag)
    }
  }
  return top
}
const tagsIn = (tag: Tag): Tag[] => tag.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...tagsIn(child)]))
const wordsIn = (part: Tag | string): string => (typeof part === "string" ? part : part.children.map(wordsIn).join(""))

/** The lines of the menu: links, and the button "More". */
const linesOf = (html: string) =>
  tagsIn(tagsIn(read(html)).find(({ name }) => name === "nav")!).filter(({ name }) => name === "a" || name === "button")
const numberOf = (line: Tag) => tagsIn(line).find(({ attributes }) => attributes.role === "img")
const wordOf = (line: Tag) => wordsIn({ ...line, children: line.children.filter((child) => child !== numberOf(line)) })

/** The frame with its hooks, at an address that can change. */
async function openShell(t: TestContext, user: Record<string, unknown>, path = "/office-phone") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => JSON.stringify(user) }, configurable: true })
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}))
  const { Shell } = await import("./shell")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient()
  const { hook, searchHook, navigate } = memoryLocation({ path })
  const shell = await run(
    () => Shell({ children: "The page" }),
    (node) =>
      createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { hook, searchHook }, node))),
  )
  return {
    client,
    parts: () => elementsIn(shell.tree()),
    navigate: (to: string) => act(async () => navigate(to)),
    end: async () => {
      await shell.end()
      client.clear()
    },
  }
}

/** What the frame draws at first, and what it asks the server itself. */
async function runShell(...account: Parameters<typeof openShell>) {
  const { client, parts: drawn, end } = await openShell(...account)
  const parts = drawn()
  const asks = client.getQueryCache().getAll().filter(({ state }) => state.fetchStatus === "fetching").map(({ queryKey }) => queryKey[0])
  await end()
  return { parts, asks }
}

/** The keys of the guard around the pages and of the bar: a new key means that both begin anew. */
async function keysFor(...account: Parameters<typeof runShell>) {
  const { PageGuard } = await import("./page-guard")
  const { SosBanner } = await import("./sos-banner")
  const { parts } = await runShell(...account)
  const guard = parts.find((el) => el.type === PageGuard)!
  const bar = parts.find((el) => el.type === SosBanner)!
  assert.ok(!elementsIn(guard).includes(bar), "a lost page must not take the alarm with it")
  return { page: guard.key, bar: bar.key }
}

test("nobody sees what the person before typed: pages and bar begin anew for another account, role or town", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const first = await keysFor(t, luna)
  assert.deepEqual(await keysFor(t, { ...luna, fullName: "Read again" }), first)
  for (const other of [{ id: "m2" }, { role: "admin" }, { municipality: "Flora" }]) {
    const now = await keysFor(t, { ...luna, ...other })
    assert.notEqual(now.page, first.page, JSON.stringify(other))
    assert.notEqual(now.bar, first.bar, JSON.stringify(other))
  }
  const elsewhere = await keysFor(t, luna, "/drivers")
  assert.notEqual(elsewhere.page, first.page, "a page that was lost must not block the next one")
  assert.equal(elsewhere.bar, first.bar, "the bar must not forget for which SOS it has rung")
})

type Press = (event: object) => void

test("the second half of a double click presses nothing on the list that has just come, and the menu and the SOS bar are not held", async (t) => {
  const { SidebarBody } = await import("./shell")
  const { SosBanner } = await import("./sos-banner")
  const frame = await openShell(t, office, "/incidents")
  t.after(frame.end)
  const content = () => frame.parts().find((el) => el.props.onPointerDownCapture !== undefined)!
  const inside = elementsIn(content()).map((el) => el.type)
  assert.ok(!inside.includes(SidebarBody as never) && !inside.includes(SosBanner as never))
  /** A press with the mouse, and whether it was stopped. */
  const press = (clientX: number, clientY: number) => {
    let stopped = 0
    const stop = { preventDefault: () => void stopped++, stopPropagation() {} }
    ;(content().props.onPointerDownCapture as Press)({ timeStamp: performance.now(), clientX, clientY, ...stop })
    ;(content().props.onClickCapture as Press)({ detail: 1, ...stop })
    return stopped > 0
  }
  assert.deepEqual([press(1270, 280), press(1270, 280)], [false, false], "nothing has changed")
  // "Read" in the yellow box: the same page, only another list of it.
  await frame.navigate("/incidents?status=open")
  assert.deepEqual([press(1272, 281), press(700, 500)], [true, false])
  await frame.navigate("/drivers?tab=applications")
  assert.equal(press(702, 498), true)
})

test("a press in the menu starts at the top, also when the page is open already with another list of it", async (t) => {
  const { SidebarBody } = await import("./shell")
  const tops: unknown[] = []
  Object.assign(tab, { scrollTo: (...to: unknown[]) => void tops.push(to) })
  t.after(() => Object.assign(tab, { scrollTo: undefined }))
  const frame = await openShell(t, office, "/incidents?status=open")
  t.after(frame.end)
  const menus = frame.parts().filter((el) => el.type === SidebarBody)
  assert.equal(menus.length, 2, "beside the page, and in the drawer of a phone")
  tops.length = 0
  for (const { props } of menus) await act(async () => (props.onNavigate as () => void)())
  assert.deepEqual(tops, [[0, 0], [0, 0]])
  // A filter of the page itself does not jump.
  await frame.navigate("/incidents?status=resolved")
  assert.equal(tops.length, 2)
})

test("the menu of a phone is closed without a choice: the keyboard is on its button again", async (t) => {
  const { SheetContent } = await import("./ui/sheet")
  const frame = await openShell(t, office)
  t.after(frame.end)
  let focused = 0
  const button = Object.assign(new HTMLElement(), { isConnected: true, focus: () => void focused++ })
  const opens = frame.parts().find((el) => el.props["aria-label"] === "Open menu")!
  await act(async () => (opens.props.onClick as Press)({ currentTarget: button }))
  let isHeld = false
  const drawer = frame.parts().find((el) => el.type === SheetContent)!
  ;(drawer.props.onCloseAutoFocus as Press)({ preventDefault: () => (isHeld = true) })
  assert.deepEqual([isHeld, focused], [true, 1])
})

test("signing out leaves the page too: the button is marked, so that typed words are asked about", async (t) => {
  assert.match(await frameFor(t, luna), /<button[^>]*data-leaves-page[^>]*aria-label="Sign out"|<button[^>]*aria-label="Sign out"[^>]*data-leaves-page/)
})

test("a town admin reads what the account is for, and has a short menu in the words of a town", async (t) => {
  const html = await frameFor(t, luna)
  assert.match(html, /This account is for this town only: its drivers, places and phone numbers\./)
  assert.deepEqual(linesOf(html).map(wordOf), ["Overview", "SOS", "Map", "SOS history", "Drivers", "Places", "Office phone", "Files to download", "Help"])
})

test("the groups of the menu have headings in normal letters; the one page of a developer needs none, and no More", async (t) => {
  const headingsOf = (html: string) => {
    const tags = tagsIn(read(html))
    const headings = tags.filter(({ attributes }) => attributes.role === "group").map(({ attributes }) => attributes["aria-labelledby"])
    return tags.filter(({ attributes }) => attributes.id && headings.includes(attributes.id))
  }
  const html = await frameFor(t, office)
  assert.deepEqual(headingsOf(html).map(wordsIn), ["Every day", "The service", "Numbers"])
  for (const heading of headingsOf(html)) assert.doesNotMatch(heading.attributes.class!, /uppercase|tracking-/)

  const alone = await frameFor(t, developer)
  assert.deepEqual([headingsOf(alone), linesOf(alone).map(wordOf)], [[], ["GIS intelligence"]])
})

test("under the name MOVE Apayao stands nothing", async (t) => {
  assert.doesNotMatch(await frameFor(t, office), /Admin dashboard/)
})

test("the menu carries the numbers of the drawing, and says what each one counts", async (t) => {
  const colourOf = ({ attributes }: Tag) => {
    const classes = attributes.class!.split(" ")
    if (classes.includes("bg-destructive-strong") && classes.includes("text-white")) return "red"
    const yellow = classes.includes("bg-sidebar-primary") && classes.includes("text-sidebar-primary-foreground")
    return yellow && !classes.some((name) => name.includes("warning")) ? "yellow" : attributes.class
  }
  const numbersOf = (html: string) =>
    linesOf(html).flatMap((line) => {
      const number = numberOf(line)
      return number ? [[wordOf(line), colourOf(number), wordsIn(number), number.attributes["aria-label"], number.attributes.title]] : []
    })
  const drawn = [
    ["SOS", "red", "1", "1 SOS not taken yet"],
    ["Rides", "yellow", "1", "1 ride has not ended"],
    ["Reports from people", "red", "2", "2 reports from passengers are open"],
    ["People", "yellow", "3", "3 new drivers wait for your yes"],
    ["More", "yellow", "4", "4 things wait here"],
  ]
  const wide = numbersOf(await frameFor(t, office, [sos(1, "open")], DRAWN))
  assert.deepEqual(wide, drawn.map((one) => [...one, one[3]]))
  assert.deepEqual(numbersOf(await frameFor(t, office)), [], "nothing is known yet, and no 0 says otherwise")

  // The narrow menu: the tooltip of the sign says it, a second one would lie on top of it.
  Object.assign(tab, { innerWidth: 1280 })
  t.after(() => Object.assign(tab, { innerWidth: undefined }))
  const narrow = numbersOf(await frameFor(t, office, [sos(1, "open")], DRAWN))
  assert.deepEqual(narrow, drawn.map((one) => [...one, undefined]))
})

test("the frame asks what waits for the province and for a town, never for a developer, and nothing about trackers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const asks = async (user: Record<string, unknown>) => (await runShell(t, user)).asks
  for (const user of [office, { ...office, role: "superadmin" }, luna]) assert.deepEqual(await asks(user), ["/api/admin/waits"], user.role)
  assert.deepEqual(await asks(developer), [])
})

test("the SOS that nobody has taken are counted in words a screen reader can read", async (t) => {
  const html = await frameFor(t, luna, [sos(1, "open"), sos(2, "open"), sos(3, "reviewing")])
  assert.match(html, /aria-label="2 SOS not taken yet"/)
  assert.match(html, /SOS 2<\/span><span class="sr-only"> not taken yet<\/span>/)
})

test("on a phone the top bar and the menu can be hit with a thumb: 44 px", async (t) => {
  const html = await frameFor(t, luna, [sos(1, "open")])
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
  assert.ok(classesOf(header, /<a[^>]*href="\/sos"[^>]*>/).includes("h-11"), "SOS")
  const menuButton = classesOf(header, /<button[^>]*aria-label="Open menu"[^>]*>/)
  assert.ok(menuButton.includes("h-11") && menuButton.includes("w-11"), "Open menu")
  const menu = html.slice(html.indexOf("<nav"), html.indexOf("</nav>"))
  assert.ok(classesOf(menu, /<a[^>]*href="\/drivers"[^>]*>/).includes("min-h-11"), "a row of the menu")
})

/** The sizes that count: none of these on a phone, and in a window of 1366 x 650 both. The last one wins. */
const PHONE: string[] = []
const WIDE = ["md:"]
const LOW = ["md:", "short:"]

const LETTERS: Record<string, { size: number; line: number }> = {
  "text-xs": { size: 12, line: 16 / 12 },
  "text-sm": { size: 14, line: 20 / 14 },
  "text-base": { size: 16, line: 24 / 16 },
}
const SIDES: Record<string, string[]> = {
  h: ["h"], size: ["h"], "min-h": ["min-h"], gap: ["gap"], "space-y": ["gap"],
  p: ["pt", "pb"], py: ["pt", "pb"], pt: ["pt"], pb: ["pb"],
  m: ["mt", "mb"], my: ["mt", "mb"], mt: ["mt"], mb: ["mb"],
}

/**
 * How high something is, in px, added up from its classes: a step of Tailwind is
 * 4 px, and every text has one line. Null when it takes no room. Fails for a size
 * that it can't read.
 */
function heightOf(part: Tag | string, modes: string[], around = { size: 16, line: 1.5 }): number | null {
  if (typeof part === "string") return around.size * around.line
  const all = (part.attributes.class ?? "").split(" ")
  const classes = ["", ...modes].flatMap((mode) =>
    all.filter((name) => name.startsWith(mode)).map((name) => name.slice(mode.length)).filter((name) => !/^[\w-]+:/.test(name)),
  )
  if (classes.some((name) => ["hidden", "sr-only", "absolute"].includes(name))) return null

  const px: Record<string, number> = {}
  let letters = around
  let line: number | undefined
  for (const name of classes) {
    const [, what, value = ""] = /^((?:min-|max-)?h|size|p[ytb]?|m[ytb]?|gap(?:-y)?|space-y)-(.+)$/.exec(name) ?? []
    if (what) {
      const size = value.startsWith("[") ? parseInt(value.slice(1)) : Number(value) * 4
      assert.ok(SIDES[what] && Number.isFinite(size), `this test can't read the size ${name}`)
      for (const side of SIDES[what]) px[side] = size
    }
    if (/^text-(\[|xs$|sm$|base$|lg$|\d?xl$)/.test(name)) {
      const own = /^text-\[(\d+)px\]$/.exec(name)
      letters = own ? { ...letters, size: Number(own[1]) } : LETTERS[name]!
      assert.ok(letters, `this test can't read the letters ${name}`)
    }
    if (name.startsWith("leading-")) line = { "leading-none": 1, "leading-tight": 1.25 }[name] ?? assert.fail(name)
    if (/^border(-[tb])?$/.test(name)) px.border = name === "border" ? 2 : 1
  }
  if (line) letters = { ...letters, line }

  const inside = part.children.map((child) => heightOf(child, modes, letters)).filter((height) => height !== null)
  const sideBySide = classes.some((name) => /^(inline-)?flex$/.test(name)) && !classes.includes("flex-col")
  const content =
    sideBySide || part.children.some((child) => typeof child === "string")
      ? Math.max(0, ...inside)
      : inside.reduce((sum, height) => sum + height, 0) + (px.gap ?? 0) * Math.max(0, inside.length - 1)
  const { h = Number(part.attributes.height ?? 0), pt = 0, pb = 0, border = 0, mt = 0, mb = 0 } = px
  return (h || Math.max(px["min-h"] ?? 0, content + pt + pb + border)) + mt + mb
}

/** The whole side bar of the province. */
async function sideBar(t: TestContext, collapsed: boolean) {
  const { SidebarBody } = await import("./shell")
  const menu = menuFor("admin", navPathsFor("admin"))
  const numbers = menuNumbers(DRAWN, { open: 1, handling: 0 })
  const props = { menu, location: "/", collapsed, numbers, envLabel: null, onToggleCollapsed: () => {} }
  return markupFor(t, office, createElement(SidebarBody, props))
}

test("a small laptop: in a window of 1366 x 650 the whole menu stands there without scrolling, wide and narrow", async (t) => {
  for (const collapsed of [false, true]) {
    const html = await sideBar(t, collapsed)
    const lines = linesOf(html)
    assert.deepEqual([lines.length, ...lines.slice(-2).map(wordOf)], [16, "More", "Help"])
    for (const line of lines) assert.equal(heightOf(line, LOW), 28, wordOf(line))
    assert.match(html, /aria-label="Sign out"/)
    const height = heightOf(read(html), LOW)!
    assert.ok(height > 16 * 28 && height <= 650, `${collapsed ? "narrow" : "wide"}: ${height} px`)
    // The narrow lines touch each other here: a number in the corner would seem to belong to the sign above.
    const besideItsSign = html.match(/short:top-1\/2 short:-translate-y-1\/2/g)?.length ?? 0
    assert.equal(besideItsSign, collapsed ? 5 : 0, "SOS, Rides, Reports, People and More")
  }
})

test("elsewhere a line has room for a thumb or for the mouse, and its words are never cut off", async (t) => {
  for (const line of linesOf(await sideBar(t, false))) {
    assert.deepEqual([heightOf(line, PHONE), heightOf(line, WIDE)], [44, 36], wordOf(line))
    assert.doesNotMatch(JSON.stringify(line), /truncate|text-ellipsis|line-clamp|whitespace-nowrap|overflow-hidden/)
  }
  for (const line of linesOf(await sideBar(t, true))) assert.equal(heightOf(line, WIDE), 40, wordOf(line))
})

test("the sizes for a low window: only with a mouse, only there, and they win over those for a wide one", async () => {
  const { compile } = await import("tailwindcss")
  const short = /^@custom-variant short .*$/m.exec(readFileSync(new URL("../index.css", import.meta.url), "utf8"))![0]
  const styles = await compile(`@theme { --spacing: 0.25rem; --breakpoint-md: 48rem; } @tailwind utilities; ${short}`)
  const css = styles.build(["short:h-7", "h-10", "md:h-9"]).replace(/\s+/g, " ")
  assert.match(css, /\.h-10 .*\.md\\:h-9 .*\.short\\:h-7 \{ @media \(min-width: 48rem\) and \(max-height: 860px\) and \(pointer: fine\)/)
})

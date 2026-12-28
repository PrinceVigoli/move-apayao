import "../test-support/render"
import { mount, page, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useListOfficePhones, useListUsers } from "@workspace/api-client-react"
import { useSosFeed } from "../components/sos-feed"
import type * as AuthContext from "./auth-context"
import type { AdminUser } from "./session"

await import("react-dom/client")

const ana: AdminUser = {
  id: "u1",
  email: "ana@x.ph",
  fullName: "Ana Cruz",
  role: "admin",
  municipality: null,
  canViewWellness: false,
}
const ben: AdminUser = { ...ana, id: "u2", email: "ben@x.ph", fullName: "Ben Uy" }

// The browser: what all its tabs share.
const USER_KEY = "moveapayao.admin.user"
let saved = new Map<string, string>()
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
})
const savedUser = () => JSON.parse(saved.get(USER_KEY) ?? "null") as AdminUser | null

// The server.
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
type Answer = Response | Promise<Response>
let asked: string[]
/** Whose cookie the browser holds; null after a sign-out. */
let cookie: AdminUser | null
/** Accounts that were switched off. */
let off: Set<string>
/** How many tokens the server gave out, and how many of them it does not take any more. */
let tokens: number
let refused: number
/** What every question gets while the server is away. */
let away: ((init: RequestInit) => Answer) | null
let answers: Record<string, () => Answer>
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const path = new URL(String(input), "https://api.example").pathname.replace("/api", "")
  asked.push(path)
  if (away) return away(init)
  if (path === "/auth/refresh") {
    return cookie && !off.has(cookie.id)
      ? json(200, { accessToken: `${cookie.id} ${++tokens}`, expiresIn: 900 })
      : json(401, { error: "Session expired, please sign in again" })
  }
  if (path === "/auth/logout") {
    cookie = null
    return new Response(null, { status: 204 })
  }
  const [, signedIn, token] = (new Headers(init.headers).get("authorization") ?? "").split(" ")
  if (!signedIn || off.has(signedIn) || Number(token) <= refused) return json(401, { error: "User not found or inactive" })
  if (path === "/auth/profile") return json(200, { user: cookie })
  return answers[path]?.() ?? json(200, { items: [], canEdit: [], for: signedIn })
}) as typeof fetch
const outages: Array<[string, () => Answer]> = [
  ["502", () => new Response("", { status: 502 })],
  ["500", () => json(500, { error: "Internal server error" })],
  ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
]
const [[, badGateway]] = outages
const never = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))

// The tab: who is signed in, two pages that read a list and never ask again by themselves, and the SOS line.
let shown: { who: string; list: string }
let auth: ReturnType<typeof AuthContext.useAuth>
type Page = "phones" | "users" | "sos line"
let goTo: (page: Page) => void
let client: QueryClient
let close: (() => Promise<void>) | undefined
let tabs = 0
async function openPage(first: Page = "phones") {
  const { AuthProvider, useAuth } = (await import(`./auth-context.tsx?tab=${++tabs}`)) as typeof AuthContext
  const listText = (list: { isError: boolean; data?: unknown }) =>
    list.isError ? "could not be loaded" : list.data ? `list for ${(list.data as { for: string }).for}` : "loading"
  function Phones() {
    shown.list = listText(useListOfficePhones())
    return null
  }
  function Users() {
    shown.list = listText(useListUsers())
    return null
  }
  function SosLine() {
    shown.list = useSosFeed({ drive: true }).health.ok ? "checks for an SOS" : "can't check"
    return null
  }
  const pages = { phones: Phones, users: Users, "sos line": SosLine }
  function App() {
    const [which, setWhich] = useState(first)
    goTo = setWhich
    auth = useAuth()
    const { user, isLoading, isAuthenticated } = auth
    shown = { who: isLoading ? "checking" : isAuthenticated ? `${user!.fullName}, ${user!.municipality ?? user!.role}` : "sign-in page", list: "" }
    return isAuthenticated && !isLoading ? createElement(pages[which]) : null
  }
  client = new QueryClient()
  close = await mount(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(App))),
  )
  await seconds(0)
}

/** Lets time pass, with everything that happens in it. */
async function seconds(count: number) {
  const step = count > 120 ? 5 : 0.5
  for (let past = 0; past <= count; past += step) {
    await act(async () => {
      mock.timers.tick(past === 0 ? 0 : step * 1000)
      for (let turn = 0; turn < 4; turn++) await new Promise(setImmediate)
    })
  }
}
const click = async (onWindow: () => void) => {
  await act(async () => onWindow())
  await seconds(0)
}
const focus = () => click(() => void tab.dispatchEvent(new Event("focus")))
const readAgain = () => click(() => void client.invalidateQueries())
/** What the browser tells every other tab when one has changed what is saved. */
const otherTabSaved = () => click(() => void tab.dispatchEvent(new Event("storage")))

beforeEach(() => {
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.parse("2026-12-28T02:00:00Z") })
  saved = new Map([[USER_KEY, JSON.stringify(ana)]])
  asked = []
  cookie = ana
  off = new Set()
  tokens = refused = 0
  away = null
  answers = {}
  shown = { who: "", list: "" }
})
for (const [what, method, limit] of [["a question", "GET", 30], ["a change", "POST", 60]] as const) {
  test(`${what} of a page that gets no answer ends after ${limit} seconds, so the page can say so`, async () => {
    await openPage()
    const { customFetch } = await import("@workspace/api-client-react")
    away = never
    let end = "waits"
    void customFetch("/api/trips", { method }).catch((error: Error) => (end = error.message))
    await seconds(limit - 1)
    assert.equal(end, "waits")
    await seconds(1)
    assert.equal(end, "Network request failed")
  })
}

test("the sign-in can't be renewed on a silent line: a question ends after its own limit, and at once when the page needs it no more", async () => {
  await openPage()
  const { customFetch } = await import("@workspace/api-client-react")
  await seconds(16 * 60)
  away = never
  const ask = (signal?: AbortSignal) => {
    const question = { end: "waits" }
    void customFetch("/api/trips", { signal }).catch((error: Error) => (question.end = error.name === "AbortError" ? "stopped" : error.message))
    return question
  }
  const first = ask()
  await seconds(12)
  assert.match(first.end, /^Could not reach the server\./)
  // The next try of the renewal may take 45 seconds. A page says after 30 that nothing came.
  const page = new AbortController()
  const [second, left] = [ask(), ask(page.signal)]
  await seconds(29)
  assert.deepEqual([second.end, left.end], ["waits", "waits"])
  page.abort()
  await seconds(0)
  assert.deepEqual([second.end, left.end], ["waits", "stopped"])
  await seconds(1)
  assert.equal(second.end, "Network request failed")
  // Nothing may be on its way when the next test begins.
  await seconds(15)
})

afterEach(async () => {
  await close?.()
  close = undefined
  client.clear()
  mock.timers.reset()
})

test("the page is loaded: the account is read once, then the page opens", async () => {
  await openPage()
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
  assert.deepEqual(asked, ["/auth/refresh", "/auth/profile", "/admin/office-phones"])
})

for (const [name, answer] of outages) {
  test(`the page is loaded while the server is away (${name}): the person stays signed in, and all of it works again without a click`, async () => {
    away = answer
    await openPage()
    assert.equal(shown.who, "Ana Cruz, admin")
    await seconds(60)
    assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "could not be loaded" })
    assert.deepEqual(savedUser(), ana)
    away = null
    await seconds(11)
    assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
  })
}

test("the page is loaded while the server is away: the SOS line says that it can't check, until the server is back", async () => {
  away = badGateway
  await openPage("sos line")
  await seconds(2)
  // Every second: with each new try the page must not look as if all was well.
  for (let s = 3; s <= 63; s++) {
    await seconds(1)
    assert.equal(shown.list, "can't check", `second ${s}`)
  }
  away = null
  await seconds(11)
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "checks for an SOS" })
})

test("the computer wakes up and its first question gets lost: the list of SOS is asked again at once, not in the next round", async () => {
  await openPage("sos line")
  // Asleep: the clock goes on and nothing runs.
  mock.timers.setTime(Date.now() + 3 * 60 * 60_000)
  asked = []
  away = (init) => {
    away = null
    return never(init)
  }
  await seconds(13)
  assert.deepEqual(asked, ["/auth/refresh", "/auth/refresh", "/admin/sos/active"])
  assert.equal(shown.list, "checks for an SOS")
})

test("a server that takes the question and says nothing does not keep the page closed", async () => {
  away = never
  await openPage()
  await seconds(4)
  assert.equal(shown.who, "checking")
  await seconds(1)
  assert.equal(shown.who, "Ana Cruz, admin")
  await seconds(60)
  assert.equal(shown.who, "Ana Cruz, admin")
  away = null
  // The question on its way is given up after 45 seconds at most, the next one is asked at most 10 seconds later.
  await seconds(56)
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
})

test("the account was given another town while the server was away: the page changes by itself", async () => {
  away = badGateway
  await openPage()
  await seconds(30)
  cookie = { ...ana, role: "municipal_admin", municipality: "Luna" }
  away = null
  await seconds(11)
  assert.deepEqual(shown, { who: "Ana Cruz, Luna", list: "list for u1" })
  assert.deepEqual(savedUser(), cookie)
})

test("the account was switched off while the server was away: the sign-in page opens by itself", async () => {
  away = badGateway
  await openPage()
  await seconds(30)
  off.add("u1")
  away = null
  await seconds(11)
  assert.equal(shown.who, "sign-in page")
  assert.equal(savedUser(), null)
})

test("the server goes away while a page is open: the next page can't be loaded, and loads without a click", async () => {
  await openPage()
  away = badGateway
  await seconds(20 * 60)
  await click(() => goTo("users"))
  await seconds(60)
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "could not be loaded" })
  away = null
  await seconds(11)
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
})

test("a list the server can't make is not asked for all the time", async () => {
  answers["/admin/office-phones"] = () => json(500, { error: "Internal server error" })
  await openPage()
  await seconds(60 * 60)
  assert.equal(shown.list, "could not be loaded")
  const questions = asked.filter((path) => path === "/admin/office-phones").length
  assert.ok(questions <= 80, `${questions} questions in an hour`)
  answers = {}
  await seconds(5 * 60)
  assert.equal(shown.list, "list for u1")
})

test("the account is switched off while a page is open: the next question ends in the sign-in page", async () => {
  await openPage()
  off.add("u1")
  await readAgain()
  await seconds(2)
  assert.equal(shown.who, "sign-in page")
  assert.equal(savedUser(), null)
})

test("the server does not take the token in memory, but the session goes on: the person stays", async () => {
  await openPage()
  await seconds(61)
  refused = tokens
  await focus()
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
  refused = tokens
  await readAgain()
  await seconds(2)
  assert.deepEqual(shown, { who: "Ana Cruz, admin", list: "list for u1" })
  assert.deepEqual(savedUser(), ana)
})

test("signed out in another tab: this tab shows the sign-in page at its next question", async () => {
  await openPage()
  saved.delete(USER_KEY)
  asked = []
  await readAgain()
  assert.equal(shown.who, "sign-in page")
  assert.deepEqual(asked.filter((path) => path.startsWith("/auth/")), [])
})

test("somebody else signed in in another tab: this tab shows that person, with nothing left from the one before", async () => {
  await openPage()
  saved.set(USER_KEY, JSON.stringify(ben))
  cookie = ben
  await readAgain()
  await seconds(2)
  assert.deepEqual(shown, { who: "Ben Uy, admin", list: "list for u2" })
  assert.deepEqual(savedUser(), ben)
})

test("another tab signs out, and somebody else signs in there: this tab shows it at once, without a question of its own", async () => {
  await openPage()
  saved.delete(USER_KEY)
  cookie = null
  await otherTabSaved()
  assert.equal(shown.who, "sign-in page")
  saved.set(USER_KEY, JSON.stringify(ben))
  cookie = ben
  await otherTabSaved()
  await seconds(1)
  assert.deepEqual(shown, { who: "Ben Uy, admin", list: "list for u2" })
})

test("a tab that was signed out does not end the session of the person who signed in in another tab", async () => {
  await openPage()
  await act(async () => void (await auth.signOut()))
  assert.equal(shown.who, "sign-in page")
  saved.set(USER_KEY, JSON.stringify(ben))
  cookie = ben
  await otherTabSaved()
  assert.equal(shown.who, "sign-in page", "it has no part in that session until it is loaded again")
  await seconds(120)
  await focus()
  assert.deepEqual(savedUser(), ben)
  assert.deepEqual(cookie, ben)
})

test("a change of the account reaches an open page when somebody comes back to it, at most once a minute", async () => {
  await openPage()
  cookie = { ...ana, canViewWellness: true }
  await seconds(30)
  await focus()
  assert.equal(auth.user?.canViewWellness, false)
  await seconds(31)
  await focus()
  assert.equal(auth.user?.canViewWellness, true)
  page.visibilityState = "hidden"
  asked = []
  await seconds(61)
  await focus()
  page.visibilityState = "visible"
  assert.deepEqual(asked.filter((path) => path === "/auth/profile"), [])
})

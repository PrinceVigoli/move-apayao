import { elementsIn } from "../test-support/render"
import { run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Route, Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"
import type { SosActionRequest } from "@/components/sos-action-dialog"
import { sendSosAction } from "../lib/sos-send"
import { SOS_NOW, aHelpNumber, anSos, takenSos } from "../test-support/sos"

const ROSA = { id: "admin-1", email: "office@example.ph", fullName: "Rosa Tamayo", role: "admin", municipality: null, canViewWellness: false }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => JSON.stringify(ROSA), setItem() {}, removeItem() {} },
})
// The seconds of the page come from here where a browser has no worker.
Object.assign(tab, {
  setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
  clearInterval: (id: NodeJS.Timeout) => clearInterval(id),
})

// The server.
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const NEVER = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
let onServer: AdminSos | null
/** What every question gets while the server is away. */
let away: ((init: RequestInit) => Response | Promise<Response>) | null
/** Questions that fail while the others work. */
let broken: string[]
let asked: string[]
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const path = new URL(String(input), "https://office.example").pathname.replace("/api", "")
  asked.push(path)
  if (away) return away(init)
  if (broken.includes(path)) return json(500, { error: "Internal server error" })
  if (path === "/auth/refresh") return json(200, { accessToken: "t", expiresIn: 900 })
  if (path === "/auth/profile") return json(200, { user: ROSA })
  if (path === "/admin/emergency-phones") return json(200, { items: [aHelpNumber("Pudtol", "police", "09170003301")], canEdit: [] })
  if (!onServer) return json(404, { error: "SOS not found" })
  if (path === "/admin/sos/7/trail") return json(200, { incidentId: 7, points: [] })
  if (path === "/admin/sos/7/acknowledge") return json(200, { sos: (onServer = takenSos()), idempotentReplay: false })
  return json(200, { sos: onServer })
}) as typeof fetch
const polls = () => asked.filter((path) => path === "/admin/sos/7").length

/** Lets time pass, with everything that happens in it. */
async function seconds(count: number) {
  for (let past = 0; past <= count; past += 0.5) {
    await act(async () => {
      mock.timers.tick(past === 0 ? 0 : 500)
      for (let turn = 0; turn < 4; turn++) await new Promise(setImmediate)
    })
  }
}

let client: QueryClient
let page: Awaited<ReturnType<typeof run>>
async function openPage() {
  const { default: SosDetailPage } = await import("./sos-detail")
  const { AuthProvider } = await import("../lib/auth-context")
  const at = memoryLocation({ path: "/sos/7" })
  const around = (node: ReactNode) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(AuthProvider, null, createElement(Router, { hook: at.hook }, createElement(Route, { path: "/sos/:id" }, node))),
    )
  const outer = await run(() => SosDetailPage(), around)
  const inner = outer.tree() as ReactElement<{ id: number }>
  await outer.end()
  page = await run(() => (inner.type as (props: { id: number }) => ReactNode)(inner.props), around)
  await seconds(0)
}
/** What a person reads at this moment. */
const text = () =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/sos/7" }, page.tree())))
    .replace(/&#x27;/g, "'")
    .replace(/<[^>]*>/g, "|")
    .replace(/\|+/g, "|")
/** The question that is open, and where it sits: another place would start it anew, without the typed words. */
async function question() {
  const { SosActionDialog } = await import("../components/sos-action-dialog")
  const parts = (page.tree() as ReactElement<{ children: ReactNode[] }>).props.children
  const at = parts.findIndex((part) => (part as ReactElement).type === SosActionDialog)
  return { at, request: (parts[at] as ReactElement<{ request: SosActionRequest | null }>).props.request }
}
async function press(action: "acknowledge" | "resolve") {
  const { SosSteps } = await import("../components/sos-steps")
  const steps = elementsIn(page.tree()).find((part) => part.type === SosSteps)!
  await act(async () => (steps.props.onAct as (next: typeof action) => void)(action))
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: SOS_NOW })
  client = new QueryClient()
  onServer = anSos()
  away = null
  broken = []
  asked = []
})
afterEach(async () => {
  await page.end()
  client.clear()
  mock.timers.reset()
})

test("the page asks every 10 seconds and shows what is new; after the end it asks no more", async () => {
  await openPage()
  assert.match(text(), /\|Nobody has taken it yet\|/)
  onServer = takenSos()
  await seconds(11)
  assert.match(text(), /\|Rosa Tamayo takes care of it\|/)
  onServer = anSos({ status: "resolved", cancelledByReporter: true, resolvedAt: "2026-12-28T10:07:15.000Z" })
  await seconds(11)
  assert.match(text(), /\|The driver ended it\|.*\|What happened\|/)
  const before = polls()
  await seconds(60)
  assert.equal(polls(), before)
})

test("a server that says nothing: the page gives up the question, says so, and works again by itself", async () => {
  await openPage()
  away = NEVER
  await seconds(27)
  assert.match(text(), /\|This page can't reach the server\. What you see is from 6:07 PM\. It tries again by itself\.\|/)
  assert.match(text(), /\|SOS from Wilma Accad\|.*\|I take it\|/, "what is known stays, and so do the buttons")
  away = null
  onServer = takenSos()
  await seconds(26)
  assert.doesNotMatch(text(), /can't reach/)
  assert.match(text(), /\|Rosa Tamayo takes care of it\|/)
})

test("the page is loaded while the server is away: it comes by itself, without jumping in between", async () => {
  away = () => new Promise((resolve) => setTimeout(() => resolve(new Response("", { status: 502 })), 3_000))
  await openPage()
  await seconds(4)
  for (let past = 4; past < 30; past++) {
    assert.match(text(), /\|This SOS could not be loaded\|/, `after ${past} seconds`)
    await seconds(1)
  }
  away = null
  await seconds(11)
  assert.match(text(), /\|SOS from Wilma Accad\|/)
  assert.doesNotMatch(text(), /could not be loaded/)
})

test("the numbers of the police come later when they could not be loaded at first", async () => {
  client.setQueryData(getListActiveSosQueryKey(), { items: [anSos()], serverTime: new Date(SOS_NOW).toISOString() })
  away = () => new Response("", { status: 502 })
  await openPage()
  assert.match(text(), /\|SOS from Wilma Accad\|.*could not be loaded\. It is tried again by itself\.\|Emergency number\|911\|/)
  away = null
  await seconds(11)
  assert.match(text(), /\|Police of Luna\|No number is saved\.\|/)
})

test("only these questions fail, for longer: they are still asked again every 10 seconds", async () => {
  broken = ["/admin/sos/7", "/admin/emergency-phones"]
  await openPage()
  await seconds(75)
  assert.match(text(), /\|This SOS could not be loaded\|/)
  broken = ["/admin/emergency-phones"]
  await seconds(11)
  assert.match(text(), /\|SOS from Wilma Accad\|.*could not be loaded\. It is tried again by itself\./)
  await seconds(75)
  broken = []
  await seconds(11)
  assert.match(text(), /\|Police of Luna\|No number is saved\.\|/)
})

test("a town that somebody chose stays while the page goes on asking", async () => {
  const { SosSteps } = await import("../components/sos-steps")
  await openPage()
  const steps = elementsIn(page.tree()).find((part) => part.type === SosSteps)!
  await act(async () => (steps.props.onTown as (town: string) => void)("Pudtol"))
  await seconds(21)
  assert.match(text(), /\|Police of Pudtol\|0917 000 3301\|/)
})

test("an open question stays open with what was typed, whatever the page learns meanwhile", async () => {
  await openPage()
  await press("resolve")
  const asking = await question()
  assert.equal(asking.request?.label, "SOS from Wilma Accad, C-trike CT-122")

  onServer = takenSos()
  await seconds(11)
  assert.deepEqual(await question(), asking)
  assert.equal((await question()).request, asking.request, "the same question, not one asked anew")
  away = NEVER
  await seconds(40)
  assert.equal((await question()).request, asking.request)
  away = null
  onServer = anSos({ status: "resolved", resolvedAt: "2026-12-28T10:08:00.000Z" })
  await seconds(26)
  assert.match(text(), /\|What happened\|/)
  assert.equal((await question()).request, asking.request)
  assert.equal((await question()).at, asking.at)
})

test("after \"I take it\" the page shows it at once, also when the next question gets no answer", async () => {
  await openPage()
  await press("acknowledge")
  assert.equal((await question()).request?.action, "acknowledge")
  const sending = sendSosAction(client, { id: 7, action: "acknowledge", me: null })
  await act(async () => {
    for (let turn = 0; turn < 4; turn++) await new Promise(setImmediate)
    away = NEVER
    await sending
  })
  await seconds(0)
  assert.match(text(), /\|Rosa Tamayo takes care of it\|.*\|Rosa Tamayo took it at 6:07 PM\.\|/)
  assert.doesNotMatch(text(), /\|I take it\|/)
})

test("an SOS that is not there: the page says so", async () => {
  onServer = null
  await openPage()
  await seconds(1)
  const { EmptyState } = await import("../components/query-state")
  const { AuthProvider } = await import("../lib/auth-context")
  const gone = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { ssrPath: "/sos/7" }, page.tree()))),
  )
  assert.match(gone, />SOS not found</)
  assert.ok(EmptyState)
})

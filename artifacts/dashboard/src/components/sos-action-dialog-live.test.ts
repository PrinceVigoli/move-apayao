import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { act, createElement, useState, type ComponentProps, type ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"
import { SOS_NOW, anSos, takenSos } from "../test-support/sos"
import type { SosActionRequest } from "./sos-action-dialog"

const { SosActionDialog, SosActionView, SosTakenView } = await import("./sos-action-dialog")
const { toast, useToast } = await import("../hooks/use-toast")

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const closed = { report: { id: 7, type: "sos", status: "resolved", resolvedAt: "2026-12-28T10:20:00.000Z", closingResult: "help_came", closingNote: "The police came." } }
let answers: Array<() => Response | Promise<Response>>
let sent: unknown[]
globalThis.fetch = (async (_: unknown, init: RequestInit = {}) => {
  sent.push(init.body ? JSON.parse(String(init.body)) : init.method)
  return answers.shift()!()
}) as typeof fetch

let client: QueryClient
/** The page that is open. */
let path: string
let open: (request: SosActionRequest | null) => void
let news: string | undefined
let dialog: Awaited<ReturnType<typeof run>>
let me: { id: string; name: string }
const inList = (...items: AdminSos[]) =>
  client.setQueryData(getListActiveSosQueryKey(), { items, serverTime: new Date(SOS_NOW).toISOString() })
const about = (id: number, action: SosActionRequest["action"]): SosActionRequest => ({ id, action, label: `SOS ${id}` })
const ask = (request: SosActionRequest) => act(async () => open(request))

beforeEach(async () => {
  answers = []
  sent = []
  path = "/"
  client = new QueryClient()
  inList(anSos(), anSos({ id: 8, driver: { ...anSos().driver, name: "Ben Agustin" } }))
  // Each test has a person of its own: what somebody typed stays for them.
  me = { id: `admin-${++people}`, name: "Rosa Tamayo" }
  await openPage()
})
let people = 0
async function openPage() {
  dialog = await run(
    () => {
      const [request, setRequest] = useState<SosActionRequest | null>(null)
      open = setRequest
      news = useToast().toasts.map((toast) => `${toast.title}. ${toast.description}`)[0]
      return SosActionDialog({ request, onClose: () => setRequest(null), me })
    },
    (node) =>
      createElement(QueryClientProvider, { client }, createElement(Router, { hook: () => [path, () => {}] }, node)),
  )
}
afterEach(async () => {
  await dialog.end()
  client.clear()
})

const isOpen = () => (dialog.tree() as ReactElement<{ open: boolean }>).props.open
const part = <P,>(type: (props: P) => unknown) => elementsIn(dialog.tree()).find((el) => el.type === type)?.props as P | undefined
const view = () => part(SosActionView)!
const taken = () => part(SosTakenView)
const type = (result: "help_came" | "driver_safe", note: string) => act(async () => view().onDraft({ result, note }))
const settle = () => act(async () => {
  for (let turn = 0; turn < 6; turn++) await new Promise(setImmediate)
})
const send = async () => {
  await act(async () => view().onSend())
  await settle()
}

test("the connection breaks while closing: what was typed stays, and the next press sends all of it", async () => {
  await ask(about(7, "resolve"))
  await type("help_came", "The police came.")
  answers = [() => Promise.reject(new TypeError("Failed to fetch")), () => json(200, closed)]
  await send()
  assert.equal(isOpen(), true)
  assert.equal(view().problem?.copy.title, "It is not sure that the SOS is closed")
  assert.deepEqual(view().draft, { result: "help_came", note: "The police came." })

  await send()
  assert.equal(isOpen(), false)
  assert.match(news!, /^The SOS is closed\./)
  assert.deepEqual(sent, Array(2).fill({ status: "resolved", closingResult: "help_came", closingNote: "The police came." }))
})

test("pressed twice, it is sent once, and the window stays until the answer is there", async () => {
  let answer!: (response: Response) => void
  answers = [() => new Promise((resolve) => (answer = resolve))]
  await ask(about(7, "acknowledge"))
  const { onSend } = view()
  await act(async () => {
    onSend()
    onSend()
  })
  assert.equal(view().sending, true)
  await act(async () => (dialog.tree() as ReactElement<{ onOpenChange: (open: boolean) => void }>).props.onOpenChange(false))
  assert.equal(isOpen(), true, "Escape does nothing while it is being sent")
  answer(json(200, { sos: takenSos(), idempotentReplay: false }))
  await settle()
  assert.deepEqual(sent, ["POST"])
  assert.equal(isOpen(), true, "now it shows the number")
  await act(async () => (dialog.tree() as ReactElement<{ onOpenChange: (open: boolean) => void }>).props.onOpenChange(false))
  assert.equal(isOpen(), false)
})

test("after \"I take it\" the window shows whom to call; a message in the corner would be gone after five seconds", async () => {
  await act(async () => void toast({ title: "Older", description: "news" }))
  await ask(about(7, "acknowledge"))
  answers = [() => json(200, { sos: takenSos(), idempotentReplay: false })]
  await send()
  assert.deepEqual(
    { title: taken()!.title, driver: taken()!.driver, phone: taken()!.phone, path: taken()!.path },
    { title: "You take care of this SOS", driver: "Wilma Accad", phone: anSos().driver.phone, path: "/sos/7" },
  )
  assert.equal(taken()!.anotherWaits, true, "Ben still waits")
  assert.equal(news, "Older. news")
  await act(async () => taken()!.onClose())
  assert.equal(isOpen(), false)
  // The next one begins with the question again.
  await ask(about(8, "acknowledge"))
  assert.equal(taken(), undefined)
  assert.equal(view().driver, "Ben Agustin")
})

test("another driver sends an SOS while the window with the number is open: the window says so", async () => {
  inList(anSos())
  await ask(about(7, "acknowledge"))
  answers = [() => json(200, { sos: takenSos(), idempotentReplay: false })]
  await send()
  assert.equal(taken()!.anotherWaits, false)
  // The bar and the pages draw their window again every second.
  await act(async () => void inList(takenSos(), anSos({ id: 9 })))
  await ask(about(7, "resolve"))
  assert.equal(view().anotherWaits, true)
})

test("a driver without a number: the question does not send anybody to a call", async () => {
  inList(anSos({ driver: { ...anSos().driver, phone: null } }))
  await ask(about(7, "acknowledge"))
  assert.equal(view().noPhone, true)
  inList(anSos())
  await ask(about(7, "acknowledge"))
  assert.equal(view().noPhone, false)
})

test("while another driver waits the question does not promise silence", async () => {
  await ask(about(7, "acknowledge"))
  assert.equal(view().anotherWaits, true)
  await act(async () => void inList(anSos(), takenSos({ id: 8 })))
  await ask(about(7, "acknowledge"))
  assert.equal(view().anotherWaits, false)
})

test("somebody else took it first: the window closes with the name", async () => {
  await ask(about(7, "acknowledge"))
  answers = [() => json(409, { error: "x", code: "SOS_ALREADY_ACKNOWLEDGED", sos: takenSos() })]
  await send()
  assert.equal(isOpen(), false)
  assert.equal(news, "Already taken. Rosa Tamayo has already taken this SOS.")
})

test("on the page of the SOS its state is news enough: no message lies over the numbers to call", async () => {
  await act(async () => void toast({ title: "Older", description: "news" }))
  const take = async (at: string, answer: Response) => {
    path = at
    await ask(about(7, "acknowledge"))
    answers = [() => answer]
    await send()
    return { open: isOpen(), news }
  }
  const yes = () => json(200, { sos: takenSos(), idempotentReplay: false })
  assert.deepEqual(await take("/sos/7", yes()), { open: false, news: "Older. news" })
  const late = await take("/sos/7", json(409, { error: "x", code: "SOS_ALREADY_ACKNOWLEDGED", sos: takenSos() }))
  assert.equal(late.open, false)
  assert.match(late.news!, /^Already taken/)
  // The page of another SOS shows nothing about this one.
  for (const at of ["/sos/70", "/sos", "/"]) assert.equal((await take(at, yes())).open, true, at)
})

test("somebody else closed it first: the typed note stays to be copied", async () => {
  await ask(about(7, "resolve"))
  await type("help_came", "The police came.")
  answers = [() => json(409, { error: "x", code: "SOS_CLOSED", report: { resolvedBy: { id: "b", name: "Ben Uy" } } })]
  await send()
  assert.equal(isOpen(), true)
  assert.deepEqual([view().problem?.again, view().draft.note], [false, "The police came."])
})

test("gone back and opened again: the words are still there, but never in another SOS", async () => {
  await ask(about(7, "resolve"))
  await type("driver_safe", "She answered the phone.")
  answers = [() => json(500, {})]
  await send()
  assert.equal(view().problem?.copy.title, "It is not sure that the SOS is closed")
  await act(async () => view().onBack())
  assert.equal(isOpen(), false)
  await ask(about(7, "resolve"))
  assert.equal(view().draft.note, "She answered the phone.")
  assert.equal(view().problem, null, "what went wrong before is no news any more")
  await ask(about(8, "resolve"))
  assert.deepEqual(view().draft, { result: null, note: "" })
  assert.equal(view().driver, "Ben Agustin")
})

test("the window sends somebody to another SOS: the words are there after the way back, until the SOS is closed", async () => {
  await ask(about(7, "resolve"))
  await type("help_came", "The police came.")
  await act(async () => view().onBack())
  await dialog.end()
  await openPage()
  await ask(about(7, "resolve"))
  assert.deepEqual(view().draft, { result: "help_came", note: "The police came." })

  const rosa = me
  me = { id: "somebody-else", name: "Ben Uy" }
  await dialog.end()
  await openPage()
  await ask(about(7, "resolve"))
  assert.deepEqual(view().draft, { result: null, note: "" }, "another person signed in")

  me = rosa
  await dialog.end()
  await openPage()
  await ask(about(7, "resolve"))
  answers = [() => json(200, closed)]
  await send()
  assert.deepEqual(sent.at(-1), { status: "resolved", closingResult: "help_came", closingNote: "The police came." })
  await ask(about(7, "resolve"))
  assert.deepEqual(view().draft, { result: null, note: "" })
})

test("a new version of the page waits for words that nobody sent, not for the window that is gone", async (t) => {
  const { typedToClose } = await import("../lib/sos-draft")
  t.mock.method(Date, "now", () => 5000)
  await ask(about(7, "resolve"))
  await type("help_came", "The police came.")
  assert.deepEqual(typedToClose.get(`${me.id} 7`), {
    draft: { result: "help_came", note: "The police came." },
    at: 5000,
  })
  const frame = elementsIn(dialog.tree()).find((el) => "data-typed-for-now" in el.props)
  assert.ok(frame && elementsIn(frame).some((el) => el.type === SosActionView), "every field of it lies inside")
})

test("the SOS leaves the list while the question is open: the question still says whose it is", async () => {
  await ask(about(7, "resolve"))
  inList()
  await settle()
  assert.equal(view().driver, "Wilma Accad")
})

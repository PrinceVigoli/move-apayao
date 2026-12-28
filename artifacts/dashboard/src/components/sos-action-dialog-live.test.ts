import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { act, createElement, useState, type ComponentProps, type ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"
import { SOS_NOW, anSos, takenSos } from "../test-support/sos"
import type { SosActionRequest } from "./sos-action-dialog"

const { SosActionDialog, SosActionView } = await import("./sos-action-dialog")
const { useToast } = await import("../hooks/use-toast")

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
let open: (request: SosActionRequest | null) => void
let news: string | undefined
let dialog: Awaited<ReturnType<typeof run>>
const inList = (...items: AdminSos[]) =>
  client.setQueryData(getListActiveSosQueryKey(), { items, serverTime: new Date(SOS_NOW).toISOString() })
const about = (id: number, action: SosActionRequest["action"]): SosActionRequest => ({ id, action, label: `SOS ${id}` })
const ask = (request: SosActionRequest) => act(async () => open(request))

beforeEach(async () => {
  answers = []
  sent = []
  client = new QueryClient()
  inList(anSos(), anSos({ id: 8, driver: { ...anSos().driver, name: "Ben Agustin" } }))
  dialog = await run(
    () => {
      const [request, setRequest] = useState<SosActionRequest | null>(null)
      open = setRequest
      news = useToast().toasts.map((toast) => `${toast.title}. ${toast.description}`)[0]
      return SosActionDialog({ request, onClose: () => setRequest(null), me: { id: "admin-1", name: "Rosa Tamayo" } })
    },
    (node) => createElement(QueryClientProvider, { client }, node),
  )
})
afterEach(async () => {
  await dialog.end()
  client.clear()
})

const isOpen = () => (dialog.tree() as ReactElement<{ open: boolean }>).props.open
const view = () => elementsIn(dialog.tree()).find((part) => part.type === SosActionView)!.props as ComponentProps<typeof SosActionView>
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
  assert.equal(view().problem?.copy.title, "Could not close the SOS")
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
  assert.equal(isOpen(), false)
  assert.deepEqual(sent, ["POST"])
})

test("somebody else took it first: the window closes with the name", async () => {
  await ask(about(7, "acknowledge"))
  answers = [() => json(409, { error: "x", code: "SOS_ALREADY_ACKNOWLEDGED", sos: takenSos() })]
  await send()
  assert.equal(isOpen(), false)
  assert.equal(news, "Already taken. Rosa Tamayo has already taken this SOS.")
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
  assert.equal(view().problem?.copy.title, "Could not close the SOS")
  await act(async () => view().onBack())
  assert.equal(isOpen(), false)
  await ask(about(7, "resolve"))
  assert.equal(view().draft.note, "She answered the phone.")
  assert.equal(view().problem, null, "what went wrong before is no news any more")
  await ask(about(8, "resolve"))
  assert.deepEqual(view().draft, { result: null, note: "" })
  assert.equal(view().driver, "Ben Agustin")
})

test("the SOS leaves the list while the question is open: the question still says whose it is", async () => {
  await ask(about(7, "resolve"))
  inList()
  await settle()
  assert.equal(view().driver, "Wilma Accad")
})

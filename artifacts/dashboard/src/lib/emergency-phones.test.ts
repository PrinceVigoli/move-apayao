import { elementsIn, textOf } from "../test-support/render"
import { run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { act, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  getListEmergencyPhonesQueryKey,
  OfficePhoneArea,
  type EmergencyPhone,
  type EmergencyPhoneKind,
  type EmergencyPhonesResponse,
} from "@workspace/api-client-react"
import {
  changedNumbers,
  emergencyBlocks,
  hasUnsavedEmergencyNumber,
  withSavedEmergencyNumber,
  type EmergencyPhoneEdits,
} from "./emergency-phones"
import { NO_EDITS, saveFailed, saved, saving, typed } from "./office-phone"
import { WAITS_QUERY } from "./waits-query"

type Area = EmergencyPhone["area"]
const NOW = new Date("2026-12-28T03:00:00Z") // 11:00 AM in Manila
const AREAS = Object.values(OfficePhoneArea)

const number = (area: Area, kind: EmergencyPhoneKind, phone: string, over: Partial<EmergencyPhone> = {}): EmergencyPhone => ({
  area,
  kind,
  phone,
  updatedAt: "2026-12-28T01:15:00Z",
  updatedByArea: "province",
  ...over,
})
const province = (...items: EmergencyPhone[]): EmergencyPhonesResponse => ({ items, canEdit: AREAS })
const luna = (...items: EmergencyPhone[]): EmergencyPhonesResponse => ({ items, canEdit: ["Luna"] })
const blockOf = (list: EmergencyPhonesResponse, area: Area, edits: EmergencyPhoneEdits = NO_EDITS) =>
  emergencyBlocks(list, edits, NOW).find((block) => block.area === area)!
const smalls = (list: EmergencyPhonesResponse, area: Area) => blockOf(list, area).fields.map((field) => field.small)

test("the province may change every area; a town its own, which comes first, and reads the others", () => {
  const all = emergencyBlocks(province(), NO_EDITS, NOW)
  assert.deepEqual(all.map((block) => block.name), [
    "Provincial numbers", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela",
  ])
  assert.ok(all.every((block) => block.canEdit))
  assert.deepEqual(emergencyBlocks(luna(), NO_EDITS, NOW).map((block) => [block.name, block.canEdit]), [
    ["Luna", true], ["Provincial numbers", false], ["Calanasan", false], ["Conner", false], ["Flora", false],
    ["Kabugao", false], ["Pudtol", false], ["Santa Marcela", false],
  ])
  assert.deepEqual(all[0]!.fields.map((field) => field.label), ["Police", "Rescue team", "Hospital"])
})

test("an empty field says which number the office gets instead", () => {
  const list = province(number("province", "police", "911"), number("Luna", "hospital", "0781234567"))
  assert.deepEqual(smalls(list, "Flora"), ["Uses the provincial number", "No number", "No number"])
  assert.deepEqual(smalls(list, "province").slice(1), ["No number", "No number"])
  assert.deepEqual(smalls(list, "Luna"), ["Uses the provincial number", "No number", "Changed today, 9:15 AM"])
})

test("a number says who changed it, or when", () => {
  const list = luna(
    number("Luna", "police", "09170002201"),
    number("Luna", "rescue", "09170002202", { updatedByArea: "Luna", updatedAt: "2026-12-20T01:15:00Z" }),
  )
  assert.deepEqual(smalls(list, "Luna").slice(0, 2), ["Changed by the provincial admin", "Changed 20 Dec 2026"])
  assert.deepEqual(blockOf(list, "Luna").fields.map((field) => field.value), ["0917 000 2201", "0917 000 2202", ""])
})

test("only what was changed is saved; an emptied field removes the number", () => {
  const list = province(number("Luna", "police", "09170002201"), number("Luna", "rescue", "09170002202"))
  let edits: EmergencyPhoneEdits = typed(NO_EDITS, "Luna/police", " 0917-000-2201 ")
  assert.deepEqual(changedNumbers(list, edits, "Luna"), [], "the same number, typed another way")
  assert.equal(hasUnsavedEmergencyNumber(list, edits), false)
  edits = typed(typed(typed(edits, "Luna/rescue", " "), "Luna/hospital", " 911 "), "Flora/police", "117")
  assert.deepEqual(changedNumbers(list, edits, "Luna"), [
    { key: "Luna/rescue", kind: "rescue", phone: null },
    { key: "Luna/hospital", kind: "hospital", phone: "911" },
  ])
  assert.equal(hasUnsavedEmergencyNumber(list, edits), true)
  assert.equal(hasUnsavedEmergencyNumber(undefined, edits), false)
})

test("what is typed stays while the list is read again", () => {
  const edits: EmergencyPhoneEdits = typed(NO_EDITS, "Luna/police", "0917 00")
  const list = province(number("Luna", "police", "09179999999", { updatedByArea: "Luna" }), number("Luna", "rescue", "117"))
  assert.deepEqual(blockOf(list, "Luna", edits).fields.map((field) => [field.value, field.changed]), [
    ["0917 00", true], ["117", false], ["", false],
  ])
})

test("Saved: until something is typed there or another admin changes the number", () => {
  const answer = number("Luna", "police", "09170002201", { updatedAt: "2026-12-28T02:59:00Z" })
  const list = withSavedEmergencyNumber(province(number("Luna", "police", "117"), number("Flora", "police", "117")), answer)!
  assert.equal(list.items.length, 2)
  const edits: EmergencyPhoneEdits = saved(saving(typed(NO_EDITS, "Luna/police", "0917 000 2201"), "Luna/police"), "Luna/police", answer.updatedAt)
  assert.equal(blockOf(list, "Luna", edits).state, "saved")
  assert.equal(blockOf(list, "Flora", edits).state, "idle")
  assert.equal(blockOf(list, "Luna", typed(edits, "Luna/hospital", "0")).state, "idle", "there is something to save again")
  assert.equal(blockOf(province(number("Luna", "police", "09171111111")), "Luna", edits).state, "idle")

  const removed: EmergencyPhone = { area: "Luna", kind: "police", phone: null, updatedAt: null, updatedByArea: null }
  const without = blockOf(withSavedEmergencyNumber(list, removed)!, "Luna", saved(typed(NO_EDITS, "Luna/police", ""), "Luna/police", null))
  assert.deepEqual([without.state, without.fields[0]!.value, without.fields[0]!.small], ["saved", "", "No number"])
})

test("one number saved and one refused: Save is there again for the refused one", () => {
  const list = province(number("Luna", "police", "117"))
  let edits: EmergencyPhoneEdits = typed(typed(NO_EDITS, "Luna/police", "117"), "Luna/rescue", "12")
  edits = saveFailed(saved(saving(edits, "Luna/rescue"), "Luna/police", "2026-12-28T01:15:00Z"), "Luna/rescue", "Enter a full number.")
  const block = blockOf(list, "Luna", edits)
  assert.deepEqual([block.state, block.changed], ["idle", true])
  assert.deepEqual(block.fields.map((field) => [field.value, field.error]), [["117", null], ["12", "Enter a full number."], ["", null]])
})

async function card(list: EmergencyPhonesResponse, edits: EmergencyPhoneEdits = NO_EDITS) {
  const { EmergencyPhonesCard } = await import("../components/emergency-phones-card")
  const calls: string[] = []
  const props = {
    list, edits, now: NOW,
    onType: (key: string, text: string) => calls.push(`type ${key} ${text}`),
    onSave: (area: string) => calls.push(`save ${area}`),
  }
  const html = renderToStaticMarkup(createElement(EmergencyPhonesCard, props)).replaceAll("&#x27;", "'")
  const forms = elementsIn(EmergencyPhonesCard(props)).filter((element) => element.type === "form")
  const submit = (form: (typeof forms)[number]) => (form.props.onSubmit as (event: unknown) => void)({ preventDefault() {} })
  return { html, forms, submit, calls }
}

test("the card: three labelled fields and one Save for each area, each error under its field", async () => {
  const edits: EmergencyPhoneEdits = saveFailed(typed(NO_EDITS, "Santa Marcela/rescue", "12"), "Santa Marcela/rescue", "Enter a full number.")
  const { html, forms, submit, calls } = await card(province(number("province", "police", "911")), edits)
  assert.match(html, /The office sees these numbers on the page of an SOS\. 911 is always there\./)
  assert.equal(forms.length, 8)
  const ids = [...html.matchAll(/<input[^>]* id="([^"]+)"/g)].map((match) => match[1]!)
  assert.equal(new Set(ids).size, 24)
  for (const id of ids) {
    assert.match(id, /^[\w-]+$/, "no spaces: aria-describedby is a list of ids")
    assert.ok(html.includes(`for="${id}"`), `label for ${id}`)
  }
  for (const match of html.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g)) {
    for (const id of match[1]!.split(" ")) assert.ok(html.includes(`id="${id}"`), id)
  }
  assert.match(html, />Rescue team<span class="sr-only"> of Santa Marcela<\/span>/)
  assert.match(html, />Police<span class="sr-only"> of the province<\/span>/)
  assert.match(html, /<input[^>]*aria-invalid="true"[^>]*value="12"|<input[^>]*value="12"[^>]*aria-invalid="true"/)
  assert.match(html, /role="alert"[^>]*>Enter a full number\.</)
  assert.match(html, /Save<span class="sr-only"> the numbers of Santa Marcela<\/span>/)

  submit(forms[AREAS.indexOf("Luna")]!)
  submit(forms[AREAS.indexOf("Santa Marcela")]!)
  assert.deepEqual(calls, ["save Santa Marcela"], "nothing is sent where nothing changed, also with the Enter key")
})

test("while an area is saved its fields wait and a second press sends nothing; then it says Saved", async () => {
  const list = province(number("Luna", "police", "117"))
  const busy = await card(list, saving(typed(NO_EDITS, "Luna/police", "118"), "Luna/police"))
  const form = busy.forms[AREAS.indexOf("Luna")]!
  assert.match(textOf(form), /Saving…/)
  assert.equal(elementsIn(form).filter((element) => element.props.readOnly === true).length, 3)
  busy.submit(form)
  assert.deepEqual(busy.calls, [])
  const done = await card(list, saved(NO_EDITS, "Luna/police", "2026-12-28T01:15:00Z") as EmergencyPhoneEdits)
  assert.match(textOf(done.forms[AREAS.indexOf("Luna")]!), /Saved/)
})

test("a town admin changes the own town and only reads the others", async () => {
  const { html, forms } = await card(luna(number("province", "police", "911"), number("Flora", "hospital", "0781234567")))
  assert.equal(forms.length, 1)
  assert.equal(html.split("<input").length - 1, 3)
  assert.equal(html.split("<button").length - 1, 1)
  const others = html.slice(html.indexOf("</form>"))
  assert.match(others, /Flora<\/h3>.*Police<\/dt><dd[^>]*>Uses the provincial number<\/dd>.*Hospital<\/dt><dd[^>]*>078 123 4567<\/dd>/)
})

// --- the page itself, with a server ---

let asked: string[]
let numbers: EmergencyPhone[]
let list: () => Response | Promise<Response>
let answer: (area: Area, kind: EmergencyPhoneKind, phone: string | null) => Response | Promise<Response>
let client: QueryClient
let closePage: (() => Promise<void>) | undefined
const keep = (area: Area, kind: EmergencyPhoneKind, phone: string | null) => {
  const row = number(area, kind, phone!, { updatedAt: "2026-12-28T02:59:00.000Z" })
  numbers = [...numbers.filter((item) => item.area !== area || item.kind !== kind), row]
  return Response.json(row)
}
const refuse = () =>
  Response.json({ error: "Enter a full number.", code: "EMERGENCY_PHONE_INVALID" }, { status: 400 })

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://x")
  const method = (init?.method ?? "GET").toUpperCase()
  if (method === "GET") {
    if (pathname === "/api/admin/emergency-phones") return list()
    return Response.json({ items: AREAS.map((area) => ({ area, phone: null, updatedAt: null, updatedByArea: null })), canEdit: AREAS })
  }
  const [, area, kind] = /^\/api\/admin\/emergency-phones\/([^/]+)\/(\w+)$/.exec(pathname)!
  const { phone } = JSON.parse(String(init!.body)) as { phone: string | null }
  asked.push(`${decodeURIComponent(area!)} ${kind} ${phone}`)
  return answer(decodeURIComponent(area!) as Area, kind as EmergencyPhoneKind, phone)
}) as typeof fetch

beforeEach(() => {
  asked = []
  numbers = []
  list = () => Response.json({ items: numbers, canEdit: AREAS })
  answer = keep
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  client.setQueryData(WAITS_QUERY.queryKey, {})
})
afterEach(async () => {
  await closePage?.()
  closePage = undefined
  client.clear()
})

/** Time for an answer to come and for the page to show it: React Query tells the page with a timer. */
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })

async function openPage() {
  const { default: Page } = await import("../pages/office-phone")
  const { EmergencyPhonesCard } = await import("../components/emergency-phones-card")
  const view = await run(
    () => Page(),
    (node) => createElement(QueryClientProvider, { client }, createElement(Router, { hook: () => ["/office-phone", () => {}], searchHook: () => "" }, node)),
  )
  closePage = view.end
  await settle()
  type CardProps = Parameters<typeof EmergencyPhonesCard>[0]
  const props = () => elementsIn(view.tree()).find((element) => element.type === EmergencyPhonesCard)!.props as unknown as CardProps
  const trouble = () => elementsIn(view.tree()).filter((element) => element.props.onRetry !== undefined)
  return {
    trouble: () => trouble().map((element) => element.props.title),
    tryAgain: () => act(async () => void (trouble()[0]!.props.onRetry as () => unknown)()),
    status: () => textOf(elementsIn(view.tree()).find((element) => element.props.role === "status")),
    type: (key: Parameters<CardProps["onType"]>[0], text: string) => act(async () => props().onType(key, text)),
    save: (area: Area) => act(async () => props().onSave(area)),
    fields: (area: Area) => blockOf(props().list, area, props().edits),
    asksBeforeLeaving: () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    /** The first page has a line for the numbers that are missing. */
    whatWaitsIsAskedAgain: () => client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated,
  }
}

test("on the page: all changed numbers of an area are saved with one press; the refused one stays with its reason", async () => {
  const page = await openPage()
  assert.equal(page.asksBeforeLeaving(), false)
  await page.type("Luna/police", "0917 000 2201")
  await page.type("Luna/rescue", "12")
  await page.type("Flora/police", "117")
  assert.equal(page.asksBeforeLeaving(), true)
  answer = (area, kind, phone) => (kind === "rescue" ? refuse() : keep(area, kind, "09170002201"))
  await page.save("Luna")
  await settle()
  assert.deepEqual(asked, ["Luna police 0917 000 2201", "Luna rescue 12"])
  assert.deepEqual(page.fields("Luna").fields.map(({ value, error }) => [value, error]), [
    ["0917 000 2201", null], ["12", "Enter a full number."], ["", null],
  ])
  assert.equal(page.fields("Flora").fields[0]!.value, "117", "what is typed for another town stays")
  assert.equal(page.whatWaitsIsAskedAgain(), true)

  answer = keep
  await page.type("Luna/rescue", "117")
  await page.save("Luna")
  await settle()
  assert.deepEqual(asked.slice(2), ["Luna rescue 117"], "the saved one is not sent again")
  assert.equal(page.fields("Luna").state, "saved")
  assert.equal(page.status(), "The numbers of Luna are saved.")
  assert.equal(page.asksBeforeLeaving(), true, "Flora is not saved yet")
  await page.type("Flora/police", "")
  assert.equal(page.asksBeforeLeaving(), false)
})

test("on the page: a list that was asked for before the save does not bring the old number back", async () => {
  numbers = [number("Luna", "police", "117")]
  const page = await openPage()
  await page.type("Luna/police", "118")
  await page.type("Luna/rescue", "119")
  const [now, old] = [list, list()]
  let oldListArrives = () => {}
  list = () => new Promise((resolve) => (oldListArrives = () => resolve(old)))
  void client.invalidateQueries({ queryKey: getListEmergencyPhonesQueryKey() })
  await settle()
  list = now
  let secondIsSaved = () => {}
  answer = (area, kind, phone) =>
    kind === "police" ? keep(area, kind, phone) : new Promise((resolve) => (secondIsSaved = () => resolve(keep(area, kind, phone))))
  await page.save("Luna")
  await settle()
  oldListArrives()
  await settle()
  assert.deepEqual([page.fields("Luna").fields[0]!.value, page.fields("Luna").state], ["118", "saving"])
  secondIsSaved()
  await settle()
  assert.deepEqual(page.fields("Luna").fields.map((field) => field.value), ["118", "119", ""])
  assert.equal(page.fields("Luna").state, "saved")
})

test("on the page: no answer to a save keeps what was typed and says so", async () => {
  const page = await openPage()
  await page.type("Luna/police", "118")
  answer = () => Promise.reject(new TypeError("Failed to fetch"))
  await page.save("Luna")
  await settle()
  const [police] = page.fields("Luna").fields
  assert.deepEqual([police!.value, police!.error], ["118", "It is not sure that the number was saved. Check your connection and save again."])
  assert.equal(page.fields("Luna").state, "idle")
  assert.equal(page.whatWaitsIsAskedAgain(), true, "it may be saved")
})

test("on the page: numbers that did not load say so, also while they are asked for again; old ones stay and say it too", async () => {
  numbers = [number("Luna", "police", "117")]
  list = () => new Response("", { status: 502 })
  const page = await openPage()
  const title = "The numbers of the police, the rescue team and the hospital could not be loaded"
  assert.deepEqual(page.trouble(), [title])
  let arrive = (_: Response) => {}
  list = () => new Promise((resolve) => (arrive = resolve))
  await page.tryAgain()
  await settle()
  assert.deepEqual(page.trouble(), [title])
  await act(async () => arrive(Response.json({ items: numbers, canEdit: AREAS })))
  await settle()
  assert.deepEqual(page.trouble(), [])

  await page.type("Luna/rescue", "118")
  list = () => new Response("", { status: 502 })
  await act(async () => void client.invalidateQueries({ queryKey: getListEmergencyPhonesQueryKey() }))
  await settle()
  assert.deepEqual(page.trouble(), ["The numbers are not up to date"])
  assert.deepEqual(page.fields("Luna").fields.map((field) => field.value), ["117", "118", ""])
})

test("the page: two cards; one that could not be loaded does not hide the other", async () => {
  const { default: Page } = await import("../pages/office-phone")
  const render = () =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/office-phone" }, createElement(Page)))).replaceAll("&#x27;", "'")
  assert.match(render(), /Loading the numbers of the police, the rescue team and the hospital/)
  client.setQueryData(getListEmergencyPhonesQueryKey(), province(number("Luna", "police", "117")))
  const html = render()
  assert.match(html, /<h1[^>]*>Office phone<\/h1>/)
  assert.match(html, /Loading the office phone numbers/)
  assert.match(html, /<h2[^>]*>Police, rescue team and hospital<\/h2>/)
  assert.match(html, /value="117"/)
})

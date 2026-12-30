import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { act, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListOfficePhonesQueryKey, OfficePhoneArea, type OfficePhone, type OfficePhonesResponse } from "@workspace/api-client-react"
import {
  NO_EDITS,
  SAVE_FAILED_TEXT,
  cardText,
  hasUnsavedNumber,
  officePhoneRows,
  phoneToSend,
  saveErrorText,
  saveFailed,
  saved,
  saving,
  spacedPhone,
  typed,
  withSavedRow,
} from "./office-phone"
import { WAITS_QUERY } from "./waits-query"

const NOW = new Date("2026-12-24T03:00:00Z") // 11:00 AM in Manila
const AREAS = Object.values(OfficePhoneArea)

const row = (area: OfficePhone["area"], phone: string | null = null, over: Partial<OfficePhone> = {}): OfficePhone => ({
  area,
  phone,
  updatedAt: phone ? "2026-12-24T01:15:00Z" : null,
  updatedByArea: phone ? "province" : null,
  ...over,
})
const province = (rows: OfficePhone[] = []): OfficePhonesResponse => ({
  items: AREAS.map((area) => rows.find((r) => r.area === area) ?? row(area)),
  canEdit: AREAS,
})
const luna = (own: string | null, provincial: string | null): OfficePhonesResponse => ({
  items: [row("province", provincial), row("Luna", own, own ? { updatedByArea: "Luna" } : {})],
  canEdit: ["Luna"],
})
const rowsOf = (list: OfficePhonesResponse, edits = NO_EDITS, now = NOW) =>
  Object.fromEntries(officePhoneRows(list, edits, now).map((r) => [r.area, r]))

test("numbers are shown spaced", () => {
  for (const [stored, shown] of [
    ["09171234567", "0917 123 4567"],
    ["0781234567", "078 123 4567"],
    ["0281234567", "02 8123 4567"],
    ["021234567", "02 123 4567"],
    ["078123456", "078 123 456"],
    [null, ""],
    ["something else", "something else"],
  ] as const) assert.equal(spacedPhone(stored), shown)
})

test("the province has a row for itself and for each town; a town only its own", () => {
  assert.deepEqual(officePhoneRows(province(), NO_EDITS, NOW).map((r) => r.name), [
    "Provincial office", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela",
  ])
  assert.deepEqual(officePhoneRows(luna(null, "09170000001"), NO_EDITS, NOW).map((r) => r.name), ["Luna"])
})

test("the small line says what is used and who changed it", () => {
  const list = province([
    row("Luna", "09170000002", { updatedByArea: "Luna" }),
    row("Pudtol", "09170000003"),
    row("Flora", "09170000004", { updatedAt: "2026-12-20T01:15:00Z" }),
    // 11:30 PM on the 23rd in Manila, and 12:30 AM on the 24th, which is still the 23rd in UTC.
    row("Conner", "09170000005", { updatedAt: "2026-12-23T15:30:00Z" }),
    row("Kabugao", "09170000006", { updatedAt: "2026-12-23T16:30:00Z" }),
  ])
  const rows = rowsOf(list)
  assert.equal(rows.province!.small, "Empty")
  assert.equal(rows.Calanasan!.small, "Empty, uses provincial")
  assert.equal(rows.Luna!.small, "Changed by the Luna admin")
  assert.equal(rows.Pudtol!.small, "Changed today, 9:15 AM")
  assert.equal(rows.Flora!.small, "Changed 20 Dec 2026")
  assert.equal(rows.Conner!.small, "Changed 23 Dec 2026")
  assert.equal(rows.Kabugao!.small, "Changed today, 12:30 AM")
})

test("a town admin sees when their own number was changed, not who they are", () => {
  const own = (over: Partial<OfficePhone>) =>
    officePhoneRows({ items: [row("province"), row("Luna", "09170000002", over)], canEdit: ["Luna"] }, NO_EDITS, NOW)[0]!.small
  assert.equal(own({ updatedByArea: "Luna" }), "Changed today, 9:15 AM")
  assert.equal(own({ updatedByArea: "province" }), "Changed by the provincial admin")
})

test("Save is active only while the row holds another number", () => {
  const list = province([row("Luna", "09171234567")])
  const luna = (text: string) => rowsOf(list, typed(NO_EDITS, "Luna", text)).Luna!
  assert.deepEqual([rowsOf(list).Luna!.value, rowsOf(list).Luna!.changed], ["0917 123 4567", false])
  for (const same of ["0917 123 4567", "09171234567", " 0917-123-4567 "]) assert.equal(luna(same).changed, false, same)
  for (const other of ["0917 123 4568", "0917 123 456", "", "0917 123 4567x"]) assert.equal(luna(other).changed, true, other)
  assert.equal(rowsOf(list, typed(NO_EDITS, "Pudtol", "  ")).Pudtol!.changed, false, "still empty")
  assert.equal(luna("0917 123 4568").value, "0917 123 4568", "shown as typed")
})

test("an emptied field removes the number", () => {
  assert.equal(phoneToSend("  "), null)
  assert.equal(phoneToSend(""), null)
  assert.equal(phoneToSend(" 0917 123 4567 "), "0917 123 4567")
})

test("saving one row keeps what is typed in the others, also when the list is read again", () => {
  let list = province([row("Luna", "09171111111"), row("Flora", "09172222222")])
  let edits = typed(typed(NO_EDITS, "Luna", "0917 123 4567"), "Pudtol", "078 12")
  assert.ok(hasUnsavedNumber(list, edits))

  edits = saving(edits, "Luna")
  assert.deepEqual([rowsOf(list, edits).Luna!.state, rowsOf(list, edits).Pudtol!.state], ["saving", "idle"])
  const answer = row("Luna", "09171234567", { updatedAt: "2026-12-24T02:59:00Z" })
  list = withSavedRow(list, answer)!
  edits = saved(edits, "Luna", answer.updatedAt)
  let rows = rowsOf(list, edits)
  assert.deepEqual([rows.Luna!.value, rows.Luna!.state, rows.Luna!.changed], ["0917 123 4567", "saved", false])
  assert.deepEqual([rows.Pudtol!.value, rows.Pudtol!.changed], ["078 12", true])

  // Read again: other admins changed Flora, Pudtol and Luna meanwhile.
  list = province([row("Luna", "09179999999", { updatedAt: "2026-12-24T03:00:00Z" }), row("Flora", "09173333333"), row("Pudtol", "09174444444", { updatedByArea: "Pudtol" })])
  rows = rowsOf(list, edits)
  assert.equal(rows.Flora!.value, "0917 333 3333", "an untouched row follows the server")
  assert.deepEqual([rows.Pudtol!.value, rows.Pudtol!.small, rows.Pudtol!.changed], ["078 12", "Changed by the Pudtol admin", true])
  assert.deepEqual([rows.Luna!.value, rows.Luna!.state], ["0917 999 9999", "idle"], "not \"Saved\": this is another admin's number")
  assert.ok(hasUnsavedNumber(list, edits))
  assert.ok(!hasUnsavedNumber(list, typed(edits, "Pudtol", "0917 444 4444")))
})

test("a refused number stays in the field with the reason, until it is typed again", () => {
  const list = province([row("Luna", "09171111111")])
  const refused = saveFailed(saving(typed(NO_EDITS, "Luna", "911"), "Luna"), "Luna", "Enter a full number.")
  const { value, error, state, changed } = rowsOf(list, refused).Luna!
  assert.deepEqual({ value, error, state, changed }, { value: "911", error: "Enter a full number.", state: "idle", changed: true })
  assert.equal(rowsOf(list, refused).Pudtol!.error, null)
  assert.equal(rowsOf(list, typed(refused, "Luna", "0917")).Luna!.error, null)
})

test("a save whose answer got lost: once the list shows the number, the page no longer says it failed", () => {
  const typedIn = typed(NO_EDITS, "Luna", "0917 123 4567")
  const lost = saveFailed(saving(typedIn, "Luna"), "Luna", SAVE_FAILED_TEXT)
  assert.equal(rowsOf(province([row("Luna", "09171111111")]), lost).Luna!.error, SAVE_FAILED_TEXT)
  const { error, changed } = rowsOf(province([row("Luna", "09171234567")]), lost).Luna!
  assert.deepEqual({ error, changed }, { error: null, changed: false })
  const emptied = saveFailed(typed(NO_EDITS, "Luna", ""), "Luna", SAVE_FAILED_TEXT)
  assert.equal(rowsOf(province(), emptied).Luna!.error, null)
})

test("the reason is the server's own sentence; anything else asks to try again", () => {
  const sentence = "Enter a full number, for example 0917 123 4567 or 078 123 4567."
  assert.equal(saveErrorText({ status: 400, data: { error: sentence, code: "OFFICE_PHONE_INVALID" } }), sentence)
  assert.equal(saveErrorText({ status: 403, data: { error: "You can only change your own town's office number.", code: "OFFICE_PHONE_NOT_YOURS" } }), "You can only change your own town's office number.")
  assert.equal(saveErrorText({ status: 400, data: { error: sentence, code: "EMERGENCY_PHONE_INVALID" } }), sentence)
  assert.equal(saveErrorText({ status: 403, data: { error: "Forbidden: insufficient permissions" } }), SAVE_FAILED_TEXT)
  for (const error of [{ status: 500, data: { error: "Internal server error" } }, new TypeError("Failed to fetch"), null]) {
    assert.equal(saveErrorText(error), "It is not sure that the number was saved. Check your connection and save again.")
  }
})

test("the card's words for the province and for a town", () => {
  assert.deepEqual(cardText(province()), {
    text: "Drivers call this number from the app. A driver sees their town's number. If it is empty, they see the provincial number.",
    below: null,
  })
  const text = "Drivers of Luna call this number from the app."
  assert.deepEqual(cardText(luna(null, "09170000001")), { text, below: "If you leave it empty, drivers see the provincial number: 0917 000 0001" })
  assert.deepEqual(cardText(luna("09170000002", "09170000001")).below, "If you leave it empty, drivers see the provincial number: 0917 000 0001")
  assert.deepEqual(cardText(luna(null, null)).below, "The provincial number is empty too, so drivers get no call button.")
  // Luna has a number, so its drivers do get a call button now.
  assert.deepEqual(cardText(luna("09170000002", null)).below, "If you leave it empty, drivers get no call button: the provincial number is empty too.")
})

async function card(list: OfficePhonesResponse, edits = NO_EDITS) {
  const { OfficePhoneCard } = await import("../components/office-phone-card")
  const calls: string[] = []
  const props = {
    list, edits, now: NOW,
    onType: (area: string, text: string) => calls.push(`type ${area} ${text}`),
    onSave: (area: string) => calls.push(`save ${area}`),
  }
  const html = renderToStaticMarkup(createElement(OfficePhoneCard, props)).replaceAll("&#x27;", "'")
  const forms = elementsIn(OfficePhoneCard(props)).filter((e) => e.type === "form")
  return { html, forms, calls }
}

test("each row has a labelled field, its small line, its error and its own Save", async () => {
  const list = province([row("Luna", "09171111111")])
  const edits = saveFailed(typed(NO_EDITS, "Santa Marcela", "911"), "Santa Marcela", "Enter a full number.")
  const { html, forms, calls } = await card(list, edits)
  assert.equal(forms.length, 8)
  const ids = [...html.matchAll(/<input[^>]* id="([^"]+)"/g)].map((m) => m[1]!)
  assert.equal(new Set(ids).size, 8)
  assert.equal(html.match(/placeholder="Phone number"/g)?.length, 8)
  for (const id of ids) {
    assert.match(id, /^[\w-]+$/, "no spaces: aria-describedby is a list of ids")
    assert.ok(html.includes(`<label for="${id}"`) || html.includes(`for="${id}"`), `label for ${id}`)
  }
  for (const m of html.matchAll(/aria-describedby="([^"]+)"/g)) {
    for (const id of m[1]!.split(" ")) assert.ok(html.includes(`id="${id}"`), id)
  }
  assert.match(html, /<input[^>]*aria-invalid="true"[^>]*value="911"|<input[^>]*value="911"[^>]*aria-invalid="true"/)
  assert.match(html, /role="alert"[^>]*>Enter a full number\.</)
  assert.match(html, /Save<span class="sr-only"> the number for Santa Marcela<\/span>/)

  // A row that did not change sends nothing, also with the Enter key.
  const submit = (i: number) => (forms[i]!.props.onSubmit as (e: unknown) => void)({ preventDefault() {} })
  submit(AREAS.indexOf("Luna"))
  submit(AREAS.indexOf("Santa Marcela"))
  assert.deepEqual(calls, ["save Santa Marcela"])
})

test("while a number is saved its row waits, and then says Saved", async () => {
  const answer = row("Luna", "09171234567")
  const list = province([answer])
  const edits = saving(typed(NO_EDITS, "Luna", "0917 123 4568"), "Luna")
  const busy = await card(list, edits)
  const lunaForm = busy.forms[AREAS.indexOf("Luna")]!
  assert.match(textOf(lunaForm), /Saving…/)
  assert.match(busy.html, /<input[^>]*readOnly=""[^>]*value="0917 123 4568"/i)
  ;(lunaForm.props.onSubmit as (e: unknown) => void)({ preventDefault() {} })
  assert.deepEqual(busy.calls, [], "a second press sends nothing")
  const done = await card(list, saved(edits, "Luna", answer.updatedAt))
  assert.match(textOf(done.forms[AREAS.indexOf("Luna")]!), /Saved the number for Luna/)
})

test("a town admin gets one row and what happens when it is empty", async () => {
  const { html, forms } = await card(luna(null, "09170000001"))
  assert.equal(forms.length, 1)
  assert.match(html, /Drivers of Luna call this number from the app\./)
  assert.match(html, /If you leave it empty, drivers see the provincial number: 0917 000 0001/)
  assert.doesNotMatch(html, /Provincial office/)
})

async function page(list?: OfficePhonesResponse, search = "") {
  const { default: Page } = await import("../pages/office-phone")
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  if (list) client.setQueryData(getListOfficePhonesQueryKey(), list)
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/office-phone", ssrSearch: search }, createElement(Page))),
  )
}

test("the page shows the rows the server lets this admin change, and first that it is loading", async () => {
  const inputs = (html: string) => html.split("<input").length - 1
  assert.match(await page(), /Loading the office phone numbers/)
  assert.equal(inputs(await page()), 0)
  assert.equal(inputs(await page(province())), 8)
  assert.equal(inputs(await page(luna(null, "09170000001"))), 1)
  assert.equal((await page(province())).split("<h1").length - 1, 1)
})

test("who comes to add the number of the police finds its card on top, not the field for the drivers' calls", async () => {
  const headings = (html: string) => [...html.matchAll(/<h[12][^>]*>([^<]+)</g)].map(([, title]) => title)
  const cards = ["The number that drivers call", "Police, rescue team and hospital"]
  for (const list of [province(), undefined]) {
    assert.deepEqual(headings(await page(list)), ["Office phone", ...cards])
    assert.deepEqual(headings(await page(list, "show=emergency")), ["Office phone", ...cards.toReversed()])
  }
})

test("after a number is saved or removed the first page asks again what waits, also when no answer came", async (t) => {
  let answer = async (phone: string | null) => Response.json(row("Luna", phone))
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit = {}) =>
    init.body ? answer((JSON.parse(String(init.body)) as { phone: string | null }).phone) : Response.json({ items: [], canEdit: AREAS }))
  const { default: Page } = await import("../pages/office-phone")
  const { OfficePhoneCard } = await import("../components/office-phone-card")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  client.setQueryData(getListOfficePhonesQueryKey(), province())
  const view = await run(
    () => Page(),
    (node) => createElement(QueryClientProvider, { client }, createElement(Router, { hook: () => ["/office-phone", () => {}], searchHook: () => "" }, node)),
  )
  t.after(async () => {
    await view.end()
    client.clear()
  })
  const card = () => elementsIn(view.tree()).find((element) => element.type === OfficePhoneCard)!.props as unknown as Parameters<typeof OfficePhoneCard>[0]
  const asksAgainAfter = async (text: string) => {
    client.setQueryData(WAITS_QUERY.queryKey, {})
    await act(async () => card().onType("Luna", text))
    await act(async () => card().onSave("Luna"))
    await act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
    return client.getQueryState(WAITS_QUERY.queryKey)!.isInvalidated
  }
  assert.equal(await asksAgainAfter("0917 000 1109"), true)
  assert.equal(await asksAgainAfter(""), true)
  answer = () => Promise.reject(new TypeError("Failed to fetch"))
  assert.equal(await asksAgainAfter("0917 000 1110"), true)
})

test("the page asks before it is left with a number that is not saved", () => {
  const page = readFileSync(new URL("../pages/office-phone.tsx", import.meta.url), "utf8")
  assert.match(page, /useUnsavedChangesGuard\(/)
  assert.match(page, /aria-live="polite"/)
  // A read that began before the save must not put the old number back.
  assert.match(page, /cancelQueries\(\{ queryKey \}\)[\s\S]*changeLoaded\(/)
})

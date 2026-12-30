import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Route, Router } from "wouter"
import {
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  getListActiveSosQueryKey,
  getListEmergencyPhonesQueryKey,
  getListOfficePhonesQueryKey,
  type AdminSos,
} from "@workspace/api-client-react"
import { SOS_NOW, aHelpNumber, anSos, closedSos, fromOlderServer, takenSos } from "../test-support/sos"

const DETAIL = getGetAdminSosQueryKey(7)
const LIST = getListActiveSosQueryKey()
const EMERGENCY = getListEmergencyPhonesQueryKey()
const PROVINCE = { role: "admin" }
const LUNA = { role: "municipal_admin", municipality: "Luna" }
const NUMBERS = {
  items: [aHelpNumber("Luna", "police", "09170002201"), aHelpNumber("Pudtol", "police", "09170003301")],
  canEdit: ["province", "Luna", "Pudtol"],
}

type Prepare = (client: QueryClient) => void
const failed = (client: QueryClient, queryKey: readonly unknown[], error: Error = new Error("Failed to fetch")) =>
  client.getQueryCache().build(client, { queryKey }).setState({ status: "error", error, errorUpdateCount: 1 })
/** The bar on top has just asked for the list. The server says 6:07 PM, whatever this computer says. */
const list = (client: QueryClient, ...items: AdminSos[]) =>
  client.setQueryData(LIST, { items, serverTime: new Date(SOS_NOW + 5_000).toISOString() })
const read = (sos: AdminSos, more: Prepare = () => {}): Prepare => (client) => {
  list(client, sos)
  client.setQueryData(DETAIL, { sos })
  client.setQueryData(getGetAdminSosTrailQueryKey(7), { incidentId: 7, points: [] })
  client.setQueryData(EMERGENCY, NUMBERS)
  more(client)
}

async function sosPage(t: TestContext, prepare: Prepare, user: object = PROVINCE, path = "/sos/7") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify({ id: "admin-1", email: "office@example.ph", fullName: "Rosa Tamayo", ...user }) },
    configurable: true,
  })
  const { default: SosDetail } = await import("./sos-detail")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  prepare(client)
  const page = createElement(Router, { ssrPath: path }, createElement(Route, { path: "/sos/:id", component: SosDetail }))
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, page)),
  ).replace(/&#x27;/g, "'")
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|") }
}

const shows = (shown: string, ...order: string[]) => {
  let at = -1
  for (const words of order) {
    const next = shown.indexOf(words, at + 1)
    assert.ok(next > at, `"${words}" is missing or in the wrong place: ${shown}`)
    at = next
  }
}

test("an open SOS: who, since when, what to do, and then where", async (t) => {
  const { html, text } = await sosPage(t, read(anSos()))
  shows(
    text,
    "|SOS|",
    "|SOS from Wilma Accad|",
    "|Nobody has taken it yet|",
    "|Today, 6:05 PM, 2 minutes ago|",
    "|What to do now|",
    "|I take it|",
    "|Police of Luna|0917 000 2201|",
    "|Close the SOS|",
    "|Where Wilma is|",
    "|About 1.8 km southwest of Tumog, Luna|",
    "|Trip #410 with 3 people, ordered by Carla Bangayan|",
  )
  assert.doesNotMatch(text, /cknowledge|esolve|\bAPI\b|can't reach/)
  assert.match(html, /<span role="status"[^>]*>.*Nobody has taken it yet/, "a change of the badge is read out")
})

test("somebody else takes care of it: the page says who, and the first step is done", async (t) => {
  const { text } = await sosPage(t, read(takenSos()))
  shows(text, "|Rosa Tamayo takes care of it|", "|Rosa Tamayo took it at 6:07 PM.|", "|Close the SOS|")
  assert.doesNotMatch(text, /\|I take it\|/)
})

test("a closed SOS says what happened and asks nobody to do anything", async (t) => {
  const { text } = await sosPage(t, read(closedSos()))
  shows(text, "|Closed|", "|What happened|", "|Rosa Tamayo closed it at 6:20 PM.|", "|Help came|", "|Where Wilma was|")
  assert.doesNotMatch(text, /What to do now|\|Close the SOS\||can't reach/)
})

test("who comes from the list sees the SOS at once, also while the server is away", async (t) => {
  const { text } = await sosPage(t, (client) => {
    list(client, takenSos())
    failed(client, EMERGENCY)
  })
  shows(text, "|SOS from Wilma Accad|", "|Rosa Tamayo takes care of it|", "|Emergency number|911|")
  assert.match(text, /The numbers of the police, the rescue team and the hospital could not be loaded\./)
})

test("the server is away while the page is open: what is known stays, with the time of it", async (t) => {
  const away = (client: QueryClient) =>
    client.getQueryCache().find({ queryKey: DETAIL })!.setState({ status: "error", error: new Error("Failed to fetch") })
  const { text } = await sosPage(t, read(anSos(), away))
  shows(
    text,
    "|This page can't reach the server. What you see is from 6:07 PM. It tries again by itself.|",
    "|SOS from Wilma Accad|",
    "|I take it|",
  )
})

test("the first load failed: the page says so and tries again; it does not say that there is no SOS", async (t) => {
  const { text } = await sosPage(t, (client) => failed(client, DETAIL))
  // The way back is called "SOS", so the title is not the same word again.
  shows(text, "|SOS|This SOS|", "|This SOS could not be loaded|", "This page can't reach the server. It tries again by itself.", "|Try again|")
  assert.doesNotMatch(text, /not found|Failed to fetch/)
})

test("an SOS that is not there: only a town admin is told about other towns", async (t) => {
  const missing = Object.assign(new Error("HTTP 404"), { status: 404 })
  const town = await sosPage(t, (client) => failed(client, DETAIL, missing), LUNA)
  assert.match(town.text, /\|This SOS does not exist, or it is not in your town\.\|/)
  const province = await sosPage(t, (client) => failed(client, DETAIL, missing))
  assert.match(province.text, /\|This SOS does not exist\.\|/)
})

test("an SOS that does not exist, or that belongs to another town", async (t) => {
  const missing = Object.assign(new Error("HTTP 404"), { status: 404 })
  for (const { text } of [
    await sosPage(t, (client) => failed(client, DETAIL, missing), LUNA),
    await sosPage(t, () => {}, PROVINCE, "/sos/abc"),
    // It was there a moment ago.
    await sosPage(t, read(anSos(), (client) => client.getQueryCache().find({ queryKey: DETAIL })!.setState({ status: "error", error: missing }))),
  ]) {
    assert.match(text, /\|SOS\|This SOS\|SOS not found\|/)
    assert.doesNotMatch(text, /HTTP 404|\|I take it\|/)
  }
})

test("a town admin tells the provincial office, and gets no way to the ride", async (t) => {
  const phones = (client: QueryClient) =>
    client.setQueryData(getListOfficePhonesQueryKey(), {
      items: [{ area: "province", phone: "09170009900", updatedAt: null, updatedByArea: null }],
      canEdit: ["Luna"],
    })
  const { html, text } = await sosPage(t, read(anSos({ orderedBy: null }), phones), LUNA)
  shows(text, "|I take it|", "|Tell the provincial office. It closes the SOS. Until then Wilma can't send a new one.|", "|Provincial office|0917 000 9900|")
  assert.doesNotMatch(html, /\/trips|>Close the SOS</)
})

test("a town admin reads that the number of the provincial office still comes, or that it is not here", async (t) => {
  const PHONES = getListOfficePhonesQueryKey()
  const NOT_HERE = "|The number of the provincial office is not here. Use the one that you know.|"
  const LOADING = "|Loading the number…|"
  for (const [state, prepare, words, other] of [
    ["on its way", () => {}, LOADING, NOT_HERE],
    ["nobody saved it", (client: QueryClient) => client.setQueryData(PHONES, { items: [{ area: "province", phone: null }], canEdit: [] }), NOT_HERE, LOADING],
    ["the server gave no answer", (client: QueryClient) => failed(client, PHONES), NOT_HERE, LOADING],
  ] as const) {
    const { text } = await sosPage(t, read(anSos({ orderedBy: null }), prepare), LUNA)
    assert.ok(text.includes(words) && !text.includes(other), `${state}: ${text}`)
  }
})

test("the driver has no town and no place: the numbers of the province are shown", async (t) => {
  const lost = anSos({ driver: { ...anSos().driver, municipality: null }, latestLocation: null })
  const { html, text } = await sosPage(t, read(lost))
  shows(text, "|Police of the province|No number is saved.|", "|Emergency number|911|", "|The phone has not sent a place.|")
  assert.match(html, /<option value="province" selected="">The province<\/option>/)
})

test("for some seconds an older server answers without the new facts", async (t) => {
  const { text } = await sosPage(t, read(fromOlderServer(anSos())))
  shows(text, "|SOS from Wilma Accad|", "|No known place is near.", "|CT-122|", "|Trip #410. The system does not know who is on board.|")
  assert.doesNotMatch(text, /undefined|null|NaN/)
})

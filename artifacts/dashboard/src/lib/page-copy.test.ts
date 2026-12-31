import "../test-support/render"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement, type ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { navPathsFor } from "./admin-access"
import { menuFor, menuWordFor } from "./nav"
import { accessConfirmCopy } from "./wellness"

const here = new URL(".", import.meta.url)
const read = (p: string) => readFileSync(new URL(p, here), "utf8")

/** What each entry of the menu opens. */
const PAGES: Record<string, () => Promise<{ default: ComponentType }>> = {
  "/": () => import("../pages/index"),
  "/sos": () => import("../pages/sos-alerts"),
  "/fleet": () => import("../pages/fleet-map"),
  "/trips": () => import("../pages/trips"),
  "/incidents": () => import("../pages/incidents"),
  "/drivers": () => import("../pages/drivers"),
  "/users": () => import("../pages/users"),
  "/loops": () => import("../pages/loops"),
  "/etrike-routes": () => import("../pages/etrike-routes"),
  "/terminals": () => import("../pages/terminals"),
  "/places": () => import("../pages/places"),
  "/fare-policy": () => import("../pages/fare-policy"),
  "/office-phone": () => import("../pages/office-phone"),
  "/analytics": () => import("../pages/analytics"),
  "/reports": () => import("../pages/reports"),
  "/trackers": () => import("../pages/trackers"),
  "/account-deletion": () => import("../pages/account-deletion"),
  "/feedback": () => import("../pages/feedback"),
  "/charging-stations": () => import("../pages/charging-stations"),
  "/subscriptions": () => import("../pages/subscriptions"),
  "/environment": () => import("../pages/environment"),
  "/wellness": () => import("../pages/wellness"),
  "/audit-logs": () => import("../pages/audit-logs"),
  "/gis-intelligence": () => import("../pages/gis-intelligence"),
  "/help": () => import("../pages/help"),
}

async function titleOf(path: string) {
  const { default: Page } = await PAGES[path]!()
  const { AuthProvider } = await import("./auth-context")
  const page = createElement(AuthProvider, null, createElement(Router, { ssrPath: path }, createElement(Page)))
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page))
  return /<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1]
}

for (const [who, role, municipality] of [["the province", "superadmin", null], ["a town", "municipal_admin", "Luna"]] as const) {
  test(`the title of a page is its word in the menu, for ${who}`, async (t) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
    t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: () => JSON.stringify({ id: "a1", email: "office@example.ph", role, municipality }) },
      configurable: true,
    })
    const paths = navPathsFor(role)
    const titles: [string, string | undefined][] = []
    for (const path of paths) titles.push([path, await titleOf(path)])
    assert.deepEqual(titles, paths.map((path) => [path, menuWordFor(path, role)]))
  })
}

test("a sentence that sends somebody to another page calls it like the menu, and says when it stands behind More", () => {
  const behindMore = menuFor("superadmin", navPathsFor("superadmin")).more.map(({ href }) => href)
  const fares = read("../pages/fare-policy.tsx")
  for (const [text, sentence, path] of [
    [fares, /Every change stands in ([^,.]+)(, under More)?\./, "/audit-logs"],
    [fares, /set on the page ([^,.]+)(, under More)?\./, "/etrike-routes"],
    [accessConfirmCopy(true, "Ana Cruz").description, /already open, (.+?) appears( under More)? the next time/, "/wellness"],
  ] as const) {
    const [, word, under] = sentence.exec(text)!
    assert.deepEqual([word, under !== undefined], [menuWordFor(path, "superadmin"), behindMore.includes(path)], path)
  }
})

test("the e-jeep has a page for its trips and one for its stops, and no legacy route designs", () => {
  const trips = read("../pages/loops.tsx")
  assert.match(trips, /<PageHeader title="E-jeep" icon=\{navIcon\("\/loops"\)\} \/>/, "no text under the title")
  assert.doesNotMatch(trips, /EjeepStopsEditor/)
  const stops = read("../pages/loops-stops.tsx")
  assert.match(stops, /<EjeepStopsEditor \/>/)
  for (const page of [trips, stops]) for (const gone of [/Route designs/, /New loop route/, /useListLoopRoutes/, /useCreateLoopRoute/, /useGetLoopRoute/,
    /useAssignLoopDriver/, /useUnassignLoopDriver/, /useListLoopDriverAssignments/, /RouteMapPicker/]) assert.doesNotMatch(page, gone)
})

test("the Drivers page warns about class changes", () => {
  const page = read("../pages/drivers.tsx")
  assert.match(page, /classChangeWarnings\(/)
  assert.match(page, /getAdminListEtrikeRoutesQueryKey\(\)/)
})

test("the on-demand pages are c-trike only and analytics names the e-trike km date", () => {
  const terminals = read("../pages/terminals.tsx")
  assert.match(terminals, /title="C-trike terminals"/)
  assert.doesNotMatch(terminals, /waitingByClass\.etrike/)
  assert.match(read("../pages/fare-policy.tsx"), /title="C-trike fare"/)
  const analytics = read("../pages/analytics.tsx")
  assert.match(analytics, /etrikeCutoverNotes\(/)
  assert.match(analytics, /etrikeGpsKmFrom/)
  const card = read("../components/environment-impact-card.tsx")
  assert.match(card, /etrikeCutoverNotes\(/)
  assert.match(card, /etrikeGpsKmFrom/)
})

test("the fare page says that the driver's road to the pickup is charged too", () => {
  const page = read("../pages/fare-policy.tsx")
  assert.doesNotMatch(page, /Google road-route distance/)
  assert.match(page, /help: "Charged for the driver's road to the pickup plus the trip\."/)
  assert.match(page, />Km charged<\/th>/)
  assert.match(page, /Km charged = driver to pickup \+ trip\./)
  // A booked ride gets its final fare with its driver, at the rates it was booked with.
  assert.doesNotMatch(page, /keep\s+their\s+fares|Existing quotes/)
  assert.match(page, /New bookings will use these rates\. Rides already booked keep theirs\./)
  assert.match(page, /Rides already booked keep\s+the rates they were booked with\./)
})

test("the e-jeep pin dialog says that passengers and drivers see the pin", () => {
  const editor = read("../components/ejeep-stops-editor.tsx")
  assert.doesNotMatch(editor, /not the pin/)
  assert.match(editor, /Passengers and drivers see this pin on their maps\. Put it where the e-jeep really stops\./)
})

test("fare page: a refused save shows the server's reason", () => {
  assert.match(read("../pages/fare-policy.tsx"), /title: "Could not save the fares", description: requestErrorText\(error\)/)
})

test("e-trike stops: the admin is told that people see the pin, not only the name", () => {
  const editor = read("../components/etrike-stops-editor.tsx")
  assert.match(editor, /Passengers and drivers see this pin on their maps\. Put it where the e-trike really stops\./)
  assert.doesNotMatch(editor, /see the stop names?\./)
})

test("a municipal admin is told that the places and the phone numbers of their town are theirs too", () => {
  assert.match(read("../pages/users.tsx"), /"A municipal admin works for one town only: its drivers, map, SOS and SOS history, files, places and phone numbers\."/)
  assert.match(read("../components/shell.tsx"), /This account is for this town only: its drivers, places and phone numbers\./)
})

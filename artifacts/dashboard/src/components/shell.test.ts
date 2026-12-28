import "../test-support/render"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getListActiveSosQueryKey, type AdminSos } from "@workspace/api-client-react"

const sos = (id: number, status: AdminSos["status"]) => ({
  id,
  status,
  createdAt: "2026-12-28T04:00:00.000Z",
  driver: { name: "Wilma Accad" },
  plate: null,
  acknowledgedBy: null,
  cancelledByReporter: false,
})

/** The frame around every page, as the given account sees it. */
async function frameFor(t: TestContext, user: Record<string, unknown>, alerts: ReturnType<typeof sos>[] = []) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => JSON.stringify(user) }, configurable: true })
  const { Shell } = await import("./shell")
  const { AuthProvider } = await import("../lib/auth-context")
  const { TooltipProvider } = await import("./ui/tooltip")
  const client = new QueryClient()
  client.setQueryData(getListActiveSosQueryKey(), { items: alerts, serverTime: new Date().toISOString() })
  const page = createElement(Router, { ssrPath: "/drivers" }, createElement(Shell, null, "The page"))
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(TooltipProvider, null, page))),
  )
}

const luna = { id: "m1", email: "luna@example.ph", role: "municipal_admin", municipality: "Luna" }
const classesOf = (html: string, tag: RegExp) => (html.match(tag)?.[0].match(/class="([^"]*)"/)?.[1] ?? "").split(" ")

test("a town admin reads what the account is for, and finds the phone numbers in the menu", async (t) => {
  const html = await frameFor(t, luna)
  assert.match(html, /This account is for this town only: its drivers, places and phone numbers\./)
  assert.match(html, />Phone numbers</)
  assert.doesNotMatch(html, />Shift checks<|>Driver wellness</)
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

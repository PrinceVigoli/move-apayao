import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const PROVINCE = {
  id: "a1",
  email: "office@example.ph",
  fullName: "Ana Cruz",
  role: "superadmin",
  municipality: null,
  canViewWellness: false,
}
const LUNA = { ...PROVINCE, id: "a2", role: "municipal_admin", municipality: "Luna" }

/** The page for this account, with everything around it. */
async function around(t: TestContext, user: object) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => JSON.stringify(user), setItem() {}, removeItem() {} },
    configurable: true,
  })
  const { default: Page } = await import("./reports")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient()
  t.after(() => client.clear())
  return {
    Page,
    signedIn: (node: ReactNode) =>
      createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node)),
  }
}

for (const [who, user, title] of [
  ["the province", PROVINCE, "Files for DOST"],
  ["a town", LUNA, "Files to download"],
  ["a town admin whose town is not set yet", { ...LUNA, municipality: null }, "Files to download"],
] as const) {
  test(`a report is what a person sent; what ${who} gets here is a file`, async (t) => {
    const { Page, signedIn } = await around(t, user)
    const html = renderToStaticMarkup(signedIn(createElement(Page)))
    assert.equal(/<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1], title)
    const spoken = [...html.matchAll(/ aria-label="([^"]*)"/g)].map(([, words]) => words)
    assert.doesNotMatch([html.replace(/<[^>]*>/g, "|"), ...spoken].join("|"), /\breports?\b/i)
  })
}

test("who chose another period keeps the page: else the next file would be for this month again", async (t) => {
  const { Page, signedIn } = await around(t, PROVINCE)
  const { DriverTripExport } = await import("../components/driver-trip-export")
  const { FilterChips } = await import("../components/filter-chips")
  for (const view of [await run(Page, signedIn), await run(() => DriverTripExport({ driverId: "d1" }), signedIn)]) {
    const choose = async (period: string) => {
      const chips = elementsIn(view.tree()).find(
        ({ type, props }) => type === FilterChips && /period/i.test(String(props.label)),
      )!
      await act(async () => (chips.props.onValueChange as (period: string) => void)(period))
      return elementsIn(view.tree()).some(({ props }) => props["data-keeps-page"])
    }
    assert.equal(await choose("last-month"), true)
    assert.equal(await choose("this-month"), false)
    await view.end()
  }
})

test("a file that does not come: the small message says so, with the reason", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { pathname } = new URL(url, "https://office.example")
    if (pathname === "/api/auth/refresh") return Response.json({ accessToken: "t", expiresIn: 900 })
    if (pathname === "/api/auth/profile") return Response.json({ user: PROVINCE })
    return Response.json({ error: "Too many downloads. Wait a minute and try again." }, { status: 429 })
  })
  const { Page, signedIn } = await around(t, PROVINCE)
  const { useToast } = await import("../hooks/use-toast")
  let messages: ReturnType<typeof useToast>["toasts"] = []
  const view = await run(() => {
    messages = useToast().toasts
    return Page()
  }, signedIn)
  t.after(view.end)
  const download = elementsIn(view.tree()).find(
    (element) => element.props["aria-label"] === "Trips and ridership: download excel",
  )!
  await act(async () => (download.props.onClick as () => Promise<void>)())
  assert.deepEqual(
    messages.map(({ title, description }) => [title, description]),
    [["File not downloaded", "Too many downloads. Wait a minute and try again."]],
  )
})

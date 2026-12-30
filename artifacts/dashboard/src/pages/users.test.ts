import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { User } from "@workspace/api-client-react"

const user = (id: string, fullName: string | null, role: string, over: Partial<User> = {}): User =>
  ({ id, fullName, role, email: `${fullName?.split(" ")[0]}@x.ph`, phone: null, municipality: null, isActive: true, createdAt: "2026-12-20T17:00:00Z", ...over }) as User
const ana = user("boss", "Ana Cruz", "superadmin")

/** The page as Ana sees it, with these accounts on the server. */
async function openPage(t: TestContext, users: User[]) {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (url === "/api/auth/profile") return Response.json({ user: ana })
    const role = new URL(url, "https://x").searchParams.get("role")
    return Response.json({ users: users.filter((one) => !role || one.role === role), limit: 100, offset: 0 })
  })
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(ana) : null), setItem() {}, removeItem() {} },
  })
  const { AuthProvider } = await import("../lib/auth-context")
  const { default: Users } = await import("./users")
  const { Select, SelectItem } = await import("../components/ui/select")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const around = (node: ReactNode) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node))
  const page = await run(() => Users(), around)
  t.after(async () => {
    await page.end()
    client.clear()
  })
  const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  await settle()
  /** The search and the filter, above the list. */
  const above = () => elementsIn(page.tree()).flatMap((element) => elementsIn(element.props.actions as ReactNode))
  const searchField = () => above().find((element) => element.props.label !== undefined)!
  const choose = async (element: ReturnType<typeof above>[number], value: string) => {
    await act(async () => (element.props.onValueChange as (value: string) => void)(value))
    await settle()
  }
  return {
    /** All words on the page, from above. */
    words: () =>
      renderToStaticMarkup(around(createElement(Router, { ssrPath: "/users" }, page.tree()))).replace(/(<[^>]*>)+/g, "|"),
    /** What stands in each line of the list. */
    lines: () => elementsIn(page.tree()).filter((element) => users.some((one) => one.id === element.key)).map(textOf),
    searchWords: () => [searchField().props.label, searchField().props.placeholder],
    type: (words: string) => choose(searchField(), words),
    roles: () => above().filter((element) => element.type === SelectItem).map((element) => [element.props.value, textOf(element)]),
    chooseRole: (role: string) => choose(above().find((element) => element.type === Select)!, role),
  }
}

test("an account that the office deleted reads so: no made-up address, and not that the person switched it off", async (t) => {
  const id = "7d1f3f3e-0c1b-4a53-9c1e-2f6d1f0c9a11"
  const page = await openPage(t, [
    user(id, null, "passenger", { email: `deleted-${id}@deleted.invalid`, isActive: false }),
    user("p2", "Wilma Accad", "passenger", { isActive: false }),
    user("p3", null, "passenger", { email: "ben@x.ph" }),
  ])
  const [deleted, wilma, nameless] = page.lines()
  assert.match(deleted!, /^Deleted accountDeleted/)
  assert.doesNotMatch(deleted!, /invalid|Switched off|Unnamed/)
  assert.match(wilma!, /Wilma Accad.*Switched off by this person/)
  assert.match(nameless!, /Unnamed Userben@x\.ph.*Active/)
})

test("an account in use never reads as deleted, whatever address its person typed", async (t) => {
  const page = await openPage(t, [user("p4", "Ben Agustin", "passenger", { email: "ben@deleted.invalid" })])
  assert.match(page.lines()[0]!, /Ben Agustinben@deleted\.invalid.*Active/)
})

test("all accounts are the third part of People: under the title stand the ways to the drivers", async (t) => {
  const page = await openPage(t, [user("p2", "Wilma Accad", "passenger")])
  assert.match(page.words(), /^\|People\|Drivers\|New drivers\|All accounts\|Everybody who has an account.*\|Wilma Accad\|/)
})

test("the ID that Reports from people shows for the person who sent a report finds this person", async (t) => {
  const wilma = "1a2b3c4d-9f3e-4c1b-8a53-9c1e2f6d1f0c"
  const page = await openPage(t, [user(wilma, "Wilma Accad", "passenger"), user("5e6f7a8b-0c1b-4a53-9c1e-2f6d1f0c9a11", "Ben Agustin", "passenger")])
  assert.equal(page.lines().length, 2)
  // Marked with the mouse, the dots behind the short one come along.
  for (const pasted of [wilma, " 1A2B3C4D", "1a2b3c4d…", "1a2b3c4d... "]) {
    await page.type(pasted)
    assert.deepEqual(page.lines().map((line) => line.includes("Wilma Accad")), [true], pasted)
  }
  assert.deepEqual(page.searchWords(), ["Search by name, email or ID", "Name, email or ID…"])
})

test("a search for Fe finds Fe, not everybody with these two letters somewhere in the ID", async (t) => {
  const page = await openPage(t, [
    user("1a2b3c4d-9f3e-4c1b-8afe-9c1e2f6d1f0c", "Wilma Accad", "passenger"),
    user("fe2b3c4d-9f3e-4c1b-8a53-9c1e2f6d1f0c", "Ben Agustin", "passenger"),
    user("5e6f7a8b-0c1b-4a53-9c1e-2f6d1f0c9a11", "Fe Bautista", "passenger"),
  ])
  await page.type("Fe")
  assert.deepEqual(page.lines().map((line) => line.includes("Fe Bautista")), [true])
})

test("driver applicants can be chosen as a role, so that the older ones are found too", async (t) => {
  const page = await openPage(t, [user("p1", "Wilma Accad", "passenger"), user("d1", "Ben Agustin", "driver_applicant")])
  assert.deepEqual(page.roles().slice(0, 4), [["all", "All roles"], ["passenger", "Passengers"], ["driver", "Drivers"], ["driver_applicant", "Driver applicants"]])
  await page.chooseRole("driver_applicant")
  assert.deepEqual(page.lines().map((line) => line.includes("Ben Agustin")), [true])
})

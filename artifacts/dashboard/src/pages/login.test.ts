import { elementsIn, textOf } from "../test-support/render"
import { run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, useLayoutEffect, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

test("Enter before everything is typed: the page says what is missing, and no try is used up", async (t) => {
  const tries: unknown[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (url !== "/api/auth/login") return Response.json({ error: "Not signed in" }, { status: 401 })
    tries.push(JSON.parse(String(init.body)))
    return Response.json({ error: "Incorrect email/phone or password" }, { status: 401 })
  })
  const { default: Login } = await import("./login")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient()
  const atLogin = (children: ReactNode) =>
    createElement(Router, { hook: (): [string, () => void] => ["/login", () => {}], searchHook: () => "", children })
  const page = await run(
    () => Login(),
    (node) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, atLogin(node))),
  )
  t.after(page.end)

  const parts = () => elementsIn(page.tree())
  const signIn = async (identifier: string, password: string) => {
    for (const [id, value] of Object.entries({ identifier, password })) {
      await act(async () => (parts().find((part) => part.props.id === id)!.props.onChange as (event: unknown) => void)({ target: { value } }))
    }
    await act(async () => (parts().find((part) => part.type === "form")!.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }))
    return textOf(parts().find((part) => part.props.role === "alert"))
  }

  for (const [identifier, password] of [["", ""], ["ana@x.ph", ""], ["", "a password"], [" an ", "a password"]] as const) {
    assert.equal(await signIn(identifier, password), "Type your email or phone number and your password.", `"${identifier}" and "${password}"`)
  }
  assert.deepEqual(tries, [])

  assert.equal(await signIn("ana@x.ph", "wrong"), "Incorrect email/phone or password")
  assert.deepEqual(tries, [{ identifier: "ana@x.ph", password: "wrong", client: "dashboard" }])
})

/** The sign-in page of somebody who opened the link of an SOS; nobody is signed in unless `user` says so. */
async function fromAnSos(t: TestContext, user?: typeof BEN) {
  const saved = new Map<string, string>(user && [["moveapayao.admin.user", JSON.stringify(user)]])
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
      removeItem: (key: string) => void saved.delete(key),
    },
  })
  let answer = () => {}
  const isAnswered = user ? new Promise<void>((done) => (answer = done)) : undefined
  t.mock.method(globalThis, "fetch", async () => {
    await isAnswered
    return Response.json({ user: BEN, accessToken: "t", expiresIn: 900 })
  })
  // Each test has a tab of its own, in which nobody is signed in.
  const number = ++tabs
  const { default: Login } = await import(`./login.tsx?tab=${number}`)
  const { AuthProvider, useAuth } = await import(`../lib/auth-context.tsx?tab=${number}`)
  const client = new QueryClient()
  const went: unknown[] = []
  /** How often the page had led on when the browser was about to draw it for somebody who is signed in. */
  const wentBeforeDrawn: number[] = []
  function Drawn({ children }: { children: ReactNode }) {
    const { isAuthenticated } = useAuth()
    useLayoutEffect(() => {
      if (isAuthenticated) wentBeforeDrawn.push(went.length)
    }, [isAuthenticated])
    return children
  }
  const hook = (): [string, (...to: unknown[]) => void] => ["/login", (...to) => void went.push(to)]
  const around = (node: ReactNode) =>
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { hook, searchHook: () => "next=%2Fsos%2F7", children: createElement(Drawn, null, node) })))
  const page = await run(() => Login(), around)
  const first = page.tree()
  answer()
  t.after(async () => {
    await page.end()
    client.clear()
    Reflect.deleteProperty(globalThis, "localStorage")
  })
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate) })
  await settle()
  if (!user) assert.deepEqual(went, [], "nobody is signed in: the form stays")
  return { saved, went, wentBeforeDrawn, settle, first, parts: () => elementsIn(page.tree()) }
}
const BEN = { id: "u2", email: "ben@x.ph", fullName: "Ben Uy", role: "admin", municipality: null, canViewWellness: false }
let tabs = 1

test("signed in: the SOS opens, and Back does not lead to the form again", async (t) => {
  const { first, went, settle, parts } = await fromAnSos(t)
  assert.ok(elementsIn(first).some((part) => part.type === "form"), "nobody is known here: the form is there at once")
  for (const [id, value] of [["identifier", "ben@x.ph"], ["password", "a password"]]) {
    await act(async () => (parts().find((part) => part.props.id === id)!.props.onChange as (event: unknown) => void)({ target: { value } }))
  }
  await act(async () => (parts().find((part) => part.type === "form")!.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }))
  await settle()
  assert.deepEqual(went, [["/sos/7", { replace: true }]])
})

test("somebody who is signed in comes to this address: no form is seen before their page", async (t) => {
  const { first, went, wentBeforeDrawn } = await fromAnSos(t, BEN)
  assert.equal((first as { type?: { name?: string } }).type?.name, "FullScreenLoading", "while the account is asked")
  assert.deepEqual(went, [["/sos/7", { replace: true }]])
  assert.deepEqual(wentBeforeDrawn, [1])
})

test("somebody signs in in another tab: this one opens its pages too, and with them the alarm", async (t) => {
  const { saved, went, settle } = await fromAnSos(t)
  saved.set("moveapayao.admin.user", JSON.stringify(BEN))
  await act(async () => void tab.dispatchEvent(new Event("storage")))
  await settle()
  assert.deepEqual(went, [["/sos/7", { replace: true }]])
})

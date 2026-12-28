import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactNode } from "react"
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

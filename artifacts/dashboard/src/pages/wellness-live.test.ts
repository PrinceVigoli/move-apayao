import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetWellnessSettingQueryKey, useGetWellnessSetting } from "@workspace/api-client-react"
import { PageHeader } from "../components/page-header"
import { WELLNESS_QUERY_OPTIONS } from "../lib/wellness"

const boss = { id: "u1", email: "ana@x.ph", fullName: "Ana Cruz", role: "superadmin", municipality: null, canViewWellness: true }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(boss) : null), setItem() {}, removeItem() {} },
})

test("the switch and the list of the wellness page are read again together", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T02:00:00Z") })
  const asked: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
    if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (path === "/auth/profile") return Response.json({ user: boss })
    asked.push(path)
    return Response.json(path.endsWith("setting") || path.endsWith("settings") ? { enabled: true, updatedAt: null } : { drivers: [], generatedAt: "2026-12-28T02:00:00Z" })
  })
  const { default: Wellness } = await import("./wellness")
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  const around = (node: ReactNode) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node))
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  const guard = await run(Wellness, around)
  await settle()
  const inside = guard.tree() as ReactElement<{ isSuperadmin: boolean }>
  const page = await run(() => {
    // The card with the switch, which is only described here.
    useGetWellnessSetting({ query: { queryKey: getGetWellnessSettingQueryKey(), ...WELLNESS_QUERY_OPTIONS } })
    return (inside.type as (props: unknown) => ReactNode)(inside.props)
  }, around)
  t.after(async () => {
    for (const end of [page.end, guard.end]) await end()
    client.clear()
  })
  await settle()
  const atFirst = [...asked].sort()
  assert.equal(atFirst.length, 2, atFirst.join())
  t.mock.timers.tick(61_000)
  asked.length = 0
  const header = elementsIn(page.tree()).find((el) => el.type === PageHeader)!
  const refresh = elementsIn(header.props.actions as ReactNode).find((el) => textOf(el).includes("Refresh"))!
  await act(async () => (refresh.props.onClick as () => void)())
  await settle()
  assert.deepEqual([...asked].sort(), atFirst)
})

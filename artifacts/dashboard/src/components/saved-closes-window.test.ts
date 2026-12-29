import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, useState, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { Dialog } from "./ui/dialog"

const ana = { id: "u1", email: "ana@x.ph", fullName: "Ana Cruz", role: "admin", municipality: null, canViewWellness: false }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(ana) : null), setItem() {}, removeItem() {} },
})
const at = "2026-12-28T02:00:00.000Z"
const wilma = { userId: "d1", fullName: "Wilma Accad", phone: null, vehicleType: "C-trike", capacity: 3, plateNumber: "CT-122", serviceClass: "ctrike", municipality: "Luna", rating: 4.7, totalTrips: 143, status: "available", activeTrip: null, lastSeenSecondsAgo: 5, locationSource: "phone" }

async function open(t: TestContext, component: () => ReactNode) {
  let saved = false
  const waiting: Array<() => void> = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
    if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (path === "/auth/profile") return Response.json({ user: ana })
    if (init.method === "PATCH") {
      saved = true
      return Response.json({ userId: "d1", municipality: "Flora", serviceClass: "etrike" })
    }
    // After the change every list takes long to load again.
    if (saved) await new Promise<void>((resolve) => waiting.push(resolve))
    return Response.json(path === "/admin/drivers/live" ? { drivers: [wilma], generatedAt: at } : { applications: [], counts: {} })
  })
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const view = await run(component, (node) =>
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Router, { hook: () => ["/drivers", () => {}], searchHook: () => "" } as never, node))),
  )
  const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
  t.after(async () => {
    for (const go of waiting) go()
    await settle()
    await view.end()
    client.clear()
  })
  await settle()
  const parts = () => elementsIn(view.tree())
  return {
    parts,
    choose: (value: string) => act(async () => (parts().findLast((el) => el.props.onValueChange !== undefined && "value" in el.props)!.props.onValueChange as (value: string) => void)(value)),
    save: async () => {
      await act(async () => (parts().find((el) => el.props.onClick !== undefined && textOf(el) === "Save")!.props.onClick as () => void)())
      await settle()
      assert.equal(saved, true)
      assert.ok(waiting.length > 0, "the lists behind the window are read again")
    },
  }
}

test("a changed municipality closes its window at once, also when the lists take long to load again", async (t) => {
  const { DriverMunicipalityDialog } = await import("./driver-municipality-dialog")
  const { useGetAdminDriver, getGetAdminDriverQueryKey } = await import("@workspace/api-client-react")
  const window = await open(t, () => {
    const [target, setTarget] = useState<{ userId: string; name: string; current: string | null } | null>({ userId: "d1", name: "Wilma Accad", current: "Luna" })
    // The page behind it.
    useGetAdminDriver("d1", { query: { queryKey: getGetAdminDriverQueryKey("d1") } })
    return DriverMunicipalityDialog({ target, onClose: () => setTarget(null) })
  })
  await window.choose("Flora")
  await window.save()
  assert.equal((window.parts()[0] as ReactElement<{ open: boolean }>).props.open, false)
})

test("a changed service class closes its window at once, also when the lists take long to load again", async (t) => {
  const { default: Drivers } = await import("../pages/drivers")
  const page = await open(t, () => Drivers())
  const classWindow = () => page.parts().find((el) => el.type === Dialog)!.props
  await act(async () => (page.parts().find((el) => el.props.onClass !== undefined)!.props.onClass as () => void)())
  assert.equal(classWindow().open, true)
  await page.choose("etrike")
  await page.save()
  assert.equal(classWindow().open, false)
})

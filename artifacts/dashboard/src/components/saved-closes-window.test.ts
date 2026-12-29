import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, useState, type ReactElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"
import { useToast } from "../hooks/use-toast"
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
  let thinks: Promise<void> | null = null
  const waiting: Array<() => void> = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
    if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (path === "/auth/profile") return Response.json({ user: ana })
    if (init.method === "PATCH") {
      await thinks
      saved = true
      return Response.json({ userId: "d1", municipality: "Flora", serviceClass: "etrike" })
    }
    // After the change every list takes long to load again.
    if (saved) await new Promise<void>((resolve) => waiting.push(resolve))
    if (path === "/admin/drivers/live") return Response.json({ drivers: [wilma], generatedAt: at })
    return Response.json(path === "/admin/drivers/d1" ? { driver: wilma, ratings: {}, trips: [] } : { applications: [], counts: {} })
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
  const corner = await run(() => {
    const [message] = useToast().toasts
    return message ? `${message.title}: ${message.description}` : null
  })
  t.after(corner.end)
  const parts = () => elementsIn(view.tree())
  return {
    parts,
    message: () => corner.tree(),
    settle,
    button: (words: string) => parts().find((el) => el.props.onClick !== undefined && textOf(el) === words)!.props,
    /** The server answers only when the returned function is called. */
    hold: () => {
      let answer = () => {}
      thinks = new Promise((resolve) => (answer = resolve))
      return async () => {
        await act(async () => answer())
        await settle()
      }
    },
    choose: (value: string) => act(async () => (parts().findLast((el) => el.props.onValueChange !== undefined && "value" in el.props)!.props.onValueChange as (value: string) => void)(value)),
    chosen: () => parts().findLast((el) => el.props.onValueChange !== undefined && "value" in el.props)!.props.value,
    save: async () => {
      await act(async () => (parts().find((el) => el.props.onClick !== undefined && textOf(el) === "Save")!.props.onClick as () => void)())
      await settle()
      assert.equal(saved, true)
      assert.ok(waiting.length > 0, "the lists behind the window are read again")
    },
  }
}

test("a changed municipality closes its window at once, and opened again it shows the new one, also when the lists take long to load again", async (t) => {
  const { DriverMunicipalityDialog } = await import("./driver-municipality-dialog")
  const { useGetAdminDriver, getGetAdminDriverQueryKey } = await import("@workspace/api-client-react")
  let openAgain = () => {}
  const window = await open(t, () => {
    const [target, setTarget] = useState<{ userId: string; name: string; current: string | null } | null>({ userId: "d1", name: "Wilma Accad", current: "Luna" })
    // The page behind it.
    const { data } = useGetAdminDriver("d1", { query: { queryKey: getGetAdminDriverQueryKey("d1") } })
    openAgain = () => setTarget({ userId: "d1", name: "Wilma Accad", current: data?.driver.municipality ?? null })
    return DriverMunicipalityDialog({ target, onClose: () => setTarget(null) })
  })
  await window.choose("Flora")
  await window.save()
  assert.equal(window.message(), "Municipality updated: Wilma Accad is now registered in Flora.")
  const isOpen = () => (window.parts()[0] as ReactElement<{ open: boolean }>).props.open
  assert.equal(isOpen(), false)
  // Luna would read as if nothing were wrong: her next SOS goes to the office of Flora.
  await act(async () => openAgain())
  assert.deepEqual([isOpen(), window.chosen()], [true, "Flora"])
})

test("a changed service class closes its window at once, and opened again it shows the new one, also when the lists take long to load again", async (t) => {
  const { default: Drivers } = await import("../pages/drivers")
  const page = await open(t, () => Drivers())
  const classWindow = () => page.parts().find((el) => el.type === Dialog)!.props
  const openWindow = () => act(async () => (page.parts().find((el) => el.props.onClass !== undefined)!.props.onClass as () => void)())
  await openWindow()
  assert.deepEqual([classWindow().open, page.chosen()], [true, "ctrike"])
  await page.choose("etrike")
  await page.save()
  assert.equal(classWindow().open, false)
  await openWindow()
  assert.deepEqual([classWindow().open, page.chosen()], [true, "etrike"])
})

test("while a new service class is being saved its window stays, so that the answer never closes the window of another driver", async (t) => {
  const { default: Drivers } = await import("../pages/drivers")
  const page = await open(t, () => Drivers())
  const classWindow = () => page.parts().find((el) => el.type === Dialog)!.props
  await act(async () => (page.parts().find((el) => el.props.onClass !== undefined)!.props.onClass as () => void)())
  await page.choose("etrike")
  const answer = page.hold()
  await act(async () => (page.button("Save").onClick as () => void)())
  await page.settle()
  assert.deepEqual([page.button("Saving…").disabled, page.button("Cancel").disabled], [true, true])
  await act(async () => (classWindow().onOpenChange as (open: boolean) => void)(false))
  assert.equal(classWindow().open, true)
  await answer()
  assert.deepEqual([classWindow().open, page.message()], [false, "Service class updated: Wilma Accad is now E-trike."])
})

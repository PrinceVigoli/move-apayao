import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetWellnessSettingQueryKey } from "@workspace/api-client-react"

const switchKey = getGetWellnessSettingQueryKey()
const setting = (enabled: boolean) => ({ enabled, updatedAt: null, updatedBy: null })

async function menuOf(user: { role: string; canViewWellness?: boolean } | null, prepare?: (client: QueryClient) => void) {
  const { useMenuPaths } = await import("./use-menu-paths")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  prepare?.(client)
  const Menu = () => createElement("p", null, useMenuPaths(user).join(" "))
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Menu)))
  const asked = client.getQueryCache().find({ queryKey: switchKey })?.options as { enabled?: unknown } | undefined
  return { paths: html.replace(/<\/?p>/g, "").split(" "), asks: asked?.enabled !== false }
}

const granted = { role: "admin", canViewWellness: true }

test("an admin with the wellness right sees Driver wellness only while the function is on", async () => {
  const on = await menuOf(granted, (client) => client.setQueryData(switchKey, setting(true)))
  assert.equal(on.paths[on.paths.indexOf("/drivers") + 1], "/wellness")
  const off = await menuOf(granted, (client) => client.setQueryData(switchKey, setting(false)))
  assert.ok(!off.paths.includes("/wellness"))
})

test("while the switch is not known, or can't be read, that admin has no entry for it", async () => {
  const loading = await menuOf(granted)
  assert.ok(!loading.paths.includes("/wellness"))
  assert.equal(loading.asks, true)
  const failed = await menuOf(granted, (client) => {
    client.setQueryData(switchKey, setting(true))
    client.getQueryCache().find({ queryKey: switchKey })!.setState({ status: "error", error: new Error("Failed to fetch") })
  })
  assert.ok(!failed.paths.includes("/wellness"))
  assert.ok(failed.paths.includes("/drivers"), "the rest of the menu stays")
})

test("a superadmin always has the entry, and only an admin with the right asks the server for the switch", async () => {
  const superadmin = await menuOf({ role: "superadmin" })
  assert.ok(superadmin.paths.includes("/wellness"))
  assert.equal(superadmin.asks, false)
  for (const user of [{ role: "admin" }, { role: "municipal_admin", canViewWellness: true }, { role: "developer" }, null]) {
    const menu = await menuOf(user)
    assert.ok(!menu.paths.includes("/wellness"), String(user?.role))
    assert.equal(menu.asks, false, String(user?.role))
  }
})

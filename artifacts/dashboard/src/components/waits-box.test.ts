import { elementsIn } from "../test-support/render"
import { page, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { WaitsResponse } from "@workspace/api-client-react"
import { Link, Router } from "wouter"
import { WAITS_QUERY } from "@/lib/waits-query"
import type { MenuNumber } from "@/lib/what-waits"
import { WaitsBox, useWaiting } from "./waits-box"

const REPORTS: MenuNumber = { count: 2, tone: "danger", label: "2 reports from passengers are open" }
const RIDES: MenuNumber = { count: 1, tone: "warning", label: "1 ride has not ended" }

const html = (props: Parameters<typeof WaitsBox>[0]) =>
  renderToStaticMarkup(createElement(Router, { ssrPath: "/incidents" }, createElement(WaitsBox, props))).replaceAll(
    "&#x27;",
    "'",
  )

test("the box says what waits, and its link says where it leads, also to somebody who only hears it", () => {
  const box = html({ waiting: REPORTS, href: "/incidents?status=open", action: "Read" })
  assert.match(box, /<p[^>]*>2 reports from passengers are open<\/p>/)
  assert.match(
    box,
    /<a [^>]*aria-label="Read: 2 reports from passengers are open"[^>]*href="\/incidents\?status=open"[^>]*>Read<svg[^>]*aria-hidden="true"/,
  )
  assert.equal(box.match(/<p[ >]/g)!.length, 1, "no empty second sentence")

  const drivers = {
    waiting: { ...RIDES, label: "3 new drivers wait for your yes" },
    href: "/drivers?tab=applications",
    action: "Check",
  }
  assert.match(
    html({ ...drivers, detail: "They can't take rides until you say yes." }),
    /<p[^>]*>They can't take rides until you say yes\.<\/p>/,
  )
})

test("the box has the colour of the number in the menu", () => {
  const colours = (waiting: MenuNumber) =>
    ["warning", "destructive"].filter((colour) =>
      html({ waiting, href: "/", action: "Look" }).includes(`border-${colour}/30`),
    )
  assert.deepEqual([colours(REPORTS), colours(RIDES)], [["destructive"], ["warning"]])
})

test("nothing waits, or it is not known: no box", () => {
  assert.equal(
    html({ waiting: null, detail: "They can't take rides until you say yes.", href: "/", action: "Look" }),
    "",
  )
})

test("after a press the box is gone, so the keyboard goes on at the content of the page", () => {
  const asked: string[] = []
  Object.assign(page, { getElementById: (id: string) => ({ focus: () => asked.push(id) }) })
  const link = elementsIn(WaitsBox({ waiting: RIDES, href: "/trips?show=not-ended", action: "Look" })).find(
    (el) => el.type === Link,
  )!
  ;(link.props.onClick as () => void)()
  assert.deepEqual(asked, ["main-content"])
})

test("what waits at an address is read from the last answer, and nobody asks for it", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () => Response.json({}))
  const answer: WaitsResponse = {
    checkedAt: "2026-12-28T06:00:00.000Z",
    municipality: null,
    reports: { count: 2, oldestAt: null, fromPassengers: 2, fromDrivers: 0 },
    rides: null,
    applications: { count: 0, oldestAt: null },
    officePhone: { townsWithout: [] },
    emergencyPhones: { missing: [] },
  }
  const waitingAt = async (address: string, data?: WaitsResponse) => {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
    if (data) client.setQueryData(WAITS_QUERY.queryKey, data)
    let waiting: MenuNumber | null | undefined
    const view = await run(
      () => {
        waiting = useWaiting(address)
        return null
      },
      (node) => createElement(QueryClientProvider, { client }, node),
    )
    await view.end()
    return waiting
  }
  assert.deepEqual(await waitingAt("/incidents", answer), REPORTS)
  assert.equal(await waitingAt("/incidents"), null, "no answer yet")
  assert.equal(await waitingAt("/trips", answer), null, "it could not be checked")
  assert.equal(await waitingAt("/drivers", answer), null, "nobody waits")
  assert.equal(await waitingAt("/feedback", answer), null, "not for this account")
  assert.equal(fetched.mock.callCount(), 0)
})

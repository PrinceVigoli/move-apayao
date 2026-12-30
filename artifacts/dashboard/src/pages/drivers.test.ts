import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Link, Route, Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AdminDriverDetail, AdminDriverTrip, DriverApplication } from "@workspace/api-client-react"
import { LoadingState } from "../components/query-state"
import { SearchInput } from "../components/search-input"
import { Select } from "../components/ui/select"
import { WaitsBox } from "../components/waits-box"
import { timeWords } from "../lib/dates"
import { WAITS_QUERY } from "../lib/waits-query"

const at = "2026-12-30T02:00:00.000Z"
const NAMES = {
  rico: "Rico Tamayo",
  lorna: "Lorna Dayag",
  nestor: "Nestor Balao",
  romy: "Romy Ventura",
  wilma: "Wilma Accad",
}
type Id = keyof typeof NAMES
const DRIVERS = "/drivers"
const NEW_DRIVERS = "/drivers?tab=applications"
const application = (
  userId: Id,
  municipality: string | null,
  createdAt: string,
  over: Partial<DriverApplication> = {},
): DriverApplication => ({
  userId,
  fullName: NAMES[userId],
  email: `${userId}@x.ph`,
  phone: null,
  isActive: true,
  vehicleType: "C-trike",
  capacity: 3,
  plateNumber: null,
  licenseNumber: null,
  serviceClass: "ctrike",
  approvalStatus: "pending",
  municipality,
  createdAt,
  updatedAt: createdAt,
  ...over,
})
/** As the server sends them: the newest first. */
const APPLICATIONS = [
  application("rico", "Luna", "2026-12-27T02:00:00.000Z"),
  application("lorna", null, "2026-12-26T02:00:00.000Z"),
  application("nestor", "Flora", "2026-12-22T02:00:00.000Z"),
  application("romy", "Luna", "2026-11-12T02:00:00.000Z", { approvalStatus: "revoked" }),
  application("wilma", "Luna", "2026-10-02T02:00:00.000Z", { approvalStatus: "approved" }),
]
const LIVE = {
  ...{ userId: "wilma", fullName: NAMES.wilma, phone: "0917 000 1109", municipality: "Luna", plateNumber: "CT-122" },
  ...{ vehicleType: "C-trike", capacity: 3, serviceClass: "ctrike", rating: 4.7, totalTrips: 143, status: "available" },
  ...{ activeTrip: null, lastSeenSecondsAgo: 5, locationSource: "smartphone_gps" },
}

const office = {
  id: "a1",
  email: "office@x.ph",
  fullName: "Ana Cruz",
  role: "admin",
  municipality: null as string | null,
}
const luna = { ...office, id: "m1", role: "municipal_admin", municipality: "Luna" }

const settle = () =>
  act(async () => {
    for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  })

interface Options {
  applications?: DriverApplication[]
  user?: typeof office
  /** The number in the menu. */
  inMenu?: number
  /** The server takes long for the list of applications. */
  isSlow?: boolean
  /** The clock of the server when it counted for the menu. */
  serverTime?: string
}

/** A page of the admin, at this address. */
async function open(
  t: TestContext,
  component: () => ReactNode,
  address: string,
  pattern: string,
  { applications = APPLICATIONS, user = office, inMenu, isSlow, serverTime = at }: Options,
  driver?: Partial<AdminDriverDetail>,
  trips: Partial<AdminDriverTrip>[] = [],
) {
  const forEver = new Promise<void>(() => {})
  const server = { isAway: false, applications, reading: isSlow ? forEver : Promise.resolve() }
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (server.isAway) throw new TypeError("Failed to fetch")
    const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
    if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (path === "/auth/profile") return Response.json({ user })
    if (path === "/admin/drivers/live") return Response.json({ drivers: [LIVE], generatedAt: at })
    if (path === "/admin/drivers/applications") {
      await server.reading
      return Response.json({ applications: server.applications, counts: {} })
    }
    return Response.json({ driver, ratings: { average: null, count: 0, byStars: {}, tags: [] }, trips })
  })
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(user) : null),
      setItem() {},
      removeItem() {},
    },
  })
  const { AuthProvider } = await import("../lib/auth-context")
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: "always" } },
  })
  /** The number in the menu, read so many milliseconds from now. */
  const counted = (count: number, later = 0) =>
    client.setQueryData(
      WAITS_QUERY.queryKey,
      {
        ...{ checkedAt: serverTime, municipality: null, officePhone: null, emergencyPhones: null },
        applications: { count, oldestAt: at },
      },
      { updatedAt: Date.now() + later },
    )
  if (inMenu !== undefined) counted(inMenu)
  const location = memoryLocation({ path: address, record: true })
  const around = (node: ReactNode, router: object) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        AuthProvider,
        null,
        createElement(Router, router, createElement(Route, { path: pattern } as never, node)),
      ),
    )
  const page = await run(component, (node) => around(node, { hook: location.hook, searchHook: location.searchHook }))
  t.after(async () => {
    await page.end()
    client.clear()
  })
  await settle()

  /** Everything that is described on the page, with what stands at the edges of its cards. */
  const parts = () =>
    elementsIn(page.tree()).flatMap((el) => [
      el,
      ...["actions", "action", "footer"].flatMap((edge) => elementsIn(el.props[edge] as ReactNode)),
    ])
  const html = () =>
    renderToStaticMarkup(around(page.tree(), { ssrPath: location.history.at(-1) }))
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
  return {
    server,
    client,
    counted,
    location,
    parts,
    html,
    /** All words on the page, from above. */
    words: () =>
      html()
        .replace(/<[^>]*>/g, "|")
        .replace(/\|+/g, "|"),
    /** What the page says in a red frame. */
    troubles: () =>
      [...html().matchAll(/role="alert"[^>]*><p[^>]*>(.*?)<\/p><div[^>]*>(.*?)<\/div>/g)].map(([, title, message]) => [
        title,
        message,
      ]),
  }
}

async function openDrivers(t: TestContext, address: string, options: Options = {}) {
  const { default: Drivers } = await import("./drivers")
  const { NewDrivers } = await import("../components/new-drivers")
  const page = await open(t, () => Drivers(), address, "/drivers", options)
  const { parts, location } = page
  const doing = async (work: () => unknown) => {
    await act(async () => void work())
    await settle()
  }
  /** What got the keyboard, by its name. */
  const focused: unknown[] = []
  Object.assign(browser, {
    activeElement: null,
    getElementById: (id: string) => {
      const part = parts().find((el) => el.props.id === id)?.props
      const name = id === "main-content" ? "the content of the page" : (part?.label ?? part?.["aria-label"])
      return name ? { focus: () => focused.push(name) } : null
    },
  })
  type Field = { value: string; onValueChange: (value: string) => void }
  const search = () => parts().find((el) => el.type === SearchInput)!.props as unknown as Field
  const select = (name: string) =>
    parts().find((el) => el.type === Select && elementsIn(el).some((one) => one.props["aria-label"] === name))
      ?.props as Field | undefined
  const status = () => select("Filter new drivers by status")!
  const list = () => parts().find((el) => el.type === NewDrivers)?.props as Parameters<typeof NewDrivers>[0] | undefined
  const press = (words: string) => {
    const button = parts().find((el) => el.props.onClick !== undefined && (el.props.label ?? textOf(el)) === words)!
    return doing(() => (button.props.onClick as () => void)())
  }
  return {
    ...page,
    focused,
    press,
    address: () => location.history.at(-1),
    /** Another tab, as its link does it. */
    go: (address: string) => doing(() => location.navigate(address)),
    /** The people in the second list, from above. */
    shown: () => (list()?.applications ?? []).map(({ fullName }) => fullName),
    list,
    typed: () => search().value,
    type: (words: string) => doing(() => search().onValueChange(words)),
    status: () => status().value,
    chooseStatus: (value: string) => doing(() => status().onValueChange(value)),
    chooseTown: (value: string) => doing(() => select("Filter by municipality")!.onValueChange(value)),
    hasTownFilter: () => select("Filter by municipality") !== undefined,
    /** The number in the menu, read a moment after the list. */
    menuSays: (count: number) => doing(() => page.counted(count, 1000)),
    isLoading: () => parts().some((el) => el.type === LoadingState),
    settle: () => doing(() => {}),
    box: () => {
      const { waiting, detail, action } = (parts().find((el) => el.type === WaitsBox)?.props ?? {}) as Partial<
        Parameters<typeof WaitsBox>[0]
      >
      return waiting ? [waiting.label, detail, action] : null
    },
    /** Presses the link in the box. As in a browser, what stands around it hears the press too. */
    followBox: () =>
      doing(() => {
        const box = parts().find((el) => el.type === WaitsBox)!
        const link = elementsIn(WaitsBox(box.props as never)).find((el) => el.type === Link)!.props
        const around = parts().filter((el) => typeof el.type === "string" && elementsIn(el).slice(1).includes(box))
        ;(link.onClick as () => void)()
        location.navigate(link.href as string)
        for (const { props } of around)
          (props.onClick as ((event: object) => void) | undefined)?.({ defaultPrevented: true })
      }),
    empty: () => {
      const [, title, description] =
        /text-base font-semibold[^>]*>([^<]*)<\/div><div[^>]*>([^<]*)</.exec(page.html()) ?? []
      return [title, description]
    },
  }
}

test("the yellow box counts who waits, and its link shows exactly these, the longest waiting first", async (t) => {
  const page = await openDrivers(t, DRIVERS)
  await page.type("wilma")
  assert.deepEqual(page.box(), ["3 new drivers wait for your yes", "They can't take rides until you say yes.", "Check"])
  await page.followBox()
  assert.deepEqual([page.address(), page.status(), page.typed()], [NEW_DRIVERS, "pending", ""])
  assert.deepEqual(page.shown(), ["Nestor Balao", "Lorna Dayag", "Rico Tamayo"])
  assert.match(page.words(), /\|New drivers\|Who has waited longest stands first\.\|/)
  assert.equal(page.box(), null, "here they are")
  assert.deepEqual(page.focused, ["the content of the page"])
})

test("with a town chosen the box names it, and its link shows only the people of this town", async (t) => {
  const page = await openDrivers(t, DRIVERS, { inMenu: 3 })
  await page.chooseTown("Luna")
  assert.equal(page.box()?.[0], "1 new driver from Luna waits for your yes")
  await page.chooseTown("none")
  assert.equal(page.box()?.[0], "1 new driver without a municipality waits for your yes")
  await page.chooseTown("Kabugao")
  assert.equal(page.box(), null)

  await page.chooseTown("Luna")
  await page.followBox()
  assert.deepEqual(page.shown(), ["Rico Tamayo"])
  await page.go(DRIVERS)
  assert.equal(page.box()?.[0], "1 new driver from Luna waits for your yes", "the town stays chosen")
})

test("the tab New drivers shows who waits, whatever was chosen before, and keeps a typed name", async (t) => {
  const page = await openDrivers(t, `${NEW_DRIVERS}&status=revoked`)
  assert.deepEqual([page.status(), page.shown()], ["revoked", ["Romy Ventura"]])
  await page.type("r")
  await page.go(NEW_DRIVERS)
  assert.deepEqual([page.status(), page.typed()], ["pending", "r"])
  assert.deepEqual(page.shown(), ["Nestor Balao", "Lorna Dayag", "Rico Tamayo"])
  await page.type("rico")
  await page.go(DRIVERS)
  assert.equal(page.typed(), "rico")
  await page.go(NEW_DRIVERS)
  assert.deepEqual([page.typed(), page.shown()], ["rico", ["Rico Tamayo"]])
})

test("the other applications stand behind the filter, the newest first", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS)
  await page.chooseStatus("all")
  assert.deepEqual(page.shown(), ["Rico Tamayo", "Lorna Dayag", "Nestor Balao", "Romy Ventura", "Wilma Accad"])
  assert.doesNotMatch(page.words(), /waited longest/)
  await page.chooseStatus("revoked")
  assert.deepEqual([page.address(), page.shown()], [`${NEW_DRIVERS}&status=revoked`, ["Romy Ventura"]])
  await page.chooseStatus("pending")
  assert.equal(page.address(), NEW_DRIVERS)
})

test("title, tabs and list stand in the order of the drawing, and only the province chooses a town", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS)
  assert.match(
    page.words(),
    /^\|People\|Drivers\|New drivers\|All accounts\|(?:All municipalities\|)?New drivers\|Who has waited longest stands first\.\|(?:Waiting for your yes\|)?NB\|Nestor Balao\|/,
  )
  // Nothing stands under the last line.
  assert.match(page.words(), /\|Rico Tamayo\|C-trike, no plate number\|Luna\|Waiting since [^|]*\|Approve\|Reject\|$/)
  assert.equal(page.hasTownFilter(), true)

  const town = await openDrivers(t, DRIVERS, { user: luna, applications: APPLICATIONS.slice(0, 1) })
  assert.match(town.words(), /^\|Drivers\|Drivers\|New drivers\|1 new driver waits for your yes\|/)
  assert.equal(town.hasTownFilter(), false)
})

test("a press on a line opens the window for this person, with the papers; only the province can set a town", async (t) => {
  const { DriverApprovalDialog } = await import("../components/driver-approval-dialog")
  const { DriverMunicipalityDialog } = await import("../components/driver-municipality-dialog")
  const windowOf = (page: Awaited<ReturnType<typeof openDrivers>>, type: unknown) =>
    page.parts().find((el) => el.type === type)?.props as Record<string, any> | undefined
  const page = await openDrivers(t, NEW_DRIVERS)
  const [nestor, lorna] = page.list()!.applications
  const button = {} as HTMLElement

  await act(async () => page.list()!.onDecide(nestor!, "approved", button))
  const asked = windowOf(page, DriverApprovalDialog)!
  assert.deepEqual(asked.request, { target: nestor, status: "approved", papers: nestor })
  assert.equal(asked.returnFocusRef.current, button)
  assert.equal(page.list()!.disabled, true, "one window at a time")
  await act(async () => asked.onClose())
  assert.equal(page.list()!.disabled, false)

  await act(async () => page.list()!.onTown!(lorna!, button))
  assert.deepEqual(windowOf(page, DriverMunicipalityDialog)!.target, {
    userId: "lorna",
    name: "Lorna Dayag",
    current: null,
  })

  const town = await openDrivers(t, NEW_DRIVERS, { user: luna, applications: APPLICATIONS.slice(0, 1) })
  assert.equal(town.list()!.onTown, undefined)
  assert.equal(windowOf(town, DriverMunicipalityDialog), undefined)
})

test("nobody waits: the page says so, for the chosen town too, and offers the others", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS, { applications: APPLICATIONS.slice(3) })
  const later = "New drivers appear here when they have signed up."
  assert.deepEqual(page.empty(), ["Nobody waits for your yes", later])
  assert.doesNotMatch(page.words(), /waited longest/)
  await page.chooseTown("Luna")
  assert.deepEqual(page.empty(), ["Nobody from Luna waits for your yes", later])
  await page.press("Show all")
  assert.deepEqual(page.shown(), ["Romy Ventura", "Wilma Accad"])
  assert.deepEqual(page.focused, ["Filter new drivers by status"], "the pressed button is gone")
})

test("nobody from the chosen town waits, but others do: the page says how many, and leads to them", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS)
  await page.chooseTown("Kabugao")
  assert.deepEqual(page.empty(), ["Nobody from Kabugao waits for your yes", "3 others wait for your yes."])
  await page.press("Show all municipalities")
  assert.deepEqual(page.shown(), ["Nestor Balao", "Lorna Dayag", "Rico Tamayo"])
  assert.deepEqual(page.focused, ["Filter by municipality"], "the pressed button is gone")

  const one = await openDrivers(t, NEW_DRIVERS, { applications: APPLICATIONS.slice(2) })
  await one.chooseTown("none")
  assert.deepEqual(one.empty(), ["Nobody without a municipality waits for your yes", "1 other waits for your yes."])
  await one.type("nestor")
  assert.deepEqual(one.empty(), ["Nobody found", "Try another status, search term or municipality."])
})

test("nobody has ever signed up: the page says when somebody appears", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS, { applications: [] })
  assert.deepEqual(page.empty(), ["Nobody waits for your yes", "New drivers appear here when they have signed up."])
  const town = await openDrivers(t, NEW_DRIVERS, { user: luna, applications: APPLICATIONS.slice(0, 1) })
  await town.type("somebody else")
  assert.deepEqual(town.empty(), ["Nobody found", "Try another status or search term."])
  await town.go(DRIVERS)
  assert.deepEqual(town.empty(), [
    "No drivers match",
    'Try another search term. A driver whose access was revoked stands under New drivers: choose "Access revoked" there.',
  ])
})

test("the menu knows of a new driver first: both tabs believe it, and the list is read again at once", async (t) => {
  for (const address of [NEW_DRIVERS, DRIVERS]) {
    const page = await openDrivers(t, address, { applications: APPLICATIONS.slice(3), inMenu: 0 })
    assert.equal(page.box(), null)
    let read = () => {}
    page.server.reading = new Promise((resolve) => (read = resolve))
    page.server.applications = APPLICATIONS.slice(2)
    await page.menuSays(1)
    assert.doesNotMatch(page.words(), /Nobody waits/)
    if (address === NEW_DRIVERS) assert.equal(page.isLoading(), true)
    else assert.equal(page.box()?.[0], "1 new driver waits for your yes")
    read()
    await page.settle()
    if (address === NEW_DRIVERS) assert.deepEqual(page.shown(), ["Nestor Balao"])
    else assert.equal(page.box()?.[0], "1 new driver waits for your yes")
  }
})

test("a chosen town or status hides somebody: that is no difference to the number in the menu", async (t) => {
  const page = await openDrivers(t, NEW_DRIVERS, { inMenu: 3 })
  await page.chooseTown("Kabugao")
  await page.menuSays(3)
  assert.deepEqual([page.isLoading(), page.empty()[1]], [false, "3 others wait for your yes."])
  await page.chooseStatus("rejected")
  await page.menuSays(3)
  assert.deepEqual([page.isLoading(), page.empty()[0]], [false, "Nobody found"])
})

test("the list can't be read while the menu says that somebody waits: one red box, and nobody reads that it is nobody", async (t) => {
  for (const address of [NEW_DRIVERS, DRIVERS]) {
    const page = await openDrivers(t, address, { applications: APPLICATIONS.slice(3), inMenu: 0 })
    page.server.reading = Promise.reject(new Error("no"))
    page.server.reading.catch(() => {})
    await page.menuSays(2)
    assert.deepEqual(
      page.troubles().map(([title]) => title),
      ["The new drivers could not be loaded"],
    )
    assert.doesNotMatch(page.words(), /Nobody waits/)
    if (address === DRIVERS) assert.equal(page.box()?.[0], "2 new drivers wait for your yes")
  }
})

test("since when somebody waits goes by the server's clock, whatever the clock of this computer says", async (t) => {
  const applications = [application("rico", "Luna", "2031-03-05T01:00:00.000Z")]
  const page = await openDrivers(t, NEW_DRIVERS, { applications, inMenu: 1, serverTime: "2031-03-05T02:00:00.000Z" })
  assert.match(page.words(), /\|Waiting since 9:00 AM\|/)
})

test("somebody whose access was revoked is found from the list of drivers, without typing the name again", async (t) => {
  const page = await openDrivers(t, DRIVERS)
  await page.type("romy")
  assert.deepEqual(page.empty(), [
    "No drivers match",
    'Try another search term or municipality. A driver whose access was revoked stands under New drivers: choose "Access revoked" there.',
  ])
  await page.go(NEW_DRIVERS)
  assert.equal(page.empty()[0], "Nobody found")
  await page.press("Search all")
  assert.deepEqual([page.typed(), page.shown()], ["romy", ["Romy Ventura"]])

  await page.type("somebody else")
  await page.press("Clear search")
  assert.equal(page.shown()?.length, 5)
  await page.go(DRIVERS)
  await page.type("somebody else")
  await page.press("Clear search")
  assert.equal(page.typed(), "")
  assert.deepEqual(page.focused, ["Filter new drivers by status", "Search new drivers", "Search drivers"])
})

test("the box is there at once with the number of the menu, while the list is still on its way", async (t) => {
  const page = await openDrivers(t, DRIVERS, { inMenu: 3, isSlow: true })
  assert.equal(page.box()?.[0], "3 new drivers wait for your yes")
  await page.chooseTown("Luna")
  assert.equal(page.box(), null, "how many of them are from Luna is not known yet")
})

for (const { tab, address, stays, later, failed } of [
  {
    tab: "Drivers",
    address: DRIVERS,
    stays: ["0917 000 1109", "1 approved driver.", "3 new drivers wait for your yes"],
    later: "10m ago",
    failed: ["The new drivers could not be loaded", "The approved drivers could not be loaded"],
  },
  {
    tab: "New drivers",
    address: NEW_DRIVERS,
    stays: ["Nestor Balao", "Waiting since"],
    later: "",
    failed: ["The new drivers could not be loaded"],
  },
]) {
  test(`the internet goes away on the tab ${tab}: the list stays and says how old it is; without a list nothing is made up`, async (t) => {
    const { words, troubles, shown, box, server, client } = await openDrivers(t, address, { inMenu: 3 })
    for (const part of stays) assert.ok(words().includes(part), `at first: ${part}`)
    assert.deepEqual(troubles(), [])

    server.isAway = true
    const tenMinutesAgo = Date.now() - 600_000
    for (const query of client.getQueryCache().getAll()) query.setState({ dataUpdatedAt: tenMinutesAgo })
    await act(async () => void client.refetchQueries())
    await settle()
    for (const part of [...stays, later]) assert.ok(words().includes(part), `without internet: ${part}`)
    const old = `What you see is from ${timeWords(new Date(tenMinutesAgo), new Date())}. The page keeps trying.`
    assert.deepEqual(troubles(), [["The list is not up to date", old]])

    // Opened without internet there is no list, and that is not an empty one.
    await act(async () => void client.resetQueries())
    await settle()
    assert.deepEqual(
      troubles().map(([title]) => title),
      failed,
    )
    assert.doesNotMatch(words(), /Nobody waits|No drivers|No approved/)
    assert.deepEqual([box(), shown()], [null, []], "nor a number")
  })
}

test("on a phone everything to press is 44 px high, in both lists", async (t) => {
  for (const address of [DRIVERS, `${NEW_DRIVERS}&status=all`]) {
    const { html } = await openDrivers(t, address)
    const parts = [...html().matchAll(/<(?:a|button|input) [^>]*>/g)].map(([part]) => part)
    assert.ok(parts.length > 5)
    // "h-9" alone is the height on a phone too, "sm:h-9" only on wider screens.
    assert.deepEqual(
      parts.filter((part) => /[" ](min-)?h-(?!11[" ])/.test(part)),
      [],
      address,
    )
  }
})

test("nobody has paid for a cancelled ride: its fare is empty on the page of its driver too, as on Rides", async (t) => {
  const { default: DriverDetail } = await import("./driver-detail")
  const driver = { ...application("wilma", "Luna", at, { approvalStatus: "approved" }), role: "driver", municipality: "Luna" }
  const page = await open(t, () => DriverDetail(), "/drivers/wilma", "/drivers/:id", {}, driver, [
    { id: 412, createdAt: at, status: "completed", fareAmount: 45 },
    { id: 411, createdAt: at, status: "cancelled", fareAmount: 45, cancelledByRole: "passenger" },
    { id: 410, createdAt: at, status: "completed" },
  ])
  const rows = page.html().split(/>#(?=\d+<)/).slice(1)
  assert.deepEqual(
    rows.map((row) => /<td[^>]*text-right[^>]*>([^<]*)</.exec(row)?.[1]),
    ["₱45.00", "—", "—"],
  )
})

test("the page of a driver says who still waits, and leads back to New drivers until somebody said yes", async (t) => {
  const { default: DriverDetail } = await import("./driver-detail")
  for (const [approvalStatus, word, list] of [
    ["pending", "Waiting for your yes", "New drivers"],
    ["rejected", "Rejected", "New drivers"],
    ["revoked", "Access revoked", "New drivers"],
    ["approved", "Approved", "Drivers"],
  ] as const) {
    const driver = { ...application("nestor", "Flora", at), role: "driver", approvalStatus, municipality: "Flora" }
    const page = await open(t, () => DriverDetail(), "/drivers/nestor", "/drivers/:id", {}, driver)
    const [, address, name] = /<a[^>]*href="([^"]*)"[^>]*><svg.*?<\/svg>([^<]*)</.exec(page.html())!
    assert.deepEqual([name, address], [list, list === "Drivers" ? DRIVERS : NEW_DRIVERS], approvalStatus)
    assert.ok(page.words().includes(`|${word}|`), `${approvalStatus}: ${word}`)
  }
})

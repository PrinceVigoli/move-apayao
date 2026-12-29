import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  getAdminListEtrikeRoutesQueryKey,
  getGetAdminFixedLoopServiceQueryKey,
  useAdminListEtrikeRoutes,
  type AdminEtrikeRoute,
  type AdminFixedLoopServiceResponse,
} from "@workspace/api-client-react"

const NOT_SURE =
  "It is not sure that the stops were saved: The server did not answer. What you typed is still here: check your connection and save again. If the page then says that the stops were changed, that was probably your first save."

const counts = { willUpdate: 4, willKeep: 0, withReservations: 0 }
const ejeep: AdminFixedLoopServiceResponse = {
  service: {
    id: 1, name: "E-jeep", unitLabel: "E-jeep", enabled: true, version: "v1",
    outboundStops: [{ key: "market", name: "Pudtol Market" }, { key: "asc", name: "ASC Gate" }],
    returnStops: [{ key: "asc", name: "ASC Gate" }, { key: "market", name: "Pudtol Market" }],
  },
  upcomingDepartures: { willUpdate: 8, willKeep: 0, withReservations: 0, byDirection: { outboundStops: counts, returnStops: counts } },
  limits: { minStops: 2, maxStops: 30, maxNameLength: 120 },
  pinBounds: { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 },
}
const stop = (id: number, name: string, lat: number, isEnd: boolean) =>
  ({ id, name, sequence: id, lat, lon: 121.3, isEnd, directionLabel: "towards ASC Gate", waitingCount: 0 })
const etrike = {
  id: 3, name: "Luna Loop", fare: 15, municipality: "Luna", description: null, isActive: true, stopsVersion: 4,
  stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [],
  stops: [stop(1, "Pudtol Market", 18.3, true), stop(2, "ASC Gate", 18.36, true)],
} as unknown as AdminEtrikeRoute

/** What the server does with the stops that are sent to it. */
let save: () => Response | Promise<Response>
/** The server has newer stops than the ones that were opened. */
let changed: boolean
/** What the server says instead of the stops, when a test wants that. */
let instead: (() => Response | Promise<Response>) | null
let sent: string[]
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  if (init.method === "PUT") {
    sent.push(url)
    return save()
  }
  if (instead) return instead()
  const service = { ...ejeep.service, version: changed ? "v2" : "v1" }
  return Response.json(url === "/api/admin/fixed-loop/service" ? { ...ejeep, service } : { routes: [etrike] })
}) as typeof fetch

let client: QueryClient
let opened: Array<() => Promise<void>>
beforeEach(() => {
  changed = false
  instead = null
  sent = []
  opened = []
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
})
afterEach(async () => {
  for (const end of opened) await end()
  client.clear()
})

const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
const nothing = () => {}

/** Opens one of the two editors, renames its first stop and saves. */
async function saveIn(kind: "e-jeep" | "e-trike") {
  const { EjeepStopsEditor } = await import("./ejeep-stops-editor")
  const { EtrikeStopsEditor } = await import("./etrike-stops-editor")
  const { ErrorState, NotUpToDate } = await import("./query-state")
  const { useToast } = await import("../hooks/use-toast")
  const Etrike = () => {
    // As on the page, the list of all routes is open behind the editor.
    useAdminListEtrikeRoutes()
    return EtrikeStopsEditor({ route: { ...etrike, stopsVersion: changed ? 5 : 4 }, onDirtyChange: nothing })
  }
  const view = await run(
    kind === "e-jeep" ? () => EjeepStopsEditor() : Etrike,
    (node: ReactNode) => createElement(QueryClientProvider, { client }, node),
  )
  const messages = await run(() => {
    const [message] = useToast().toasts
    return `${message?.title}: ${message?.description}`
  })
  opened.push(view.end, messages.end)
  await settle()

  const parts = () => elementsIn(view.tree())
  const press = async (button: ReturnType<typeof parts>[number]) => {
    await act(async () => (button.props.onClick as () => void)())
    await settle()
  }
  const buttons = (words: string) => parts().filter((part) => part.props.onClick !== undefined && textOf(part) === words)
  const saveButtons = () => buttons("Save changes")
  // One part holds all the e-jeep stops of a direction; each e-trike stop is a part of its own.
  const list = () => parts().find((part) => part.props.onRename !== undefined)!.props as {
    stops?: { name: string }[]
    stop?: { name: string }
    onRename: (...change: unknown[]) => void
  }
  const { stops, onRename } = list()
  await act(async () => onRename(...(stops ? [stops[0]] : []), "Pudtol Public Market"))
  await press(saveButtons()[0]!)
  await press(saveButtons()[1]!)
  assert.equal(sent.length, 1)
  const box = parts().find((part) => part.type === ErrorState)
  return {
    box: `${box?.props.title}: ${box?.props.message}`,
    message: messages.tree(),
    /** Presses "Save changes" once more, and reads the page with the question. */
    async again() {
      await press(saveButtons()[0]!)
      return textOf(view.tree())
    },
    async loadLatest() {
      await press(buttons(kind === "e-jeep" ? "Reload latest stops" : "Load latest")[0]!)
      const old = parts().find((part) => part.type === NotUpToDate)
      return {
        first: (list().stops?.[0] ?? list().stop)?.name,
        message: messages.tree(),
        old: old && elementsIn(NotUpToDate(old.props as never))[0]?.props.message,
      }
    },
  }
}

for (const kind of ["e-jeep", "e-trike"] as const) {
  test(`${kind}: the server saved the stops but its answer got lost, and the admin reads that it is not sure`, async () => {
    save = () => Promise.reject(new TypeError("Failed to fetch"))
    const { box, message } = await saveIn(kind)
    assert.equal(box, NOT_SURE)
    assert.equal(message, NOT_SURE, "the message in the corner says the same")
  })

  test(`${kind}: after a lost answer the admin saves again, and does not read that another admin changed the stops`, async () => {
    save = () => {
      changed = true
      return Promise.reject(new TypeError("Failed to fetch"))
    }
    const text = await (await saveIn(kind)).again()
    assert.match(text, /stops were changed after you opened them/)
    assert.match(text, /The stops have just been changed\. Saving will be refused; (re)?load the latest stops instead\./)
    assert.doesNotMatch(text, /another admin/i)
  })

  test(`${kind}: the newest stops can't be loaded after a refused save: what was typed stays`, async () => {
    save = () => Response.json({ error: "Stops changed", code: "STOPS_VERSION_CONFLICT" }, { status: 409 })
    const page = await saveIn(kind)
    instead = () => Promise.reject(new TypeError("Failed to fetch"))
    const failed = await page.loadLatest()
    assert.equal(failed.first, "Pudtol Public Market")
    assert.equal(failed.message, `Could not ${kind === "e-jeep" ? "reload the stops" : "load the latest stops"}: Try again in a moment.`)
    // They can't be saved over the newer stops: no line may say that the work can go on.
    if (kind === "e-jeep") assert.equal(failed.old, "The page keeps trying.")

    instead = null
    assert.equal((await page.loadLatest()).first, "Pudtol Market")
  })

  test(`${kind}: stops are saved while the page can't be read again: it does not pass for up to date`, async () => {
    const key = kind === "e-jeep" ? getGetAdminFixedLoopServiceQueryKey() : getAdminListEtrikeRoutesQueryKey()
    let before: number | undefined
    save = () => {
      before = client.getQueryState(key)?.dataUpdatedAt
      instead = () => Promise.reject(new TypeError("Failed to fetch"))
      return Response.json(
        kind === "e-jeep"
          ? { ...ejeep, changed: true, departures: { updated: 0, kept: 0 }, service: { ...ejeep.service, version: "v2" } }
          : { ...etrike, stopsVersion: 5 },
      )
    }
    await saveIn(kind)
    const { data, dataUpdatedAt, status } = client.getQueryState<{ service?: { version: string }; routes?: AdminEtrikeRoute[] }>(key)!
    assert.equal(data?.service?.version ?? data?.routes?.[0]!.stopsVersion, kind === "e-jeep" ? "v2" : 5)
    assert.deepEqual([dataUpdatedAt, status], [before, "error"])
  })

  test(`${kind}: a fault on the server is said in plain words, and that the stops can be saved all the same`, async () => {
    save = () => Response.json({ error: "Internal server error" }, { status: 500 })
    const { box } = await saveIn(kind)
    assert.equal(box, "It is not sure that the stops were saved: The server has a problem. Try again in a moment.")
  })

  test(`${kind}: stops that the server refuses keep its own reason`, async () => {
    save = () => Response.json({ error: "Two stops have the same name." }, { status: 400 })
    const { box } = await saveIn(kind)
    assert.equal(box, "The stops were not saved: Two stops have the same name.")
  })
}

test("e-jeep: the line breaks while an admin works on the stops: the work stays and can go on", async () => {
  const { EjeepStopsEditor } = await import("./ejeep-stops-editor")
  const { ErrorState, NotUpToDate } = await import("./query-state")
  const view = await run(() => EjeepStopsEditor(), (node: ReactNode) => createElement(QueryClientProvider, { client }, node))
  opened.push(view.end)
  await settle()
  const parts = () => elementsIn(view.tree())
  const list = () => parts().find((part) => part.props.onRename !== undefined)?.props as { stops: { name: string }[]; onRename: (stop: unknown, name: string) => void } | undefined
  const boxes = () =>
    parts().flatMap((part) => (part.type === NotUpToDate ? elementsIn(NotUpToDate(part.props as never)) : [part])).filter((part) => part.type === ErrorState).map((part) => part.props.title)
  const readAgain = async () => {
    await act(async () => void client.refetchQueries())
    await settle()
  }
  await act(async () => list()!.onRename(list()!.stops[0], "Pudtol Public Market"))
  assert.deepEqual(boxes(), [])

  instead = () => Promise.reject(new TypeError("Failed to fetch"))
  await readAgain()
  assert.equal(list()?.stops[0]!.name, "Pudtol Public Market")
  assert.deepEqual(boxes(), ["The newest stops could not be loaded"])

  // Who may not change the stops any more can't save what is typed here either.
  instead = () => Response.json({ error: "Forbidden: insufficient permissions" }, { status: 403 })
  await readAgain()
  assert.equal(list(), undefined)
  assert.deepEqual(boxes(), ["Only provincial admins can edit e-jeep stops"])
})

test("e-jeep: an admin who may not change the stops any more reads who can", async () => {
  save = () => Response.json({ error: "Forbidden: insufficient permissions" }, { status: 403 })
  const { box } = await saveIn("e-jeep")
  assert.equal(box, "The stops were not saved: Only provincial admins can change the e-jeep stops.")
})

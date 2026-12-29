import { useCallback, useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  adminCreateEtrikeRoute,
  getAdminListEtrikeRoutesQueryKey,
  useAdminCreateEtrikeRoute,
  useAdminListEtrikeRoutes,
  type AdminListEtrikeRoutesResponse,
} from "@workspace/api-client-react"
import { Info, Loader2, MapPin } from "lucide-react"
import { loadState } from "@/lib/load-state"
import { failedTitle, givesUp, isListFromBefore, maybeSaved, NEW_NOT_SURE } from "@/lib/request-error"
import { formatPHP } from "@/lib/utils"
import { ETRIKE_STOPS_LEAVE_MESSAGE, draftFromPicker, toStopInputs, validateEtrikeDraft } from "@/lib/etrike-stops"
import {
  ETRIKE_ROUTES_POLL_MS,
  createRouteBody,
  discardNewRouteWarning,
  etrikeAdminErrorText,
  routeWaitingNow,
  upsertRouteInList,
  validateRouteDetails,
  type RouteDetailsErrors,
  type RouteDetailsForm,
} from "@/lib/etrike-routes"
import { changeLoaded, readAgain } from "@/lib/change-loaded"
import { useToast } from "@/hooks/use-toast"
import { useReturnFocus } from "@/hooks/use-return-focus"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { RouteMapPicker, RouteStopsMap, type RouteStop } from "@/components/route-map-picker"
import {
  EtrikeRouteDetails,
  EtrikeRouteDrivers,
  EtrikeRouteFields,
  EtrikeRouteWaits,
} from "@/components/etrike-route-panels"
import { EtrikeStopsEditor } from "@/components/etrike-stops-editor"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { EmptyState, ErrorState, NotUpToDate } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { NewButton } from "@/components/new-button"

const EMPTY_FORM: RouteDetailsForm = { name: "", fare: "", description: "", municipality: "" }

/**
 * The server asks for the road before it saves a new route, 13 seconds at most
 * (`legsFor`). So long after a lost answer the route can still come.
 */
const MAY_STILL_COME_MS = 15_000

export default function EtrikeRoutes() {
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [form, setForm] = useState<RouteDetailsForm>(EMPTY_FORM)
  const [stops, setStops] = useState<RouteStop[]>([])
  const [errors, setErrors] = useState<RouteDetailsErrors>({})
  const [stopsError, setStopsError] = useState<string | null>(null)
  // Why the new route was not made. `listFrom`: its answer got lost, so it may be there all the same; from when the list was.
  // `mayCome`: the server may still be at it, so a list without it says nothing yet.
  const [createProblem, setCreateProblem] = useState<{ title: string; message: string; listFrom?: number; mayCome?: boolean } | null>(null)
  // The route whose Manage dialog is open.
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(null)
  // A route just created: its stops still have the map picker's "Stop N" names and no ends.
  const [createdRouteId, setCreatedRouteId] = useState<number | null>(null)
  // The open route's stops editor has unsaved edits.
  const [stopsDirty, setStopsDirty] = useState(false)
  const onStopsDirtyChange = useCallback((dirty: boolean) => setStopsDirty(dirty), [])
  // The button that opened the create dialog, and whether focus moves on to the Manage dialog.
  const createOpener = useRef<HTMLElement | null>(null)
  const createHandsOffFocus = useRef(false)
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const createReturnFocus = useReturnFocus()
  const manageReturnFocus = useReturnFocus()
  const PageIcon = navIcon("/etrike-routes")

  const listKey = getAdminListEtrikeRoutesQueryKey()
  const list = useAdminListEtrikeRoutes({
    query: { queryKey: listKey, refetchInterval: ETRIKE_ROUTES_POLL_MS },
  })
  const { data, isFetching, refetch } = list
  const state = loadState(list)
  const old = <NotUpToDate query={list} title="The routes are not up to date" />
  const createMutation = useAdminCreateEtrikeRoute({
    mutation: { mutationFn: givesUp(({ data }, options) => adminCreateEtrikeRoute(data, options)) },
  })

  const routes = data?.routes ?? []
  // Read from the polled list, so every tab shows the latest saved route.
  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null

  const setField = (field: keyof RouteDetailsForm, value: string) => setForm((prev) => ({ ...prev, [field]: value }))

  const openCreate = (opener: HTMLElement) => {
    createReturnFocus.remember(opener)
    createOpener.current = opener
    // Is the unsure one in the list, then it was saved. Else nobody types it twice.
    if (routes.some((route) => route.name === form.name.trim())) resetForm()
    setCreateProblem(null)
    setIsCreateOpen(true)
  }

  const closeManage = () => {
    if (stopsDirty && !window.confirm(ETRIKE_STOPS_LEAVE_MESSAGE)) return
    setSelectedRouteId(null)
    setCreatedRouteId(null)
  }

  const resetForm = () => {
    setForm(EMPTY_FORM)
    setStops([])
    setErrors({})
    setStopsError(null)
    setCreateProblem(null)
  }

  // Every way out of the create dialog (Cancel, Escape, X, overlay) clears the
  // draft, after asking first when stops are already placed on the map. Only
  // who has to look in the list whether it was saved keeps the draft.
  const closeCreate = () => {
    if (createMutation.isPending) return
    if (createProblem?.listFrom === undefined) {
      const warning = discardNewRouteWarning(stops.length)
      if (warning && !window.confirm(warning)) return
      resetForm()
    }
    setIsCreateOpen(false)
  }

  const handleCreate = () => {
    const details = validateRouteDetails(form)
    const draft = draftFromPicker(stops)
    const stopMessages = validateEtrikeDraft(draft).messages
    setErrors(details.ok ? {} : details.errors)
    setStopsError(stopMessages[0] ?? null)
    setCreateProblem(null)
    if (!details.ok || stopMessages.length > 0) return

    createMutation.mutate(
      { data: createRouteBody(details.value, toStopInputs(draft)) },
      {
        onSuccess: (created) => {
          // Open the new route's stops next, so the admin names them and marks the ends.
          createHandsOffFocus.current = true
          manageReturnFocus.remember(createOpener.current)
          setIsCreateOpen(false)
          resetForm()
          // First, or it would take the change back. A first reading of the page would not have the new route.
          void queryClient.cancelQueries({ queryKey: listKey })
          changeLoaded(queryClient, { queryKey: listKey }, (old: AdminListEtrikeRoutesResponse) => upsertRouteInList(old, created))
          void queryClient.invalidateQueries({ queryKey: listKey })
          setSelectedRouteId(created.id)
          setCreatedRouteId(created.id)
          toast({ title: "Route created" })
        },
        onError: (error) => {
          readAgain(queryClient, { queryKey: listKey })
          const unsure = maybeSaved(error)
          setCreateProblem({
            title: failedTitle(error, "The route was not created", "the route was saved"),
            message: unsure ? NEW_NOT_SURE : etrikeAdminErrorText(error, "Please try again."),
            listFrom: unsure ? (queryClient.getQueryState(listKey)?.dataUpdatedAt ?? 0) : undefined,
            mayCome: unsure,
          })
        },
      },
    )
  }

  useEffect(() => {
    if (!createProblem?.mayCome) return
    const timer = setTimeout(() => {
      const queryKey = getAdminListEtrikeRoutesQueryKey()
      setCreateProblem({ ...createProblem, mayCome: false, listFrom: queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0 })
      readAgain(queryClient, { queryKey })
    }, MAY_STILL_COME_MS)
    return () => clearTimeout(timer)
  }, [createProblem, queryClient])

  const waits = createProblem?.mayCome === true || isListFromBefore(createProblem?.listFrom, list)
  const newRouteButton = (variant: "default" | "outline") => (
    <NewButton
      variant={variant}
      size={variant === "outline" ? "sm" : "default"}
      waits={waits}
      onClick={(event) => openCreate(event.currentTarget)}
    >
      New e-trike route
    </NewButton>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="E-trike routes"
        icon={PageIcon}
        description="LGU e-trike routes, their stops, drivers and waiting passengers."
        meta={["Refreshes every 15 seconds", "Dates are Manila dates"]}
        actions={newRouteButton("default")}
      />

      {old}
      {state === "loading" ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" role="status">
          <span className="sr-only">Loading e-trike routes…</span>
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-44 w-full rounded-xl" aria-hidden="true" />
          ))}
        </div>
      ) : state === "failed" ? (
        <ErrorState
          title="E-trike routes could not be loaded"
          message="An empty list here does not mean that there are no routes. Check your connection and try again."
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      ) : routes.length === 0 ? (
        <div className="rounded-xl border border-dashed">
          <EmptyState
            icon={PageIcon}
            title="No e-trike routes yet"
            description="Place a route's stops on the map to add it."
            action={newRouteButton("outline")}
          />
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="E-trike routes">
          {routes.map((route) => (
            <li
              key={route.id}
              className="flex flex-col rounded-xl border border-card-border bg-card p-5 text-card-foreground shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold leading-tight" title={route.name}>
                    {route.name}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">{route.municipality ?? "No municipality"}</p>
                </div>
                <ToneBadge tone={route.isActive ? "success" : "neutral"} className="shrink-0">
                  {route.isActive ? "Active" : "Inactive"}
                </ToneBadge>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border bg-surface-sunken p-3 text-sm">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Fare</dt>
                  <dd className="font-semibold tabular-nums">{formatPHP(route.fare)}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Stops</dt>
                  <dd className="font-semibold tabular-nums">{route.stopCount}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Live e-trikes</dt>
                  <dd className="font-semibold tabular-nums">{route.liveVehicleCount}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Waiting now</dt>
                  <dd className="font-semibold tabular-nums">{routeWaitingNow(route)}</dd>
                </div>
              </dl>

              <div className="mt-auto pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full gap-2"
                  onClick={(event) => {
                    manageReturnFocus.remember(event.currentTarget)
                    setSelectedRouteId(route.id)
                  }}
                  aria-label={`Manage: ${route.name}`}
                >
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  Manage
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={isCreateOpen}
        onOpenChange={(open) => (open ? setIsCreateOpen(true) : closeCreate())}
      >
        <DialogContent
          className="max-h-[92vh] max-w-3xl overflow-y-auto"
          onCloseAutoFocus={(event) => {
            if (createHandsOffFocus.current) {
              // The Manage dialog has opened and holds focus.
              createHandsOffFocus.current = false
              event.preventDefault()
              return
            }
            createReturnFocus.onCloseAutoFocus(event)
          }}
        >
          <DialogHeader>
            <DialogTitle>New e-trike route</DialogTitle>
            <DialogDescription>
              Click the map to place stops in riding order. After the last stop the e-trike goes back to stop 1.
            </DialogDescription>
          </DialogHeader>
          <form
            id="create-etrike-route"
            className="grid gap-6 py-2 md:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault()
              handleCreate()
            }}
            noValidate
          >
            <EtrikeRouteFields idPrefix="etrike-route" form={form} errors={errors} onChange={setField} />
            <div className="space-y-2">
              <p className="text-sm font-medium leading-none">Route stops</p>
              <RouteMapPicker stops={stops} onChange={setStops} />
              {stopsError && (
                <p className="text-xs font-medium text-destructive-strong" role="alert">
                  {stopsError}
                </p>
              )}
            </div>
          </form>
          {createProblem && <ErrorState compact title={createProblem.title} message={createProblem.message} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeCreate} disabled={createMutation.isPending}>
              Cancel
            </Button>
            {/* After a lost answer nobody presses again before the look in the list. */}
            <Button type="submit" form="create-etrike-route" disabled={createMutation.isPending || createProblem?.listFrom !== undefined}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {createMutation.isPending ? "Creating…" : "Create route"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={selectedRoute !== null} onOpenChange={(open) => !open && closeManage()}>
        <DialogContent
          className="max-h-[92vh] max-w-5xl overflow-y-auto"
          onCloseAutoFocus={manageReturnFocus.onCloseAutoFocus}
        >
          {selectedRoute && (
            <>
              <DialogHeader>
                <DialogTitle>{selectedRoute.name}</DialogTitle>
                <DialogDescription>
                  {selectedRoute.municipality ?? "No municipality"} · {formatPHP(selectedRoute.fare)} ·{" "}
                  {selectedRoute.isActive ? "Active" : "Inactive"}
                </DialogDescription>
              </DialogHeader>
              {old}
              <Tabs defaultValue="stops">
                <TabsList>
                  <TabsTrigger value="stops">Stops</TabsTrigger>
                  <TabsTrigger value="details">Details</TabsTrigger>
                  <TabsTrigger value="drivers">Drivers</TabsTrigger>
                  <TabsTrigger value="waiting">Waiting</TabsTrigger>
                </TabsList>
                {/* Kept mounted while hidden, so the stops editor's unsaved draft survives a tab switch. */}
                <TabsContent value="stops" forceMount className="space-y-4 data-[state=inactive]:hidden">
                  <RouteStopsMap stops={selectedRoute.stops} routePolyline={selectedRoute.polyline} />
                  {selectedRouteId === createdRouteId && (
                    <p role="status" className="flex gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm font-medium">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      Name the stops and mark the route ends.
                    </p>
                  )}
                  <EtrikeStopsEditor key={selectedRoute.id} route={selectedRoute} onDirtyChange={onStopsDirtyChange} />
                </TabsContent>
                <TabsContent value="details">
                  <EtrikeRouteDetails route={selectedRoute} />
                </TabsContent>
                <TabsContent value="drivers">
                  <EtrikeRouteDrivers route={selectedRoute} routes={routes} />
                </TabsContent>
                <TabsContent value="waiting">
                  <EtrikeRouteWaits route={selectedRoute} />
                </TabsContent>
              </Tabs>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

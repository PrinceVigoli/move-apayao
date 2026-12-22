import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getAdminListEtrikeRoutesQueryKey,
  useAdminCreateEtrikeRoute,
  useAdminListEtrikeRoutes,
  type AdminListEtrikeRoutesResponse,
} from "@workspace/api-client-react"
import { Loader2, MapPin, PlusCircle } from "lucide-react"
import { formatPHP } from "@/lib/utils"
import { draftFromPicker, toStopInputs, validateEtrikeDraft } from "@/lib/etrike-stops"
import {
  ETRIKE_ROUTES_POLL_MS,
  createRouteBody,
  etrikeAdminErrorText,
  routeWaitingNow,
  upsertRouteInList,
  validateRouteDetails,
  type RouteDetailsErrors,
  type RouteDetailsForm,
} from "@/lib/etrike-routes"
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
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { EmptyState, ErrorState } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"

const EMPTY_FORM: RouteDetailsForm = { name: "", fare: "", description: "", municipality: "" }

export default function EtrikeRoutes() {
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [form, setForm] = useState<RouteDetailsForm>(EMPTY_FORM)
  const [stops, setStops] = useState<RouteStop[]>([])
  const [errors, setErrors] = useState<RouteDetailsErrors>({})
  const [stopsError, setStopsError] = useState<string | null>(null)
  // The route whose Manage dialog is open.
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(null)
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const createReturnFocus = useReturnFocus()
  const manageReturnFocus = useReturnFocus()
  const PageIcon = navIcon("/etrike-routes")

  const listKey = getAdminListEtrikeRoutesQueryKey()
  const { data, isLoading, isError, isFetching, refetch } = useAdminListEtrikeRoutes({
    query: { queryKey: listKey, refetchInterval: ETRIKE_ROUTES_POLL_MS },
  })
  const createMutation = useAdminCreateEtrikeRoute()

  const routes = data?.routes ?? []
  // Read from the polled list, so every tab shows the latest saved route.
  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null

  const setField = (field: keyof RouteDetailsForm, value: string) => setForm((prev) => ({ ...prev, [field]: value }))

  const openCreate = (opener: HTMLElement) => {
    createReturnFocus.remember(opener)
    setIsCreateOpen(true)
  }

  const resetForm = () => {
    setForm(EMPTY_FORM)
    setStops([])
    setErrors({})
    setStopsError(null)
  }

  const handleCreate = () => {
    const details = validateRouteDetails(form)
    const draft = draftFromPicker(stops)
    const stopMessages = validateEtrikeDraft(draft).messages
    setErrors(details.ok ? {} : details.errors)
    setStopsError(stopMessages[0] ?? null)
    if (!details.ok || stopMessages.length > 0) return

    createMutation.mutate(
      { data: createRouteBody(details.value, toStopInputs(draft)) },
      {
        onSuccess: (created) => {
          setIsCreateOpen(false)
          resetForm()
          queryClient.setQueryData<AdminListEtrikeRoutesResponse>(listKey, (old) => upsertRouteInList(old, created))
          void queryClient.invalidateQueries({ queryKey: listKey })
          toast({ title: "Route created" })
        },
        onError: (error) => {
          toast({ title: etrikeAdminErrorText(error, "Could not create the route."), variant: "destructive" })
        },
      },
    )
  }

  const newRouteButton = (variant: "default" | "outline") => (
    <Button
      variant={variant}
      size={variant === "outline" ? "sm" : "default"}
      className="gap-2"
      onClick={(event) => openCreate(event.currentTarget)}
    >
      <PlusCircle className="h-4 w-4" aria-hidden="true" />
      New e-trike route
    </Button>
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

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" role="status">
          <span className="sr-only">Loading e-trike routes…</span>
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-44 w-full rounded-xl" aria-hidden="true" />
          ))}
        </div>
      ) : isError && !data ? (
        <ErrorState
          title="E-trike routes could not be loaded"
          message="The route list is empty until it loads. Nothing here is placeholder data."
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
        onOpenChange={(open) => {
          setIsCreateOpen(open)
          if (!open) resetForm()
        }}
      >
        <DialogContent
          className="max-h-[92vh] max-w-3xl overflow-y-auto"
          onCloseAutoFocus={createReturnFocus.onCloseAutoFocus}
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
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="create-etrike-route" disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {createMutation.isPending ? "Creating…" : "Create route"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={selectedRoute !== null} onOpenChange={(open) => !open && setSelectedRouteId(null)}>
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
                  {/* The stops editor goes here. */}
                  <ol className="space-y-2" aria-label="Stops in riding order">
                    {selectedRoute.stops.map((stop) => (
                      <li key={stop.id} className="flex items-center gap-3 rounded-lg border bg-surface-sunken p-3 text-sm">
                        <span className="w-6 shrink-0 text-right font-semibold tabular-nums">{stop.sequence}</span>
                        <span className="min-w-0 flex-1 truncate font-medium">{stop.name}</span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">{stop.waitingCount} waiting</span>
                      </li>
                    ))}
                  </ol>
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

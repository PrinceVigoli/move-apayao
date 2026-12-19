import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  fixedLoopDirection,
  formatManilaTime,
  getGetLoopRouteQueryKey,
  getListLoopDriverAssignmentsQueryKey,
  useAssignLoopDriver,
  useCreateLoopRoute,
  useGetFixedLoopService,
  useGetLoopRoute,
  useListDriverApplications,
  useListAdminFixedLoopRuns,
  getListAdminFixedLoopRunsQueryKey,
  useListLoopDriverAssignments,
  useListLoopRoutes,
  useUnassignLoopDriver,
} from "@workspace/api-client-react"
import type { FixedLoopStop, LoopRoute } from "@workspace/api-client-react"
import { formatPHP } from "@/lib/utils"
import { formatKm, isFullyMeasured } from "@/lib/distance"
import { useToast } from "@/hooks/use-toast"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Bus,
  CalendarDays,
  Loader2,
  MapPin,
  MapPinOff,
  Navigation,
  PlusCircle,
  Route,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { RouteMapPicker, RouteStopsMap, type RouteStop } from "@/components/route-map-picker"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { cn } from "@/lib/utils"

const RUN_COLUMNS = 5

type CreateErrors = Partial<Record<"name" | "stops", string>>

/**
 * The route list carries no stop count. A route whose stops were turned into
 * a road route always has a distance or a saved polyline, so a route with
 * neither has nothing mapped yet (usually: no stops at all).
 */
function isMapped(route: LoopRoute): boolean {
  return route.distanceKm != null || route.routePolyline != null
}

/** Fixed-loop fares are not stored per route, so 0 means "not set", not "free". */
function fareText(baseFare: number): string | null {
  return baseFare > 0 ? formatPHP(baseFare) : null
}

function StopList({ title, stops, id }: { title: string; stops: FixedLoopStop[]; id: string }) {
  return (
    <div className="min-w-0 rounded-lg border bg-surface-sunken p-4">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {stops.length} stop{stops.length === 1 ? "" : "s"} in riding order
      </p>
      {stops.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No stops are set for this direction.</p>
      ) : (
        <ol aria-labelledby={id} className="mt-3 space-y-0">
          {stops.map((stop, index) => (
            <li key={stop.key} className="relative flex gap-3 pb-3 last:pb-0">
              {index < stops.length - 1 && (
                <span className="absolute left-[11px] top-6 h-[calc(100%-1.25rem)] w-px bg-border" aria-hidden="true" />
              )}
              <span
                className={cn(
                  "relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums",
                  index === 0 || index === stops.length - 1
                    ? "bg-primary text-primary-foreground"
                    : "border bg-card text-muted-foreground",
                )}
                aria-hidden="true"
              >
                {index + 1}
              </span>
              <span className="min-w-0 pt-0.5 text-sm">
                <span className="font-medium">{stop.name}</span>
                {stop.lat == null || stop.lon == null ? (
                  <span className="ml-2 text-xs text-muted-foreground">(no map position)</span>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export default function Loops() {
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [routeName, setRouteName] = useState("")
  const [baseFare, setBaseFare] = useState("40")
  const [description, setDescription] = useState("")
  const [stops, setStops] = useState<RouteStop[]>([])
  const [createErrors, setCreateErrors] = useState<CreateErrors>({})
  const [selectedRouteId, setSelectedRouteId] = useState<number | null>(null)
  const [selectedDriverId, setSelectedDriverId] = useState("")
  const [removingId, setRemovingId] = useState<number | null>(null)
  const { toast } = useToast()
  const queryClient = useQueryClient()

  const { data, isLoading, isError, isFetching, refetch } = useListLoopRoutes({
    query: { queryKey: ["list-loop-routes"] }
  })
  // Read-only: the e-jeep fixed loop's outbound and return stops.
  const fixedLoop = useGetFixedLoopService()

  const createMutation = useCreateLoopRoute()
  const routeDetail = useGetLoopRoute(
    selectedRouteId ?? 0,
    { includeRoute: true },
    {
      query: {
        queryKey: getGetLoopRouteQueryKey(selectedRouteId ?? 0, { includeRoute: true }),
        enabled: selectedRouteId !== null,
      },
    },
  )
  const loopAssignments = useListLoopDriverAssignments(selectedRouteId ?? 0, {
    query: {
      queryKey: getListLoopDriverAssignmentsQueryKey(selectedRouteId ?? 0),
      enabled: selectedRouteId !== null,
    },
  })
  const driverApplications = useListDriverApplications()
  const [runDate, setRunDate] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }))
  const operatorRuns = useListAdminFixedLoopRuns(
    { date: runDate },
    { query: { queryKey: getListAdminFixedLoopRunsQueryKey({ date: runDate }), enabled: runDate !== "" } },
  )
  const assignDriver = useAssignLoopDriver()
  const unassignDriver = useUnassignLoopDriver()

  const routes = data?.routes ?? []
  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null
  const selectedStops: RouteStop[] = (routeDetail.data?.stops ?? []).map((stop) => ({
    name: stop.name,
    sequence: stop.sequence,
    lat: stop.lat,
    lon: stop.lon,
  }))
  const selectedHasGeometry =
    selectedStops.length > 0 || Boolean(routeDetail.data?.route.routePolyline)
  const assignments = loopAssignments.data?.assignments ?? []
  const assignedDriverIds = new Set(assignments.map((assignment) => assignment.driverId))
  const eligibleDrivers = (driverApplications.data?.applications ?? []).filter(
    (driver) =>
      driver.approvalStatus === "approved" &&
      driver.isActive &&
      !assignedDriverIds.has(driver.userId),
  )

  const runList = operatorRuns.data?.runs ?? []
  // Daily kilometres per unit. A "~" marks a total that includes runs only
  // partly tracked or without GPS, so it may undercount.
  const unitTotals = Object.values(
    runList
      .filter((run) => run.status === "completed")
      .reduce<Record<string, { unitLabel: string; km: number; runs: number; incomplete: boolean }>>((acc, run) => {
        const row = (acc[run.unitLabel] ??= { unitLabel: run.unitLabel, km: 0, runs: 0, incomplete: false })
        row.runs += 1
        row.km += run.distanceKm ?? 0
        if (!isFullyMeasured(run.distanceSource)) row.incomplete = true
        return acc
      }, {}),
  )

  const refreshAssignments = async () => {
    if (selectedRouteId === null) return
    await queryClient.invalidateQueries({
      queryKey: getListLoopDriverAssignmentsQueryKey(selectedRouteId),
    })
  }

  const handleAssignDriver = () => {
    if (selectedRouteId === null || !selectedDriverId) return
    assignDriver.mutate(
      { id: selectedRouteId, data: { driverId: selectedDriverId } },
      {
        onSuccess: () => {
          setSelectedDriverId("")
          void refreshAssignments()
          toast({ title: "Driver assigned", description: "Live phone/IoT tracking now feeds this loop." })
        },
        onError: (error: any) => toast({
          title: "Assignment failed",
          description: error?.data?.error ?? error?.message ?? "Could not assign this driver.",
          variant: "destructive",
        }),
      },
    )
  }

  const handleUnassignDriver = (vehicleId: number) => {
    if (selectedRouteId === null) return
    setRemovingId(vehicleId)
    unassignDriver.mutate(
      { id: selectedRouteId, vehicleId },
      {
        onSuccess: () => {
          void refreshAssignments()
          toast({ title: "Driver removed", description: "The loop assignment was removed." })
        },
        onError: () => toast({
          title: "Removal failed",
          description: "Could not remove this loop assignment.",
          variant: "destructive",
        }),
        onSettled: () => setRemovingId(null),
      },
    )
  }

  const resetForm = () => {
    setRouteName("")
    setDescription("")
    setBaseFare("40")
    setStops([])
    setCreateErrors({})
  }

  const handleCreate = () => {
    const errors: CreateErrors = {}
    if (!routeName) errors.name = "Route name is required."
    if (stops.length < 2) errors.stops = "Add at least 2 stops on the map to define a route."
    else if (stops.some((stop) => !stop.name.trim())) errors.stops = "Give every stop a name."
    setCreateErrors(errors)
    if (Object.keys(errors).length > 0) return

    createMutation.mutate({
      data: {
        name: routeName,
        description,
        baseFare: Number(baseFare),
        stops,
      }
    }, {
      onSuccess: () => {
        setIsCreateOpen(false)
        resetForm()
        refetch()
        toast({ title: "Route created", description: `${routeName} has been added to the network.` })
      },
      onError: () => {
        toast({ title: "Creation failed", description: "Could not add route.", variant: "destructive" })
      }
    })
  }

  const service = fixedLoop.data?.service ?? null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Loop routes"
        icon={Route}
        description="The e-jeep fixed loop, its daily runs, and the loop routes designed for the network."
        meta={["Times are Manila time"]}
        actions={
          <Button className="gap-2" onClick={() => setIsCreateOpen(true)}>
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            New loop route
          </Button>
        }
      />

      <SectionCard
        title="E-jeep fixed loop"
        description="The live service passengers book. Stops are listed in the order the e-jeep serves them."
        actions={
          service ? (
            <div className="flex flex-wrap items-center gap-2">
              <ToneBadge tone="neutral" icon={Bus}>
                {service.unitLabel}
              </ToneBadge>
              <StatusBadge
                domain="fixedLoopRun"
                status={service.vehicleStatus}
                label={service.vehicleStatus === "off_duty" ? "Off duty" : undefined}
              />
            </div>
          ) : undefined
        }
      >
        {fixedLoop.isLoading ? (
          <LoadingState label="Loading the e-jeep loop stops" rows={3} />
        ) : fixedLoop.isError ? (
          <ErrorState
            compact
            title="The e-jeep loop stops could not be loaded"
            message="Runs and route designs below still work."
            onRetry={() => fixedLoop.refetch()}
            retrying={fixedLoop.isFetching}
          />
        ) : !service ? (
          <EmptyState
            compact
            icon={Bus}
            title="The e-jeep fixed loop is not set up"
            description="No fixed-loop service is configured on the server yet."
          />
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{service.name}</span>
              {" · "}
              {service.seatedCapacity} seated, {service.standingCapacity} standing
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <StopList id="fixed-loop-outbound" title={fixedLoopDirection("to_asc")} stops={service.outboundStops} />
              <StopList id="fixed-loop-return" title={fixedLoopDirection("to_pudtol")} stops={service.returnStops} />
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="E-jeep runs"
        description="GPS kilometres per run. ~ means only part of the trail was tracked; a dash means no GPS."
        flush
        actions={
          <div className="flex items-center gap-2">
            <Label htmlFor="run-date" className="text-sm font-medium text-muted-foreground">
              Service date
            </Label>
            <div className="relative">
              <CalendarDays
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="run-date"
                type="date"
                value={runDate}
                onChange={(e) => setRunDate(e.target.value)}
                className="w-44 pl-9"
              />
            </div>
          </div>
        }
        footer={
          unitTotals.length > 0 ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span className="font-medium text-foreground">Completed-run totals</span>
              {unitTotals.map((unit) => (
                <span key={unit.unitLabel}>
                  {unit.unitLabel}:{" "}
                  <span className="font-semibold tabular-nums text-foreground">
                    {unit.incomplete ? "~" : ""}
                    {unit.km.toFixed(1)} km
                  </span>{" "}
                  over {unit.runs} run{unit.runs === 1 ? "" : "s"}
                </span>
              ))}
            </div>
          ) : undefined
        }
      >
        <Table className="min-w-[640px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Unit</TableHead>
              <TableHead scope="col">Departure</TableHead>
              <TableHead scope="col">Direction</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="text-right">Distance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {operatorRuns.isLoading ? (
              <TableSkeletonRows columns={RUN_COLUMNS} rows={3} label="Loading runs" />
            ) : operatorRuns.isError ? (
              <TableStateRow colSpan={RUN_COLUMNS}>
                <ErrorState
                  className="m-4"
                  title="Runs for this date could not be loaded"
                  onRetry={() => operatorRuns.refetch()}
                  retrying={operatorRuns.isFetching}
                />
              </TableStateRow>
            ) : runList.length === 0 ? (
              <TableStateRow colSpan={RUN_COLUMNS}>
                <EmptyState
                  compact
                  icon={CalendarDays}
                  title="No runs on this date"
                  description="Pick another service date to see its runs."
                />
              </TableStateRow>
            ) : (
              runList.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="font-medium">{run.unitLabel}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{formatManilaTime(run.departureAt)}</TableCell>
                  <TableCell className="text-sm">{fixedLoopDirection(run.direction)}</TableCell>
                  <TableCell>
                    <StatusBadge domain="fixedLoopRun" status={run.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {run.status === "completed" ? formatKm(run.distanceKm, run.distanceSource) : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SectionCard>

      <section aria-labelledby="route-designs-heading" className="space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="route-designs-heading" className="text-lg font-semibold tracking-tight">
              Route designs
            </h2>
            <p className="text-sm text-muted-foreground">
              Loop routes drawn on the map. Open one to see its stops and assign drivers.
            </p>
          </div>
          {!isLoading && !isError && routes.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {routes.length} active route{routes.length === 1 ? "" : "s"}
            </p>
          )}
        </div>

        {isLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" role="status">
            <span className="sr-only">Loading loop routes…</span>
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-44 w-full rounded-xl" aria-hidden="true" />
            ))}
          </div>
        ) : isError ? (
          <ErrorState
            title="Loop routes could not be loaded"
            message="The route list is empty until it loads. Nothing here is placeholder data."
            onRetry={() => refetch()}
            retrying={isFetching}
          />
        ) : routes.length === 0 ? (
          <div className="rounded-xl border border-dashed">
            <EmptyState
              icon={Route}
              title="No loop routes yet"
              description="Draw a route on the map to add it to the network."
              action={
                <Button variant="outline" size="sm" className="gap-2" onClick={() => setIsCreateOpen(true)}>
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  New loop route
                </Button>
              }
            />
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {routes.map((route) => {
              const mapped = isMapped(route)
              const fare = fareText(route.baseFare)
              return (
                <li
                  key={route.id}
                  className="flex flex-col rounded-xl border border-card-border bg-card p-5 text-card-foreground shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold leading-tight">
                      <Navigation className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate" title={route.name}>{route.name}</span>
                    </h3>
                    {!route.isActive ? (
                      <ToneBadge tone="neutral" className="shrink-0">Inactive</ToneBadge>
                    ) : mapped ? (
                      <ToneBadge tone="success" className="shrink-0">Mapped</ToneBadge>
                    ) : (
                      <ToneBadge tone="warning" icon={MapPinOff} className="shrink-0">Not mapped yet</ToneBadge>
                    )}
                  </div>
                  {route.description ? (
                    <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{route.description}</p>
                  ) : null}

                  <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border bg-surface-sunken p-3 text-sm">
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">Base fare</dt>
                      <dd className={cn("tabular-nums", fare ? "font-semibold" : "text-muted-foreground")}>
                        {fare ?? "No fare set"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">Road route</dt>
                      <dd className={cn("tabular-nums", mapped ? "font-semibold" : "text-muted-foreground")}>
                        {route.distanceKm != null
                          ? `${route.distanceKm.toFixed(1)} km by road`
                          : mapped
                            ? "Saved"
                            : "No stops mapped"}
                      </dd>
                    </div>
                  </dl>
                  {!mapped && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      This route has no road route saved, which usually means it has no stops. Stops are set when a route is created.
                    </p>
                  )}

                  <div className="mt-auto pt-4">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full gap-2"
                      onClick={() => setSelectedRouteId(route.id)}
                      aria-label={`${mapped ? "Manage route and drivers" : "Check stops and drivers"}: ${route.name}`}
                    >
                      {mapped ? <MapPin className="h-4 w-4" aria-hidden="true" /> : <Users className="h-4 w-4" aria-hidden="true" />}
                      {mapped ? "Manage route & drivers" : "Check stops & drivers"}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <Dialog
        open={isCreateOpen}
        onOpenChange={(open) => {
          setIsCreateOpen(open)
          if (!open) resetForm()
        }}
      >
        <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New loop route</DialogTitle>
            <DialogDescription>
              Click the map to place stops in riding order, then name each stop. The route is published only once a road route is found.
            </DialogDescription>
          </DialogHeader>
          <form
            id="create-loop-route"
            className="grid gap-6 py-2 md:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault()
              handleCreate()
            }}
            noValidate
          >
            <div className="space-y-4">
              <div className="grid gap-2">
                <Label htmlFor="name">Route name</Label>
                <Input
                  id="name"
                  placeholder="e.g. Luna Central Loop"
                  value={routeName}
                  aria-invalid={createErrors.name ? true : undefined}
                  aria-describedby={createErrors.name ? "name-error" : undefined}
                  onChange={e => setRouteName(e.target.value)}
                />
                {createErrors.name && (
                  <p id="name-error" className="text-xs font-medium text-destructive-strong">{createErrors.name}</p>
                )}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="fare">Base fare</Label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden="true">₱</span>
                  <Input
                    id="fare"
                    type="number"
                    min="0"
                    inputMode="decimal"
                    value={baseFare}
                    className="pl-7 tabular-nums"
                    aria-describedby="fare-help"
                    onChange={e => setBaseFare(e.target.value)}
                  />
                </div>
                <p id="fare-help" className="text-xs text-muted-foreground">
                  In pesos. Enter 0 if this route has no fare; it then shows as "No fare set". The e-jeep fixed loop does not use this fare.
                </p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="desc">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Textarea
                  id="desc"
                  placeholder="Describe the route coverage…"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium leading-none" id="route-stops-label">Route stops</p>
              <RouteMapPicker stops={stops} onChange={setStops} />
              {createErrors.stops && (
                <p className="text-xs font-medium text-destructive-strong" role="alert">{createErrors.stops}</p>
              )}
            </div>
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>Cancel</Button>
            <Button type="submit" form="create-loop-route" disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {createMutation.isPending ? "Creating…" : "Save route"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={selectedRouteId !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedRouteId(null)
        }}
      >
        <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Navigation className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
              {routeDetail.data?.route.name ?? selectedRoute?.name ?? "Loop route"}
            </DialogTitle>
            <DialogDescription>
              Ordered stops, the published road-following route, and the drivers who serve it.
            </DialogDescription>
          </DialogHeader>

          {routeDetail.isLoading ? (
            <LoadingState label="Loading route stops" variant="block" className="h-72" />
          ) : routeDetail.isError ? (
            <ErrorState
              title="This route could not be loaded"
              message="Driver assignments below still work."
              onRetry={() => routeDetail.refetch()}
              retrying={routeDetail.isFetching}
            />
          ) : !selectedHasGeometry ? (
            <div className="rounded-xl border border-dashed">
              <EmptyState
                icon={MapPinOff}
                title="This route has no saved stops"
                description="Stops are placed on the map when a route is created and cannot be added afterwards here. To give this loop stops, create a new loop route with them."
              />
            </div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-[1.55fr_0.75fr]">
              <div className="space-y-3">
                <RouteStopsMap
                  stops={selectedStops}
                  routePolyline={routeDetail.data?.route.routePolyline}
                />
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                  <span>{selectedStops.length} stop{selectedStops.length === 1 ? "" : "s"}</span>
                  {routeDetail.data?.route.distanceKm != null && (
                    <span className="tabular-nums">{routeDetail.data.route.distanceKm.toFixed(1)} km by road</span>
                  )}
                  {routeDetail.data?.route.routeDurationSeconds != null && (
                    <span>About {Math.max(1, Math.round(routeDetail.data.route.routeDurationSeconds / 60))} minutes</span>
                  )}
                </div>
              </div>

              <div className="max-h-[440px] space-y-2 overflow-y-auto pr-1">
                {selectedStops.length === 0 ? (
                  <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                    This route has no saved stops.
                  </p>
                ) : (
                  <ol className="space-y-2" aria-label="Stops in riding order">
                    {[...selectedStops]
                      .sort((a, b) => a.sequence - b.sequence)
                      .map((stop) => (
                        <li key={`${stop.sequence}-${stop.lat}`} className="flex gap-3 rounded-xl border bg-surface-sunken p-3">
                          <span
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold tabular-nums text-primary-foreground"
                            aria-hidden="true"
                          >
                            {stop.sequence}
                          </span>
                          <div className="min-w-0">
                            <p className="font-semibold">{stop.name}</p>
                            <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                              {stop.lat.toFixed(5)}, {stop.lon.toFixed(5)}
                            </p>
                          </div>
                        </li>
                      ))}
                  </ol>
                )}
              </div>
            </div>
          )}

          <section aria-labelledby="assigned-drivers-heading" className="space-y-3 rounded-xl border bg-surface-sunken p-4">
            <div>
              <h3 id="assigned-drivers-heading" className="flex items-center gap-2 font-semibold">
                <UserPlus className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Assigned drivers
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                A driver must also have an active fleet vehicle assignment for IoT tracking.
                Their smartphone remains the fallback source.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="assign-driver">Add a driver</Label>
                <Select value={selectedDriverId} onValueChange={setSelectedDriverId}>
                  <SelectTrigger id="assign-driver" className="bg-card">
                    <SelectValue
                      placeholder={
                        driverApplications.isLoading
                          ? "Loading approved drivers…"
                          : eligibleDrivers.length === 0
                            ? "No approved drivers left to assign"
                            : "Choose an approved driver"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {eligibleDrivers.map((driver) => (
                      <SelectItem key={driver.userId} value={driver.userId}>
                        {driver.fullName ?? driver.email}
                        {driver.plateNumber ? ` - ${driver.plateNumber}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                onClick={handleAssignDriver}
                disabled={!selectedDriverId || assignDriver.isPending}
              >
                {assignDriver.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <UserPlus className="mr-2 h-4 w-4" aria-hidden="true" />}
                Assign
              </Button>
            </div>

            {loopAssignments.isLoading ? (
              <LoadingState label="Loading assigned drivers" rows={2} />
            ) : loopAssignments.isError ? (
              <ErrorState
                compact
                title="Assigned drivers could not be loaded"
                onRetry={() => loopAssignments.refetch()}
                retrying={loopAssignments.isFetching}
              />
            ) : assignments.length === 0 ? (
              <p className="rounded-lg border border-dashed bg-card p-4 text-center text-sm text-muted-foreground">
                No drivers assigned. Public live vehicles will remain empty.
              </p>
            ) : (
              <ul className="space-y-2">
                {assignments.map((assignment) => {
                  const name = assignment.driverName ?? "Approved driver"
                  const removing = removingId === assignment.id
                  return (
                    <li key={assignment.id} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{name}</p>
                        <p className="text-xs text-muted-foreground">
                          {assignment.plateNumber ?? "No plate recorded"}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="text-destructive-strong hover:text-destructive-strong"
                        disabled={unassignDriver.isPending}
                        onClick={() => handleUnassignDriver(assignment.id)}
                        aria-label={`Remove ${name} from this loop`}
                      >
                        {removing ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                        )}
                        {removing ? "Removing…" : "Remove"}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </DialogContent>
      </Dialog>
    </div>
  )
}

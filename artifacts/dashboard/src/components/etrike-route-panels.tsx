import { useState } from "react"
import { notifyManager, useQueryClient } from "@tanstack/react-query"
import {
  adminAssignEtrikeDriver,
  adminUnassignEtrikeDriver,
  adminUpdateEtrikeRoute,
  getAdminGetEtrikeWaitStatsQueryKey,
  getAdminListEtrikeRoutesQueryKey,
  useAdminAssignEtrikeDriver,
  useAdminGetEtrikeWaitStats,
  useAdminUnassignEtrikeDriver,
  useAdminUpdateEtrikeRoute,
  useListDriverApplications,
  type AdminEtrikeRoute,
  type AdminUpdateEtrikeRouteBody,
} from "@workspace/api-client-react"
import { Loader2, Trash2, UserPlus } from "lucide-react"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import { manilaToday } from "@/lib/shift-checks"
import {
  ETRIKE_ROUTES_POLL_MS,
  NO_MUNICIPALITY_VALUE,
  assignableEtrikeDrivers,
  deactivateWarning,
  detailsFormFor,
  detailsSavedBaseline,
  etrikeChangeErrorText,
  municipalityFormValue,
  municipalitySelectValue,
  updateRouteBody,
  validateRouteDetails,
  waitTotals,
  type RouteDetailsErrors,
  type RouteDetailsForm,
} from "@/lib/etrike-routes"
import { givesUp } from "@/lib/request-error"
import { useDoubleClickGuard } from "@/hooks/use-double-click-guard"
import { useToast } from "@/hooks/use-toast"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { ErrorState, LoadingState, NotUpToDate } from "@/components/query-state"

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className="text-xs font-medium text-destructive-strong">
      {message}
    </p>
  )
}

/**
 * The route's name, fare, municipality and description fields, shared by the
 * create dialog and the Details tab. `idPrefix` keeps the two forms' ids apart.
 */
export function EtrikeRouteFields({
  idPrefix,
  form,
  errors,
  onChange,
}: {
  idPrefix: string
  form: RouteDetailsForm
  errors: RouteDetailsErrors
  onChange: (field: keyof RouteDetailsForm, value: string) => void
}) {
  const id = (field: keyof RouteDetailsForm) => `${idPrefix}-${field}`
  const errorId = (field: keyof RouteDetailsForm) => `${idPrefix}-${field}-error`
  const described = (field: keyof RouteDetailsForm) => ({
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? errorId(field) : undefined,
  })

  return (
    <div className="space-y-4">
      <div className="grid gap-2">
        <Label htmlFor={id("name")}>Route name</Label>
        <Input
          id={id("name")}
          placeholder="e.g. Luna Town Loop"
          value={form.name}
          {...described("name")}
          onChange={(e) => onChange("name", e.target.value)}
        />
        <FieldError id={errorId("name")} message={errors.name} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={id("fare")}>Fare</Label>
        <div className="relative">
          <span
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground"
            aria-hidden="true"
          >
            ₱
          </span>
          <Input
            id={id("fare")}
            inputMode="decimal"
            placeholder="15"
            value={form.fare}
            className="pl-7 tabular-nums"
            {...described("fare")}
            onChange={(e) => onChange("fare", e.target.value)}
          />
        </div>
        <FieldError id={errorId("fare")} message={errors.fare} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={id("municipality")}>Municipality</Label>
        <Select
          value={municipalitySelectValue(form.municipality)}
          onValueChange={(v) => onChange("municipality", municipalityFormValue(v))}
        >
          <SelectTrigger id={id("municipality")} {...described("municipality")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MUNICIPALITY_OPTIONS.map((m) => (
              <SelectItem key={m} value={m}>
                {m}
              </SelectItem>
            ))}
            <SelectItem value={NO_MUNICIPALITY_VALUE}>No municipality</SelectItem>
          </SelectContent>
        </Select>
        <FieldError id={errorId("municipality")} message={errors.municipality} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={id("description")}>
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id={id("description")}
          value={form.description}
          {...described("description")}
          onChange={(e) => onChange("description", e.target.value)}
        />
        <FieldError id={errorId("description")} message={errors.description} />
      </div>
    </div>
  )
}

/** Refetches the polled route list after a change, so cards and tabs show it. */
function useRefreshRoutes() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: getAdminListEtrikeRoutesQueryKey() })
}

/** The Details tab: name, fare, municipality, description and the Active switch. */
export function EtrikeRouteDetails({ route }: { route: AdminEtrikeRoute }) {
  const [form, setForm] = useState<RouteDetailsForm>(() => detailsFormFor(route))
  // The route as the form was filled from it. Saves diff against this, not the
  // polled `route`, so a field another admin changed meanwhile is not sent back.
  const [baseline, setBaseline] = useState<AdminEtrikeRoute>(() => route)
  const [errors, setErrors] = useState<RouteDetailsErrors>({})
  const [confirmOff, setConfirmOff] = useState(false)
  const { toast } = useToast()
  const refreshRoutes = useRefreshRoutes()
  const update = useAdminUpdateEtrikeRoute({
    mutation: { mutationFn: givesUp(({ id, data }, options) => adminUpdateEtrikeRoute(id, data, options)) },
  })

  const parsed = validateRouteDetails(form)
  const body = parsed.ok ? updateRouteBody(baseline, parsed.value) : undefined

  const send = (
    data: AdminUpdateEtrikeRouteBody,
    success: string,
    fallback: string,
    onDone?: () => void,
    onSaved?: () => void,
  ) => {
    update.mutate(
      { id: route.id, data },
      {
        onSuccess: () => {
          onSaved?.()
          toast({ title: success })
        },
        onError: (error) => toast({ title: etrikeChangeErrorText(error, fallback), variant: "destructive" }),
        onSettled: () => {
          onDone?.()
          void refreshRoutes()
        },
      },
    )
  }

  const save = () => {
    setErrors(parsed.ok ? {} : parsed.errors)
    if (!body) return
    send(body, "Route details saved", "Could not save the route details.", undefined, () =>
      setBaseline((prev) => detailsSavedBaseline(prev, body)),
    )
  }

  const setActive = (isActive: boolean) =>
    send(
      { isActive },
      isActive ? "Route turned on" : "Route turned off",
      isActive ? "Could not turn the route on." : "Could not turn the route off.",
      () => setConfirmOff(false),
    )

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
        noValidate
      >
        <EtrikeRouteFields
          idPrefix="etrike-route-edit"
          form={form}
          errors={errors}
          onChange={(field, value) => setForm((prev) => ({ ...prev, [field]: value }))}
        />
        <Button type="submit" disabled={body === null || update.isPending}>
          {update.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Save details
        </Button>
      </form>

      <section className="h-fit space-y-2 rounded-xl border bg-surface-sunken p-4" aria-labelledby="etrike-route-active-label">
        <div className="flex items-center justify-between gap-3">
          <h3 id="etrike-route-active-label" className="font-semibold">
            Active
          </h3>
          <Switch
            checked={route.isActive}
            disabled={update.isPending}
            onCheckedChange={(next) => (next ? setActive(true) : setConfirmOff(true))}
            aria-labelledby="etrike-route-active-label"
            aria-describedby="etrike-route-active-help"
          />
        </div>
        <p id="etrike-route-active-help" className="text-sm text-muted-foreground">
          {route.isActive
            ? "Passengers see this route and can wait at its stops."
            : "Passengers do not see this route."}
        </p>
      </section>

      <AlertDialog open={confirmOff} onOpenChange={(open) => !update.isPending && setConfirmOff(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off {route.name}?</AlertDialogTitle>
            <AlertDialogDescription>{deactivateWarning(route)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={update.isPending}>Keep it on</AlertDialogCancel>
            <AlertDialogAction
              disabled={update.isPending}
              onClick={(event) => {
                event.preventDefault()
                setActive(false)
              }}
            >
              {update.isPending ? "Turning off…" : "Turn off route"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** The Drivers tab: who serves this route, and assigning another e-trike driver. */
export function EtrikeRouteDrivers({ route, routes }: { route: AdminEtrikeRoute; routes: AdminEtrikeRoute[] }) {
  const [driverId, setDriverId] = useState("")
  const [removingId, setRemovingId] = useState<number | null>(null)
  const { toast } = useToast()
  const refreshRoutes = useRefreshRoutes()
  const applications = useListDriverApplications()
  const assign = useAdminAssignEtrikeDriver({
    mutation: { mutationFn: givesUp(({ id, data }, options) => adminAssignEtrikeDriver(id, data, options)) },
  })
  const unassign = useAdminUnassignEtrikeDriver({
    mutation: { mutationFn: givesUp(({ id, vehicleId }, options) => adminUnassignEtrikeDriver(id, vehicleId, options)) },
  })

  const assignable = assignableEtrikeDrivers(applications.data?.applications ?? [], routes)
  // Nothing is asked before a driver is removed, and then the next one comes up with a button at the same place.
  const guard = useDoubleClickGuard(route.assignments.map(({ vehicleId }) => vehicleId).join())

  const handleAssign = () => {
    if (!driverId) return
    assign.mutate(
      { id: route.id, data: { driverId } },
      {
        onSuccess: () => {
          setDriverId("")
          toast({ title: "Driver assigned" })
        },
        onError: (error) => toast({ title: etrikeChangeErrorText(error, "Could not assign this driver."), variant: "destructive" }),
        onSettled: () => void refreshRoutes(),
      },
    )
  }

  const handleRemove = ({ vehicleId, driverName }: AdminEtrikeRoute["assignments"][number]) => {
    setRemovingId(vehicleId)
    unassign.mutate(
      { id: route.id, vehicleId },
      {
        onSuccess: () => toast({ title: "Driver removed", description: driverName }),
        onError: (error) => toast({ title: etrikeChangeErrorText(error, "Could not remove this driver."), variant: "destructive" }),
        // Until the list has been read again the driver still stands in it. React Query shows the new one in a turn of its own: wait for that too.
        onSettled: () => void refreshRoutes().finally(() => notifyManager.schedule(() => setRemovingId(null))),
      },
    )
  }

  const placeholder = applications.isLoading
    ? "Loading e-trike drivers…"
    : !applications.data
      ? "E-trike drivers could not be loaded"
      : assignable.length === 0
        ? "No e-trike drivers left to assign"
        : "Choose an e-trike driver"

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="etrike-assign-driver">Assign a driver</Label>
          <Select value={driverId} onValueChange={setDriverId}>
            <SelectTrigger id="etrike-assign-driver" aria-describedby="etrike-assign-driver-help">
              <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
              {assignable.map((driver) => (
                <SelectItem key={driver.userId} value={driver.userId}>
                  {driver.fullName ?? driver.email}
                  {driver.plateNumber ? ` - ${driver.plateNumber}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id="etrike-assign-driver-help" className="text-xs text-muted-foreground">
            Only approved, active e-trike drivers who serve no other route are listed.
          </p>
        </div>
        <Button type="button" className="sm:mb-5" onClick={handleAssign} disabled={!driverId || assign.isPending}>
          {assign.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <UserPlus className="mr-2 h-4 w-4" aria-hidden="true" />
          )}
          Assign
        </Button>
      </div>

      {route.assignments.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No e-trike drivers assigned. This route shows no live e-trikes.
        </p>
      ) : (
        <ul className="space-y-2" aria-label="Assigned drivers" {...guard}>
          {route.assignments.map((assignment) => {
            const removing = removingId === assignment.vehicleId
            return (
              <li key={assignment.vehicleId} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{assignment.driverName}</p>
                  <p className="text-xs text-muted-foreground">{assignment.plateNumber ?? "No plate recorded"}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-destructive-strong hover:text-destructive-strong"
                  disabled={removingId !== null}
                  onClick={() => handleRemove(assignment)}
                  aria-label={`Remove ${assignment.driverName} from this route`}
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
    </div>
  )
}

/** The Waiting tab: per-stop waiting counts for one Manila day. */
export function EtrikeRouteWaits({ route }: { route: AdminEtrikeRoute }) {
  const [date, setDate] = useState(() => manilaToday())
  const params = { date }
  const stats = useAdminGetEtrikeWaitStats(route.id, params, {
    query: {
      queryKey: getAdminGetEtrikeWaitStatsQueryKey(route.id, params),
      refetchInterval: ETRIKE_ROUTES_POLL_MS,
      enabled: date !== "",
    },
  })
  const totals = stats.data ? waitTotals(stats.data) : null

  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor="etrike-waits-date">Day (Manila)</Label>
        <Input
          id="etrike-waits-date"
          type="date"
          data-typed-for-now
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>

      <NotUpToDate
        query={stats}
        title="The waiting counts are not up to date"
      />

      {date === "" ? (
        <p className="text-sm text-muted-foreground">Choose a day to see its waiting counts.</p>
      ) : stats.isLoading ? (
        <LoadingState label="Loading waiting counts" rows={3} />
      ) : !stats.data || !totals ? (
        <ErrorState
          compact
          title="Waiting counts could not be loaded"
          onRetry={() => stats.refetch()}
          retrying={stats.isFetching}
        />
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-surface-sunken">
              <TableRow>
                <TableHead>Stop</TableHead>
                <TableHead className="text-right">Waiting now</TableHead>
                <TableHead className="text-right">Waits</TableHead>
                <TableHead className="text-right">Served</TableHead>
                <TableHead className="text-right">Expired</TableHead>
                <TableHead className="text-right">Cancelled</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.data.stops.map((stop) => (
                <TableRow key={stop.stopId}>
                  <TableCell className="font-medium">{stop.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{stop.waitingNow}</TableCell>
                  <TableCell className="text-right tabular-nums">{stop.waits}</TableCell>
                  <TableCell className="text-right tabular-nums">{stop.served}</TableCell>
                  <TableCell className="text-right tabular-nums">{stop.expired}</TableCell>
                  <TableCell className="text-right tabular-nums">{stop.cancelled}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="font-semibold">Total</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{totals.waitingNow}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{totals.waits}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{totals.served}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{totals.expired}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{totals.cancelled}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      )}
    </div>
  )
}

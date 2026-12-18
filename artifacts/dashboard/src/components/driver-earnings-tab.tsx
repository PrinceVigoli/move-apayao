import { Fragment, useMemo, useState } from "react"
import {
  getGetAdminDriverEarningsQueryKey,
  getGetAdminDriverWorkSummaryQueryKey,
  useGetAdminDriverEarnings,
  useGetAdminDriverWorkSummary,
  type DriverEarningsResponse,
  type DriverWorkSummaryResponse,
} from "@workspace/api-client-react"
import { ChevronDown, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { DriverTripExport } from "@/components/driver-trip-export"
import { manilaToday } from "@/lib/shift-checks"
import {
  AUDITED_READ_QUERY_OPTIONS,
  EARNINGS_PERIODS,
  TRIPS_PAGE_SIZE,
  breakdownLines,
  buildPeriodParams,
  earliestCustomFrom,
  earningsViewFor,
  formatDay,
  formatKm,
  formatManilaTime,
  formatMinutes,
  formatPeriodRange,
  formatPeso,
  onlineHoursLabel,
  tripKey,
  unmeasuredNote,
  type EarningsPeriod,
} from "@/lib/driver-earnings"

interface Props {
  driverId: string
  serviceClass: string
}

/**
 * Earnings tab on the driver detail (Part 18, Task 48). Trike drivers see the
 * cash breakdown (`GET /admin/drivers/:id/earnings`); e-jeep drivers see the
 * work summary with no pesos (`.../work-summary`). Both come from the server,
 * scoped to the admin's town. Passengers are never identified.
 */
export function DriverEarningsTab({ driverId, serviceClass }: Props) {
  const view = earningsViewFor(serviceClass)
  const [period, setPeriod] = useState<EarningsPeriod>("today")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [offset, setOffset] = useState(0)

  const today = manilaToday()
  const built = useMemo(() => buildPeriodParams({ period, from, to }), [period, from, to])
  const params = built.ok ? built.params : undefined

  // A new period starts again from the newest trips. Reset in the same
  // update as the period (final review D-I2), not in an effect after render,
  // which fetched (and audited) the new period once with the old offset.
  const choosePeriod = (next: EarningsPeriod) => {
    setPeriod(next)
    setOffset(0)
  }
  const chooseFrom = (next: string) => {
    setFrom(next)
    setOffset(0)
  }
  const chooseTo = (next: string) => {
    setTo(next)
    setOffset(0)
  }

  const heading = view === "work" ? "Work summary" : "Earnings"
  return (
    <div className="space-y-4">
      <DriverTripExport driverId={driverId} />
      <Card>
        <CardHeader className="space-y-3 border-b py-4">
          <div>
            <p className="font-semibold">{heading}</p>
            <p className="text-xs text-muted-foreground">
              Days are Manila days. Weeks run Monday to Sunday.
              {view === "earnings" ? " Fares are cash collected by the driver." : " The e-jeep has no fares to show."}
            </p>
          </div>
          <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
            {EARNINGS_PERIODS.map((p) => (
              <Button
                key={p.value}
                type="button"
                size="sm"
                variant={period === p.value ? "default" : "outline"}
                aria-pressed={period === p.value}
                onClick={() => choosePeriod(p.value)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          {period === "custom" && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="earnings-from">From</Label>
                <Input
                  id="earnings-from"
                  type="date"
                  value={from}
                  min={to && to <= today ? earliestCustomFrom(to) : undefined}
                  max={to && to <= today ? to : today}
                  onChange={(e) => chooseFrom(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="earnings-to">To</Label>
                <Input
                  id="earnings-to"
                  type="date"
                  value={to}
                  max={today}
                  onChange={(e) => chooseTo(e.target.value)}
                />
              </div>
              <p className="pb-2 text-xs text-muted-foreground">At most 92 days.</p>
            </div>
          )}
          {!built.ok && period === "custom" && (from || to) && (
            <p role="alert" className="text-sm text-destructive">
              {built.message}
            </p>
          )}
        </CardHeader>
      </Card>

      {!params ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Choose a start and an end date to see this period.
          </CardContent>
        </Card>
      ) : view === "work" ? (
        <WorkSummary driverId={driverId} params={params} />
      ) : (
        <Earnings driverId={driverId} params={params} offset={offset} onOffset={setOffset} />
      )}
    </div>
  )
}

type Params = { period: EarningsPeriod; from?: string; to?: string }

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const status = (error as { status?: number } | null)?.status
  const message =
    status === 404
      ? "This driver isn't in your area."
      : status === 400
        ? "That period isn't valid. Pick another."
        : "Could not load this period. Check the connection and try again."
  return (
    <Card>
      <CardContent className="py-10 text-center">
        <p role="alert" className="font-medium">
          {message}
        </p>
        {status !== 404 && status !== 400 && (
          <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            Try again
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

function LoadingBlock() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-3">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: React.ReactNode; note?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold">{value}</dd>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  )
}

function Earnings({
  driverId,
  params,
  offset,
  onOffset,
}: {
  driverId: string
  params: Params
  offset: number
  onOffset: (next: number) => void
}) {
  const query = { ...params, offset, limit: TRIPS_PAGE_SIZE }
  const { data, isLoading, isError, error, refetch, isFetching } = useGetAdminDriverEarnings(driverId, query, {
    query: { queryKey: getGetAdminDriverEarningsQueryKey(driverId, query), ...AUDITED_READ_QUERY_OPTIONS },
  })
  if (isLoading) return <LoadingBlock />
  if (isError || !data) return <LoadError error={error} onRetry={() => refetch()} />
  return <EarningsBody data={data} offset={offset} onOffset={onOffset} busy={isFetching} />
}

function EarningsBody({
  data,
  offset,
  onOffset,
  busy,
}: {
  data: DriverEarningsResponse
  offset: number
  onOffset: (next: number) => void
  busy: boolean
}) {
  const { totals } = data
  const lines = breakdownLines(totals)
  const online = onlineHoursLabel(totals.onlineMinutes)
  const kmNote = unmeasuredNote(totals.unmeasuredTrips, "trip")
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })

  if (totals.trips === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          No completed trips from {formatPeriodRange(data.period)}.
        </CardContent>
      </Card>
    )
  }

  const from = offset + 1
  const to = offset + data.trips.length
  return (
    <>
      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">Cash collected</p>
          <p className="text-xs text-muted-foreground">{formatPeriodRange(data.period)}</p>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          <p className="text-3xl font-bold" data-testid="earnings-total">
            {formatPeso(totals.fare)}
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Stat label="Trips" value={totals.trips} note={totals.walkUps > 0 ? `${totals.walkUps} walk-up` : null} />
            <Stat label="Distance" value={formatKm(totals.km)} note={kmNote} />
            <Stat label="Passengers" value={totals.passengers} />
            {online && <Stat label="Hours online" value={online} />}
          </dl>
          <div>
            <p className="mb-1 text-sm font-medium">Where the fare came from</p>
            <dl className="divide-y rounded-lg border text-sm">
              {lines.map((line) => (
                <div key={line.key} className="flex justify-between px-3 py-2">
                  <dt>{line.label}</dt>
                  <dd className="tabular-nums">{formatPeso(line.amount)}</dd>
                </div>
              ))}
              {totals.walkUpFare !== 0 && (
                <div className="flex justify-between px-3 py-2">
                  <dt>Walk-up fares (entered by the driver)</dt>
                  <dd className="tabular-nums">{formatPeso(totals.walkUpFare)}</dd>
                </div>
              )}
            </dl>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">By day</p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">Cash collected per day</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Day</TableHead>
                  <TableHead scope="col" className="text-right">Trips</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col" className="text-right">Cash collected</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byDay.map((day) => (
                  <TableRow key={day.date}>
                    <TableCell className="font-medium">{formatDay(day.date)}</TableCell>
                    <TableCell className="text-right">{day.trips}</TableCell>
                    <TableCell className="text-right">{formatKm(day.km)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPeso(day.fare)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">Trips</p>
          <p className="text-xs text-muted-foreground">
            Newest first. Times are in Manila time. Passengers are not identified.
          </p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">Completed trips with their fare breakdown</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col"><span className="sr-only">Breakdown</span></TableHead>
                  <TableHead scope="col">Completed</TableHead>
                  <TableHead scope="col">Route</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col" className="text-right">Passengers</TableHead>
                  <TableHead scope="col" className="text-right">Fare</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.trips.map((trip) => {
                  const key = tripKey(trip)
                  const expanded = open.has(key)
                  const detailId = `trip-breakdown-${key.replace(/[^a-z0-9_-]/gi, "-")}`
                  const when = new Date(trip.completedAt)
                  return (
                    <Fragment key={key}>
                      <TableRow>
                        <TableCell className="w-8">
                          {trip.breakdown ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              aria-expanded={expanded}
                              aria-controls={detailId}
                              aria-label={`${expanded ? "Hide" : "Show"} fare breakdown for trip ${trip.id}`}
                              onClick={() => toggle(key)}
                            >
                              {expanded ? (
                                <ChevronDown className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="h-4 w-4" aria-hidden="true" />
                              )}
                            </Button>
                          ) : null}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {Number.isNaN(when.getTime()) ? "—" : formatDay(manilaDay(when))}
                          <span className="block text-xs text-muted-foreground">{formatManilaTime(trip.completedAt)}</span>
                        </TableCell>
                        <TableCell className="text-sm">
                          {trip.source === "walk_up" ? (
                            <span className="text-muted-foreground">Walk-up</span>
                          ) : (
                            <>
                              {trip.pickupLabel ?? "—"}
                              <span className="text-muted-foreground"> to </span>
                              {trip.dropoffLabel ?? "—"}
                            </>
                          )}
                        </TableCell>
                        <TableCell className="text-right">{trip.km != null ? formatKm(trip.km) : "Not measured"}</TableCell>
                        <TableCell className="text-right">{trip.passengers}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPeso(trip.fare)}
                          <span className="block text-xs text-muted-foreground">{trip.fareLabel}</span>
                        </TableCell>
                      </TableRow>
                      {expanded && trip.breakdown && (
                        <TableRow id={detailId} className="bg-muted/40">
                          <TableCell />
                          <TableCell colSpan={5}>
                            <dl className="grid max-w-sm gap-1 text-sm">
                              {breakdownLines(trip.breakdown).map((line) => (
                                <div key={line.key} className="flex justify-between">
                                  <dt>{line.label}</dt>
                                  <dd className="tabular-nums">{formatPeso(line.amount)}</dd>
                                </div>
                              ))}
                              <div className="flex justify-between border-t pt-1 font-medium">
                                <dt>Total</dt>
                                <dd className="tabular-nums">{formatPeso(trip.breakdown.total)}</dd>
                              </div>
                            </dl>
                            {trip.routeKm != null && (
                              <p className="mt-1 text-xs text-muted-foreground">
                                Route distance the fare was quoted on: {formatKm(trip.routeKm)}
                              </p>
                            )}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between border-t px-4 py-3 text-sm">
            <span aria-live="polite" className="text-muted-foreground">
              Showing {from} to {to} of {data.tripsTotal}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || busy}
                onClick={() => onOffset(Math.max(0, offset - TRIPS_PAGE_SIZE))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={data.nextOffset == null || busy}
                onClick={() => data.nextOffset != null && onOffset(data.nextOffset)}
              >
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  )
}

function manilaDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

function WorkSummary({ driverId, params }: { driverId: string; params: Params }) {
  const { data, isLoading, isError, error, refetch } = useGetAdminDriverWorkSummary(driverId, params, {
    query: { queryKey: getGetAdminDriverWorkSummaryQueryKey(driverId, params), ...AUDITED_READ_QUERY_OPTIONS },
  })
  if (isLoading) return <LoadingBlock />
  if (isError || !data) return <LoadError error={error} onRetry={() => refetch()} />
  return <WorkSummaryBody data={data} />
}

function WorkSummaryBody({ data }: { data: DriverWorkSummaryResponse }) {
  if (data.runs === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          No completed runs from {formatPeriodRange(data.period)}.
        </CardContent>
      </Card>
    )
  }
  return (
    <>
      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">Work in this period</p>
          <p className="text-xs text-muted-foreground">{formatPeriodRange(data.period)}</p>
        </CardHeader>
        <CardContent className="pt-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Stat label="Runs" value={data.runs} />
            <Stat label="Distance" value={formatKm(data.km)} note={unmeasuredNote(data.unmeasuredRuns, "run")} />
            <Stat label="Passengers" value={data.passengers} />
            <Stat label="Active time" value={formatMinutes(data.activeMinutes)} />
          </dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">By day</p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">Runs per day</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Day</TableHead>
                  <TableHead scope="col" className="text-right">Runs</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col" className="text-right">Passengers</TableHead>
                  <TableHead scope="col" className="text-right">Active time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byDay.map((day) => (
                  <TableRow key={day.date}>
                    <TableCell className={cn("font-medium")}>{formatDay(day.date)}</TableCell>
                    <TableCell className="text-right">{day.runs}</TableCell>
                    <TableCell className="text-right">{formatKm(day.km)}</TableCell>
                    <TableCell className="text-right">{day.passengers}</TableCell>
                    <TableCell className="text-right">{formatMinutes(day.activeMinutes)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </>
  )
}

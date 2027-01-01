import { Fragment, useMemo, useState } from "react"
import {
  getGetAdminDriverEarningsQueryKey,
  getGetAdminDriverWorkSummaryQueryKey,
  useGetAdminDriverEarnings,
  useGetAdminDriverWorkSummary,
  type DriverEarningsResponse,
  type DriverWorkSummaryResponse,
} from "@workspace/api-client-react"
import { CalendarRange, ChevronDown, ChevronRight, Route } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { SectionCard } from "@/components/section-card"
import { FilterChips } from "@/components/filter-chips"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { DriverTripExport } from "@/components/driver-trip-export"
import { isProvincialAdmin } from "@/lib/admin-access"
import { useAuth } from "@/lib/auth-context"
import { clock, day } from "@/lib/dates"
import { manilaToday } from "@/lib/shift-checks"
import {
  AUDITED_READ_QUERY_OPTIONS,
  EARNINGS_PERIODS,
  TRIPS_PAGE_SIZE,
  breakdownLines,
  buildPeriodParams,
  earliestCustomFrom,
  earningsViewFor,
  formatKm,
  formatMinutes,
  formatPeriodRange,
  formatPeso,
  onlineHoursLabel,
  quotedDistanceNote,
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
      <SectionCard
        title={heading}
        description={
          <>
            Days are Manila days. Weeks run Monday to Sunday.
            {view === "earnings" ? " Fares are cash collected by the driver." : " The E-jeep has no fares to show."}
          </>
        }
      >
        <div className="space-y-3">
          <FilterChips<EarningsPeriod>
            label="Period"
            size="sm"
            value={period}
            onValueChange={choosePeriod}
            options={EARNINGS_PERIODS}
          />
          {period === "custom" && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="earnings-from">From</Label>
                <Input
                  id="earnings-from"
                  type="date"
                  data-typed-for-now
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
                  data-typed-for-now
                  value={to}
                  max={today}
                  onChange={(e) => chooseTo(e.target.value)}
                />
              </div>
              <p className="pb-2 text-xs text-muted-foreground">At most 92 days.</p>
            </div>
          )}
          {!built.ok && period === "custom" && (from || to) && (
            <p role="alert" className="text-sm font-medium text-destructive-strong">
              {built.message}
            </p>
          )}
        </div>
      </SectionCard>

      {!params ? (
        <div className="rounded-xl border border-dashed bg-card">
          <EmptyState
            compact
            icon={CalendarRange}
            title="Choose a period"
            description="Choose a start and an end date to see this period."
          />
        </div>
      ) : view === "work" ? (
        <WorkSummary driverId={driverId} params={params} />
      ) : (
        <Earnings driverId={driverId} params={params} offset={offset} onOffset={setOffset} />
      )}
    </div>
  )
}

type Params = { period: EarningsPeriod; from?: string; to?: string }

function LoadError({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying?: boolean }) {
  const status = (error as { status?: number } | null)?.status
  const message =
    status === 404
      ? "This driver isn't in your area."
      : status === 400
        ? "That period isn't valid. Pick another."
        : "Could not load this period. Check the connection and try again."
  return (
    <ErrorState
      title={status === 404 || status === 400 ? "Nothing to show for this period" : "Could not load this period"}
      message={message}
      onRetry={status !== 404 && status !== 400 ? onRetry : undefined}
      retrying={retrying}
    />
  )
}

function LoadingBlock() {
  return (
    <div className="space-y-3">
      <LoadingState label="Loading this period" variant="block" className="h-28" />
      <LoadingState label="Loading trips" rows={4} />
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: React.ReactNode; note?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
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
  if (isError || !data) return <LoadError error={error} onRetry={() => refetch()} retrying={isFetching} />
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
  const { user } = useAuth()
  // Where a passenger got in and off is for the province only. The server leaves both out for a town.
  const showsPlaces = isProvincialAdmin(user?.role)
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
      <div className="rounded-xl border border-dashed bg-card">
        <EmptyState
          icon={Route}
          title="No completed trips"
          description={formatPeriodRange(data.period)}
        />
      </div>
    )
  }

  const from = offset + 1
  const to = offset + data.trips.length
  return (
    <>
      <SectionCard title="Cash collected" description={formatPeriodRange(data.period)} contentClassName="space-y-4">
          <p className="text-3xl font-bold tabular-nums" data-testid="earnings-total">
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
      </SectionCard>

      <SectionCard title="By day" flush>
            <Table>
              <TableCaption className="sr-only">Cash collected per day</TableCaption>
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col">Day</TableHead>
                  <TableHead scope="col" className="text-right">Trips</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col" className="text-right">Cash collected</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byDay.map((row) => (
                  <TableRow key={row.date}>
                    <TableCell className="font-medium">{day(row.date)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.trips}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatKm(row.km)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPeso(row.fare)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
      </SectionCard>

      <SectionCard
        title="Trips"
        description="Newest first. Times are in Manila time. Passengers are not identified."
        flush
      >
            <Table className="min-w-[680px]">
              <TableCaption className="sr-only">Completed trips with their fare breakdown</TableCaption>
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col"><span className="sr-only">Breakdown</span></TableHead>
                  <TableHead scope="col">Completed</TableHead>
                  <TableHead scope="col">{showsPlaces ? "Route" : "Trip"}</TableHead>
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
                  return (
                    <Fragment key={key}>
                      <TableRow>
                        <TableCell className="w-8">
                          {trip.breakdown ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11 sm:h-7 sm:w-7"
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
                          {day(trip.completedAt)}
                          <span className="block text-xs text-muted-foreground">{clock(trip.completedAt)}</span>
                        </TableCell>
                        <TableCell className="text-sm">
                          {trip.source === "walk_up" ? (
                            <span className="text-muted-foreground">Walk-up</span>
                          ) : showsPlaces ? (
                            <>
                              {trip.pickupLabel ?? "—"}
                              <span className="text-muted-foreground"> to </span>
                              {trip.dropoffLabel ?? "—"}
                            </>
                          ) : (
                            "App trip"
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{trip.km != null ? formatKm(trip.km) : <span className="text-muted-foreground">Not measured</span>}</TableCell>
                        <TableCell className="text-right tabular-nums">{trip.passengers}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPeso(trip.fare)}
                          {/* The server's label of a walk-up speaks to the driver: "entered by you". */}
                          <span className="block text-xs text-muted-foreground">
                            {trip.source === "walk_up" ? "Entered by the driver" : trip.fareLabel}
                          </span>
                        </TableCell>
                      </TableRow>
                      {expanded && trip.breakdown && (
                        <TableRow id={detailId} className="bg-surface-sunken hover:bg-surface-sunken">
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
                            {quotedDistanceNote(trip) && (
                              <p className="mt-1 text-xs text-muted-foreground">{quotedDistanceNote(trip)}</p>
                            )}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-surface-sunken px-5 py-2.5 text-sm md:px-6">
            <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
              Showing {from} to {to} of {data.tripsTotal}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-9"
                disabled={offset === 0 || busy}
                onClick={() => onOffset(Math.max(0, offset - TRIPS_PAGE_SIZE))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-9"
                disabled={data.nextOffset == null || busy}
                onClick={() => data.nextOffset != null && onOffset(data.nextOffset)}
              >
                Next
              </Button>
            </div>
          </div>
      </SectionCard>
    </>
  )
}


function WorkSummary({ driverId, params }: { driverId: string; params: Params }) {
  const { data, isLoading, isError, isFetching, error, refetch } = useGetAdminDriverWorkSummary(driverId, params, {
    query: { queryKey: getGetAdminDriverWorkSummaryQueryKey(driverId, params), ...AUDITED_READ_QUERY_OPTIONS },
  })
  if (isLoading) return <LoadingBlock />
  if (isError || !data) return <LoadError error={error} onRetry={() => refetch()} retrying={isFetching} />
  return <WorkSummaryBody data={data} />
}

function WorkSummaryBody({ data }: { data: DriverWorkSummaryResponse }) {
  if (data.runs === 0) {
    return (
      <div className="rounded-xl border border-dashed bg-card">
        <EmptyState
          icon={Route}
          title="No completed runs"
          description={formatPeriodRange(data.period)}
        />
      </div>
    )
  }
  return (
    <>
      <SectionCard title="Work in this period" description={formatPeriodRange(data.period)}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Stat label="Runs" value={data.runs} />
            <Stat label="Distance" value={formatKm(data.km)} note={unmeasuredNote(data.unmeasuredRuns, "run")} />
            <Stat label="Passengers" value={data.passengers} />
            <Stat label="Active time" value={formatMinutes(data.activeMinutes)} />
          </dl>
      </SectionCard>
      <SectionCard title="By day" flush>
            <Table>
              <TableCaption className="sr-only">Runs per day</TableCaption>
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col">Day</TableHead>
                  <TableHead scope="col" className="text-right">Runs</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col" className="text-right">Passengers</TableHead>
                  <TableHead scope="col" className="text-right">Active time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byDay.map((row) => (
                  <TableRow key={row.date}>
                    <TableCell className="font-medium">{day(row.date)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatKm(row.km)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.passengers}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMinutes(row.activeMinutes)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
      </SectionCard>
    </>
  )
}

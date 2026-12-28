import { useState } from "react"
import { useGetCancellationStats, type CancelReasonTally } from "@workspace/api-client-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/query-state"
import { formatCancelRate, manilaRangeFromDays, reasonRows } from "@/lib/cancellation"
import { day } from "@/lib/dates"

const RANGE_OPTIONS = [
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
  { label: "Last 90 days", days: 90 },
]

function ReasonList({ tally, empty }: { tally: CancelReasonTally; empty: string }) {
  const rows = reasonRows(tally.byReason, tally.total)
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.reason} className="flex items-center justify-between gap-3 text-sm">
          <span>{r.label}</span>
          <span className="tabular-nums text-muted-foreground">
            {r.count} ({Math.round(r.share * 100)}%)
          </span>
        </li>
      ))}
    </ul>
  )
}

type Subject = { driverId: string; passengerId?: undefined } | { passengerId: string; driverId?: undefined }

/**
 * Cancellation counts for one driver or one passenger over Manila days.
 * Information only: it shows patterns, and admins decide. Nothing here flags
 * or penalises anyone.
 */
export function CancellationsCard({ driverId, passengerId }: Subject) {
  const [rangeDays, setRangeDays] = useState(30)
  // Not memoised: cheap, and it must follow Manila midnight if the dialog stays open.
  const { startDate, endDate } = manilaRangeFromDays(rangeDays)
  const params = driverId ? { driverId, startDate, endDate } : { passengerId, startDate, endDate }
  const { data, isLoading, isError, isFetching, refetch } = useGetCancellationStats(params, {
    query: { queryKey: ["cancellation-stats", driverId ?? passengerId, startDate, endDate] },
  })

  const driver = data?.driver
  const passenger = data?.passenger

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">Cancellations</CardTitle>
            <CardDescription>
              {data
                ? `${day(data.startDate)} to ${day(data.endDate)} (${data.windowDays} days, Manila time)`
                : "Counted by day, Manila time"}
            </CardDescription>
          </div>
          <Select value={String(rangeDays)} onValueChange={(v) => setRangeDays(Number(v))}>
            <SelectTrigger className="w-[140px]" aria-label="Date range">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANGE_OPTIONS.map((o) => (
                <SelectItem key={o.days} value={String(o.days)}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {isLoading ? (
          <div className="space-y-2" role="status">
            <span className="sr-only">Loading cancellation counts…</span>
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : isError ? (
          <ErrorState
            compact
            title="Cancellation counts could not be loaded"
            message="No counts are shown until they load."
            onRetry={() => refetch()}
            retrying={isFetching}
          />
        ) : driver ? (
          <>
            <section aria-label="Driver cancellations" className="space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                <div>
                  <div className="text-2xl font-bold tabular-nums">{driver.driverCancellations.total}</div>
                  <div className="text-xs text-muted-foreground">Cancelled by the driver</div>
                </div>
                <div>
                  <div className="text-2xl font-bold tabular-nums">{formatCancelRate(driver.driverCancelRate)}</div>
                  <div className="text-xs text-muted-foreground">
                    Rate, of {driver.acceptedTrips} accepted {driver.acceptedTrips === 1 ? "trip" : "trips"}
                  </div>
                </div>
              </div>
              <ReasonList tally={driver.driverCancellations} empty="No driver cancellations in this period." />
            </section>
            <section aria-label="Passenger no-shows" className="border-t pt-4">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">Passenger no-shows</span>
                <span className="tabular-nums">{driver.passengerNoShows}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                The driver waited and cancelled because the passenger did not show. Not counted against the driver.
              </p>
            </section>
            <section aria-label="Passenger cancellations" className="space-y-2 border-t pt-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium">
                  Passenger cancellations (not counted against the driver)
                </span>
                <span className="text-sm tabular-nums">{driver.passengerCancellations.total}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Reasons are the passenger&apos;s own statement and are not verified.
              </p>
              <ReasonList tally={driver.passengerCancellations} empty="No passenger cancellations in this period." />
            </section>
          </>
        ) : passenger ? (
          <section aria-label="Passenger cancellations" className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
              <div>
                <div className="text-2xl font-bold tabular-nums">{passenger.passengerCancellations.total}</div>
                <div className="text-xs text-muted-foreground">
                  Cancelled by the passenger, of {passenger.trips} {passenger.trips === 1 ? "trip" : "trips"}
                </div>
              </div>
              <div>
                <div className="text-2xl font-bold tabular-nums">{passenger.noShows}</div>
                <div className="text-xs text-muted-foreground">No-shows</div>
              </div>
            </div>
            <ReasonList tally={passenger.passengerCancellations} empty="No cancellations in this period." />
          </section>
        ) : null}
      </CardContent>
    </Card>
  )
}

export function CancellationsDialog({
  open,
  onOpenChange,
  title,
  subject,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subject: Subject | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Patterns only. There are no automatic flags or penalties.</DialogDescription>
        </DialogHeader>
        {subject ? <CancellationsCard key={subject.driverId ?? subject.passengerId} {...subject} /> : null}
      </DialogContent>
    </Dialog>
  )
}

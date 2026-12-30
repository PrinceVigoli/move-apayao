import { Clock, Route } from "lucide-react"
import { Link } from "wouter"
import { getListStuckTripsQueryKey, useListStuckTrips, type StuckWorkResponse } from "@workspace/api-client-react"
import { day } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { serverNow } from "@/lib/sos-words"
import { cn } from "@/lib/utils"
import { useWaits } from "@/lib/waits-query"
import { rideName, rideState, type RideKind } from "@/lib/what-waits"
import { EmptyState, ErrorState, LoadingState, NotUpToDate } from "./query-state"
import { SectionCard } from "./section-card"
import { TONE_SOFT } from "./tone"
import { Button } from "./ui/button"

/** Somebody is on the phone with the driver and waits until the ride has ended. */
const POLL_MS = 30_000
const DAY_MS = 86_400_000

interface Ride {
  kind: RideKind
  id: number
  status: string
  since: string
  driverId: string | null
  driverName?: string | null
}

/** All three kinds in one list. The oldest stands on top: it is the one that the first page names. */
function ridesIn({ trips, walkUps, ejeepRuns = [] }: StuckWorkResponse): Ride[] {
  return [
    ...trips.map((ride) => ({ ...ride, kind: "trip" as const })),
    ...walkUps.map((ride) => ({ ...ride, kind: "walk_up" as const })),
    ...ejeepRuns.map((ride) => ({ ...ride, kind: "ejeep" as const })),
  ].sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}

/** Of the e-jeep trips the driver app shows only those of today, and of yesterday when they are still open. */
function isGoneFromTheApp({ kind, since }: Ride, now: Date): boolean {
  return kind === "ejeep" && day(since) !== day(now) && day(since) !== day(now.getTime() - DAY_MS)
}

function RideLine({ ride, now }: { ride: Ride; now: Date }) {
  const name = rideName(ride.kind, ride.id)
  const state = rideState(ride, now)
  const driver = ride.driverName?.trim() || "The driver"
  return (
    <li className="flex gap-3 px-5 py-3 sm:items-center md:px-6">
      <span
        className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", TONE_SOFT.warning)}
        aria-hidden="true"
      >
        <Clock className="h-[18px] w-[18px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 break-words sm:flex-1">
          <p className="text-sm font-bold">{name}</p>
          <p className="text-[13px] text-muted-foreground">{state.charAt(0).toUpperCase() + state.slice(1)}</p>
          {isGoneFromTheApp(ride, now) && (
            <p className="text-[13px] text-muted-foreground">
              The driver can't see this trip in the app any more. The technical team can close it.
            </p>
          )}
        </div>
        {ride.driverId === null ? (
          <p className="text-sm text-muted-foreground">No driver yet</p>
        ) : (
          <Link
            href={`/drivers/${ride.driverId}`}
            aria-label={`${driver}: ${name}`}
            className="inline-flex min-h-11 items-center self-start rounded-sm text-sm font-semibold text-primary-strong underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 sm:self-auto"
          >
            {driver}
          </Link>
        )}
      </div>
    </li>
  )
}

/**
 * What the number at "Rides" in the menu counts: rides, rides from the road and
 * e-jeep trips that began more than 3 hours ago and that nobody has ended. It
 * takes the place of the list of all rides, where most of them can't be found.
 */
export function RidesNotEnded({ onShowAll }: { onShowAll: () => void }) {
  const query = useListStuckTrips({ query: { queryKey: getListStuckTripsQueryKey(), refetchInterval: POLL_MS } })
  const waits = useWaits()
  /** The server's clock: the one of the office computer can be wrong. */
  const now = new Date(serverNow(waits.data && { serverTime: waits.data.checkedAt }, waits.dataUpdatedAt, Date.now()))

  const state = loadState(query)
  const rides = query.data ? ridesIn(query.data) : []
  /** An older server knows only the other two kinds. */
  const ejeepNotChecked = query.data !== undefined && query.data.ejeepRuns === undefined

  return (
    <SectionCard
      title="Rides that have not ended"
      description={rides.length > 0 && "These rides have been open for more than 3 hours, and nobody has ended them."}
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 bg-card text-[13px] font-semibold sm:h-8"
          onClick={onShowAll}
        >
          Show all rides
        </Button>
      }
      flush
      footer={
        rides.length > 0 && (
          <p className="text-[13px]">
            Press the driver's name to see the phone number. Ask the driver to end the ride in the app. If that does not
            work, or if there is no driver yet, ask the technical team to close it.
          </p>
        )
      }
    >
      <NotUpToDate query={query} className="m-4" />
      {ejeepNotChecked && (
        <ErrorState
          compact
          className="m-4"
          title="Could not check the e-jeep trips."
          message={null}
          onRetry={() => query.refetch()}
          retrying={query.isFetching}
        />
      )}
      {state === "loading" ? (
        <LoadingState label="Loading the rides that have not ended" rows={3} className="px-5 py-4 md:px-6" />
      ) : state === "failed" ? (
        <ErrorState
          className="m-4"
          title="The rides could not be loaded"
          message="This does not mean that every ride has ended. The page keeps trying."
          onRetry={() => query.refetch()}
          retrying={query.isFetching}
        />
      ) : rides.length > 0 ? (
        <ul className="divide-y">
          {rides.map((ride) => (
            <RideLine key={`${ride.kind}-${ride.id}`} ride={ride} now={now} />
          ))}
        </ul>
      ) : (
        !ejeepNotChecked && <EmptyState compact icon={Route} title="No ride has been open for more than 3 hours" />
      )}
    </SectionCard>
  )
}

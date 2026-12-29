import { useMemo, useRef, useState } from "react"
import { useSearch } from "wouter"
import { useGetAllTrips, useListTrips } from "@workspace/api-client-react"
import type { Trip } from "@workspace/api-client-react"
import {
  CANCEL_ACTOR_LABEL,
  REASON_FILTER_GROUPS,
  buildTripFilterParams,
  cancelActorLabel,
  cancelReasonLabel,
  reasonFilterLabel,
  tripFilterKey,
  tripListSource,
} from "@/lib/cancellation"
import { dateTime } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { formatPHP } from "@/lib/utils"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { SearchInput } from "@/components/search-input"
import { StatusBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { TripChatDialog } from "@/components/trip-chat-panel"
import { MapPin, MessageSquare, Route } from "lucide-react"

const PAGE_SIZE = 50
const COLUMN_COUNT = 7

function pointText(address: string | null | undefined, lat: number, lon: number): string {
  return address || `${lat.toFixed(4)}, ${lon.toFixed(4)}`
}

/**
 * The search box filters only the trips already on screen (the latest 50
 * for the chosen filters). It never changes what is requested from the
 * server.
 */
function matchesSearch(trip: Trip, query: string): boolean {
  if (!query) return true
  const exact = tripNumber(query)
  if (exact) return String(trip.id) === exact
  if (String(trip.id).includes(query)) return true
  return [trip.pickupAddress, trip.dropoffAddress].some((value) => (value ?? "").toLowerCase().includes(query))
}

/** The number in "#41", which means this one trip and not also 141. */
function tripNumber(query: string): string | null {
  return /^#(\d+)$/.exec(query)?.[1] ?? null
}

export default function Trips() {
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [chatTripId, setChatTripId] = useState<number | null>(null)
  const chatOpenerRef = useRef<HTMLElement | null>(null)

  const [cancelledBy, setCancelledBy] = useState<string>("all")
  const [reasonFilter, setReasonFilter] = useState<string>("all")
  // Read once: the page of an SOS leads here with the number of its ride.
  const address = useSearch()
  const [search, setSearch] = useState(() => new URLSearchParams(address).get("find") ?? "")

  const filterParams = buildTripFilterParams(
    { status: statusFilter, cancelledBy, reason: reasonFilter },
    { limit: PAGE_SIZE, offset: 0 },
  )
  // Any filter is applied by the server (/analytics/trips), never in the
  // browser on a 50-row page. Only the unfiltered list uses /trips, which has
  // the rating join; the server-filtered rows carry no rating.
  const serverFiltered = tripListSource(filterParams) === "analytics"

  const plain = useListTrips(
    { limit: PAGE_SIZE, offset: 0 },
    { query: { queryKey: ["list-trips", 50, 0], enabled: !serverFiltered } }
  )
  const filtered = useGetAllTrips(filterParams, {
    query: { queryKey: ["list-trips-filtered", ...tripFilterKey(filterParams)], enabled: serverFiltered },
  })
  const list = serverFiltered ? filtered : plain
  const { data, isFetching, refetch } = list
  const state = loadState(list)

  const loadedTrips: Trip[] = data?.trips ?? []
  const query = search.trim().toLowerCase()
  const shownTrips = useMemo(() => loadedTrips.filter((trip) => matchesSearch(trip, query)), [loadedTrips, query])

  const reasonOptions = [
    ...new Set(
      REASON_FILTER_GROUPS
        .filter((g) => cancelledBy === "all" || g.actor === cancelledBy)
        .flatMap((g) => g.reasons),
    ),
  ]

  const changeStatus = (value: string) => {
    setStatusFilter(value)
    if (value !== "cancelled") {
      setCancelledBy("all")
      setReasonFilter("all")
    }
  }
  const changeCancelledBy = (value: string) => {
    setCancelledBy(value)
    setReasonFilter("all")
    if (value !== "all") setStatusFilter("cancelled")
  }
  const changeReason = (value: string) => {
    setReasonFilter(value)
    if (value !== "all") setStatusFilter("cancelled")
  }
  const clearFilters = () => {
    changeStatus("all")
    setSearch("")
  }

  const filtersActive = serverFiltered || statusFilter !== "all"
  const oneTrip = tripNumber(query)

  const footer = !data
    ? null
    : query
      ? `${shownTrips.length} of the latest ${loadedTrips.length} trips match the search. The search looks only at the trips loaded here.`
      : loadedTrips.length >= PAGE_SIZE
        ? `Showing the latest ${PAGE_SIZE} trips${filtersActive ? " that match the filters" : ""}. Older trips are not listed here.`
        : `Showing ${loadedTrips.length} ${loadedTrips.length === 1 ? "trip" : "trips"}${filtersActive ? " that match the filters" : ""}.`

  return (
    <div className="space-y-6">
      <PageHeader
        title="Trips"
        icon={navIcon("/trips")}
        description="Monitor passenger trips across the network, including why trips were cancelled."
        meta={["Newest first", `Latest ${PAGE_SIZE} trips`]}
      />

      <SectionCard
        title="Trip log"
        flush
        footer={footer}
        toolbar={
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <SearchInput
              label="Search loaded trips by ID or address"
              placeholder="Trip ID or address…"
              value={search}
              onValueChange={setSearch}
              className="sm:w-56"
            />
            <Select value={statusFilter} onValueChange={changeStatus}>
              <SelectTrigger aria-label="Trip status" className="w-full sm:w-[150px]">
                <SelectValue placeholder="Trip status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="requested">Requested</SelectItem>
                <SelectItem value="in_progress">In progress</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
            <Select value={cancelledBy} onValueChange={changeCancelledBy}>
              <SelectTrigger aria-label="Cancelled by" className="w-full sm:w-[180px]">
                <SelectValue placeholder="Cancelled by" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Anyone cancelled</SelectItem>
                {Object.entries(CANCEL_ACTOR_LABEL).map(([role, label]) => (
                  <SelectItem key={role} value={role}>
                    Cancelled by {label.toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={reasonFilter} onValueChange={changeReason}>
              <SelectTrigger aria-label="Cancel reason" className="w-full sm:w-[200px]">
                <SelectValue placeholder="Cancel reason" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any reason</SelectItem>
                {reasonOptions.map((code) => (
                  <SelectItem key={code} value={code}>
                    {reasonFilterLabel(code)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        <NotUpToDate query={list} className="m-4" />
        <Table className="min-w-[960px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="w-[90px]">Trip</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="min-w-[240px]">Route</TableHead>
              <TableHead scope="col" className="text-right">Fare / distance</TableHead>
              <TableHead scope="col">{serverFiltered ? "Cancellation" : "Rating / cancellation"}</TableHead>
              <TableHead scope="col">Requested</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} label="Loading trips" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Trips could not be loaded"
                  message="An empty list here does not mean that there are no trips. Check your connection and try again."
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : shownTrips.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={Route}
                  title={
                    oneTrip
                      ? `Trip #${oneTrip} is not among the latest ${PAGE_SIZE} trips${filtersActive ? " that match the filters" : ""}`
                      : query
                      ? "No loaded trips match the search"
                      : filtersActive
                        ? "No trips match these filters"
                        : "No trips yet"
                  }
                  description={
                    oneTrip
                      ? "Older trips are not listed here."
                      : query
                      ? "The search looks at trip numbers and addresses of the trips loaded here."
                      : filtersActive
                        ? "Change or clear the filters to see more trips."
                        : "Trips appear here as soon as passengers request them."
                  }
                  action={
                    query || filtersActive ? (
                      <Button variant="outline" size="sm" onClick={clearFilters}>
                        Clear search and filters
                      </Button>
                    ) : undefined
                  }
                />
              </TableStateRow>
            ) : (
              shownTrips.map((trip) => {
                const pickup = pointText(trip.pickupAddress, trip.pickupLat, trip.pickupLon)
                const dropoff = pointText(trip.dropoffAddress, trip.dropoffLat, trip.dropoffLon)
                return (
                  <TableRow key={trip.id}>
                    <TableCell className="font-mono text-xs font-semibold tabular-nums">#{trip.id}</TableCell>
                    <TableCell>
                      <StatusBadge domain="trip" status={trip.status} />
                    </TableCell>
                    <TableCell className="max-w-[320px]">
                      <div className="flex flex-col gap-1.5 text-sm">
                        <div className="flex min-w-0 items-start gap-2">
                          <span className="mt-1 flex w-4 shrink-0 justify-center" aria-hidden="true">
                            <span className="h-2 w-2 rounded-full border-2 border-primary" />
                          </span>
                          <span className="sr-only">From </span>
                          <span className="truncate" title={pickup}>{pickup}</span>
                        </div>
                        <div className="flex min-w-0 items-start gap-2">
                          <span className="mt-0.5 flex w-4 shrink-0 justify-center" aria-hidden="true">
                            <MapPin className="h-3.5 w-3.5 text-accent-strong" />
                          </span>
                          <span className="sr-only">To </span>
                          <span className="truncate text-muted-foreground" title={dropoff}>{dropoff}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="font-medium tabular-nums">{trip.fareAmount ? formatPHP(trip.fareAmount) : "Not known yet"}</div>
                      <div className="text-xs tabular-nums text-muted-foreground">
                        {trip.distanceKm ? `${trip.distanceKm.toFixed(1)} km` : "—"}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[240px]">
                      {trip.status === "cancelled" ? (
                        <div className="flex flex-col gap-0.5 text-sm">
                          <span className="font-medium">
                            {cancelActorLabel(trip.cancelledByRole)}: {cancelReasonLabel(trip.cancelReasonCode)}
                          </span>
                          {trip.cancelStage ? (
                            <span className="text-xs text-muted-foreground">
                              Cancelled while {trip.cancelStage.replace(/_/g, " ")}
                            </span>
                          ) : null}
                          {trip.cancelDetails ? (
                            <span className="truncate text-xs italic text-muted-foreground" title={trip.cancelDetails}>
                              “{trip.cancelDetails}”
                            </span>
                          ) : null}
                        </div>
                      ) : serverFiltered ? (
                        <span className="text-sm text-muted-foreground">—</span>
                      ) : trip.driverRating != null ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1 text-sm font-medium">
                            <span className="text-accent-strong" aria-hidden="true">
                              {"★".repeat(trip.driverRating)}
                            </span>
                            <span className="tabular-nums text-muted-foreground">
                              <span className="sr-only">Driver rated </span>
                              {trip.driverRating}/5
                            </span>
                          </span>
                          {trip.driverRatingComment ? (
                            <span
                              className="truncate text-xs italic text-muted-foreground"
                              title={trip.driverRatingComment}
                            >
                              “{trip.driverRatingComment}”
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                      {dateTime(trip.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          chatOpenerRef.current = e.currentTarget
                          setChatTripId(trip.id)
                        }}
                        aria-label={`Open chat transcript for trip ${trip.id}`}
                      >
                        <MessageSquare className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                        Chat
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </SectionCard>
      <TripChatDialog
        tripId={chatTripId}
        open={chatTripId !== null}
        returnFocusRef={chatOpenerRef}
        onOpenChange={(open) => { if (!open) setChatTripId(null) }}
      />
    </div>
  )
}

import { useMemo, useRef, useState } from "react"
import { useLocation, useSearch } from "wouter"
import { useGetAllTrips, useListTrips } from "@workspace/api-client-react"
import type { Trip } from "@workspace/api-client-react"
import { useAddressChoices } from "@/hooks/use-address-choices"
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
import { RidesNotEnded } from "@/components/rides-not-ended"
import { TripChatDialog } from "@/components/trip-chat-panel"
import { WaitsBox, useWaiting } from "@/components/waits-box"
import { MapPin, MessageSquare, Route } from "lucide-react"

const PAGE_SIZE = 50
const COLUMN_COUNT = 7

/** What the address can say, as in "/trips?show=not-ended". */
const CHOICES = { show: ["all", "not-ended", "requested", "in_progress", "completed", "cancelled"] } as const
type Show = (typeof CHOICES.show)[number]

const SHOW_LABELS: Record<Show, string> = {
  all: "All rides",
  "not-ended": "Not ended",
  requested: "Requested",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
}

/** What was pressed is gone in a moment, and the keyboard would go with it. */
const keepKeyboard = () =>
  requestAnimationFrame(() => document.getElementById("main-content")?.focus({ preventScroll: true }))

function pointText(address: string | null | undefined, lat: number, lon: number): string {
  return address || `${lat.toFixed(4)}, ${lon.toFixed(4)}`
}

/**
 * The search box filters only the rides already on screen (the latest 50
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
  const [{ show }, choose] = useAddressChoices(CHOICES)
  const [, navigate] = useLocation()
  const waiting = useWaiting("/trips")
  const [chatTripId, setChatTripId] = useState<number | null>(null)
  const chatOpenerRef = useRef<HTMLElement | null>(null)

  // These two are only for cancelled rides. The address says what is shown, so
  // the entry in the menu ends them too.
  const [cancelledBy, setCancelledBy] = useState<string>("all")
  const [reasonFilter, setReasonFilter] = useState<string>("all")
  const [shownBefore, setShownBefore] = useState(show)
  if (shownBefore !== show) {
    setShownBefore(show)
    if (show !== "cancelled") {
      setCancelledBy("all")
      setReasonFilter("all")
    }
  }

  // The page of an SOS and the map lead here with the number of a ride.
  const find = new URLSearchParams(useSearch()).get("find") ?? ""
  const [search, setSearch] = useState(find)
  const [foundBefore, setFoundBefore] = useState(find)
  if (foundBefore !== find) {
    setFoundBefore(find)
    setSearch(find)
  }

  // These rides have their own list, and the server does not know this word.
  const notEnded = show === "not-ended"
  const filterParams = buildTripFilterParams(
    { status: notEnded ? "all" : show, cancelledBy, reason: reasonFilter },
    { limit: PAGE_SIZE, offset: 0 },
  )
  // Any filter is applied by the server (/analytics/trips), never in the
  // browser on a 50-row page. Only the unfiltered list uses /trips, which has
  // the rating join; the server-filtered rows carry no rating.
  const serverFiltered = tripListSource(filterParams) === "analytics"

  const plain = useListTrips(
    { limit: PAGE_SIZE, offset: 0 },
    { query: { queryKey: ["list-trips", 50, 0], enabled: !serverFiltered && !notEnded } }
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
    choose({ show: value as Show })
    if (value === "not-ended") keepKeyboard()
  }
  const changeCancelledBy = (value: string) => {
    setCancelledBy(value)
    setReasonFilter("all")
    if (value !== "all") choose({ show: "cancelled" })
  }
  const changeReason = (value: string) => {
    setReasonFilter(value)
    if (value !== "all") choose({ show: "cancelled" })
  }
  /** To "/trips" itself: a "?find=" that stays in the address brings the search back with the next reload. */
  const showAll = () => {
    navigate("/trips", { replace: true })
    setSearch("")
    keepKeyboard()
  }

  if (notEnded) {
    return (
      <div className="space-y-6">
        <PageHeader title="Rides" icon={navIcon("/trips")} />
        <RidesNotEnded onShowAll={showAll} />
      </div>
    )
  }

  const oneTrip = tripNumber(query)

  const footer = !data
    ? null
    : query
      ? `${shownTrips.length} of the latest ${loadedTrips.length} rides ${shownTrips.length === 1 ? "matches" : "match"} the search. The search looks only at the rides listed here.`
      : loadedTrips.length >= PAGE_SIZE
        ? `Showing the latest ${PAGE_SIZE} rides${serverFiltered ? " that match the filters" : ""}. Older rides are not listed here.`
        : `Showing ${loadedTrips.length} ${loadedTrips.length === 1 ? "ride" : "rides"}${serverFiltered ? " that match the filters" : ""}.`

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rides"
        icon={navIcon("/trips")}
        description="The rides that passengers order, and why some were cancelled. The e-jeep has its own page."
        meta={["Newest first", `The latest ${PAGE_SIZE} rides`]}
      />

      <WaitsBox waiting={waiting} href="/trips?show=not-ended" action="Look" />

      <SectionCard
        aria-label="Latest rides"
        flush
        footer={footer}
        toolbar={
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <SearchInput
              label="Search these rides by number or address"
              placeholder="Number or address"
              value={search}
              onValueChange={setSearch}
              className="sm:w-56"
              inputClassName="h-11 sm:h-10"
            />
            <Select value={show} onValueChange={changeStatus}>
              <SelectTrigger aria-label="Status of the ride" className="h-11 w-full sm:h-10 sm:w-[150px]">
                <SelectValue placeholder="Status of the ride" />
              </SelectTrigger>
              <SelectContent>
                {CHOICES.show.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {SHOW_LABELS[choice]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={cancelledBy} onValueChange={changeCancelledBy}>
              <SelectTrigger aria-label="Cancelled by" className="h-11 w-full sm:h-10 sm:w-[190px]">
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
              <SelectTrigger aria-label="Cancel reason" className="h-11 w-full sm:h-10 sm:w-[200px]">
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
              <TableHead scope="col" className="min-w-[240px]">From and to</TableHead>
              <TableHead scope="col" className="text-right">Fare</TableHead>
              <TableHead scope="col">{serverFiltered ? "Cancellation" : "Rating / cancellation"}</TableHead>
              <TableHead scope="col">Requested</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} label="Loading the rides" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="The rides could not be loaded"
                  message="An empty list here does not mean that there are no rides. Check your connection and try again."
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
                      ? `Trip #${oneTrip} is not among the latest ${PAGE_SIZE} rides${serverFiltered ? " that match the filters" : ""}`
                      : query
                      ? "No ride here matches the search"
                      : serverFiltered
                        ? "No ride matches these filters"
                        : "No rides yet"
                  }
                  description={
                    oneTrip
                      ? "Older rides are not listed here."
                      : query
                      ? "The search looks at the numbers and addresses of the rides listed here."
                      : serverFiltered
                        ? "Change or clear the filters to see more rides."
                        : "Rides appear here as soon as passengers order them."
                  }
                  action={
                    query || serverFiltered ? (
                      <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={showAll}>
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
                      {/* The server keeps the estimate of a cancelled ride, but nobody has paid it. */}
                      <div className="whitespace-nowrap font-medium tabular-nums">
                        {trip.status === "cancelled" ? "—" : trip.fareAmount ? formatPHP(trip.fareAmount) : "Not known yet"}
                      </div>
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
                        className="h-11 sm:h-9"
                        onClick={(e) => {
                          chatOpenerRef.current = e.currentTarget
                          setChatTripId(trip.id)
                        }}
                        aria-label={`Open the chat of trip #${trip.id}`}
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

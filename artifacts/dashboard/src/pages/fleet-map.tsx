import { useEffect, useMemo, useRef, useState } from "react"
import {
  APIProvider,
  InfoWindow,
  Map as GoogleMap,
  Marker as GoogleMarker,
  useMap,
} from "@vis.gl/react-google-maps"
import { Link } from "wouter"
import { useLiveDrivers, formatLastSeen, secondsSince, type FleetDriver, type FleetDriverStatus } from "@/lib/fleet"
import { loadState } from "@/lib/load-state"
import { googleMapsBrowserKey } from "@/lib/google-maps"
import { useAuth } from "@/lib/auth-context"
import { isProvincialAdmin } from "@/lib/admin-access"
import { activeTripLine, fleetFilterCounts, fleetScopeLine, matchesVehicleFilter, positionSourceText, ratingText, seenText, type FleetVehicleFilter } from "@/lib/fleet-display"
import { SERVICE_CLASS_LABEL } from "@/lib/service-class"
import { cn } from "@/lib/utils"
import { statusDisplay, type StatusTone } from "@/lib/status-display"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { FilterChips } from "@/components/filter-chips"
import { SearchInput } from "@/components/search-input"
import { MapUnavailable } from "@/components/map-unavailable"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { TONE_SOLID } from "@/components/tone"
import { Map as MapIcon, Star, Users } from "lucide-react"
import { VehicleIcon } from "@/components/vehicle-icon"
import { VEHICLE_KIND_LABEL, vehicleKind, vehicleMarkerGlyph, type VehicleKind } from "@/lib/vehicle-icon"

const DEFAULT_CENTER: [number, number] = [18.05, 121.13]
const DEFAULT_ZOOM = 10
const FLEET_REFRESH_MS = 15_000

/**
 * Marker colours follow the status tones in index.css. A marker is an SVG
 * data URI (no access to CSS variables), so the token value is read once
 * from the document; the fallbacks are the light-theme token values.
 */
const MARKER_TOKEN: Record<FleetDriverStatus, { token: string; fallback: string }> = {
  available: { token: "--success", fallback: "153 60% 27%" },
  on_trip: { token: "--info", fallback: "205 80% 34%" },
  offline: { token: "--muted-foreground", fallback: "153 10% 45%" },
}

const markerColorCache = new Map<FleetDriverStatus, string>()

function markerColor(status: FleetDriverStatus): string {
  const cached = markerColorCache.get(status)
  if (cached) return cached
  const { token, fallback } = MARKER_TOKEN[status]
  let value = fallback
  if (typeof document !== "undefined") {
    const read = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
    if (read) value = read
  }
  // "153 60% 27%" -> "hsl(153, 60%, 27%)": the comma form works in every SVG renderer.
  const color = `hsl(${value.split(/\s+/).join(", ")})`
  markerColorCache.set(status, color)
  return color
}

function googleDriverIcon(status: FleetDriverStatus, kind: VehicleKind) {
  const color = markerColor(status)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="42" height="48" viewBox="0 0 42 48"><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="3" stdDeviation="3" flood-opacity=".28"/></filter><path filter="url(#s)" d="M21 46C16 39 5 29 5 19a16 16 0 1 1 32 0c0 10-11 20-16 27Z" fill="${color}" stroke="white" stroke-width="3"/>${vehicleMarkerGlyph(kind)}</svg>`
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`
}


function statusTone(status: FleetDriverStatus): StatusTone {
  return statusDisplay("fleetDriver", status).tone
}

type Filter = "all" | FleetDriverStatus

function FitFleetBounds({ drivers }: { drivers: FleetDriver[] }) {
  const map = useMap()
  const hasFitted = useRef(false)

  useEffect(() => {
    if (!map || drivers.length === 0 || hasFitted.current) return
    hasFitted.current = true
    const latitudes = drivers.map((driver) => driver.lat as number)
    const longitudes = drivers.map((driver) => driver.lon as number)
    map.fitBounds({
      north: Math.max(...latitudes),
      south: Math.min(...latitudes),
      east: Math.max(...longitudes),
      west: Math.min(...longitudes),
    }, 72)
    const listener = map.addListener("idle", () => {
      if ((map.getZoom() ?? DEFAULT_ZOOM) > 17) map.setZoom(17)
      listener.remove()
    })
    return () => listener.remove()
    // Camera fitting is deliberately initial-only. Live marker movement must
    // not continually pan the map or request a new set of visible tiles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, drivers.length])

  return null
}

/**
 * Pans to a driver picked from the list (not from a marker click, where the
 * driver is already on screen). Runs once per pick, so live position updates
 * never move the camera on their own.
 */
function PanToPicked({ pick }: { pick: { lat: number; lng: number; seq: number } | null }) {
  const map = useMap()
  useEffect(() => {
    if (!map || !pick) return
    map.panTo({ lat: pick.lat, lng: pick.lng })
    if ((map.getZoom() ?? DEFAULT_ZOOM) < 14) map.setZoom(14)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, pick?.seq])
  return null
}

export default function FleetMapPage() {
  // The page loads only GET /admin/drivers/live, which the server scopes: a
  // municipal admin gets their own town's drivers (positions included) and
  // never a passenger's drop-off. No provincial-only feed (trackers, loops)
  // is loaded here, so nothing else needs hiding for them.
  const { user } = useAuth()
  const provincial = isProvincialAdmin(user?.role)
  const scopeLine = fleetScopeLine(user)
  const live = useLiveDrivers({ pollMs: FLEET_REFRESH_MS })
  const { data, isFetching, refetch, dataUpdatedAt } = live
  const state = loadState(live)
  const listAge = isOld(state, secondsSince(dataUpdatedAt)) ? secondsSince(dataUpdatedAt) : 0
  // Nothing else draws the page while a question waits for its answer: in an old list the rows would not count on.
  const [, drawAgain] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => {
      if (dataUpdatedAt && secondsSince(dataUpdatedAt) > OLD_AFTER_SECONDS) drawAgain((times) => times + 1)
    }, 5000)
    return () => clearInterval(timer)
  }, [dataUpdatedAt])
  const [filter, setFilter] = useState<Filter>("all")
  const [vehicle, setVehicle] = useState<FleetVehicleFilter>("all")
  const [search, setSearch] = useState("")
  /** As the driver was when picked. The pop-up shows the driver as in the newest list. */
  const [picked, setPicked] = useState<(FleetDriver & { hasMoved?: boolean }) | null>(null)
  const [pick, setPick] = useState<{ lat: number; lng: number; seq: number } | null>(null)
  const drivers = data?.drivers ?? []
  const selectedDriver = drivers.find((driver) => driver.userId === picked?.userId) ?? null
  // The map library opens the pop-up again at each new place. Only the first
  // time may that move the map and take the keyboard. A move is remembered: the
  // place of a parked vehicle goes back and forth.
  const hasMoved = picked?.hasMoved || selectedDriver?.lat !== picked?.lat || selectedDriver?.lon !== picked?.lon
  if (picked && hasMoved && !picked.hasMoved) setPicked({ ...picked, hasMoved })
  const mapAvailable = Boolean(googleMapsBrowserKey)

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return drivers.filter((driver) => {
      if (filter !== "all" && driver.status !== filter) return false
      if (!matchesVehicleFilter(driver, vehicle)) return false
      return !query ||
        (driver.fullName ?? "").toLowerCase().includes(query) ||
        (driver.plateNumber ?? "").toLowerCase().includes(query) ||
        driver.vehicleType.toLowerCase().includes(query)
    })
  }, [drivers, filter, vehicle, search])

  const located = filtered.filter((driver) => driver.lat != null && driver.lon != null)
  const { status: statusCounts, vehicle: vehicleCounts } = useMemo(
    () => fleetFilterCounts(drivers, { status: filter, vehicle }),
    [drivers, filter, vehicle],
  )

  const pickFromList = (driver: FleetDriver) => {
    if (driver.lat == null || driver.lon == null) return
    setPicked(driver)
    setPick((previous) => ({ lat: driver.lat as number, lng: driver.lon as number, seq: (previous?.seq ?? 0) + 1 }))
  }

  const filtersActive = filter !== "all" || vehicle !== "all" || search.trim() !== ""

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <PageHeader
        title="Map"
        icon={navIcon("/fleet")}
        description="Where every driver is right now, and who is available, on a ride or offline."
        meta={[
          <FeedStatus key="feed" state={state} since={dataUpdatedAt} />,
          "New positions every 15 seconds",
          scopeLine,
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <FilterChips<FleetVehicleFilter>
              label="Vehicle type"
              size="sm"
              value={vehicle}
              onValueChange={setVehicle}
              options={[
                { value: "all", label: "All", count: data && vehicleCounts.all },
                { value: "ejeep", label: SERVICE_CLASS_LABEL.ejeep, count: data && vehicleCounts.ejeep },
                { value: "etrike", label: SERVICE_CLASS_LABEL.etrike, count: data && vehicleCounts.etrike },
                { value: "ctrike", label: SERVICE_CLASS_LABEL.ctrike, count: data && vehicleCounts.ctrike },
              ]}
            />
            <FilterChips<Filter>
              label="Driver status"
              size="sm"
              value={filter}
              onValueChange={setFilter}
              options={[
                { value: "all", label: "All", count: data && statusCounts.all },
                { value: "available", label: "Available", count: data && statusCounts.available },
                { value: "on_trip", label: "On a ride", count: data && statusCounts.on_trip },
                { value: "offline", label: "Offline", count: data && statusCounts.offline },
              ]}
            />
          </div>
        }
      />

      {(state === "old" || state === "failed") && (
        <ErrorState
          compact
          title={state === "old" ? "The positions are not updating" : "The positions could not be loaded"}
          message={
            state === "old"
              ? "The map and the list show the last positions that arrived. The page keeps trying."
              : "The map and the list stay empty until the server answers. The page keeps trying."
          }
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      )}

      {/* Side by side only from lg on: before that the menu and the list leave no room for a map. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:min-h-[28rem] lg:flex-row">
        <section
          aria-labelledby="fleet-driver-list-title"
          className="order-2 flex max-h-[60vh] min-h-[16rem] flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-sm lg:order-1 lg:max-h-none lg:min-h-0 lg:w-80 lg:shrink-0"
        >
          <div className="space-y-3 border-b p-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="fleet-driver-list-title" className="text-base font-semibold tracking-tight">
                Drivers
              </h2>
              {data && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {filtered.length} of {drivers.length}
                </span>
              )}
            </div>
            <SearchInput
              label="Search drivers by name, plate or vehicle"
              placeholder="Name, plate or vehicle…"
              value={search}
              onValueChange={setSearch}
              className="sm:w-full"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {state === "loading" ? (
              <LoadingState label="Loading drivers" rows={4} />
            ) : state === "failed" ? (
              <p className="px-2 py-6 text-center text-sm text-muted-foreground">Could not be loaded.</p>
            ) : filtered.length === 0 ? (
              <EmptyState
                compact
                icon={Users}
                title={drivers.length === 0 ? "No drivers to show" : "No drivers match"}
                description={
                  drivers.length === 0
                    ? "Approved drivers appear here once they sign in to the driver app."
                    : "Change the filters or the search to see more."
                }
              />
            ) : (
              <ul className="space-y-2">
                {filtered.map((driver) => (
                  <li key={driver.userId}>
                    <DriverRow
                      driver={driver}
                      listAge={listAge}
                      selected={selectedDriver?.userId === driver.userId}
                      onPick={mapAvailable && driver.lat != null && driver.lon != null ? () => pickFromList(driver) : undefined}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
          {filtersActive && drivers.length > 0 && (
            <p className="border-t bg-surface-sunken px-4 py-2 text-xs text-muted-foreground">
              The map shows only the drivers in this list.
            </p>
          )}
        </section>

        <section
          aria-label="Map of the drivers"
          className="order-1 flex shrink-0 flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-sm lg:order-2 lg:min-h-0 lg:flex-1"
        >
          {mapAvailable ? (
            // The map is as high as the box it stands in, so the box needs a height of its own:
            // on a phone the page scrolls and gives none, on a low laptop screen little is left.
            <div className="relative h-[420px] lg:h-auto lg:min-h-[20rem] lg:flex-1">
              <div className="absolute inset-0">
                <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
                  <GoogleMap
                    defaultCenter={{ lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] }}
                    defaultZoom={DEFAULT_ZOOM}
                    gestureHandling="greedy"
                    disableDefaultUI={false}
                    zoomControl
                    mapTypeId="roadmap"
                    mapTypeControl
                    streetViewControl
                    fullscreenControl
                    scaleControl
                    clickableIcons
                    reuseMaps
                  >
                    <FitFleetBounds drivers={located} />
                    <PanToPicked pick={pick} />
                    {located.map((driver) => {
                      const kind = vehicleKind(driver.serviceClass, driver.vehicleType)
                      return (
                        <GoogleMarker
                          key={driver.userId}
                          position={{ lat: driver.lat as number, lng: driver.lon as number }}
                          title={`${driver.fullName ?? "Driver"} · ${VEHICLE_KIND_LABEL[kind]}`}
                          icon={googleDriverIcon(driver.status, kind)}
                          onClick={() => setPicked(driver)}
                        />
                      )
                    })}
                    {selectedDriver?.lat != null && selectedDriver.lon != null && (
                      <InfoWindow
                        position={{ lat: selectedDriver.lat, lng: selectedDriver.lon }}
                        disableAutoPan={hasMoved}
                        shouldFocus={hasMoved ? false : undefined}
                        onCloseClick={() => setPicked(null)}
                      >
                        <DriverPopup driver={selectedDriver} listAge={listAge} provincial={provincial} />
                      </InfoWindow>
                    )}
                  </GoogleMap>
                </APIProvider>
              </div>
            </div>
          ) : (
            <MapUnavailable title="The map can't be shown" className="min-h-[420px] rounded-none border-0">
              <p className="max-w-sm text-sm text-muted-foreground">
                The driver list still shows every driver's status and when they were last seen.
              </p>
            </MapUnavailable>
          )}
          <MapLegend />
        </section>
      </div>
    </div>
  )
}

function MapLegend() {
  const statuses: FleetDriverStatus[] = ["available", "on_trip", "offline"]
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-surface-sunken px-4 py-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
        Legend
      </span>
      {statuses.map((status) => (
        <span key={status} className="inline-flex items-center gap-1.5">
          <span className={cn("h-2.5 w-2.5 rounded-full", TONE_SOLID[statusTone(status)])} aria-hidden="true" />
          {statusDisplay("fleetDriver", status).label}
        </span>
      ))}
    </div>
  )
}

function DriverPopup({ driver, listAge, provincial }: { driver: FleetDriver; listAge: number; provincial: boolean }) {
  const tripLine = activeTripLine(driver.activeTrip, { provincial })
  return (
    <div className="min-w-44 space-y-1.5 text-sm text-foreground">
      <div className="font-semibold">{driver.fullName ?? "Driver"}</div>
      <div className="text-xs text-muted-foreground">
        {driver.vehicleType} · {driver.plateNumber ?? "no plate"} · seats {driver.capacity}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <StatusBadge domain="fleetDriver" status={driver.status} dot />
        <span className="text-muted-foreground">{seenText(driver.lastSeenSecondsAgo, listAge)}</span>
      </div>
      <div className="text-xs text-muted-foreground">{positionSourceText(driver.locationSource)}</div>
      {driver.lat != null && driver.lon != null && (
        <a
          href={`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${driver.lat},${driver.lon}`}
          target="_blank"
          rel="noreferrer"
          className="inline-block text-xs font-medium text-primary-strong underline underline-offset-2"
        >
          Open street-level view<span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      {tripLine && (
        <div className="text-xs">
          {tripLine.text}{" "}
          {tripLine.showTripsLink && driver.activeTrip && (
            <Link
              href={`/trips?find=%23${driver.activeTrip.id}`}
              className="font-medium text-primary-strong underline underline-offset-2"
            >
              Show the ride
            </Link>
          )}
        </div>
      )}
    </div>
  )
}

function DriverRow({
  driver,
  listAge,
  selected,
  onPick,
}: {
  driver: FleetDriver
  /** Seconds since the list came, when it is not updating any more. */
  listAge: number
  selected: boolean
  /** Shows the driver on the map; absent when there is no map or no position. */
  onPick?: () => void
}) {
  const display = statusDisplay("fleetDriver", driver.status)
  const name = driver.fullName ?? "Driver"
  const body = (
    <>
      <span
        className={cn("mt-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full", TONE_SOLID[display.tone])}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <VehicleIcon kind={vehicleKind(driver.serviceClass, driver.vehicleType)} className="h-3 w-3 shrink-0" labelled />
          <span className="truncate">
            {driver.vehicleType} · {driver.plateNumber ?? "no plate"}
          </span>
        </span>
        <span className="block text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{display.label}</span> · {seenText(driver.lastSeenSecondsAgo, listAge)}
        </span>
        <span className="block text-[11px] text-muted-foreground">{positionSourceText(driver.locationSource)}</span>
      </span>
      <ToneBadge tone="neutral" className="shrink-0" aria-label={ratingText(driver.rating).spoken}>
        <Star className="h-3 w-3" aria-hidden="true" />
        <span className="tabular-nums" aria-hidden="true">{ratingText(driver.rating).text}</span>
      </ToneBadge>
    </>
  )
  const classes = cn(
    "flex w-full items-start gap-3 rounded-lg border p-3 text-left",
    selected && "border-primary bg-primary/5",
  )
  if (!onPick) return <div className={classes}>{body}</div>
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={selected}
      aria-label={`Show ${name} on the map`}
      className={cn(
        classes,
        "transition-colors hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {body}
    </button>
  )
}

/**
 * Three rounds without an answer. The line hangs then, though no question has
 * failed yet: each may take half a minute, and there are more tries.
 */
const OLD_AFTER_SECONDS = (3 * FLEET_REFRESH_MS) / 1000
const isOld = (state: ReturnType<typeof loadState>, seconds: number) => state === "old" || seconds > OLD_AFTER_SECONDS

/** "Live · updated 12s ago", or that the positions are loading, old or not there. */
function FeedStatus({ state, since }: { state: ReturnType<typeof loadState>; since: number }) {
  const seconds = useSecondsSince(since)
  if (state === "loading") return <span>Loading the positions…</span>
  if (state === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-destructive-strong">
        <span className="h-2 w-2 rounded-full bg-destructive" aria-hidden="true" />
        Could not be loaded
      </span>
    )
  }
  const old = isOld(state, seconds)
  return (
    <span className={cn("inline-flex items-center gap-1.5", old && "font-medium text-warning")}>
      {old ? (
        <span className="h-2 w-2 rounded-full bg-warning" aria-hidden="true" />
      ) : (
        <span className="relative flex h-2 w-2" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full rounded-full bg-success opacity-60 motion-safe:animate-ping" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
        </span>
      )}
      {old ? "Not updating · last update" : "Live · updated"}{" "}
      <span className="tabular-nums">{formatLastSeen(seconds)}</span>
    </span>
  )
}

function useSecondsSince(since: number): number {
  const [, force] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => force((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return secondsSince(since)
}

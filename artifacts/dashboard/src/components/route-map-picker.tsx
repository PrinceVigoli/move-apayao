import { useCallback, useEffect, useMemo, useState } from "react"
import {
  APIProvider,
  Map as GoogleMap,
  Marker as GoogleMarker,
  Polyline as GooglePolyline,
  useMap,
} from "@vis.gl/react-google-maps"
import { previewLoopRoute, type DrivingRoute } from "@workspace/api-client-react"
import { Button } from "@/components/ui/button"
import { MapUnavailable } from "@/components/map-unavailable"
import { decodeGooglePolyline, googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { Loader2, Undo2, Trash2 } from "lucide-react"

export interface RouteStop {
  name: string
  sequence: number
  lat: number
  lon: number
}

interface RouteMapPickerProps {
  stops: RouteStop[]
  onChange: (stops: RouteStop[]) => void
}

interface RouteStopsMapProps {
  stops: RouteStop[]
  routePolyline?: string | null
  /** Draw only a real road: with no polyline, show the stops and no line between them. */
  requireLine?: boolean
}

const DEFAULT_CENTER = { lat: 18.05, lng: 121.13 }
const DEFAULT_ZOOM = 10
// Brand primary (index.css --primary 11 86% 52%) and primary-strong, as hex
// because Google map overlays cannot read CSS variables.
const ROUTE_COLOR = "#ee421b"
const ROUTE_TEXT_COLOR = "#b83214"

function stopMarkerIcon(sequence: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="44" viewBox="0 0 38 44"><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="3" stdDeviation="2.5" flood-opacity=".28"/></filter><path filter="url(#s)" d="M19 42C14.5 35.5 4 26 4 17a15 15 0 1 1 30 0c0 9-10.5 18.5-15 25Z" fill="${ROUTE_COLOR}" stroke="white" stroke-width="3"/><circle cx="19" cy="17" r="8" fill="white"/><text x="19" y="21" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="${ROUTE_TEXT_COLOR}">${sequence}</text></svg>`
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`
}

function FitGooglePath({ path }: { path: Array<{ lat: number; lng: number }> }) {
  const map = useMap()
  useEffect(() => {
    if (!map || path.length < 2) return
    const latitudes = path.map((point) => point.lat)
    const longitudes = path.map((point) => point.lng)
    map.fitBounds({
      north: Math.max(...latitudes),
      south: Math.min(...latitudes),
      east: Math.max(...longitudes),
      west: Math.min(...longitudes),
    }, 28)
  }, [map, path])
  return null
}

/**
 * The line to draw and the points to fit on screen. Without a polyline the
 * line is straight between the stops, or nothing at all with `requireLine`,
 * where a pin may be far from the road and so must be fitted too.
 */
export function routeMapPaths(orderedStops: RouteStop[], routePolyline: string | null | undefined, requireLine: boolean) {
  const stopPath = orderedStops.map((stop) => ({ lat: stop.lat, lng: stop.lon }))
  const line = routePolyline ? decodeGooglePolyline(routePolyline) : requireLine ? [] : stopPath
  return { line, view: requireLine ? [...line, ...stopPath] : line.length > 0 ? line : stopPath }
}

/** Read-only street map used by the route-detail viewer and the e-jeep road line card. */
export function RouteStopsMap({ stops, routePolyline, requireLine = false }: RouteStopsMapProps) {
  const orderedStops = useMemo(
    () => [...stops].sort((a, b) => a.sequence - b.sequence),
    [stops],
  )
  const { line, view } = useMemo(
    () => routeMapPaths(orderedStops, routePolyline, requireLine),
    [orderedStops, routePolyline, requireLine],
  )

  return (
    <div className="h-[360px] overflow-hidden rounded-xl border sm:h-[440px]">
      {googleMapsBrowserKey ? (
        <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
          <GoogleMap
            defaultCenter={DEFAULT_CENTER}
            defaultZoom={DEFAULT_ZOOM}
            gestureHandling="greedy"
            mapTypeId="roadmap"
            disableDefaultUI
            zoomControl
            fullscreenControl
            streetViewControl
            mapTypeControl
            clickableIcons
            styles={grabMapStyles}
          >
            <FitGooglePath path={view} />
            {line.length > 1 && (
              <GooglePolyline path={line} strokeColor={ROUTE_COLOR} strokeOpacity={0.95} strokeWeight={5} />
            )}
            {orderedStops.map((stop) => (
              <GoogleMarker
                key={`${stop.sequence}-${stop.lat}-${stop.lon}`}
                position={{ lat: stop.lat, lng: stop.lon }}
                icon={stopMarkerIcon(stop.sequence)}
                title={`${stop.sequence}. ${stop.name}`}
              />
            ))}
          </GoogleMap>
        </APIProvider>
      ) : (
        <MapUnavailable className="rounded-none border-0" title="Street map unavailable" />
      )}
    </div>
  )
}

export function RouteMapPicker({ stops, onChange }: RouteMapPickerProps) {
  const [preview, setPreview] = useState<DrivingRoute | null>(null)
  const [isPreviewing, setIsPreviewing] = useState(false)

  const handleAddStop = useCallback(
    (lat: number, lon: number) => {
      const nextSequence = stops.length + 1
      onChange([...stops, { name: `Stop ${nextSequence}`, sequence: nextSequence, lat, lon }])
    },
    [stops, onChange],
  )

  const stopKey = stops.map((stop) => `${stop.lat.toFixed(5)},${stop.lon.toFixed(5)}`).join("|")
  useEffect(() => {
    if (stops.length < 2 || !googleMapsBrowserKey) {
      setPreview(null)
      return
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      setIsPreviewing(true)
      previewLoopRoute(
        { stops: stops.map(({ lat, lon }) => ({ lat, lon })) },
        { signal: controller.signal },
      )
        .then((response) => setPreview(response.route))
        .catch(() => setPreview(null))
        .finally(() => setIsPreviewing(false))
    }, 500)
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
    // stopKey is the stable coordinate representation for this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopKey])

  const googlePath = useMemo(
    () =>
      preview?.encodedPolyline
        ? decodeGooglePolyline(preview.encodedPolyline)
        : stops.map((stop) => ({ lat: stop.lat, lng: stop.lon })),
    [preview?.encodedPolyline, stops],
  )
  return (
    <div className="space-y-2">
      <div className="h-[250px] overflow-hidden rounded-lg border">
        {googleMapsBrowserKey ? (
          <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
            <GoogleMap
              defaultCenter={DEFAULT_CENTER}
              defaultZoom={DEFAULT_ZOOM}
              gestureHandling="greedy"
              disableDefaultUI
              zoomControl
              fullscreenControl
              streetViewControl={false}
              mapTypeControl={false}
              clickableIcons
              styles={grabMapStyles}
              onClick={(event) => {
                const point = event.detail.latLng
                if (point) handleAddStop(point.lat, point.lng)
              }}
            >
              <FitGooglePath path={googlePath} />
              {googlePath.length > 1 && (
                <GooglePolyline path={googlePath} strokeColor={ROUTE_COLOR} strokeWeight={4} />
              )}
              {stops.map((stop) => (
                <GoogleMarker
                  key={stop.sequence}
                  position={{ lat: stop.lat, lng: stop.lon }}
                  icon={stopMarkerIcon(stop.sequence)}
                  title={stop.name}
                />
              ))}
            </GoogleMap>
          </APIProvider>
        ) : (
          <MapUnavailable className="rounded-none border-0" title="Route designer unavailable">
            <p className="text-xs text-muted-foreground">Stops are added by clicking the map, so a new route cannot be drawn here yet.</p>
          </MapUnavailable>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {isPreviewing ? (
            <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Calculating road route…</span>
          ) : googleMapsBrowserKey && preview ? (
            `${preview.distanceKm.toFixed(1)} km ${preview.source === "google_routes" ? "by road" : "straight-line fallback"}`
          ) : !googleMapsBrowserKey ? (
            "Add a Google Maps browser key to preview road distance; stop order is shown for now."
          ) : stops.length === 0 ? (
            "Click the map to add your first stop, in riding order."
          ) : (
            `${stops.length} stop${stops.length === 1 ? "" : "s"} added.`
          )}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(stops.slice(0, -1))} disabled={stops.length === 0}>
            <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Undo last
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([])} disabled={stops.length === 0}>
            <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> Clear all
          </Button>
        </div>
      </div>
    </div>
  )
}

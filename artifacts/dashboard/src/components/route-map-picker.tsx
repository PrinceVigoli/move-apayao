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
import { Input } from "@/components/ui/input"
import { MapUnavailable } from "@/components/map-unavailable"
import { decodeGooglePolyline, googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { Loader2, Undo2, Trash2, X } from "lucide-react"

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

/** Read-only street map used by the route-detail viewer. */
export function RouteStopsMap({ stops, routePolyline }: RouteStopsMapProps) {
  const orderedStops = useMemo(
    () => [...stops].sort((a, b) => a.sequence - b.sequence),
    [stops],
  )
  const path = useMemo(
    () =>
      routePolyline
        ? decodeGooglePolyline(routePolyline)
        : orderedStops.map((stop) => ({ lat: stop.lat, lng: stop.lon })),
    [orderedStops, routePolyline],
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
            <FitGooglePath path={path} />
            {path.length > 1 && (
              <GooglePolyline path={path} strokeColor={ROUTE_COLOR} strokeOpacity={0.95} strokeWeight={5} />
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

  // Renaming keeps the same RouteStop shape; removing renumbers the rest so the
  // sequence stays 1..n in riding order.
  const renameStop = (index: number, name: string) => {
    onChange(stops.map((stop, i) => (i === index ? { ...stop, name } : stop)))
  }
  const removeStop = (index: number) => {
    onChange(
      stops
        .filter((_, i) => i !== index)
        .map((stop, i) => ({
          ...stop,
          sequence: i + 1,
          name: stop.name === `Stop ${stop.sequence}` ? `Stop ${i + 1}` : stop.name,
        })),
    )
  }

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
      {stops.length > 0 && (
        <ol className="max-h-56 space-y-1.5 overflow-y-auto pr-1" aria-label="Route stops in riding order">
          {stops.map((stop, index) => (
            <li key={stop.sequence} className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground"
                aria-hidden="true"
              >
                {stop.sequence}
              </span>
              <Input
                value={stop.name}
                onChange={(event) => renameStop(index, event.target.value)}
                aria-label={`Name of stop ${stop.sequence}`}
                placeholder={`Stop ${stop.sequence}`}
                className="h-8 text-sm"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={() => removeStop(index)}
                aria-label={`Remove stop ${stop.sequence} (${stop.name || "unnamed"})`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

import { useEffect, useMemo, useRef } from "react"
import {
  APIProvider,
  Map as GoogleMap,
  Marker as GoogleMarker,
  Polyline as GooglePolyline,
  useMap,
  useMapsLibrary,
} from "@vis.gl/react-google-maps"
import { ExternalLink, KeyRound, MapPinOff, MapPinned } from "lucide-react"
import { googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { mapLink } from "@/lib/trip-chat"
import { LOCATION_UNKNOWN, SOS_MAP_ZOOM, formatSosPosition, sosMapView } from "@/lib/sos"

const DEFAULT_ZOOM = SOS_MAP_ZOOM

/** Fits the trail, or centres the latest position; the accuracy circle follows it. */
function FitAndAccuracy({
  latest,
  path,
  accuracyM,
}: {
  latest: { lat: number; lng: number } | null
  path: Array<{ lat: number; lng: number }>
  accuracyM: number | null
}) {
  const map = useMap()
  const mapsLibrary = useMapsLibrary("maps")
  const framed = useRef(false)
  // The trail loads after the SOS itself, so the first framing is often of
  // the latest point alone; frame once more when the trail first arrives.
  const framedWithTrail = useRef(false)
  const pathKey = `${path.length}:${latest?.lat},${latest?.lng}`

  useEffect(() => {
    if (!map) return
    // After that, leave an admin's pan and zoom alone; only follow the
    // driver when the latest position leaves the visible area.
    const trailArrived = !framedWithTrail.current && path.length >= 2
    if (framed.current && !trailArrived) {
      const bounds = map.getBounds()
      if (latest && bounds && !bounds.contains(latest)) map.panTo(latest)
      return
    }
    const view = sosMapView(latest ? [...path, latest] : path)
    if (!view) return
    if (view.kind === "fit") {
      map.fitBounds(view.bounds, 40)
    } else {
      // One point, or a driver who hasn't moved: zero-area bounds would zoom
      // to the maximum, so centre at street zoom instead.
      map.setCenter(view.center)
      map.setZoom(view.zoom)
    }
    framed.current = true
    if (path.length >= 2) framedWithTrail.current = true
    // Re-run only when the trail grows or the latest point moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, pathKey])

  useEffect(() => {
    if (!map || !mapsLibrary || !latest || accuracyM === null || accuracyM <= 0) return
    const circle = new mapsLibrary.Circle({
      map,
      center: latest,
      radius: accuracyM,
      strokeColor: "#dc2626",
      strokeOpacity: 0.8,
      strokeWeight: 1.5,
      fillColor: "#dc2626",
      fillOpacity: 0.12,
      clickable: false,
    })
    return () => circle.setMap(null)
  }, [map, mapsLibrary, latest, accuracyM])

  return null
}

/**
 * The SOS map: the live trail as a polyline, the latest position with its
 * accuracy circle, or "Location unknown" when the SOS has no fix. Uses the
 * dashboard's Google map stack (as the fleet and route pages do).
 */
export function SosMap({
  latest,
  path,
  accuracyM,
}: {
  latest: { lat: number; lon: number } | null
  path: Array<{ lat: number; lng: number }>
  accuracyM: number | null
}) {
  const latestPoint = useMemo(() => (latest ? { lat: latest.lat, lng: latest.lon } : null), [latest?.lat, latest?.lon])
  const center = latestPoint ?? path[path.length - 1] ?? null

  if (!center) {
    return (
      <div className="flex h-[360px] items-center justify-center rounded-xl border bg-muted/40 p-6 text-center">
        <div>
          <MapPinOff className="mx-auto h-9 w-9 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 font-semibold">{LOCATION_UNKNOWN}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            The driver's phone has not sent a position yet. It is sent every 30 seconds while the SOS is open.
          </p>
        </div>
      </div>
    )
  }

  if (!googleMapsBrowserKey) {
    return (
      <div className="flex h-[360px] items-center justify-center rounded-xl border bg-[radial-gradient(circle_at_top,#fff4e8,#fafafa_62%)] p-6 text-center">
        <div>
          <MapPinned className="mx-auto h-9 w-9 text-red-600" aria-hidden="true" />
          <p className="mt-3 font-semibold">Google street map unavailable</p>
          <p className="mt-1 font-mono text-sm">{formatSosPosition(center.lat, center.lng)}</p>
          <a
            href={mapLink(center.lat, center.lng)}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Open in Google Maps <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <p className="mt-3">
            <code className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs">
              <KeyRound className="h-3 w-3" aria-hidden="true" /> VITE_GOOGLE_MAPS_BROWSER_API_KEY
            </code>
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-[360px] overflow-hidden rounded-xl border sm:h-[440px]">
      <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
        <GoogleMap
          defaultCenter={center}
          defaultZoom={DEFAULT_ZOOM}
          gestureHandling="greedy"
          mapTypeId="roadmap"
          disableDefaultUI
          zoomControl
          fullscreenControl
          streetViewControl
          mapTypeControl
          clickableIcons={false}
          styles={grabMapStyles}
        >
          <FitAndAccuracy latest={latestPoint} path={path} accuracyM={accuracyM} />
          {path.length > 1 && (
            <GooglePolyline path={path} strokeColor="#dc2626" strokeOpacity={0.9} strokeWeight={4} />
          )}
          {path.length > 0 && <GoogleMarker position={path[0]!} title="First position after the SOS" opacity={0.6} />}
          {latestPoint && <GoogleMarker position={latestPoint} title="Latest position" />}
        </GoogleMap>
      </APIProvider>
    </div>
  )
}

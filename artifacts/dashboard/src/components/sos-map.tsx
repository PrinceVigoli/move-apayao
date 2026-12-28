import { useEffect, useMemo, useRef } from "react"
import {
  APIProvider,
  Map as GoogleMap,
  Marker as GoogleMarker,
  Polyline as GooglePolyline,
  useMap,
  useMapsLibrary,
} from "@vis.gl/react-google-maps"
import { googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { SOS_MAP_ZOOM, sosMapView } from "@/lib/sos"

const DEFAULT_ZOOM = SOS_MAP_ZOOM

/** A small grey dot: two equal pins would not say where the driver is now. 0 is SymbolPath.CIRCLE, which exists only once the map is loaded. */
const FIRST_PLACE_DOT = {
  path: 0,
  scale: 7,
  fillColor: "#475569",
  fillOpacity: 1,
  strokeColor: "#ffffff",
  strokeWeight: 2,
}

/** Fits the trail, or centres the latest position; the accuracy circle follows it. */
function FitAndAccuracy({
  latest,
  path,
  accuracyM,
}: {
  latest: { lat: number; lng: number }
  path: Array<{ lat: number; lng: number }>
  accuracyM: number | null
}) {
  const map = useMap()
  const mapsLibrary = useMapsLibrary("maps")
  const framed = useRef(false)
  // The trail loads after the SOS itself, so the first framing is often of
  // the latest point alone; frame once more when the trail first arrives.
  const framedWithTrail = useRef(false)
  const pathKey = `${path.length}:${latest.lat},${latest.lng}`

  useEffect(() => {
    if (!map) return
    // After that, leave an admin's pan and zoom alone; only follow the
    // driver when the latest position leaves the visible area.
    const trailArrived = !framedWithTrail.current && path.length >= 2
    if (framed.current && !trailArrived) {
      const bounds = map.getBounds()
      if (bounds && !bounds.contains(latest)) map.panTo(latest)
      return
    }
    const view = sosMapView([...path, latest])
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
    if (!map || !mapsLibrary || accuracyM === null || accuracyM <= 0) return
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
 * The SOS map: the way of the phone as a line, and its latest place with the
 * circle in which the phone is. Low, because the place in words says more to
 * somebody who has to call for help.
 */
export function SosMap({
  latest,
  path,
  accuracyM,
}: {
  latest: { lat: number; lon: number }
  path: Array<{ lat: number; lng: number }>
  accuracyM: number | null
}) {
  const latestPoint = useMemo(() => ({ lat: latest.lat, lng: latest.lon }), [latest.lat, latest.lon])
  const first = path.length > 1 ? path[0]! : null

  if (!googleMapsBrowserKey) {
    return (
      <p className="rounded-lg border border-dashed bg-surface-sunken p-4 text-sm text-muted-foreground">
        The map can't be shown here. The place stands below.
      </p>
    )
  }

  return (
    <div className="space-y-1.5">
      <div className="h-56 overflow-hidden rounded-lg border sm:h-72">
        <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
          <GoogleMap
            defaultCenter={latestPoint}
            defaultZoom={DEFAULT_ZOOM}
            // One finger scrolls the page, also when it starts on the map.
            gestureHandling="cooperative"
            mapTypeId="roadmap"
            disableDefaultUI
            zoomControl
            fullscreenControl
            mapTypeControl
            clickableIcons={false}
            styles={grabMapStyles}
          >
            <FitAndAccuracy latest={latestPoint} path={path} accuracyM={accuracyM} />
            {first && <GooglePolyline path={path} strokeColor="#dc2626" strokeOpacity={0.9} strokeWeight={4} />}
            {first && <GoogleMarker position={first} title="First place after the SOS" icon={FIRST_PLACE_DOT} />}
            <GoogleMarker position={latestPoint} title="Latest place" />
          </GoogleMap>
        </APIProvider>
      </div>
      {first && (
        <p className="text-xs text-muted-foreground">
          Red pin: the latest place. Grey dot: the first place after the SOS.
        </p>
      )}
    </div>
  )
}

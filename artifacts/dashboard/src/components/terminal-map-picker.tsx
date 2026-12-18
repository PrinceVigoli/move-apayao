import { useEffect } from "react"
import { APIProvider, Map as GoogleMap, Marker as GoogleMarker, useMap, useMapsLibrary } from "@vis.gl/react-google-maps"
import { googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { KeyRound, MapPinned } from "lucide-react"

interface TerminalMapPickerProps {
  lat: number | null
  lon: number | null
  /** Terminal radius in metres; drawn as a circle around the pin. */
  radiusM: number | null
  onChange: (lat: number, lon: number) => void
}

// Pudtol, Apayao.
const DEFAULT_CENTER = { lat: 18.23, lng: 121.37 }
const DEFAULT_ZOOM = 12
const PIN_ZOOM = 17

/** Pans to the pin and keeps one radius circle in step with the form. */
function PinAndRadius({ lat, lon, radiusM }: { lat: number | null; lon: number | null; radiusM: number | null }) {
  const map = useMap()
  const mapsLibrary = useMapsLibrary("maps")

  useEffect(() => {
    if (!map || lat === null || lon === null) return
    map.panTo({ lat, lng: lon })
  }, [map, lat, lon])

  useEffect(() => {
    if (!map || !mapsLibrary || lat === null || lon === null || radiusM === null || radiusM <= 0) return
    const circle = new mapsLibrary.Circle({
      map,
      center: { lat, lng: lon },
      radius: radiusM,
      strokeColor: "#f97316",
      strokeOpacity: 0.9,
      strokeWeight: 2,
      fillColor: "#f97316",
      fillOpacity: 0.15,
      clickable: false,
    })
    return () => circle.setMap(null)
  }, [map, mapsLibrary, lat, lon, radiusM])

  return null
}

/** Single-pin map with a radius circle: click anywhere to move the pin. */
export function TerminalMapPicker({ lat, lon, radiusM, onChange }: TerminalMapPickerProps) {
  const hasPin = lat !== null && lon !== null
  return (
    <div className="h-[260px] overflow-hidden rounded-lg border">
      {googleMapsBrowserKey ? (
        <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
          <GoogleMap
            defaultCenter={hasPin ? { lat, lng: lon } : DEFAULT_CENTER}
            defaultZoom={hasPin ? PIN_ZOOM : DEFAULT_ZOOM}
            gestureHandling="greedy"
            disableDefaultUI
            zoomControl
            fullscreenControl
            streetViewControl={false}
            mapTypeControl={false}
            clickableIcons={false}
            styles={grabMapStyles}
            onClick={(event) => {
              const point = event.detail.latLng
              if (point) onChange(point.lat, point.lng)
            }}
          >
            <PinAndRadius lat={lat} lon={lon} radiusM={radiusM} />
            {hasPin && <GoogleMarker position={{ lat, lng: lon }} title="Terminal" />}
          </GoogleMap>
        </APIProvider>
      ) : (
        <div className="flex h-full items-center justify-center bg-[radial-gradient(circle_at_top,#fff4e8,#fafafa_62%)] p-5 text-center">
          <div>
            <MapPinned className="mx-auto h-8 w-8 text-orange-500" />
            <p className="mt-2 text-sm font-medium">Google street map unavailable</p>
            <p className="mt-1 text-xs text-muted-foreground">Enter latitude and longitude below, or add the browser key and restart the dashboard.</p>
            <code className="mt-2 inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-[10px]"><KeyRound className="h-3 w-3" /> VITE_GOOGLE_MAPS_BROWSER_API_KEY</code>
          </div>
        </div>
      )}
    </div>
  )
}

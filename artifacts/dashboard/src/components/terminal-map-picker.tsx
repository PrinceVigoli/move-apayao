import { useEffect } from "react"
import { APIProvider, Map as GoogleMap, Marker as GoogleMarker, useMap, useMapsLibrary } from "@vis.gl/react-google-maps"
import { googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { MapUnavailable } from "@/components/map-unavailable"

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
      strokeColor: "#ee421b", // brand primary (index.css --primary)
      strokeOpacity: 0.9,
      strokeWeight: 2,
      fillColor: "#ee421b",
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
        <MapUnavailable className="rounded-none border-0">
          <p className="text-sm text-muted-foreground">You can still type the latitude and longitude below.</p>
        </MapUnavailable>
      )}
    </div>
  )
}

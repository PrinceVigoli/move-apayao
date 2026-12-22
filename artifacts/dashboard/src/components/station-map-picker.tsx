import { useEffect } from "react"
import { APIProvider, Map as GoogleMap, Marker as GoogleMarker, useMap } from "@vis.gl/react-google-maps"
import { googleMapsBrowserKey, grabMapStyles } from "@/lib/google-maps"
import { MapUnavailable } from "@/components/map-unavailable"

interface StationMapPickerProps {
  lat: number | null
  lon: number | null
  onChange: (lat: number, lon: number) => void
  /** The pin's hover title. */
  markerTitle?: string
}

// Pudtol, Apayao.
const DEFAULT_CENTER = { lat: 18.23, lng: 121.37 }
const DEFAULT_ZOOM = 12
const PIN_ZOOM = 15

function PanToPin({ lat, lon }: { lat: number | null; lon: number | null }) {
  const map = useMap()
  useEffect(() => {
    if (!map || lat === null || lon === null) return
    map.panTo({ lat, lng: lon })
  }, [map, lat, lon])
  return null
}

/** Single-pin map: click anywhere to move the pin. */
export function StationMapPicker({ lat, lon, onChange, markerTitle = "Charging station" }: StationMapPickerProps) {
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
            <PanToPin lat={lat} lon={lon} />
            {hasPin && <GoogleMarker position={{ lat, lng: lon }} title={markerTitle} />}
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

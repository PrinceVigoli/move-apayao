import { useEffect, useState } from "react"
import { parsePinInput, pinProblem, type Pin, type PinBounds } from "@/lib/ejeep-stops"
import { googleMapsBrowserKey } from "@/lib/google-maps"
import { StationMapPicker } from "@/components/station-map-picker"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

/**
 * Latitude and longitude with a map. A problem is shown once the operator
 * leaves a field, picks on the map or submits (`revealSignal` changes), not
 * on every keystroke: typing "1" on the way to "18.3" is not an error yet.
 */
export function PinFields({
  idPrefix,
  latText,
  lonText,
  markerTitle,
  error,
  revealSignal,
  onChange,
}: {
  idPrefix: string
  latText: string
  lonText: string
  markerTitle: string
  error: string | null
  revealSignal: number
  onChange: (latText: string, lonText: string) => void
}) {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (revealSignal > 0) setRevealed(true)
  }, [revealSignal])
  const parsed = parsePinInput(latText, lonText)
  const pin = "pin" in parsed ? parsed.pin : null
  const errorId = `${idPrefix}-pin-error`
  const helpId = `${idPrefix}-pin-help`
  const shown = revealed ? error : null
  const mapAvailable = Boolean(googleMapsBrowserKey)
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground" id={helpId}>
        {mapAvailable
          ? "Click the map to drop the pin, or type the coordinates."
          : "Type the latitude and longitude; the map is not available here."}
      </p>
      <StationMapPicker
        lat={pin?.lat ?? null}
        lon={pin?.lon ?? null}
        markerTitle={markerTitle}
        onChange={(lat, lon) => {
          setRevealed(true)
          onChange(lat.toFixed(7), lon.toFixed(7))
        }}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-lat`}>Latitude</Label>
          <Input
            id={`${idPrefix}-lat`}
            inputMode="decimal"
            placeholder="e.g. 18.3311841"
            value={latText}
            onChange={(event) => {
              setRevealed(false)
              onChange(event.target.value, lonText)
            }}
            onBlur={() => setRevealed(true)}
            aria-invalid={shown ? true : undefined}
            aria-describedby={shown ? errorId : helpId}
            className="font-mono"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-lon`}>Longitude</Label>
          <Input
            id={`${idPrefix}-lon`}
            inputMode="decimal"
            placeholder="e.g. 121.372348"
            value={lonText}
            onChange={(event) => {
              setRevealed(false)
              onChange(latText, event.target.value)
            }}
            onBlur={() => setRevealed(true)}
            aria-invalid={shown ? true : undefined}
            aria-describedby={shown ? errorId : helpId}
            className="font-mono"
          />
        </div>
      </div>
      {shown && (
        <p id={errorId} className="text-xs font-medium text-destructive-strong" role="alert">
          {shown}
        </p>
      )}
    </div>
  )
}

/**
 * The typed pin and its problem. `incomplete` (only one coordinate typed) is
 * shown once the admin submits, not while they move between the two fields.
 */
export function pinFieldsError(
  latText: string,
  lonText: string,
  bounds: PinBounds,
): { pin: Pin | null; error: string | null; incomplete: boolean } {
  const blank = (text: string) => text.trim() === ""
  const parsed = parsePinInput(latText, lonText)
  if ("error" in parsed) return { pin: null, error: parsed.error, incomplete: blank(latText) !== blank(lonText) }
  if (parsed.pin === null) return { pin: null, error: null, incomplete: false }
  return { pin: parsed.pin, error: pinProblem(parsed.pin, bounds), incomplete: false }
}

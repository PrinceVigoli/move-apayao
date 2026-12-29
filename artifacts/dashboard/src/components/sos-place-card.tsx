import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Link } from "wouter"
import type { AdminSos, SosTrailPoint } from "@workspace/api-client-react"
import { Check, Copy, ExternalLink } from "lucide-react"
import { OsmCredit } from "@/components/osm-credit"
import { SectionCard } from "@/components/section-card"
import { SosMap } from "@/components/sos-map"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { latestPointAccuracy, trailPath } from "@/lib/sos"
import {
  callName,
  exactWords,
  lastPlaceWords,
  placeAge,
  placeToCopy,
  placeWords,
  rideWords,
  trailWords,
  vehicleWords,
} from "@/lib/sos-words"
import { formatCoordinates, mapLink } from "@/lib/trip-chat"
import { cn } from "@/lib/utils"

/** "Copied" stands this long on the button. */
const COPIED_MS = 4_000
/** The phone may send places while the SOS is still on its way to the server. */
const BEFORE_SOS_MS = 2 * 60_000

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The browser said no, or it has no clipboard for this page.
    return false
  }
}

/** Outside the component, so that React runs it once per field and not with every second of the page. */
function selectAll(field: HTMLTextAreaElement | null) {
  field?.focus()
  field?.select()
}

/** The button and, when copying failed, the text to copy by hand. Without hooks for its tests. */
export function CopyPlaceView({
  copied,
  byHand,
  onCopy,
}: {
  copied: boolean
  byHand: string | null
  onCopy: () => void
}) {
  return (
    <div className="space-y-2">
      <Button variant="outline" className="h-11 gap-2" onClick={onCopy}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        {copied ? "Copied" : "Copy the place"}
      </Button>
      <span role="status" className="sr-only">
        {copied && "The place is copied."}
      </span>
      {byHand !== null && (
        <label className="block space-y-1 text-sm">
          <span>The browser did not copy it. Copy it from here.</span>
          <Textarea key={byHand} ref={selectAll} readOnly rows={3} value={byHand} className="text-base sm:text-sm" />
        </label>
      )}
    </div>
  )
}

function CopyPlace({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  // As it was when the button was pressed: a newer place would undo the selection.
  const [byHand, setByHand] = useState<string | null>(null)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    const done = await copyText(text)
    setCopied(done)
    setByHand(done ? null : text)
  }
  return <CopyPlaceView copied={copied} byHand={byHand} onCopy={() => void copy()} />
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
      <dt className="text-sm leading-6 text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  )
}

/** Where the driver is, in words for a phone call, and who is with them. */
export function SosPlaceCard({
  sos,
  points,
  trailFailed,
  now,
  sinceRead,
  mayOpenTrip,
}: {
  sos: AdminSos
  points: readonly SosTrailPoint[]
  trailFailed: boolean
  now: Date
  /** Seconds since the server sent `sos`. */
  sinceRead: number
  /** The page Trips is not open to a town admin. */
  mayOpenTrip: boolean
}) {
  // The server's first point is the last place before the SOS, which can be hours old: no part of the way since then.
  const since = useMemo(() => {
    const start = Date.parse(sos.createdAt) - BEFORE_SOS_MS
    return points.filter((point) => Date.parse(point.capturedAt) >= start)
  }, [points, sos.createdAt])
  const path = useMemo(() => trailPath(since), [since])
  const name = callName(sos.driver.name)
  const closed = sos.status === "resolved"
  const place = sos.latestLocation
  const words = placeWords(place?.near)
  const age = place && (closed ? { text: lastPlaceWords(place, now), old: false } : placeAge(place, sinceRead))
  const accuracy = latestPointAccuracy(place, points)
  const exact = exactWords(accuracy)
  const trail = trailWords(since, now) ?? (trailFailed ? "The way of the phone could not be loaded." : null)
  const note = sos.note?.trim()

  return (
    <SectionCard title={`Where ${name} ${closed ? "was" : "is"}`}>
      <div className="space-y-5">
        {place && age ? (
          <>
            <SosMap latest={place} path={path} accuracyM={accuracy} />
            <div className="space-y-3">
              <div className="space-y-1">
                <p className={cn("break-words font-bold leading-tight", words ? "text-2xl" : "text-lg")}>
                  {words ?? "No known place is near. Read the numbers below, or open the map."}
                </p>
                <p className={cn(age.old && "font-semibold text-warning")}>{age.text}</p>
              </div>
              <CopyPlace text={placeToCopy(place, now)} />
              <div className="space-y-1 text-sm text-muted-foreground">
                <p>
                  <span className="text-base font-medium tabular-nums text-foreground">
                    {formatCoordinates(place.lat, place.lon)}
                  </span>
                  {exact && ` (${exact})`}
                </p>
                <p>
                  <a
                    href={mapLink(place.lat, place.lon)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1 font-medium text-primary-strong underline underline-offset-4 sm:min-h-0"
                  >
                    Open in Google Maps
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </p>
                {trail && <p>{trail}</p>}
                {words && (
                  <p>
                    <OsmCredit />
                  </p>
                )}
              </div>
            </div>
          </>
        ) : (
          <p className="text-lg font-bold leading-tight">The phone has not sent a place.</p>
        )}

        <dl className="space-y-2 border-t pt-4">
          <Row label="Vehicle">{`${vehicleWords(sos)}${sos.run?.unitLabel ? `, ${sos.run.unitLabel}` : ""}`}</Row>
          <Row label="Ride">
            <p>{rideWords(sos)}</p>
            {mayOpenTrip && sos.trip && (
              <Link
                href={`/trips?find=%23${sos.trip.id}`}
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary-strong underline underline-offset-4 sm:min-h-0"
              >
                Show the ride
              </Link>
            )}
          </Row>
          {sos.driver.municipality && <Row label="Driver's town">{sos.driver.municipality}</Row>}
          {note && (
            <Row label="Message of the driver">
              <span className="whitespace-pre-wrap">{note}</span>
            </Row>
          )}
        </dl>
      </div>
    </SectionCard>
  )
}

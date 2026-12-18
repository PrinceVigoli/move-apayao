import { useState, type ReactNode } from "react"
import { Link, useParams } from "wouter"
import {
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  useGetAdminSos,
  useGetAdminSosTrail,
} from "@workspace/api-client-react"
import { ArrowLeft, Phone, Siren } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { SosMap } from "@/components/sos-map"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { useAuth } from "@/lib/auth-context"
import { SosFeedWarning, usePollOnSosClock } from "@/components/sos-feed"
import {
  SOS_LIST_PATH,
  canResolveSos,
  feedHealth,
  formatAccuracy,
  formatLocationAge,
  formatSosPosition,
  latestPointAccuracy,
  parseSosId,
  sosTime,
  trailPath,
} from "@/lib/sos"

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

/**
 * One SOS (Part 17): the trail map, the latest position with its age and
 * accuracy, a call link for the driver, and Acknowledge / Resolve. The target
 * of the banner's Open button and of the staff push (`{type:"sos", incidentId}`).
 * Polls every 10 s until the SOS is resolved.
 */
export default function SosDetail() {
  const params = useParams<{ id: string }>()
  const id = parseSosId(params.id)
  const { user } = useAuth()
  const mayResolve = canResolveSos(user?.role)
  const [action, setAction] = useState<SosActionRequest | null>(null)

  const sosQuery = useGetAdminSos(id ?? 0, {
    query: {
      queryKey: getGetAdminSosQueryKey(id ?? 0),
      enabled: id !== null,
      retry: false,
    },
  })
  const sos = sosQuery.data?.sos
  const closed = sos?.status === "resolved"
  const trailQuery = useGetAdminSosTrail(id ?? 0, {
    query: {
      queryKey: getGetAdminSosTrailQueryKey(id ?? 0),
      enabled: id !== null && sos !== undefined,
      retry: false,
    },
  })
  // Poll both every 10 s on the shared SOS clock (not throttled in a
  // background tab) until the SOS is resolved.
  const live = id !== null && sos !== undefined && !closed
  const now = usePollOnSosClock(sosQuery, live)
  usePollOnSosClock(trailQuery, live)
  const [mountedAt] = useState(() => Date.now())
  const health = live
    ? feedHealth(sosQuery.isError, sosQuery.dataUpdatedAt, now, mountedAt, sosQuery.fetchStatus === "paused")
    : { ok: true, message: null }

  const back = (
    <Button asChild variant="ghost" size="sm" className="gap-1.5">
      <Link href={SOS_LIST_PATH}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All SOS alerts
      </Link>
    </Button>
  )

  if (id !== null && sosQuery.isLoading) {
    return (
      <div className="space-y-4">
        {back}
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  const status = (sosQuery.error as { status?: number } | null)?.status
  if (id === null || !sos) {
    const notFound = id === null || status === 404
    return (
      <div className="space-y-4">
        {back}
        <Card>
          <CardContent className="py-12 text-center">
            <p className="font-medium">{notFound ? "SOS not found" : "Could not load this SOS"}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {notFound ? "This SOS doesn't exist or is outside your area." : "Check the connection and try again."}
            </p>
            {!notFound && (
              <Button variant="outline" size="sm" className="mt-3" onClick={() => sosQuery.refetch()}>
                Try again
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const points = trailQuery.data?.points ?? []
  const path = trailPath(points)
  const latest = sos.latestLocation
  const accuracy = latestPointAccuracy(latest, points)
  const accuracyLabel = formatAccuracy(accuracy)
  const driverName = sos.driver.name ?? "Unknown driver"
  const label = `SOS: ${driverName} · ${sos.plate ?? "No plate"} · raised ${sosTime(sos.createdAt)}`

  return (
    <div className="space-y-6">
      {back}
      <SosFeedWarning message={health.message} className="rounded-md border" />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight text-destructive">
            <Siren className="h-8 w-8" aria-hidden="true" />
            SOS from {driverName}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-muted-foreground">
            <SosStatusBadge sos={sos} />
            <span>Raised {sosTime(sos.createdAt)}</span>
            {sosQuery.isFetching && <span className="text-xs">Updating…</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {sos.driver.phone && (
            <Button asChild variant="outline" className="gap-1.5">
              <a href={`tel:${sos.driver.phone}`}>
                <Phone className="h-4 w-4" aria-hidden="true" />
                Call {sos.driver.phone}
              </a>
            </Button>
          )}
          {sos.status === "open" && (
            <Button onClick={() => setAction({ id: sos.id, action: "acknowledge", label })}>Acknowledge</Button>
          )}
          {mayResolve && !closed && (
            <Button variant="destructive" onClick={() => setAction({ id: sos.id, action: "resolve", label })}>
              Resolve
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Location</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Keyed: another SOS gets a fresh map and a fresh first framing. */}
            <SosMap key={sos.id} latest={latest} path={path} accuracyM={accuracy} />
            <dl>
              <Row label="Latest position">
                <span className="font-mono">{formatSosPosition(latest?.lat, latest?.lon)}</span>
                {accuracyLabel && <span className="text-muted-foreground"> ({accuracyLabel})</span>}
              </Row>
              {latest && (
                <Row label="Position age">
                  <span className={latest.stale ? "font-medium text-amber-700 dark:text-amber-400" : undefined}>
                    {formatLocationAge(latest.ageSeconds)}
                    {latest.stale ? ": no recent update from the phone" : ""}
                  </span>
                  <span className="block text-xs text-muted-foreground">Captured {sosTime(latest.capturedAt)}</span>
                </Row>
              )}
              <Row label="Trail">
                {trailQuery.isError
                  ? "Could not load the trail."
                  : points.length === 0
                    ? "No trail points yet."
                    : `${points.length} point${points.length === 1 ? "" : "s"}, ${sosTime(points[0]!.capturedAt)} to ${sosTime(points[points.length - 1]!.capturedAt)}`}
              </Row>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl>
              <Row label="Driver">{driverName}</Row>
              <Row label="Phone">
                {sos.driver.phone ? (
                  <a href={`tel:${sos.driver.phone}`} className="font-medium text-primary underline-offset-4 hover:underline">
                    {sos.driver.phone}
                  </a>
                ) : (
                  "No phone on file"
                )}
              </Row>
              <Row label="Municipality">{sos.driver.municipality ?? "Not set"}</Row>
              <Row label="Plate">{sos.plate ?? "No plate"}</Row>
              {sos.trip && (
                <Row label="Trip">
                  #{sos.trip.id}
                  {sos.trip.status ? ` (${sos.trip.status.replace(/_/g, " ")})` : ""}
                </Row>
              )}
              {sos.run && (
                <Row label="E-jeep run">
                  #{sos.run.id}
                  {sos.run.unitLabel ? ` · ${sos.run.unitLabel}` : ""}
                  {sos.run.status ? ` (${sos.run.status.replace(/_/g, " ")})` : ""}
                </Row>
              )}
              {!sos.trip && !sos.run && <Row label="Trip or run">None active when raised</Row>}
              <Row label="Note">{sos.note?.trim() || "None"}</Row>
              <Row label="Acknowledged">
                {sos.acknowledgedBy
                  ? `${sos.acknowledgedBy.name ?? "An admin"}, ${sosTime(sos.acknowledgedAt)}`
                  : "Not yet"}
              </Row>
              {sos.resolvedAt && (
                <Row label={sos.cancelledByReporter ? "Cancelled" : "Resolved"}>
                  {sos.cancelledByReporter ? `By the driver ("I'm safe"), ${sosTime(sos.resolvedAt)}` : sosTime(sos.resolvedAt)}
                </Row>
              )}
            </dl>
            {!mayResolve && !closed && (
              <p className="mt-3 rounded-md bg-muted p-3 text-xs text-muted-foreground">
                The provincial office resolves SOS alerts. Acknowledge to show the driver that help is coming.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <SosActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  )
}

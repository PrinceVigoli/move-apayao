import { useState, type ReactNode } from "react"
import { useParams } from "wouter"
import {
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  useGetAdminSos,
  useGetAdminSosTrail,
} from "@workspace/api-client-react"
import { Loader2, Phone, SearchX, Siren } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { SosMap } from "@/components/sos-map"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { useAuth } from "@/lib/auth-context"
import { statusDisplay } from "@/lib/status-display"
import { cn } from "@/lib/utils"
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

const BACK = { href: SOS_LIST_PATH, label: "SOS alerts" }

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

  if (id !== null && sosQuery.isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader back={BACK} title="SOS" icon={Siren} iconTone="danger" description="Loading this SOS…" />
        <LoadingState label="Loading SOS" rows={2} />
        <LoadingState variant="block" label="Loading map" className="h-96" />
      </div>
    )
  }

  const status = (sosQuery.error as { status?: number } | null)?.status
  if (id === null || !sos) {
    const notFound = id === null || status === 404
    return (
      <div className="space-y-6">
        <PageHeader back={BACK} title="SOS" icon={Siren} iconTone="danger" />
        {notFound ? (
          <EmptyState
            icon={SearchX}
            title="SOS not found"
            description="This SOS doesn't exist or is outside your area."
            className="rounded-xl border bg-card"
          />
        ) : (
          <ErrorState
            title="Could not load this SOS"
            message="Check the connection and try again."
            onRetry={() => sosQuery.refetch()}
            retrying={sosQuery.isFetching}
          />
        )}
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
  // The next expected step is the primary button: Acknowledge while open,
  // then Resolve. Both still go through the confirm dialog.
  const resolveIsNext = sos.status !== "open"

  return (
    <div className="space-y-6">
      <SosFeedWarning message={health.message} className="rounded-md border" />
      <PageHeader
        back={BACK}
        title={`SOS from ${driverName}`}
        icon={Siren}
        iconTone={closed ? "neutral" : "danger"}
        meta={[
          <SosStatusBadge key="status" sos={sos} />,
          <span key="raised" className="inline-flex items-center gap-3">
            Raised {sosTime(sos.createdAt)} (Manila time)
            {/* Fixed width and always laid out, so the 10 s poll never shifts the line. */}
            <span
              className={cn("inline-flex w-20 items-center gap-1", !sosQuery.isFetching && "invisible")}
              aria-hidden="true"
            >
              <Loader2 className="h-3 w-3 motion-safe:animate-spin" />
              Updating…
            </span>
          </span>,
        ]}
        actions={
          <>
            {sos.driver.phone && (
              <Button asChild variant="outline" className="gap-1.5">
                <a href={`tel:${sos.driver.phone}`} aria-label={`Call ${driverName} on ${sos.driver.phone}`}>
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  Call {sos.driver.phone}
                </a>
              </Button>
            )}
            {sos.status === "open" && (
              <Button onClick={() => setAction({ id: sos.id, action: "acknowledge", label })}>Acknowledge</Button>
            )}
            {mayResolve && !closed && (
              <Button
                variant={resolveIsNext ? "default" : "outline"}
                onClick={() => setAction({ id: sos.id, action: "resolve", label })}
              >
                Resolve
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <SectionCard title="Location" description="Live trail from the driver's phone">
          <div className="space-y-3">
            {/* Keyed: another SOS gets a fresh map and a fresh first framing. */}
            <SosMap key={sos.id} latest={latest} path={path} accuracyM={accuracy} />
            <dl>
              <Row label="Latest position">
                <span className="font-mono tabular-nums">{formatSosPosition(latest?.lat, latest?.lon)}</span>
                {accuracyLabel && <span className="text-muted-foreground"> ({accuracyLabel})</span>}
              </Row>
              {latest && (
                <Row label="Position age">
                  <span className={latest.stale ? "font-medium text-warning" : undefined}>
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
          </div>
        </SectionCard>

        <SectionCard title="Details">
          <dl>
            <Row label="Driver">{driverName}</Row>
            <Row label="Phone">
              {sos.driver.phone ? (
                <a
                  href={`tel:${sos.driver.phone}`}
                  className="font-medium text-primary-strong underline-offset-4 hover:underline"
                >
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
                {sos.trip.status ? ` (${statusDisplay("trip", sos.trip.status).label.toLowerCase()})` : ""}
              </Row>
            )}
            {sos.run && (
              <Row label="E-jeep run">
                #{sos.run.id}
                {sos.run.unitLabel ? ` · ${sos.run.unitLabel}` : ""}
                {sos.run.status ? ` (${statusDisplay("fixedLoopRun", sos.run.status).label.toLowerCase()})` : ""}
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
            <p className="mt-3 rounded-md bg-surface-sunken p-3 text-xs text-muted-foreground">
              The provincial office resolves SOS alerts. Acknowledge to show the driver that help is coming.
            </p>
          )}
        </SectionCard>
      </div>
      <SosActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  )
}

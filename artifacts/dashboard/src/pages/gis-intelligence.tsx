import { useEffect, useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { APIProvider, Map as GoogleMap, Polyline, useMap } from "@vis.gl/react-google-maps"
import { customFetch } from "@workspace/api-client-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"
import { googleMapsBrowserKey } from "@/lib/google-maps"
import { cn } from "@/lib/utils"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { FilterChips } from "@/components/filter-chips"
import { MapUnavailable } from "@/components/map-unavailable"
import {
  Activity,
  CheckCircle2,
  Clock3,
  Database,
  Loader2,
  Network,
  RadioTower,
  RefreshCw,
  Route,
  Satellite,
  ShieldCheck,
  XCircle,
} from "lucide-react"

interface GisOverview {
  totalPoints: number
  points24h: number
  activeDrivers24h: number
  validPoints: number
  mockedPoints: number
  lowAccuracyPoints: number
  averageAccuracyM: number | null
  latestPointAt: string | null
  qualityScore: number
  totalCandidates: number
  draftCandidates: number
  approvedCandidates: number
  generatedAt: string
}

interface GisTrackFeature {
  geometry: { type: "LineString"; coordinates: number[][] }
  properties: {
    driverId: string
    driverName: string | null
    tripId: number | null
    pointCount: number
    startedAt: string
    endedAt: string
  }
}

interface GisTrackCollection {
  type: "FeatureCollection"
  features: GisTrackFeature[]
  generatedAt: string
}

type CandidateStatus = "draft" | "reviewing" | "approved" | "rejected"

interface GisCandidate {
  id: number
  name: string
  status: CandidateStatus
  geometryGeoJson: { type: "LineString"; coordinates: number[][] }
  supportingRuns: number
  supportingDrivers: number
  confidence: number
  distanceKm: number | null
  sourceWindowStart: string | null
  sourceWindowEnd: string | null
  reviewedAt: string | null
  reviewReason: string | null
}

interface GisCandidateList {
  candidates: GisCandidate[]
}

// Map drawing colours (on a satellite base map, so bright on dark imagery).
const TRACK_COLORS = ["#22c55e", "#38bdf8", "#fb923c", "#a78bfa", "#fb7185", "#2dd4bf"]
const CANDIDATE_COLOR = "#e879f9"
const TIME_RANGES = [
  { hours: 6, label: "6h" },
  { hours: 24, label: "24h" },
  { hours: 72, label: "3d" },
  { hours: 168, label: "7d" },
]
const TIME_RANGE_OPTIONS = TIME_RANGES.map((range) => ({ value: String(range.hours), label: range.label }))
const REASON_MIN = 5
const REASON_MAX = 500

function FitMapGeometry({ paths }: { paths: number[][][] }) {
  const map = useMap()
  const revision = paths.map((path) => path.map((point) => point.join(",")).join(";")).join("|")
  useEffect(() => {
    if (!map) return
    const points = paths.flat()
    if (points.length === 0) return
    map.fitBounds({
      north: Math.max(...points.map((point) => point[1]!)),
      south: Math.min(...points.map((point) => point[1]!)),
      east: Math.max(...points.map((point) => point[0]!)),
      west: Math.min(...points.map((point) => point[0]!)),
    }, 54)
    // revision is a stable geometry signature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, revision])
  return null
}

function formatMoment(value: string | null) {
  if (!value) return "No GPS received"
  return new Intl.DateTimeFormat("en-PH", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Manila",
  }).format(new Date(value))
}

export default function GisIntelligence() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [hours, setHours] = useState(24)
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(null)
  const [reviewReason, setReviewReason] = useState("")

  const overview = useQuery({
    queryKey: ["gis-overview"],
    queryFn: () => customFetch<GisOverview>("/api/admin/gis/overview"),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })
  const tracks = useQuery({
    queryKey: ["gis-recent-tracks", hours],
    queryFn: () => customFetch<GisTrackCollection>(`/api/admin/gis/tracks/recent?hours=${hours}&limit=100`),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })
  const candidates = useQuery({
    queryKey: ["gis-candidates"],
    queryFn: () => customFetch<GisCandidateList>("/api/admin/gis/candidates"),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    if (selectedCandidateId == null && candidates.data?.candidates[0]) {
      setSelectedCandidateId(candidates.data.candidates[0].id)
    }
  }, [candidates.data?.candidates, selectedCandidateId])

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["gis-overview"] }),
      queryClient.invalidateQueries({ queryKey: ["gis-recent-tracks"] }),
      queryClient.invalidateQueries({ queryKey: ["gis-candidates"] }),
    ])
  }

  const generateCandidates = useMutation({
    mutationFn: () => customFetch<{ created: number; updated: number }>(
      "/api/admin/gis/candidates/generate",
      { method: "POST", body: JSON.stringify({ days: 30 }) },
    ),
    onSuccess: async (result) => {
      await refreshAll()
      toast({ title: "Route analysis complete", description: `${result.created} new and ${result.updated} updated candidates.` })
    },
    onError: () => toast({ title: "Analysis failed", description: "Check the GIS service and GPS history.", variant: "destructive" }),
  })

  const reviewCandidate = useMutation({
    mutationFn: ({ id, status }: { id: number; status: Exclude<CandidateStatus, "draft"> }) =>
      customFetch(`/api/admin/gis/candidates/${id}/review`, {
        method: "PATCH",
        body: JSON.stringify({ status, reason: reviewReason.trim() }),
      }),
    onSuccess: async () => {
      setReviewReason("")
      await refreshAll()
      toast({ title: "Review documented", description: "The decision was recorded in the private GIS audit stream." })
    },
    onError: () => toast({ title: "Review not saved", description: "Use a reason of at least five characters and retry.", variant: "destructive" }),
  })

  const selectedCandidate = candidates.data?.candidates.find((candidate) => candidate.id === selectedCandidateId) ?? null
  const mapPaths = useMemo(() => {
    const values = (tracks.data?.features ?? []).map((track) => track.geometry.coordinates)
    if (selectedCandidate?.geometryGeoJson.coordinates.length) values.push(selectedCandidate.geometryGeoJson.coordinates)
    return values
  }, [selectedCandidate, tracks.data?.features])
  const unavailable = overview.isError || tracks.isError || candidates.isError
  const serviceState = overview.isLoading ? "checking" : unavailable ? "offline" : "online"
  const readinessChecks = [
    { label: "PostGIS service reachable", ready: !unavailable && overview.isSuccess },
    { label: "Driver GPS is being collected", ready: (overview.data?.totalPoints ?? 0) > 0 },
    { label: "At least two contributing drivers", ready: (overview.data?.activeDrivers24h ?? 0) >= 2 },
    { label: "Review candidate available", ready: (overview.data?.totalCandidates ?? 0) > 0 },
  ]
  const readiness = readinessChecks.filter((check) => check.ready).length * 25
  // A failed overview shows a dash, never a 0 that looks like real data.
  const overviewValue = (value: number | string) =>
    overview.isError ? "—" : typeof value === "number" ? value.toLocaleString() : value
  const stats = [
    { label: "GPS observations", value: overview.data?.totalPoints ?? 0, detail: `${overview.data?.validPoints ?? 0} quality-approved`, icon: Database },
    { label: "Active contributors", value: overview.data?.activeDrivers24h ?? 0, detail: `Latest: ${formatMoment(overview.data?.latestPointAt ?? null)}`, icon: RadioTower },
    { label: "Route candidates", value: overview.data?.totalCandidates ?? 0, detail: `${overview.data?.approvedCandidates ?? 0} GIS-approved`, icon: Route },
    { label: "Data quality", value: `${overview.data?.qualityScore ?? 0}%`, detail: overview.data?.averageAccuracyM == null ? "Awaiting accuracy data" : `${overview.data.averageAccuracyM.toFixed(1)} m average accuracy`, icon: Activity },
  ]
  const retrying = overview.isFetching || tracks.isFetching || candidates.isFetching
  const reasonLength = reviewReason.trim().length
  const reviewBlocked = reasonLength < REASON_MIN || reviewCandidate.isPending
  const trackCount = tracks.data?.features.length ?? 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="GIS intelligence"
        icon={Network}
        iconTone="info"
        description="Private route evidence, spatial quality control, and documented GIS decisions."
        meta={[
          <ToneBadge key="restricted" tone="info" icon={ShieldCheck}>
            Restricted system
          </ToneBadge>,
          "Developer / Superadmin",
          <ToneBadge
            key="service"
            dot
            tone={serviceState === "online" ? "success" : serviceState === "offline" ? "danger" : "neutral"}
          >
            {serviceState === "online" ? "PostGIS online" : serviceState === "offline" ? "Service offline" : "Checking service"}
          </ToneBadge>,
          "Times are Manila time",
        ]}
        actions={
          <>
            <Button variant="outline" className="gap-2" onClick={() => void refreshAll()}>
              <RefreshCw className={cn("h-4 w-4", retrying && "motion-safe:animate-spin")} aria-hidden="true" />
              Refresh
            </Button>
            <Button className="gap-2" onClick={() => generateCandidates.mutate()} disabled={generateCandidates.isPending || unavailable}>
              {generateCandidates.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Route className="h-4 w-4" aria-hidden="true" />
              )}
              {generateCandidates.isPending ? "Analyzing…" : "Analyze 30-day routes"}
            </Button>
          </>
        }
      />

      {unavailable && (
        <ErrorState
          title="The GIS service is not reachable"
          message="Figures, traces and candidates from the GIS service cannot be shown right now, and route analysis is paused. The rest of the dashboard still works."
          onRetry={refreshAll}
          retrying={retrying}
          details={
            <span>
              The private GIS service is not running. Start it locally; the API and GIS service share the existing JWT
              secret only in development: <code>pnpm --filter @workspace/gis-service run dev</code>
            </span>
          }
        />
      )}

      <StatGrid columns={4}>
        {stats.map(({ label, value, detail, icon }) => (
          <StatCard
            key={label}
            label={label}
            icon={icon}
            loading={overview.isLoading}
            value={overviewValue(value)}
            hint={overview.isError ? "Not available" : detail}
          />
        ))}
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.7fr)_360px]">
        <SectionCard
          flush
          title={
            <span className="flex items-center gap-2">
              <Satellite className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              Spatial evidence map
            </span>
          }
          description="Satellite streets, cleaned driver traces, and the selected candidate."
          actions={
            <FilterChips
              label="Trace time window"
              size="sm"
              value={String(hours)}
              onValueChange={(value) => setHours(Number(value))}
              options={TIME_RANGE_OPTIONS}
            />
          }
        >
          <div className="relative h-[480px] md:h-[560px]">
            {googleMapsBrowserKey ? (
              <APIProvider apiKey={googleMapsBrowserKey} language="en" region="PH">
                <GoogleMap defaultCenter={{ lat: 18.28, lng: 121.37 }} defaultZoom={11} gestureHandling="greedy" mapTypeId="hybrid" mapTypeControl streetViewControl fullscreenControl scaleControl reuseMaps>
                  <FitMapGeometry paths={mapPaths} />
                  {(tracks.data?.features ?? []).map((track, index) => (
                    <Polyline
                      key={`${track.properties.driverId}:${track.properties.tripId ?? "shift"}:${track.properties.endedAt}`}
                      path={track.geometry.coordinates.map(([lon, lat]) => ({ lat: lat!, lng: lon! }))}
                      strokeColor={TRACK_COLORS[index % TRACK_COLORS.length]}
                      strokeOpacity={0.8}
                      strokeWeight={4}
                    />
                  ))}
                  {selectedCandidate && (
                    <Polyline
                      path={selectedCandidate.geometryGeoJson.coordinates.map(([lon, lat]) => ({ lat: lat!, lng: lon! }))}
                      strokeColor={CANDIDATE_COLOR}
                      strokeOpacity={0.95}
                      strokeWeight={8}
                    />
                  )}
                </GoogleMap>
              </APIProvider>
            ) : (
              <MapUnavailable className="rounded-none border-0" />
            )}

            {googleMapsBrowserKey && (tracks.isLoading || (tracks.isSuccess && trackCount === 0)) && (
              <div
                role="status"
                className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded-lg border bg-background/90 px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur"
              >
                {tracks.isLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Loading driver traces…
                  </>
                ) : (
                  "No driver traces in this time window"
                )}
              </div>
            )}

            <div className="pointer-events-none absolute bottom-4 left-4 flex flex-col gap-1 rounded-xl border bg-background/90 px-3 py-2 text-xs shadow-lg backdrop-blur sm:flex-row sm:gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="flex overflow-hidden rounded" aria-hidden="true">
                  {TRACK_COLORS.map((color) => (
                    <span key={color} className="h-1 w-1.5" style={{ backgroundColor: color }} />
                  ))}
                </span>
                Driver traces (one colour each)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-5 rounded" style={{ backgroundColor: CANDIDATE_COLOR }} aria-hidden="true" />
                Selected candidate
              </span>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Operational readiness" description="What the route-learning pipeline has available now.">
          <div className="space-y-4">
            <div>
              <div className="mb-2 flex justify-between text-sm font-medium">
                <span id="gis-readiness-label">Pipeline readiness</span>
                <span className="tabular-nums">{readiness}%</span>
              </div>
              <div
                role="progressbar"
                aria-labelledby="gis-readiness-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={readiness}
                className="h-2 overflow-hidden rounded-full bg-muted"
              >
                <div className="h-full rounded-full bg-info transition-all" style={{ width: `${readiness}%` }} />
              </div>
            </div>
            <ul className="space-y-3">
              {readinessChecks.map((check) => (
                <li key={check.label} className="flex items-center gap-2 text-sm">
                  {check.ready ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                  ) : (
                    <Clock3 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className={check.ready ? "" : "text-muted-foreground"}>{check.label}</span>
                  <span className="sr-only">{check.ready ? "(ready)" : "(not yet)"}</span>
                </li>
              ))}
            </ul>
            {(overview.data?.totalPoints ?? 0) === 0 && !unavailable && !overview.isLoading && (
              <div className="rounded-lg border border-dashed bg-surface-sunken p-4 text-sm">
                <p className="font-medium">Waiting for real driver GPS</p>
                <p className="mt-1 text-muted-foreground">
                  Open the driver app, allow precise/background location, and go online. Points are recorded
                  automatically while location updates reach the API.
                </p>
              </div>
            )}
            <div className="flex gap-2 rounded-lg border border-info/25 bg-info/10 p-3 text-xs text-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0 text-info" aria-hidden="true" />
              <p>
                <strong>Safety boundary:</strong> GIS approval records evidence only. It cannot publish or replace the
                passenger-facing loop.
              </p>
            </div>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Candidate review desk"
        description="Every approval or rejection requires a written reason and is written to the private GIS audit stream."
      >
        {candidates.isLoading ? (
          <LoadingState label="Loading route candidates" rows={3} />
        ) : candidates.isError ? (
          <ErrorState
            compact
            title="Route candidates could not be loaded"
            message="No candidate can be reviewed until the list loads."
            onRetry={() => candidates.refetch()}
            retrying={candidates.isFetching}
          />
        ) : (candidates.data?.candidates.length ?? 0) === 0 ? (
          <EmptyState
            icon={Route}
            title="No corridor has reached the evidence threshold"
            description="A candidate needs at least three valid runs from two drivers."
          />
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.75fr)]">
            <div className="grid content-start gap-3 sm:grid-cols-2" role="group" aria-label="Route candidates">
              {candidates.data!.candidates.map((candidate) => {
                const selected = selectedCandidateId === candidate.id
                const confidence = Math.round(candidate.confidence * 100)
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setSelectedCandidateId(candidate.id)
                      setReviewReason("")
                    }}
                    className={cn(
                      "rounded-xl border bg-card p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                      selected ? "border-primary ring-2 ring-primary/20" : "hover:border-foreground/25",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium">{candidate.name}</span>
                      <StatusBadge domain="gisCandidate" status={candidate.status} />
                    </div>
                    <p className="mt-3 text-xs tabular-nums text-muted-foreground">
                      {candidate.supportingRuns} runs · {candidate.supportingDrivers} drivers · {candidate.distanceKm?.toFixed(1) ?? "—"} km
                    </p>
                    <div className="mt-2 h-1.5 overflow-hidden rounded bg-muted" aria-hidden="true">
                      <div className="h-full bg-info" style={{ width: `${confidence}%` }} />
                    </div>
                    <p className="mt-1 text-xs font-medium tabular-nums text-info">{confidence}% evidence confidence</p>
                  </button>
                )
              })}
            </div>
            <div className="rounded-xl border bg-surface-sunken p-5">
              {selectedCandidate ? (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold">{selectedCandidate.name}</h3>
                      <p className="text-xs text-muted-foreground">Candidate #{selectedCandidate.id}</p>
                    </div>
                    <StatusBadge domain="gisCandidate" status={selectedCandidate.status} />
                  </div>
                  {selectedCandidate.reviewReason && (
                    <div className="mt-4 rounded-lg border bg-card p-3 text-sm">
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Documented reason</p>
                      <p className="mt-1">{selectedCandidate.reviewReason}</p>
                    </div>
                  )}
                  {selectedCandidate.status === "draft" || selectedCandidate.status === "reviewing" ? (
                    <>
                      <div className="mt-4 space-y-1.5">
                        <Label htmlFor="gis-review-reason">Reason for this decision</Label>
                        <Textarea
                          id="gis-review-reason"
                          value={reviewReason}
                          onChange={(event) => setReviewReason(event.target.value)}
                          placeholder="Document the evidence and reason for this decision…"
                          className="min-h-28 bg-card"
                          maxLength={REASON_MAX}
                          aria-describedby="gis-review-reason-help"
                        />
                        <p id="gis-review-reason-help" className="flex justify-between gap-2 text-xs text-muted-foreground">
                          <span>
                            {reasonLength < REASON_MIN
                              ? `At least ${REASON_MIN} characters to enable the decision buttons.`
                              : "Saved with the decision in the GIS audit stream."}
                          </span>
                          <span className="tabular-nums">
                            {reviewReason.length}/{REASON_MAX}
                          </span>
                        </p>
                      </div>
                      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Button
                          variant="outline"
                          className="gap-1.5 bg-card"
                          disabled={reviewBlocked}
                          onClick={() => reviewCandidate.mutate({ id: selectedCandidate.id, status: "reviewing" })}
                        >
                          <Clock3 className="h-4 w-4" aria-hidden="true" /> Review
                        </Button>
                        <Button
                          className="gap-1.5"
                          disabled={reviewBlocked}
                          onClick={() => reviewCandidate.mutate({ id: selectedCandidate.id, status: "approved" })}
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Approve
                        </Button>
                        <Button
                          variant="outline"
                          className="gap-1.5 border-destructive/40 bg-card text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
                          disabled={reviewBlocked}
                          onClick={() => reviewCandidate.mutate({ id: selectedCandidate.id, status: "rejected" })}
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" /> Reject
                        </Button>
                      </div>
                    </>
                  ) : (
                    <p className="mt-4 text-sm text-muted-foreground">
                      This candidate has a final GIS decision. It remains separate from operational route publishing.
                    </p>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Select a candidate to inspect and review it.</p>
              )}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  )
}

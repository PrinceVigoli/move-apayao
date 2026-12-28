import { useGetAnalyticsSummary, useGetDailyAnalytics, type AnalyticsSummaryResponse } from "@workspace/api-client-react"
import { formatPHP } from "@/lib/utils"
import { day } from "@/lib/dates"
import { useLiveDrivers } from "@/lib/fleet"
import { NOT_LOADED, loadState } from "@/lib/load-state"
import { presetRange } from "@/lib/reports"
import { countTone } from "@/lib/status-display"
import { Activity, AlertTriangle, CarFront, CheckCircle2, LayoutDashboard, MapPin, Radio, Siren, Users, Wallet } from "lucide-react"
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import {
  AttentionPanel,
  sosAttentionText,
  useSosAttention,
  useSosFeedOk,
  useTrackerAlertAttention,
  type AttentionItem,
} from "@/components/attention"
import { Skeleton } from "@/components/ui/skeleton"

const MINUTE_MS = 60_000
const AXIS_TICK = { fill: "hsl(var(--muted-foreground))", fontSize: 12 }

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

/**
 * Reference page for the 2026-12 admin refresh: PageHeader, "Needs
 * attention" first, StatGrid of StatCards (tone from the data), SectionCards
 * with h2 titles, and shared loading / empty / error states.
 *
 * The office reads this page from afar and leaves it open for hours. So the
 * numbers renew themselves, and one whose newest load failed is "—": an old 0
 * would say that nothing waits.
 */
export default function Overview() {
  const { from: startDate, to: endDate } = presetRange("last-7")

  const summaryQuery = useGetAnalyticsSummary({ query: { queryKey: ["analytics-summary"], refetchInterval: MINUTE_MS } })
  const dailyQuery = useGetDailyAnalytics(
    { startDate, endDate },
    { query: { queryKey: ["daily-analytics", startDate, endDate], refetchInterval: 5 * MINUTE_MS } },
  )
  const fleetQuery = useLiveDrivers({ pollMs: 30_000 })

  const summaryState = loadState(summaryQuery)
  const dailyState = loadState(dailyQuery)
  const fleetState = loadState(fleetQuery)
  const summary = summaryState === "ready" ? summaryQuery.data : undefined
  const fleet = fleetState === "ready" ? fleetQuery.data : undefined

  const troubled = [
    { state: summaryState, query: summaryQuery },
    { state: dailyState, query: dailyQuery },
    { state: fleetState, query: fleetQuery },
  ].filter(({ state }) => state === "failed" || state === "old")

  const chartData = (dailyQuery.data?.dailyTrips ?? []).map((row) => ({ date: day(row.date), trips: Number(row.tripCount) }))

  /** The number and the line under it, from the summary. */
  const figure = (value: (loaded: AnalyticsSummaryResponse) => string, hint: (loaded: AnalyticsSummaryResponse) => string) =>
    summary
      ? { value: value(summary), hint: hint(summary) }
      : { value: "—", hint: summaryState === "loading" ? undefined : NOT_LOADED, loading: summaryState === "loading" }

  const activeDrivers = fleet?.drivers.filter((driver) => driver.status !== "offline").length ?? 0
  const driversLoading = !(summary && fleet) && [summaryState, fleetState].every((state) => state === "loading" || state === "ready")

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        icon={LayoutDashboard}
        description="What is going on in MOVE Apayao right now."
        meta={[
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Pudtol, Apayao service area
          </>,
          "The numbers renew themselves",
        ]}
      />

      {troubled.length > 0 && (
        <ErrorState
          title="Some numbers could not be loaded"
          message="The page keeps trying."
          onRetry={() => troubled.forEach(({ query }) => void query.refetch())}
          retrying={troubled.some(({ query }) => query.isFetching)}
        />
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <NeedsAttention
          incidents={summary?.incidents}
          incidentsFailed={summaryState === "failed" || summaryState === "old"}
          className="xl:col-span-1"
        />

        <div className="space-y-4 xl:col-span-2">
          <StatGrid columns={2}>
            <StatCard
              label="Active trips"
              icon={Activity}
              href="/trips"
              {...figure(({ trips }) => String(trips.inProgress), () => "On the road right now")}
            />
            <StatCard
              label="Recorded fare"
              icon={Wallet}
              {...figure(({ trips }) => formatPHP(Number(trips.totalRevenue)), () => "What passengers had to pay in all completed trips")}
            />
            <StatCard
              label="Active drivers"
              icon={CarFront}
              href="/fleet"
              loading={driversLoading}
              value={summary && fleet ? `${activeDrivers} of ${summary.users.drivers}` : "—"}
              hint={summary && fleet ? "Available or on a trip right now" : driversLoading ? undefined : NOT_LOADED}
            />
            <StatCard
              label="Open incidents"
              icon={AlertTriangle}
              tone={countTone(summary && openIncidents(summary.incidents), "danger")}
              href="/incidents"
              {...figure(({ incidents }) => String(openIncidents(incidents)), ({ incidents }) => reportedSoFar(incidents))}
            />
          </StatGrid>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <SectionCard className="lg:col-span-2" title="Trips per day" description="The last seven days">
          <div className="h-[300px] w-full">
            {dailyState === "loading" ? (
              <LoadingState variant="block" label="Loading the trips per day" className="h-full" />
            ) : dailyState === "failed" ? (
              <ErrorState
                compact
                title="The trips per day could not be loaded"
                message="The chart comes as soon as the server answers."
                onRetry={() => dailyQuery.refetch()}
                retrying={dailyQuery.isFetching}
              />
            ) : chartData.length === 0 ? (
              <EmptyState
                compact
                className="h-full"
                icon={Activity}
                title="No trips in the last seven days"
                description="Every trip that a passenger orders appears here."
              />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorTrips" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  {/* "28 Dec 2026": the year only stands in the tooltip. */}
                  <XAxis
                    dataKey="date"
                    tickFormatter={(date: string) => date.replace(/ \d{4}$/, "")}
                    axisLine={false}
                    tickLine={false}
                    dy={10}
                    tick={AXIS_TICK}
                  />
                  <YAxis axisLine={false} tickLine={false} allowDecimals={false} tick={AXIS_TICK} width={40} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      borderRadius: "8px",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="trips"
                    name="Trips"
                    stroke="hsl(var(--primary))"
                    strokeWidth={3}
                    fillOpacity={1}
                    fill="url(#colorTrips)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Totals" description="Everything counted so far">
          <dl className="space-y-2.5">
            <TotalRow icon={CheckCircle2} label="Completed trips" value={summary?.trips.completed} loading={summaryState === "loading"} />
            <TotalRow icon={Users} label="Registered passengers" value={summary?.users.passengers} loading={summaryState === "loading"} />
            <TotalRow icon={CarFront} label="Registered drivers" value={summary?.users.drivers} loading={summaryState === "loading"} />
            <TotalRow icon={AlertTriangle} label="Reported incidents" value={summary?.incidents.total} loading={summaryState === "loading"} />
          </dl>
          {!summary && summaryState !== "loading" && <p className="mt-3 text-xs text-muted-foreground">{NOT_LOADED}</p>}
        </SectionCard>
      </div>
    </div>
  )
}

/** Without the SOS, which have a line of their own. After an update that was taken back the server counts only all of them. */
function openIncidents({ openWithoutSos, open }: AnalyticsSummaryResponse["incidents"]): number {
  return openWithoutSos ?? open
}

function reportedSoFar(incidents: AnalyticsSummaryResponse["incidents"]): string {
  return `${counted(incidents.accidents, "accident")} and ${counted(incidents.floods, "flood")} reported so far`
}

/** Its own component: the check of the SOS feed looks every second. */
function NeedsAttention({
  incidents,
  incidentsFailed,
  className,
}: {
  incidents: AnalyticsSummaryResponse["incidents"] | undefined
  incidentsFailed: boolean
  className?: string
}) {
  // Both read caches the shell and the SOS banner already poll: no new requests.
  const sos = useSosAttention()
  const sosOk = useSosFeedOk()
  const trackers = useTrackerAlertAttention()

  const items: AttentionItem[] = [
    {
      id: "sos",
      icon: Siren,
      label: "SOS alerts not taken yet",
      // A known SOS stays while the server is away; an old "none" does not count.
      count: sos.open > 0 || (sos.loaded && sosOk) ? sos.open : null,
      failed: !sosOk,
      busy: sos.handling > 0,
      detail: sosAttentionText(sos.open, sos.handling),
      clearText: sosAttentionText(0, sos.handling),
      href: "/sos",
      tone: "danger",
    },
    {
      id: "trackers",
      icon: Radio,
      label: "Tracker alerts not acknowledged",
      count: trackers.unacknowledged,
      failed: trackers.failed,
      detail: "A tracker is silent, or its power was cut.",
      clearText: "No new tracker alert.",
      href: "/trackers",
      tone: "warning",
    },
    {
      id: "incidents",
      icon: AlertTriangle,
      label: "Open incidents",
      count: incidents ? openIncidents(incidents) : null,
      failed: incidentsFailed,
      detail: "Accidents, floods and other reports that wait.",
      clearText: "No open incidents.",
      href: "/incidents",
      tone: "danger",
    },
  ]
  return <AttentionPanel items={items} className={className} />
}

function TotalRow({
  icon: Icon,
  label,
  value,
  loading,
}: {
  icon: typeof Activity
  label: string
  value: number | undefined
  loading: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-surface-sunken/60 px-3 py-2.5">
      <dt className="flex items-center gap-3 text-sm text-muted-foreground">
        <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        {label}
      </dt>
      <dd className="font-semibold tabular-nums">
        {loading ? <Skeleton className="h-5 w-10" aria-label="Loading" /> : (value ?? "—")}
      </dd>
    </div>
  )
}

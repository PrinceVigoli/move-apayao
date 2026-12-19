import { useMemo } from "react"
import { useGetAnalyticsSummary, useGetDailyAnalytics } from "@workspace/api-client-react"
import { formatPHP } from "@/lib/utils"
import { useLiveDrivers } from "@/lib/fleet"
import { countTone } from "@/lib/status-display"
import { Activity, AlertTriangle, CarFront, CheckCircle2, LayoutDashboard, MapPin, Radio, Siren, Users, Wallet } from "lucide-react"
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { AttentionPanel, useSosAttention, useTrackerAlertAttention, type AttentionItem } from "@/components/attention"
import { Skeleton } from "@/components/ui/skeleton"

function toDateInput(date: Date): string {
  return date.toISOString().slice(0, 10)
}

const AXIS_TICK = { fill: "hsl(var(--muted-foreground))", fontSize: 12 }

/**
 * Reference page for the 2026-12 admin refresh: PageHeader, "Needs
 * attention" first, StatGrid of StatCards (tone from the data), SectionCards
 * with h2 titles, and shared loading / empty / error states.
 */
export default function Overview() {
  const dateRange = useMemo(() => {
    const end = new Date()
    const start = new Date(end)
    start.setUTCDate(start.getUTCDate() - 6)
    return { startDate: toDateInput(start), endDate: toDateInput(end) }
  }, [])

  const summaryQuery = useGetAnalyticsSummary({ query: { queryKey: ["analytics-summary"] } })
  const dailyQuery = useGetDailyAnalytics(dateRange, {
    query: { queryKey: ["daily-analytics", dateRange.startDate, dateRange.endDate] },
  })
  const fleetQuery = useLiveDrivers({ pollMs: 30_000 })
  // Both read caches the shell and the SOS banner already poll: no new requests.
  const sos = useSosAttention()
  const trackerAlerts = useTrackerAlertAttention()

  const summary = summaryQuery.data
  const dailyAnalytics = dailyQuery.data
  const fleet = fleetQuery.data

  const chartData = (dailyAnalytics?.dailyTrips ?? []).map((day) => ({
    // Same labelling as the Analytics page: the API's calendar date, on the Manila clock.
    date: new Date(day.date).toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "Asia/Manila" }),
    trips: Number(day.tripCount),
    revenue: Number(day.totalFareCollected),
  }))
  const activeDrivers = fleet?.drivers.filter((driver) => driver.status !== "offline").length ?? 0
  const totalDrivers = summary?.users.drivers ?? 0
  const fleetShare = totalDrivers > 0 ? Math.round((activeDrivers / totalDrivers) * 100) : 0
  const summaryLoading = summaryQuery.isLoading
  const summaryMissing = summaryLoading || summaryQuery.isError
  const hasError = summaryQuery.isError || dailyQuery.isError || fleetQuery.isError
  const retrying = summaryQuery.isFetching || dailyQuery.isFetching || fleetQuery.isFetching
  const openIncidents = summary?.incidents.open

  const retryAll = () => {
    if (summaryQuery.isError) void summaryQuery.refetch()
    if (dailyQuery.isError) void dailyQuery.refetch()
    if (fleetQuery.isError) void fleetQuery.refetch()
  }

  const attention: AttentionItem[] = [
    {
      id: "sos",
      icon: Siren,
      label: "SOS alerts not acknowledged",
      count: sos.loaded ? sos.open : null,
      detail: sos.handling > 0 ? `Plus ${sos.handling} acknowledged and still being handled` : "Acknowledge each one now",
      clearText: sos.handling > 0 ? `${sos.handling} acknowledged, still being handled` : "No open SOS",
      href: "/sos",
      tone: "danger",
    },
    {
      id: "trackers",
      icon: Radio,
      label: "Tracker alerts not acknowledged",
      count: trackerAlerts.loaded ? trackerAlerts.unacknowledged : null,
      detail: "Silent trackers or power cuts on e-jeeps",
      clearText: "All trackers reporting",
      href: "/trackers",
      tone: "warning",
    },
    {
      id: "incidents",
      icon: AlertTriangle,
      label: "Open incidents",
      count: summaryMissing ? null : (openIncidents ?? 0),
      loading: summaryLoading,
      detail: `${summary?.incidents.accidents ?? 0} accidents · ${summary?.incidents.floods ?? 0} floods recorded`,
      clearText: "No open incidents",
      href: "/incidents",
      tone: "danger",
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        icon={LayoutDashboard}
        description="Live control center for Apayao fleet operations."
        meta={[
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Pudtol, Apayao service area
          </>,
          "Live values from the API, never demo data",
        ]}
      />

      {hasError && (
        <ErrorState
          title="Some live metrics could not be loaded"
          message="Figures that failed show a dash instead of a number. Values are never replaced with demo data."
          onRetry={retryAll}
          retrying={retrying}
        />
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <AttentionPanel items={attention} className="xl:col-span-1" />

        <div className="space-y-4 xl:col-span-2">
          <StatGrid columns={2}>
            <StatCard
              label="Active trips"
              icon={Activity}
              loading={summaryLoading}
              value={summaryQuery.isError ? "—" : String(summary?.trips.inProgress ?? 0)}
              hint="Currently in progress"
              href="/trips"
            />
            <StatCard
              label="Recorded fare"
              icon={Wallet}
              loading={summaryLoading}
              value={summaryQuery.isError ? "—" : formatPHP(Number(summary?.trips.totalRevenue ?? 0))}
              hint="Expected cash fare from completed trips; not reconciled receipts"
            />
            <StatCard
              label="Active drivers"
              icon={CarFront}
              loading={fleetQuery.isLoading || summaryLoading}
              value={fleet && !summaryQuery.isError ? `${activeDrivers}/${totalDrivers}` : "—"}
              hint={fleet ? `${fleetShare}% of registered drivers online or on trip` : "Live positions unavailable"}
              href="/fleet"
            />
            <StatCard
              label="Open incidents"
              icon={AlertTriangle}
              loading={summaryLoading}
              tone={countTone(openIncidents, "danger")}
              value={summaryQuery.isError ? "—" : String(openIncidents ?? 0)}
              hint={`${summary?.incidents.accidents ?? 0} accidents · ${summary?.incidents.floods ?? 0} floods`}
              href="/incidents"
            />
          </StatGrid>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <SectionCard
          className="lg:col-span-2"
          title="Trip volume"
          description="Actual trips recorded during the last seven days"
        >
          <div className="h-[300px] w-full">
            {dailyQuery.isLoading ? (
              <LoadingState variant="block" label="Loading trip volume" className="h-full" />
            ) : dailyQuery.isError ? (
              <ErrorState
                compact
                title="Trip volume could not be loaded"
                message="The chart will appear once the daily figures load."
                onRetry={() => dailyQuery.refetch()}
                retrying={dailyQuery.isFetching}
              />
            ) : chartData.length === 0 ? (
              <EmptyState
                compact
                className="h-full"
                icon={Activity}
                title="No trips in the last seven days"
                description="Trips appear here as soon as drivers complete them."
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
                  <XAxis dataKey="date" axisLine={false} tickLine={false} dy={10} tick={AXIS_TICK} />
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

        <SectionCard title="Operational snapshot" description="Current values from the live API">
          <dl className="space-y-2.5">
            <SnapshotRow icon={CheckCircle2} label="Completed trips" value={summary?.trips.completed} loading={summaryLoading} />
            <SnapshotRow icon={Users} label="Registered passengers" value={summary?.users.passengers} loading={summaryLoading} />
            <SnapshotRow icon={CarFront} label="Registered drivers" value={summary?.users.drivers} loading={summaryLoading} />
            <SnapshotRow icon={AlertTriangle} label="Total incidents" value={summary?.incidents.total} loading={summaryLoading} />
          </dl>
        </SectionCard>
      </div>
    </div>
  )
}

function SnapshotRow({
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

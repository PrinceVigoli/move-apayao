import { useMemo, useState } from "react"
import { useGetAnalyticsSummary, useGetDailyAnalytics } from "@workspace/api-client-react"
import { etrikeCutoverNotes } from "@/lib/environment"
import { formatPHP } from "@/lib/utils"
import { manilaRangeFromDays } from "@/lib/cancellation"
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer,
  AreaChart, Area, Legend, PieChart, Pie, Cell
} from "recharts"
import { EnvironmentImpactCard } from "@/components/environment-impact-card"
import { Activity, BarChart3, CalendarRange, CheckCircle2, FileDown, Route, Wallet } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"

const RANGE_OPTIONS = [
  { label: "Last 7 days", days: 7 },
  { label: "Last 14 days", days: 14 },
  { label: "Last 30 days", days: 30 },
  { label: "Last 90 days", days: 90 },
]

const DAILY_FAILED_HINT = "Not loaded · see Try again below"
const SUMMARY_FAILED_HINT = "Not loaded · see Trip status below"

const AXIS_TICK = { fill: "hsl(var(--muted-foreground))", fontSize: 12 }
const TOOLTIP_STYLE = { backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", borderRadius: "8px" }

// Series colours from theme tokens. Completed (green) and cancelled (grey)
// differ in lightness as well as hue, so they stay apart for colour-blind
// readers; trips and the brand orange fare line are likewise far apart.
const COLOR_FARE = "hsl(var(--primary))"
const COLOR_TRIPS = "hsl(var(--info))"
const COLOR_COMPLETED = "hsl(var(--success))"
const COLOR_CANCELLED = "hsl(var(--muted-foreground))"
const COLOR_IN_PROGRESS = "hsl(var(--primary))"

/** "₱40", "₱1.2K", "₱35K": short enough for an axis, right for small values too. */
const compactPHP = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  notation: "compact",
  maximumFractionDigits: 1,
})

/** "2026-12-06" -> "Dec 6, 2026" (the date as written, no zone shift). */
function formatDay(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return isoDate
  return date.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
}

export default function Analytics() {
  const [rangeDays, setRangeDays] = useState(14)

  // Manila calendar days, like the server; recomputed each render so it never goes stale.
  const { startDate, endDate } = manilaRangeFromDays(rangeDays)

  const summaryQuery = useGetAnalyticsSummary({
    query: { queryKey: ["analytics-summary"] },
  })
  const { data: summary, isLoading: isLoadingSummary } = summaryQuery

  const dailyQuery = useGetDailyAnalytics(
    { startDate, endDate },
    { query: { queryKey: ["daily-analytics", startDate, endDate] } },
  )
  const { data: dailyAnalytics, isLoading: isLoadingDaily } = dailyQuery

  // Shape the real daily rows for the charts. The API returns one row per day
  // that had trips, so we map straight through and format the date label.
  const dailyData = useMemo(() => {
    const rows = dailyAnalytics?.dailyTrips ?? []
    return rows.map((r) => ({
      // A Manila day held as UTC midnight: label it in Manila, never the
      // browser's zone (final review D minor 1).
      date: new Date(r.date).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "Asia/Manila" }),
      rawDate: r.date,
      trips: r.tripCount,
      completed: r.completedCount,
      cancelled: r.cancelledCount,
      passengers: r.totalPassengers,
      revenue: r.totalFareCollected,
      avgDuration: Math.round(r.avgTripDurationMinutes),
    }))
  }, [dailyAnalytics])

  // Kilometres per day: e-jeep from run GPS trails, trikes from trip GPS
  // (booked estimate when a trip has no trail).
  const distanceData = useMemo(() => {
    const rows = dailyAnalytics?.dailyDistance ?? []
    return rows.map((r) => ({
      // A Manila day held as UTC midnight: label it in Manila, never the
      // browser's zone (final review D minor 1).
      date: new Date(r.date).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "Asia/Manila" }),
      rawDate: r.date,
      ejeepKm: Math.round(r.ejeepKm * 10) / 10,
      etrikeKm: Math.round(r.etrikeKm * 10) / 10,
      ctrikeKm: Math.round(r.ctrikeKm * 10) / 10,
    }))
  }, [dailyAnalytics])
  const distanceTotals = useMemo(() => {
    const rows = dailyAnalytics?.dailyDistance ?? []
    return {
      partialRuns: rows.reduce((sum, r) => sum + r.ejeepPartialRuns, 0),
      noGpsRuns: rows.reduce((sum, r) => sum + r.ejeepNoGpsRuns, 0),
      unmeasuredRuns: rows.reduce((sum, r) => sum + r.ejeepUnmeasuredRuns, 0),
      estimatedTrips: rows.reduce((sum, r) => sum + r.trikeKmEstimatedTrips, 0),
      partialTrips: rows.reduce((sum, r) => sum + r.trikeKmPartialTrips, 0),
    }
  }, [dailyAnalytics])

  // Real status breakdown from the system-wide summary.
  const statusBreakdown = useMemo(() => {
    const t = summary?.trips
    if (!t) return []
    return [
      { name: "Completed", value: t.completed, color: COLOR_COMPLETED },
      { name: "Cancelled", value: t.cancelled, color: COLOR_CANCELLED },
      { name: "In progress", value: t.inProgress, color: COLOR_IN_PROGRESS },
    ].filter((s) => s.value > 0)
  }, [summary])
  const statusTotal = statusBreakdown.reduce((sum, s) => sum + s.value, 0)

  const totalTripsInRange = dailyData.reduce((sum, d) => sum + d.trips, 0)
  const totalRevenueInRange = dailyData.reduce((sum, d) => sum + d.revenue, 0)

  const notes = etrikeCutoverNotes(dailyAnalytics?.etrikeGpsKmFrom ?? null)
  const rangeLabel = RANGE_OPTIONS.find((r) => r.days === rangeDays)?.label ?? `Last ${rangeDays} days`
  const rangeText = `${formatDay(startDate)} – ${formatDay(endDate)}`

  const handleExportCsv = () => {
    const header = [
      "Date",
      "Trips",
      "Completed",
      "Cancelled",
      "Unique Passengers",
      "Recorded fare (PHP)",
      "Avg Duration (min)",
    ]
    const lines = dailyData.map((d) =>
      [d.rawDate, d.trips, d.completed, d.cancelled, d.passengers, d.revenue, d.avgDuration].join(","),
    )
    const csv = [header.join(","), ...lines].join("\n")
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `move-apayao-analytics_${startDate}_to_${endDate}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const dailyError = (
    <ErrorState
      compact
      title="Daily figures could not be loaded"
      message="This chart stays empty until the daily figures load. No zeros are shown in their place."
      onRetry={() => dailyQuery.refetch()}
      retrying={dailyQuery.isFetching}
    />
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        icon={BarChart3}
        description="System performance and fleet efficiency metrics."
        meta={[
          <>
            <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
            {rangeText}
          </>,
          "Manila calendar days",
        ]}
        actions={
          <>
            <Select value={String(rangeDays)} onValueChange={(value) => setRangeDays(Number(value))}>
              <SelectTrigger className="w-[160px]" aria-label="Date range">
                <SelectValue placeholder="Range" />
              </SelectTrigger>
              <SelectContent>
                {RANGE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.days} value={String(opt.days)}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button className="gap-2" onClick={handleExportCsv} disabled={dailyData.length === 0}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </Button>
          </>
        }
      />

      {/* KPI strip: the selected range first, then all-time figures, each labelled.
          A failed load shows a dash here; the chart below it has the retry. */}
      <StatGrid columns={4}>
          <StatCard
            label="Trips"
            icon={Activity}
            loading={isLoadingDaily}
            value={dailyQuery.isError ? "—" : totalTripsInRange.toLocaleString()}
            hint={dailyQuery.isError ? DAILY_FAILED_HINT : `${rangeLabel} · selected range`}
          />
          <StatCard
            label="Recorded fare"
            icon={Wallet}
            loading={isLoadingDaily}
            value={dailyQuery.isError ? "—" : formatPHP(totalRevenueInRange)}
            hint={dailyQuery.isError ? DAILY_FAILED_HINT : `${rangeLabel} · selected range`}
          />
          <StatCard
            label="Completed trips"
            icon={CheckCircle2}
            loading={isLoadingSummary}
            value={summaryQuery.isError ? "—" : (summary?.trips.completed ?? 0).toLocaleString()}
            hint={summaryQuery.isError ? SUMMARY_FAILED_HINT : "All time"}
          />
          <StatCard
            label="Recorded fare"
            icon={Wallet}
            loading={isLoadingSummary}
            value={summaryQuery.isError ? "—" : formatPHP(summary?.trips.totalRevenue ?? 0)}
            hint={summaryQuery.isError ? SUMMARY_FAILED_HINT : "All time"}
          />
      </StatGrid>

      <EnvironmentImpactCard startDate={startDate} endDate={endDate} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <SectionCard
          className="lg:col-span-2"
          title="On-demand trips and recorded fare"
          description={`${notes.trips} ${rangeLabel}`}
        >
          <div className="h-[350px] w-full">
            {isLoadingDaily ? (
              <LoadingState variant="block" label="Loading daily figures" className="h-full" />
            ) : dailyQuery.isError ? (
              dailyError
            ) : dailyData.length === 0 ? (
              <EmptyState
                compact
                className="h-full"
                icon={Activity}
                title="No trips in this period"
                description="Pick a longer range, or check back once drivers complete trips."
              />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyData} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={COLOR_FARE} stopOpacity={0.3} />
                      <stop offset="95%" stopColor={COLOR_FARE} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="date" axisLine={false} tickLine={false} tick={AXIS_TICK} dy={10} />
                  <YAxis
                    yAxisId="left"
                    axisLine={false}
                    tickLine={false}
                    tick={AXIS_TICK}
                    width={56}
                    tickFormatter={(val: number) => compactPHP.format(val)}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    axisLine={false}
                    tickLine={false}
                    tick={AXIS_TICK}
                    allowDecimals={false}
                    width={36}
                  />
                  <RechartsTooltip contentStyle={TOOLTIP_STYLE} />
                  <Legend />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="revenue"
                    name="Recorded fare (₱)"
                    stroke={COLOR_FARE}
                    strokeWidth={3}
                    fill="url(#colorRevenue)"
                  />
                  <Area
                    yAxisId="right"
                    type="monotone"
                    dataKey="trips"
                    name="Trips"
                    stroke={COLOR_TRIPS}
                    strokeWidth={2}
                    fillOpacity={0}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Trip status" description="All time, every trip recorded">
          <div className="h-[250px] w-full">
            {isLoadingSummary ? (
              <LoadingState variant="block" label="Loading trip status" className="h-full" />
            ) : summaryQuery.isError ? (
              <ErrorState
                compact
                title="Trip status could not be loaded"
                onRetry={() => summaryQuery.refetch()}
                retrying={summaryQuery.isFetching}
              />
            ) : statusBreakdown.length === 0 ? (
              <EmptyState compact className="h-full" icon={Activity} title="No trips yet" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={statusBreakdown}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={90}
                    paddingAngle={2}
                    dataKey="value"
                  >
                    {statusBreakdown.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <RechartsTooltip
                    contentStyle={TOOLTIP_STYLE}
                    formatter={(value: number) => [value.toLocaleString(), "Trips"]}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
          {statusBreakdown.length > 0 && !summaryQuery.isError && (
            <dl className="mt-4 space-y-1.5 text-sm">
              {statusBreakdown.map((status) => (
                <div key={status.name} className="flex items-center justify-between gap-3">
                  <dt className="flex items-center gap-2 text-muted-foreground">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: status.color }} aria-hidden="true" />
                    {status.name}
                  </dt>
                  <dd className="font-medium tabular-nums">
                    {status.value.toLocaleString()}
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      ({statusTotal > 0 ? Math.round((status.value / statusTotal) * 100) : 0}%)
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </SectionCard>

        <SectionCard
          className="lg:col-span-3"
          title="Completed and cancelled trips"
          description={`Daily reliability, ${rangeLabel.toLowerCase()}`}
        >
          <div className="h-[300px] w-full">
            {isLoadingDaily ? (
              <LoadingState variant="block" label="Loading daily trips" className="h-full" />
            ) : dailyQuery.isError ? (
              dailyError
            ) : dailyData.length === 0 ? (
              <EmptyState compact className="h-full" icon={Activity} title="No trips in this period" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyData} margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="date" axisLine={false} tickLine={false} tick={AXIS_TICK} />
                  <YAxis axisLine={false} tickLine={false} tick={AXIS_TICK} allowDecimals={false} width={40} />
                  <RechartsTooltip cursor={{ fill: "hsl(var(--muted)/0.5)" }} contentStyle={TOOLTIP_STYLE} />
                  <Legend />
                  <Bar dataKey="completed" name="Completed" stackId="a" fill={COLOR_COMPLETED} radius={[0, 0, 0, 0]} barSize={24} />
                  <Bar dataKey="cancelled" name="Cancelled" stackId="a" fill={COLOR_CANCELLED} radius={[4, 4, 0, 0]} barSize={24} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </SectionCard>

        <SectionCard
          className="lg:col-span-3"
          title="Distance"
          description={`Kilometres travelled per day by service. ${notes.distance}`}
        >
          <div className="space-y-4">
            <div className="h-[300px] w-full">
              {isLoadingDaily ? (
                <LoadingState variant="block" label="Loading distance" className="h-full" />
              ) : dailyQuery.isError ? (
                dailyError
              ) : distanceData.length === 0 ? (
                <EmptyState compact className="h-full" icon={Route} title="No distance data in this period" />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={distanceData} margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="date" axisLine={false} tickLine={false} tick={AXIS_TICK} />
                    <YAxis axisLine={false} tickLine={false} tick={AXIS_TICK} width={40} />
                    <RechartsTooltip
                      cursor={{ fill: "hsl(var(--muted)/0.5)" }}
                      contentStyle={TOOLTIP_STYLE}
                      formatter={(value: number) => [`${value.toLocaleString()} km`]}
                    />
                    <Legend />
                    <Bar dataKey="ejeepKm" name="E-jeep km" fill="hsl(var(--primary))" barSize={16} />
                    <Bar dataKey="etrikeKm" name="E-trike km" fill="hsl(var(--info))" barSize={16} />
                    <Bar dataKey="ctrikeKm" name="C-trike km" fill="hsl(var(--muted-foreground))" barSize={16} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            {distanceData.length > 0 && !dailyQuery.isError && (
              <>
                <div className="overflow-hidden rounded-lg border">
                  <Table containerClassName="max-h-[360px]">
                    <TableHeader className="sticky top-0 z-10 bg-surface-sunken">
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead className="text-right">E-jeep km</TableHead>
                        <TableHead className="text-right">E-trike km</TableHead>
                        <TableHead className="text-right">C-trike km</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {distanceData.map((d) => (
                        <TableRow key={d.rawDate}>
                          <TableCell className="whitespace-nowrap font-medium">{d.date}</TableCell>
                          <TableCell className="text-right tabular-nums">{d.ejeepKm.toLocaleString()}</TableCell>
                          <TableCell className="text-right tabular-nums">{d.etrikeKm.toLocaleString()}</TableCell>
                          <TableCell className="text-right tabular-nums">{d.ctrikeKm.toLocaleString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <div className="rounded-lg border bg-surface-sunken p-3 text-xs">
                  <p className="mb-2 font-medium text-foreground">How complete is this distance?</p>
                  <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-muted-foreground sm:grid-cols-2">
                    <DistanceNote label="E-jeep runs partly tracked" value={distanceTotals.partialRuns} />
                    <DistanceNote label="E-jeep runs without GPS" value={distanceTotals.noGpsRuns} />
                    <DistanceNote label="E-jeep runs not yet measured" value={distanceTotals.unmeasuredRuns} />
                    <DistanceNote label="C-trike and e-trike trips using the booked estimate" value={distanceTotals.estimatedTrips} />
                    <DistanceNote label="C-trike and e-trike trips partly tracked" value={distanceTotals.partialTrips} />
                  </dl>
                </div>
              </>
            )}
          </div>
        </SectionCard>
      </div>
    </div>
  )
}

function DistanceNote({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt>{label}</dt>
      <dd className="font-medium tabular-nums text-foreground">{value.toLocaleString()}</dd>
    </div>
  )
}

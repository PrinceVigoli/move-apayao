import { useState } from "react"
import {
  fixedLoopDirection,
  getListAdminFixedLoopRunsQueryKey,
  useListAdminFixedLoopRuns,
} from "@workspace/api-client-react"
import { clock } from "@/lib/dates"
import { formatKm, isFullyMeasured } from "@/lib/distance"
import { manilaToday } from "@/lib/shift-checks"
import { CalendarDays } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { StatusBadge } from "@/components/status-badge"
import { EjeepStopsEditor } from "@/components/ejeep-stops-editor"

const RUN_COLUMNS = 5


export default function Loops() {
  const [runDate, setRunDate] = useState(() => manilaToday())
  const operatorRuns = useListAdminFixedLoopRuns(
    { date: runDate },
    { query: { queryKey: getListAdminFixedLoopRunsQueryKey({ date: runDate }), enabled: runDate !== "" } },
  )
  const runList = operatorRuns.data?.runs ?? []
  // Daily kilometres per unit. A "~" marks a total that includes runs only
  // partly tracked or without GPS, so it may undercount.
  const unitTotals = Object.values(
    runList
      .filter((run) => run.status === "completed")
      .reduce<Record<string, { unitLabel: string; km: number; runs: number; incomplete: boolean }>>((acc, run) => {
        const row = (acc[run.unitLabel] ??= { unitLabel: run.unitLabel, km: 0, runs: 0, incomplete: false })
        row.runs += 1
        row.km += run.distanceKm ?? 0
        if (!isFullyMeasured(run.distanceSource)) row.incomplete = true
        return acc
      }, {}),
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="E-jeep"
        icon={navIcon("/loops")}
        description="Daily e-jeep runs and the e-jeep stops."
        meta={["Times are Manila time"]}
      />

      <SectionCard
        title="E-jeep runs"
        description="GPS kilometres per run. ~ means only part of the trail was tracked; a dash means no GPS."
        flush
        actions={
          <div className="flex items-center gap-2">
            <Label htmlFor="run-date" className="text-sm font-medium text-muted-foreground">
              Service date
            </Label>
            <div className="relative">
              <CalendarDays
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="run-date"
                type="date"
                value={runDate}
                onChange={(e) => setRunDate(e.target.value)}
                className="w-44 pl-9"
              />
            </div>
          </div>
        }
        footer={
          unitTotals.length > 0 ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span className="font-medium text-foreground">Completed-run totals</span>
              {unitTotals.map((unit) => (
                <span key={unit.unitLabel}>
                  {unit.unitLabel}:{" "}
                  <span className="font-semibold tabular-nums text-foreground">
                    {unit.incomplete ? "~" : ""}
                    {unit.km.toFixed(1)} km
                  </span>{" "}
                  over {unit.runs} run{unit.runs === 1 ? "" : "s"}
                </span>
              ))}
            </div>
          ) : undefined
        }
      >
        <NotUpToDate query={operatorRuns} className="m-4" />
        <Table className="min-w-[640px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Unit</TableHead>
              <TableHead scope="col">Departure</TableHead>
              <TableHead scope="col">Direction</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="text-right">Distance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {operatorRuns.isLoading ? (
              <TableSkeletonRows columns={RUN_COLUMNS} rows={3} label="Loading runs" />
            ) : operatorRuns.isError && !operatorRuns.data ? (
              <TableStateRow colSpan={RUN_COLUMNS}>
                <ErrorState
                  className="m-4"
                  title="Runs for this date could not be loaded"
                  onRetry={() => operatorRuns.refetch()}
                  retrying={operatorRuns.isFetching}
                />
              </TableStateRow>
            ) : runList.length === 0 ? (
              <TableStateRow colSpan={RUN_COLUMNS}>
                <EmptyState
                  compact
                  icon={CalendarDays}
                  title="No runs on this date"
                  description="Pick another service date to see its runs."
                />
              </TableStateRow>
            ) : (
              runList.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="font-medium">{run.unitLabel}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{clock(run.departureAt)}</TableCell>
                  <TableCell className="text-sm">{fixedLoopDirection(run.direction)}</TableCell>
                  <TableCell>
                    <StatusBadge domain="fixedLoopRun" status={run.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {run.status === "completed" ? formatKm(run.distanceKm, run.distanceSource) : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SectionCard>

      <EjeepStopsEditor />
    </div>
  )
}

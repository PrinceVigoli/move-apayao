import { useMemo, useState } from "react"
import { useListAdminShiftChecks } from "@workspace/api-client-react"
import { ClipboardCheck, Info } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { useAuth } from "@/lib/auth-context"
import { SERVICE_CLASS_LABEL } from "@/lib/service-class"
import { isProvincialAdmin, type MunicipalityFilter } from "@/lib/admin-access"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import { clock, day } from "@/lib/dates"
import { countTone, type StatusTone } from "@/lib/status-display"
import {
  SHIFT_CHECK_STATUSES,
  SHIFT_STATUS_LABEL,
  countShiftStatuses,
  failedItemLabels,
  filterShiftDrivers,
  isFutureDate,
  manilaToday,
  shiftDateParam,
  sortShiftDrivers,
  statusLabel,
  type ShiftCheckStatus,
  type ShiftStatusFilter,
} from "@/lib/shift-checks"


// Neutral wording (Part 15): a failed check needs attention, it is not an
// emergency. The label always carries the meaning; colour only reinforces it.
const TOTAL_TONE: Record<ShiftCheckStatus, StatusTone> = {
  passed: "success",
  failed: "warning",
  failed_then_passed: "info",
  not_done: "neutral",
}

const TOTAL_HINT: Record<ShiftCheckStatus, string> = {
  passed: "Every item passed",
  failed: "Latest check has a failed item",
  failed_then_passed: "Fixed and re-checked",
  not_done: "No check recorded",
}

export default function ShiftChecksPage() {
  const { user } = useAuth()
  // Provincial admins get the town filter; a municipal admin's server scope is
  // already their own town.
  const provincial = isProvincialAdmin(user?.role)

  const [pickedDate, setPickedDate] = useState<string>(() => manilaToday())
  const [town, setTown] = useState<MunicipalityFilter>("all")
  const [statusFilter, setStatusFilter] = useState<ShiftStatusFilter>("all")

  const today = manilaToday()
  const date = shiftDateParam(pickedDate)
  const futurePicked = isFutureDate(pickedDate)

  const { data, isLoading, isError, isFetching, refetch } = useListAdminShiftChecks({ date })

  const items = data?.items ?? []
  const drivers = data?.drivers ?? []
  const townFilter: MunicipalityFilter = provincial ? town : "all"

  const counts = useMemo(() => countShiftStatuses(drivers, townFilter), [drivers, townFilter])
  const rows = useMemo(
    () => sortShiftDrivers(filterShiftDrivers(drivers, townFilter, statusFilter)),
    [drivers, townFilter, statusFilter],
  )

  const columnCount = provincial ? 7 : 6
  const filtersActive = statusFilter !== "all" || townFilter !== "all"

  return (
    <div className="space-y-6">
      <PageHeader
        title="Shift checks"
        icon={navIcon("/shift-checks")}
        description={
          provincial
            ? "Each driver's pre-shift self-check for one day."
            : `Pre-shift self-checks for drivers registered in ${user?.municipality ?? "your municipality"}.`
        }
        meta={[`Showing ${day(date)}`, "Times are Manila time"]}
      />

      <div className="flex flex-col gap-3 rounded-xl border border-card-border bg-card p-4 shadow-sm sm:flex-row sm:flex-wrap sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="shift-check-date">Date (Manila)</Label>
          <Input
            id="shift-check-date"
            type="date"
            data-typed-for-now
            className="w-full sm:w-44"
            value={pickedDate}
            max={today}
            onChange={(event) => setPickedDate(event.target.value)}
            aria-describedby={futurePicked ? "shift-check-date-hint" : undefined}
          />
        </div>
        {provincial && (
          <div className="space-y-1.5">
            <Label htmlFor="shift-check-town">Municipality</Label>
            <Select value={town} onValueChange={(value) => setTown(value as MunicipalityFilter)}>
              <SelectTrigger id="shift-check-town" className="w-full sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All municipalities</SelectItem>
                {MUNICIPALITY_OPTIONS.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
                <SelectItem value="none">No municipality yet</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="shift-check-status">Status</Label>
          <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as ShiftStatusFilter)}>
            <SelectTrigger id="shift-check-status" className="w-full sm:w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses ({counts.total})</SelectItem>
              {SHIFT_CHECK_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  {SHIFT_STATUS_LABEL[status]} ({counts[status]})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {filtersActive && (
          <Button
            type="button"
            variant="ghost"
            className="sm:ml-auto"
            onClick={() => {
              setStatusFilter("all")
              setTown("all")
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {futurePicked && (
        <p id="shift-check-date-hint" className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
          No checks exist for a future date. Showing today, {day(today)}.
        </p>
      )}

      <div role="group" aria-label={`Shift check totals for ${day(date)}. Select a total to show only those drivers.`}>
        <StatGrid columns={4}>
          {SHIFT_CHECK_STATUSES.map((status) => {
            const active = statusFilter === status
            return (
              <StatCard
                key={status}
                label={SHIFT_STATUS_LABEL[status]}
                value={isError ? "—" : counts[status]}
                hint={active ? "Showing only these · select again to show all" : TOTAL_HINT[status]}
                loading={isLoading}
                tone={isError ? "neutral" : countTone(counts[status], TOTAL_TONE[status])}
                active={active}
                onClick={isLoading || isError ? undefined : () => setStatusFilter(active ? "all" : status)}
              />
            )
          })}
        </StatGrid>
      </div>

      <SectionCard
        title="Drivers"
        description={
          isLoading || isError
            ? undefined
            : `${rows.length} of ${counts.total} ${counts.total === 1 ? "driver" : "drivers"}, failed checks first`
        }
        flush
      >
        {isError ? (
          <ErrorState
            className="m-4"
            title="Could not load shift checks."
            message="Check your connection and try again."
            onRetry={() => refetch()}
            retrying={isFetching}
          />
        ) : (
          <>
            {!isLoading && items.length === 0 && (
              <p className="flex items-center gap-2 border-b bg-surface-sunken px-5 py-3 text-sm text-muted-foreground md:px-6" role="status">
                <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                No checklist items are set up, so failed items can't be named. Statuses still show.
              </p>
            )}
            <Table className="min-w-[860px]">
              <caption className="sr-only">
                Pre-shift checks for {day(date)}, one row per driver. Times are Manila time.
              </caption>
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col">Driver</TableHead>
                  <TableHead scope="col">Class</TableHead>
                  {provincial && <TableHead scope="col">Municipality</TableHead>}
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Last check</TableHead>
                  <TableHead scope="col">Failed items</TableHead>
                  <TableHead scope="col">Note</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableSkeletonRows columns={columnCount} rows={4} label="Loading shift checks" />
                ) : rows.length === 0 ? (
                  <TableStateRow colSpan={columnCount}>
                    <EmptyState
                      compact
                      icon={ClipboardCheck}
                      title={drivers.length === 0 ? "No drivers to show for this day" : "No drivers match these filters"}
                      description={
                        drivers.length === 0
                          ? "Approved drivers appear here, with their check status."
                          : "Change the municipality or status filter to see more."
                      }
                    />
                  </TableStateRow>
                ) : (
                  rows.map((driver) => {
                    const failed = failedItemLabels(driver.failedItems, items)
                    const hasFailures = driver.status === "failed" || driver.status === "failed_then_passed"
                    return (
                      <TableRow key={driver.driverId}>
                        <TableCell className="align-top font-medium">{driver.fullName ?? "Unnamed driver"}</TableCell>
                        <TableCell className="align-top">
                          <ToneBadge tone="neutral">
                            {SERVICE_CLASS_LABEL[driver.serviceClass] ?? driver.serviceClass}
                          </ToneBadge>
                        </TableCell>
                        {provincial && (
                          <TableCell className="align-top">
                            {driver.municipality ?? <span className="text-muted-foreground">Not set</span>}
                          </TableCell>
                        )}
                        <TableCell className="align-top">
                          <StatusBadge domain="shiftCheck" status={driver.status} label={statusLabel(driver.status)} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap align-top tabular-nums">
                          {clock(driver.lastCheckedAt) || "—"}
                        </TableCell>
                        <TableCell className="min-w-56 align-top">
                          {failed.length > 0 ? (
                            <ul className="list-disc space-y-0.5 pl-4 text-sm">
                              {failed.map((label, index) => (
                                <li key={`${driver.failedItems[index]}-${index}`}>{label}</li>
                              ))}
                            </ul>
                          ) : hasFailures ? (
                            <span className="text-sm text-muted-foreground">Items not recorded</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="min-w-48 whitespace-pre-wrap break-words align-top text-sm">
                          {driver.note ?? <span className="text-muted-foreground">—</span>}
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          </>
        )}
      </SectionCard>
    </div>
  )
}

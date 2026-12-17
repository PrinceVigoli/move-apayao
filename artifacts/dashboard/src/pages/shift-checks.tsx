import { useMemo, useState } from "react"
import { useListAdminShiftChecks } from "@workspace/api-client-react"
import { ClipboardCheck } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useAuth } from "@/lib/auth-context"
import { isProvincialAdmin, type MunicipalityFilter } from "@/lib/admin-access"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import {
  SHIFT_CHECK_STATUSES,
  SHIFT_STATUS_LABEL,
  countShiftStatuses,
  failedItemLabels,
  filterShiftDrivers,
  formatCheckTime,
  isFutureDate,
  manilaToday,
  shiftDateParam,
  sortShiftDrivers,
  statusLabel,
  type ShiftCheckStatus,
  type ShiftStatusFilter,
} from "@/lib/shift-checks"

const SERVICE_CLASS_LABEL: Record<string, string> = {
  ejeep: "E-jeep",
  ctrike: "C-trike",
  etrike: "E-trike",
}

// Neutral colours; the label always carries the meaning too.
const STATUS_CLASS: Record<ShiftCheckStatus, string> = {
  passed: "bg-green-100 text-green-800 hover:bg-green-100",
  failed: "bg-amber-100 text-amber-900 hover:bg-amber-100",
  failed_then_passed: "bg-blue-100 text-blue-800 hover:bg-blue-100",
  not_done: "bg-gray-100 text-gray-700 hover:bg-gray-100",
}

function statusBadgeClass(status: string): string {
  return Object.hasOwn(STATUS_CLASS, status) ? STATUS_CLASS[status as ShiftCheckStatus] : STATUS_CLASS.not_done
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

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Shift checks</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {provincial
              ? "Each driver's pre-shift self-check for one day. Times are Manila time."
              : `Pre-shift self-checks for drivers registered in ${user?.municipality ?? "your municipality"}. Times are Manila time.`}
          </p>
        </div>
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-end lg:w-auto">
          <div className="space-y-1.5">
            <Label htmlFor="shift-check-date">Date (Manila)</Label>
            <Input
              id="shift-check-date"
              type="date"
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
        </div>
      </div>

      {futurePicked && (
        <p id="shift-check-date-hint" className="text-sm text-muted-foreground" role="status">
          No checks exist for a future date. Showing today ({today}).
        </p>
      )}

      {!isLoading && !isError && (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={`Shift check totals for ${date}`}>
          {SHIFT_CHECK_STATUSES.map((status) => (
            <li key={status}>
              <Card>
                <CardContent className="p-4">
                  <div className="text-2xl font-bold">{counts[status]}</div>
                  <div className="text-sm text-muted-foreground">{SHIFT_STATUS_LABEL[status]}</div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="space-y-3 p-6" role="status" aria-live="polite">
              <span className="sr-only">Loading shift checks</span>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : isError ? (
            <div className="space-y-3 p-8 text-center" role="alert">
              <p className="font-medium">Could not load shift checks.</p>
              <p className="text-sm text-muted-foreground">Check your connection and try again.</p>
              <Button variant="outline" onClick={() => refetch()} disabled={isFetching}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              {items.length === 0 && (
                <p className="border-b px-4 py-3 text-sm text-muted-foreground" role="status">
                  No checklist items are set up, so failed items can't be named. Statuses still show.
                </p>
              )}
              <div className="overflow-x-auto">
                <Table>
                  <caption className="sr-only">
                    Pre-shift checks for {date}, one row per driver. Times are Manila time.
                  </caption>
                  <TableHeader>
                    <TableRow>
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
                    {rows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={columnCount} className="py-12 text-center">
                          <ClipboardCheck className="mx-auto h-9 w-9 text-muted-foreground/50" aria-hidden="true" />
                          <p className="mt-3 font-medium">
                            {drivers.length === 0 ? "No drivers to show for this day" : "No drivers match these filters"}
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {drivers.length === 0
                              ? "Approved drivers appear here, with their check status."
                              : "Change the municipality or status filter to see more."}
                          </p>
                        </TableCell>
                      </TableRow>
                    ) : (
                      rows.map((driver) => {
                        const failed = failedItemLabels(driver.failedItems, items)
                        const hasFailures = driver.status === "failed" || driver.status === "failed_then_passed"
                        return (
                          <TableRow key={driver.driverId}>
                            <TableCell className="font-medium">{driver.fullName ?? "Unnamed driver"}</TableCell>
                            <TableCell>
                              <Badge variant="outline">
                                {SERVICE_CLASS_LABEL[driver.serviceClass] ?? driver.serviceClass}
                              </Badge>
                            </TableCell>
                            {provincial && (
                              <TableCell>
                                {driver.municipality ?? <span className="text-muted-foreground">Not set</span>}
                              </TableCell>
                            )}
                            <TableCell>
                              <Badge className={statusBadgeClass(driver.status)}>{statusLabel(driver.status)}</Badge>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">{formatCheckTime(driver.lastCheckedAt)}</TableCell>
                            <TableCell className="min-w-56">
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
                            <TableCell className="min-w-48 whitespace-pre-wrap break-words text-sm">
                              {driver.note ?? <span className="text-muted-foreground">—</span>}
                            </TableCell>
                          </TableRow>
                        )
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

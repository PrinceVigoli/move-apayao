import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetWellnessDriverHistoryQueryKey,
  getGetWellnessSettingQueryKey,
  getListWellnessDriversQueryKey,
  useGetWellnessDriverHistory,
  useGetWellnessSetting,
  useListWellnessDrivers,
  useSetWellnessSetting,
  type WellnessDriver,
} from "@workspace/api-client-react"
import { HeartPulse, RefreshCw } from "lucide-react"
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { canManageWellness, hasWellnessAccess } from "@/lib/admin-access"
import { useAuth } from "@/lib/auth-context"
import { cn } from "@/lib/utils"
import {
  OFF_MESSAGE,
  WELLNESS_DIALOG_PROPS,
  WELLNESS_QUERY_OPTIONS,
  chartSummaryText,
  formatAvgBpm,
  formatBpmRange,
  formatManilaClock,
  formatManilaDateTime,
  historyRows,
  historyViewState,
  isStale,
  listViewState,
  minutesAgoLabel,
  mutationErrorMessage,
  refreshCooldownSeconds,
  onShiftLabel,
  sinceBreakLabel,
  switchConfirmCopy,
  toChartPoints,
  type SummaryLike,
} from "@/lib/wellness"

// Neutral slate only: the numbers carry no verdict, so no red, amber or green.
const AVG_STROKE = "#334155"
const RANGE_STROKE = "#94a3b8"

export default function Wellness() {
  const { user } = useAuth()
  // Never mount the queries (each read is audited) without access.
  if (!hasWellnessAccess(user)) {
    return (
      <div className="print:hidden">
        <p className="text-muted-foreground">Not available for your role</p>
      </div>
    )
  }
  return <WellnessPage isSuperadmin={canManageWellness(user?.role)} />
}

function WellnessPage({ isSuperadmin }: { isSuperadmin: boolean }) {
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null)

  const list = useListWellnessDrivers({
    query: { queryKey: getListWellnessDriversQueryKey(), ...WELLNESS_QUERY_OPTIONS },
  })
  // After any failure (a 403 on revoked access included) the earlier data is
  // neither shown nor used, even though the query still holds it until unmount.
  const data = list.error ? undefined : list.data
  const state = listViewState({ isLoading: list.isLoading, error: list.error, data })

  // Refresh at most once a minute (each read is audited). The clock only
  // ticks while a cooldown is running.
  const lastFetchAt = Math.max(list.dataUpdatedAt, list.errorUpdatedAt)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const cooldown = refreshCooldownSeconds(lastFetchAt, nowMs)
  useEffect(() => {
    setNowMs(Date.now())
    if (refreshCooldownSeconds(lastFetchAt, Date.now()) === 0) return
    const timer = setInterval(() => {
      const now = Date.now()
      setNowMs(now)
      if (refreshCooldownSeconds(lastFetchAt, now) === 0) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [lastFetchAt])

  return (
    // `print:hidden`: health data is never part of a printed page.
    <div className="space-y-6 print:hidden">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
            <HeartPulse className="h-7 w-7 text-slate-600" aria-hidden="true" />
            Driver wellness
          </h1>
          <p className="mt-1 max-w-2xl text-muted-foreground">
            Heart rate summaries from the Garmin watches of e-jeep drivers who opted in. This is monitoring only; it
            is not an assessment of any driver. Every view is recorded in the audit log.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {data && (
            <span role="status" className="text-xs text-muted-foreground">
              Updated {formatManilaDateTime(data.generatedAt)}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void list.refetch()}
            disabled={list.isFetching || cooldown > 0}
            title={cooldown > 0 ? `You can refresh again in ${cooldown} s` : undefined}
            aria-label={cooldown > 0 ? `Refresh driver wellness, available in ${cooldown} seconds` : "Refresh driver wellness"}
          >
            <RefreshCw className={cn("mr-2 h-4 w-4", list.isFetching && "animate-spin")} aria-hidden="true" />
            {cooldown > 0 ? `Refresh (${cooldown} s)` : "Refresh"}
          </Button>
        </div>
      </div>

      {isSuperadmin && <WellnessSwitchCard onChanged={() => void list.refetch()} />}

      {state.kind === "loading" && <LoadingRows />}

      {state.kind === "off" && (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">{OFF_MESSAGE}</CardContent>
        </Card>
      )}

      {(state.kind === "forbidden" || state.kind === "not_found" || state.kind === "error") && (
        <Card>
          <CardContent role="alert" className="py-10 text-center text-muted-foreground">
            {state.message}
          </CardContent>
        </Card>
      )}

      {state.kind === "empty" && (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">{state.message}</CardContent>
        </Card>
      )}

      {state.kind === "ready" && data && (
        <Card>
          <CardHeader>
            <CardTitle>On shift now</CardTitle>
            <CardDescription>
              Select a driver to see the last 24 hours. A time in grey italics means the last summary arrived more than{" "}
              {data.staleAfterMinutes} minutes ago.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow>
                  <TableHead scope="col">Driver</TableHead>
                  <TableHead scope="col" className="text-right">Latest avg (bpm)</TableHead>
                  <TableHead scope="col" className="text-right">Min–max (bpm)</TableHead>
                  <TableHead scope="col">Last summary</TableHead>
                  <TableHead scope="col">On shift</TableHead>
                  <TableHead scope="col">Since last break</TableHead>
                  <TableHead scope="col">Trend this shift</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.drivers.map((driver) => (
                  <DriverRow
                    key={driver.driverId}
                    driver={driver}
                    staleAfter={data.staleAfterMinutes}
                    now={data.generatedAt}
                    onOpen={() => setSelected({ id: driver.driverId, name: driver.name ?? "Driver" })}
                  />
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent {...WELLNESS_DIALOG_PROPS}>
          <DialogHeader>
            <DialogTitle>{selected?.name ?? "Driver"}: last 24 hours</DialogTitle>
            <DialogDescription>Heart rate summaries, one every 5 minutes while on shift. Times are Manila time.</DialogDescription>
          </DialogHeader>
          {selected && <HistoryPanel key={selected.id} driverId={selected.id} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function LoadingRows() {
  return (
    <Card aria-busy="true">
      <CardContent className="space-y-3 p-6">
        <span className="sr-only" role="status">Loading driver wellness</span>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </CardContent>
    </Card>
  )
}

function DriverRow({
  driver,
  staleAfter,
  now,
  onOpen,
}: {
  driver: WellnessDriver
  staleAfter: number
  now: string
  onOpen: () => void
}) {
  const stale = isStale(driver.minutesSinceLatest, staleAfter)
  return (
    // The whole row opens the history with the mouse; the name is the keyboard and screen reader button.
    <TableRow className="cursor-pointer" onClick={onOpen}>
      <TableCell>
        <Button variant="link" className="h-auto p-0 font-semibold">
          {driver.name ?? "Unnamed driver"}
          <span className="sr-only">: open the last 24 hours</span>
        </Button>
      </TableCell>
      <TableCell className="text-right tabular-nums">{formatAvgBpm(driver.latest)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatBpmRange(driver.latest)}</TableCell>
      <TableCell className={cn("tabular-nums", stale && "italic text-slate-500")}>
        {minutesAgoLabel(driver.minutesSinceLatest)}
        {stale && driver.minutesSinceLatest != null && <span className="sr-only"> (older than {staleAfter} minutes)</span>}
      </TableCell>
      <TableCell>{onShiftLabel(driver.shiftStartedAt, driver.drivingTimes.onShiftMinutes, now)}</TableCell>
      <TableCell>{sinceBreakLabel(driver.shiftStartedAt, driver.drivingTimes.sinceLastBreakMinutes)}</TableCell>
      <TableCell>
        <Sparkline summaries={driver.shiftSummaries} />
      </TableCell>
    </TableRow>
  )
}

/** A small average line. Its text alternative is the aria-label; the values are in the 24 h history table. */
function Sparkline({ summaries }: { summaries: SummaryLike[] }) {
  const points = toChartPoints(summaries)
  if (points.length < 2) return <span className="text-muted-foreground">—</span>
  return (
    <div role="img" aria-label={chartSummaryText(summaries)} className="h-10 w-28">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 4, right: 2, left: 2, bottom: 4 }}>
          <YAxis hide domain={["dataMin - 5", "dataMax + 5"]} />
          <Line type="monotone" dataKey="avg" stroke={AVG_STROKE} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function HistoryPanel({ driverId }: { driverId: string }) {
  const history = useGetWellnessDriverHistory(driverId, {
    query: { queryKey: getGetWellnessDriverHistoryQueryKey(driverId), ...WELLNESS_QUERY_OPTIONS },
  })
  const state = historyViewState({ isLoading: history.isLoading, error: history.error, data: history.data })

  if (state.kind === "loading") return <Skeleton className="h-64 w-full" aria-busy="true" />
  if (state.kind === "off") return <p className="py-8 text-center text-muted-foreground">{OFF_MESSAGE}</p>
  if (state.kind === "empty") return <p className="py-8 text-center text-muted-foreground">{state.message}</p>
  if (state.kind !== "ready" || !history.data) {
    return (
      <p role="alert" className="py-8 text-center text-muted-foreground">
        {"message" in state ? state.message : ""}
      </p>
    )
  }

  const { driver, summaries } = history.data
  const points = toChartPoints(summaries)
  const text = chartSummaryText(summaries)
  const rows = historyRows(summaries)
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {driver?.onShift && driver.shiftStartedAt
          ? `On shift since ${formatManilaDateTime(driver.shiftStartedAt)}`
          : "Not on shift"}
      </p>
      <div role="img" aria-label={text} className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(v: number) => formatManilaClock(v)}
              tick={{ fontSize: 12 }}
            />
            <YAxis domain={["dataMin - 5", "dataMax + 5"]} tick={{ fontSize: 12 }} width={40} unit="" />
            <Tooltip
              labelFormatter={(v) => formatManilaClock(Number(v))}
              formatter={(value, name) => [`${value} bpm`, String(name)]}
            />
            <Line type="monotone" dataKey="max" name="Max" stroke={RANGE_STROKE} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="avg" name="Average" stroke={AVG_STROKE} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="min" name="Min" stroke={RANGE_STROKE} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="text-sm">{text}</p>
      <details className="rounded-md border">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Show the values as a table</summary>
        <div className="max-h-72 overflow-y-auto" tabIndex={0} role="region" aria-label="Heart rate summaries, newest first">
          <Table>
            <TableHeader className="sticky top-0 bg-background">
              <TableRow>
                <TableHead scope="col">Window (Manila)</TableHead>
                <TableHead scope="col" className="text-right">Avg (bpm)</TableHead>
                <TableHead scope="col" className="text-right">Min–max (bpm)</TableHead>
                <TableHead scope="col" className="text-right">Samples</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className="tabular-nums">{row.time}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.avg}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.range}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.samples}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  )
}

/** Superadmin only: the global on/off switch, behind a confirm step, one request at a time. */
function WellnessSwitchCard({ onChanged }: { onChanged: () => void }) {
  const queryClient = useQueryClient()
  const setting = useGetWellnessSetting({
    query: { queryKey: getGetWellnessSettingQueryKey(), ...WELLNESS_QUERY_OPTIONS },
  })
  const mutation = useSetWellnessSetting()
  const [pending, setPending] = useState<boolean | null>(null)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const enabled = setting.data?.enabled === true
  const copy = pending === null ? null : switchConfirmCopy(pending)

  function close() {
    if (savingRef.current) return
    setPending(null)
    setError("")
  }

  async function confirm() {
    // Single-flight: a double click never sends two requests.
    if (savingRef.current || pending === null) return
    savingRef.current = true
    setSaving(true)
    setError("")
    try {
      const next = await mutation.mutateAsync({ data: { enabled: pending } })
      queryClient.setQueryData(getGetWellnessSettingQueryKey(), next)
      setPending(null)
      onChanged()
    } catch (err) {
      setError(mutationErrorMessage(err))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div id="wellness-switch-label" className="font-semibold">Driver wellness monitoring</div>
          <p id="wellness-switch-help" className="text-sm text-muted-foreground">
            {setting.isError
              ? "The current setting could not be loaded."
              : setting.data
                ? `${enabled ? "On" : "Off"}${setting.data.updatedAt ? `, changed ${formatManilaDateTime(setting.data.updatedAt)}` : ""}. Only a superadmin can change this.`
                : "Loading the current setting."}
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={!setting.data || saving}
          onCheckedChange={(next) => setPending(next)}
          aria-labelledby="wellness-switch-label"
          aria-describedby="wellness-switch-help"
        />
      </CardContent>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy?.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(event) => {
                event.preventDefault()
                void confirm()
              }}
            >
              {saving ? "Saving…" : copy?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

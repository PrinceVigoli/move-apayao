import { useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  createTerminal,
  getGetTerminalStatsQueryKey,
  getListAdminTerminalsQueryKey,
  updateTerminal,
  useCreateTerminal,
  useGetTerminalStats,
  useListAdminTerminals,
  useUpdateTerminal,
  type AdminTerminal,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { day } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { readAgain } from "@/lib/change-loaded"
import { givesUp, isListFromBefore, maybeSaved, NEW_NOT_SURE, requestErrorText } from "@/lib/request-error"
import { cn } from "@/lib/utils"
import { TerminalMapPicker } from "@/components/terminal-map-picker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { StatusBadge } from "@/components/status-badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { NewButton } from "@/components/new-button"
import { AlertTriangle, BarChart3, Loader2, MapPinned, Pencil } from "lucide-react"

const COLUMN_COUNT = 5

const STATS_DAYS = 14
const DEFAULT_RADIUS_M = 75
const RADIUS_MIN_M = 25
const RADIUS_MAX_M = 500

interface FormState {
  name: string
  lat: string
  lon: string
  radiusM: string
  notes: string
  isOpen: boolean
}

const EMPTY_FORM: FormState = { name: "", lat: "", lon: "", radiusM: String(DEFAULT_RADIUS_M), notes: "", isOpen: true }

function formFromTerminal(terminal: AdminTerminal): FormState {
  return {
    name: terminal.name,
    lat: String(terminal.lat),
    lon: String(terminal.lon),
    radiusM: String(terminal.radiusM),
    notes: terminal.notes ?? "",
    isOpen: terminal.status === "open",
  }
}

function parseNumber(value: string): number | null {
  if (value.trim() === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** The last `days` Manila dates ending at `today`, newest first. */
function lastDates(today: string, days: number): string[] {
  const end = Date.parse(`${today}T00:00:00Z`)
  return Array.from({ length: days }, (_, i) => new Date(end - i * 86_400_000).toISOString().slice(0, 10))
}

/** The answer for a new one got lost. Nobody presses again before the look in the list. */
const NOT_SURE = `It is not sure that the terminal was saved. ${NEW_NOT_SURE}`

export default function Terminals() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const list = useListAdminTerminals({ query: { queryKey: getListAdminTerminalsQueryKey(), refetchInterval: 30_000 } })
  const { data, isFetching, refetch } = list
  const state = loadState(list)
  const stats = useGetTerminalStats({ days: STATS_DAYS })
  const statsState = loadState(stats)
  const createMutation = useCreateTerminal({ mutation: { mutationFn: givesUp(({ data }, options) => createTerminal(data, options)) } })
  const updateMutation = useUpdateTerminal({ mutation: { mutationFn: givesUp(({ id, data }, options) => updateTerminal(id, data, options)) } })

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<AdminTerminal | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  // A new one whose answer got lost: under which name it was sent, from when the list was, and what stands in the form by now.
  const [unsure, setUnsure] = useState<{ name: string; listFrom: number; form: FormState } | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const terminals = data ?? []
  const isSaving = createMutation.isPending || updateMutation.isPending
  const patch = (changes: Partial<FormState>) => setForm((current) => ({ ...current, ...changes }))

  const lat = parseNumber(form.lat)
  const lon = parseNumber(form.lon)
  const radius = parseNumber(form.radiusM)

  const openCreate = () => {
    setEditing(null)
    // Is it in the list, then it was saved. Else nobody types it twice.
    const isSaved = terminals.some((terminal) => terminal.name === unsure?.name)
    if (isSaved) setUnsure(null)
    setForm(unsure && !isSaved ? unsure.form : EMPTY_FORM)
    setFormError(null)
    setDialogOpen(true)
  }

  const close = () => {
    if (isSaving) return
    if (unsure && !editing) setUnsure({ ...unsure, form })
    setDialogOpen(false)
  }

  const openEdit = (terminal: AdminTerminal) => {
    setEditing(terminal)
    setForm(formFromTerminal(terminal))
    setFormError(null)
    setDialogOpen(true)
  }

  const handleSave = () => {
    setFormError(null)
    if (form.name.trim() === "") return setFormError("Enter a terminal name.")
    if (lat === null || lon === null) return setFormError("Pin the terminal on the map or enter latitude and longitude.")
    if (radius === null || !Number.isInteger(radius) || radius < RADIUS_MIN_M || radius > RADIUS_MAX_M) {
      return setFormError(`Radius must be a whole number of metres from ${RADIUS_MIN_M} to ${RADIUS_MAX_M}.`)
    }
    const body = {
      name: form.name.trim(),
      lat,
      lon,
      radiusM: radius,
      status: form.isOpen ? ("open" as const) : ("closed" as const),
      notes: form.notes.trim() === "" ? null : form.notes.trim(),
    }
    const callbacks = {
      onSuccess: () => {
        readAgain(queryClient, { queryKey: getListAdminTerminalsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: getGetTerminalStatsQueryKey({ days: STATS_DAYS }) })
        if (!editing) setUnsure(null)
        setDialogOpen(false)
        toast({ title: editing ? "Terminal updated" : "Terminal added" })
      },
      onError: (error: unknown) => {
        if (editing || !maybeSaved(error)) return setFormError(requestErrorText(error))
        // Pressed again, a new one that was saved after all would be made twice.
        readAgain(queryClient, { queryKey: getListAdminTerminalsQueryKey() })
        setUnsure({ name: body.name, listFrom: queryClient.getQueryState(getListAdminTerminalsQueryKey())?.dataUpdatedAt ?? 0, form })
        setFormError(NOT_SURE)
      },
    }
    if (editing) updateMutation.mutate({ id: editing.id, data: body }, callbacks)
    else createMutation.mutate({ data: body }, callbacks)
  }

  // Counts keyed "date|terminalId". Missing means zero.
  const counts = useMemo(() => {
    const map = new Map<string, { trips: number; walkUps: number; terminalPickups: number }>()
    for (const row of stats.data?.daily ?? []) map.set(`${row.date}|${row.terminalId}`, row)
    return map
  }, [stats.data])
  const today = stats.data?.today ?? null
  const dates = today ? lastDates(today, stats.data?.days ?? STATS_DAYS) : []
  const walkUpsToday = (terminalId: number) => (today ? (counts.get(`${today}|${terminalId}`)?.walkUps ?? 0) : null)

  const closingWithQueue = editing !== null && editing.status === "open" && !form.isOpen && editing.waitingCount > 0

  const waitingTotal = terminals.reduce((sum, terminal) => sum + terminal.waitingCount, 0)
  const openCount = terminals.filter((terminal) => terminal.status === "open").length

  const waits = isListFromBefore(unsure?.listFrom, list)
  const newButton = (small = false) => (
    <NewButton variant={small ? "outline" : "default"} size={small ? "sm" : "default"} onClick={openCreate} waits={waits}>
      Add terminal
    </NewButton>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="C-trike terminals"
        icon={MapPinned}
        description="C-trike terminals, their driver queues and how busy they are."
        meta={["Queues refresh every 30 s", "Dates are Manila dates"]}
        actions={newButton()}
      />

      <SectionCard
        title="Terminals and queues"
        description="Who is waiting at each terminal right now."
        flush
        footer={
          terminals.length > 0
            ? `${terminals.length} terminal${terminals.length === 1 ? "" : "s"}, ${openCount} open · ${waitingTotal} driver${waitingTotal === 1 ? "" : "s"} waiting`
            : undefined
        }
      >
        <NotUpToDate query={list} className="m-4" />
        <Table className="min-w-[640px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="text-right">Waiting now</TableHead>
              <TableHead scope="col" className="text-right">Walk-ups today</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} rows={3} label="Loading terminals" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Terminals could not be loaded"
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : terminals.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={MapPinned}
                  title="No terminals yet"
                  description="Add a terminal so c-trike drivers can queue there."
                  action={newButton(true)}
                />
              </TableStateRow>
            ) : (
              terminals.map((terminal) => (
                <TableRow key={terminal.id}>
                  <TableCell className="font-medium">{terminal.name}</TableCell>
                  <TableCell>
                    <StatusBadge domain="facility" status={terminal.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span className="font-semibold">{terminal.waitingCount}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{walkUpsToday(terminal.id) ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEdit(terminal)}
                      aria-label={`Edit ${terminal.name}`}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Edit
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SectionCard>

      <SectionCard
        title="Trips per terminal per day"
        description={`Completed trips booked from each terminal over the last ${STATS_DAYS} days (Manila dates). Walk-ups are shown under the trips.`}
        flush
      >
        <NotUpToDate
          query={stats}
          title="The trip counts are not up to date"
          className="m-4"
        />
        {statsState === "loading" || state === "loading" ? (
          <Table>
            <TableBody>
              <TableSkeletonRows columns={4} rows={3} label="Loading trip counts" />
            </TableBody>
          </Table>
        ) : statsState === "failed" || state === "failed" ? (
          <ErrorState
            className="m-4"
            title="Trip counts could not be loaded"
            onRetry={() => {
              void stats.refetch()
              void refetch()
            }}
            retrying={stats.isFetching || isFetching}
          />
        ) : terminals.length === 0 ? (
          <EmptyState compact icon={BarChart3} title="No terminals yet" description="Daily counts appear once a terminal exists." />
        ) : (
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full caption-bottom text-sm">
              <caption className="sr-only">Completed trips per terminal per day, newest first</caption>
              <thead className="sticky top-0 z-20 bg-surface-sunken">
                <tr className="border-b">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 h-10 whitespace-nowrap bg-surface-sunken px-4 text-left align-middle font-medium text-muted-foreground"
                  >
                    Date
                  </th>
                  {terminals.map((terminal) => (
                    <th
                      key={terminal.id}
                      scope="col"
                      className="h-10 min-w-[7.5rem] px-4 text-right align-middle font-medium text-muted-foreground"
                    >
                      {terminal.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dates.map((date) => (
                  <tr key={date} className="border-b last:border-0">
                    <th
                      scope="row"
                      className={cn(
                        "sticky left-0 z-10 whitespace-nowrap px-4 py-3 text-left font-normal tabular-nums",
                        "bg-card", date === today && "font-medium",
                      )}
                    >
                      {day(date)}
                      {date === today ? <span className="ml-1 text-xs text-muted-foreground">(today)</span> : ""}
                    </th>
                    {terminals.map((terminal) => {
                      const cell = counts.get(`${date}|${terminal.id}`)
                      return (
                        <td key={terminal.id} className="px-4 py-3 text-right align-top tabular-nums">
                          <span className={cn(!cell?.trips && "text-muted-foreground")}>{cell?.trips ?? 0}</span>
                          {cell && cell.walkUps > 0 && (
                            <span className="block text-xs text-muted-foreground">+{cell.walkUps} walk-up{cell.walkUps === 1 ? "" : "s"}</span>
                          )}
                          {cell && cell.terminalPickups > 0 && (
                            <span className="block text-xs text-muted-foreground">{cell.terminalPickups} with the terminal as pickup</span>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <Dialog open={dialogOpen} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit terminal" : "Add terminal"}</DialogTitle>
            <DialogDescription>Click the map to place the pin. The circle is where drivers can join the queue.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="terminal-name">Name</Label>
              <Input id="terminal-name" value={form.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} />
            </div>

            <TerminalMapPicker
              lat={lat}
              lon={lon}
              radiusM={radius}
              onChange={(newLat, newLon) => patch({ lat: newLat.toFixed(6), lon: newLon.toFixed(6) })}
            />

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label htmlFor="terminal-lat">Latitude</Label>
                <Input id="terminal-lat" inputMode="decimal" value={form.lat} onChange={(e) => patch({ lat: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="terminal-lon">Longitude</Label>
                <Input id="terminal-lon" inputMode="decimal" value={form.lon} onChange={(e) => patch({ lon: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="terminal-radius">Radius (m, {RADIUS_MIN_M}–{RADIUS_MAX_M})</Label>
                <Input id="terminal-radius" inputMode="numeric" value={form.radiusM} onChange={(e) => patch({ radiusM: e.target.value })} />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="terminal-notes">Notes</Label>
              <Textarea id="terminal-notes" value={form.notes} maxLength={500} onChange={(e) => patch({ notes: e.target.value })} />
            </div>

            <label className="flex items-center gap-3 rounded-lg border bg-surface-sunken p-3 text-sm">
              <Switch checked={form.isOpen} onCheckedChange={(checked) => patch({ isOpen: checked })} />
              <span>
                <span className="font-medium">{form.isOpen ? "Open" : "Closed"}</span>
                <span className="block text-xs text-muted-foreground">Drivers can only join the queue at an open terminal.</span>
              </span>
            </label>
            {closingWithQueue && (
              <div role="note" className="flex gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <p>
                  <span className="font-semibold text-warning">Drivers are waiting here. </span>
                  Closing this terminal removes the {editing!.waitingCount} waiting driver{editing!.waitingCount === 1 ? "" : "s"} from the queue and notifies them.
                </p>
              </div>
            )}

            {formError && (
              <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive-strong">
                {formError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={isSaving}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving || formError === NOT_SURE}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {editing ? "Save changes" : "Add terminal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

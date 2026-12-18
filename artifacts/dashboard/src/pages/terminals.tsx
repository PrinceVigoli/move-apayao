import { useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetTerminalStatsQueryKey,
  getListAdminTerminalsQueryKey,
  useCreateTerminal,
  useGetTerminalStats,
  useListAdminTerminals,
  useUpdateTerminal,
  type AdminTerminal,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { TerminalMapPicker } from "@/components/terminal-map-picker"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Loader2, MapPinned, PlusCircle } from "lucide-react"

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

export default function Terminals() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const { data, isLoading, isError, refetch } = useListAdminTerminals({ query: { queryKey: getListAdminTerminalsQueryKey(), refetchInterval: 30_000 } })
  const stats = useGetTerminalStats({ days: STATS_DAYS })
  const createMutation = useCreateTerminal()
  const updateMutation = useUpdateTerminal()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<AdminTerminal | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)

  const terminals = data ?? []
  const isSaving = createMutation.isPending || updateMutation.isPending
  const patch = (changes: Partial<FormState>) => setForm((current) => ({ ...current, ...changes }))

  const lat = parseNumber(form.lat)
  const lon = parseNumber(form.lon)
  const radius = parseNumber(form.radiusM)

  const openCreate = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError(null)
    setDialogOpen(true)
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
        void queryClient.invalidateQueries({ queryKey: getListAdminTerminalsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: getGetTerminalStatsQueryKey({ days: STATS_DAYS }) })
        setDialogOpen(false)
        toast({ title: editing ? "Terminal updated" : "Terminal added" })
      },
      onError: (error: any) => setFormError(error?.data?.error ?? error?.message ?? "Could not save this terminal."),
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

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <MapPinned className="h-6 w-6 text-orange-500" /> Terminals
          </h1>
          <p className="text-sm text-muted-foreground">Trike terminals, their driver queues and how busy they are.</p>
        </div>
        <Button onClick={openCreate}>
          <PlusCircle className="mr-2 h-4 w-4" /> Add terminal
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : isError ? (
            <div className="p-8 text-center text-sm">
              <p className="text-destructive">Could not load terminals.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>Retry</Button>
            </div>
          ) : terminals.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">No terminals yet. Add the first one.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Waiting now</TableHead>
                  <TableHead>Walk-ups today</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {terminals.map((terminal) => (
                  <TableRow key={terminal.id} className="cursor-pointer" onClick={() => openEdit(terminal)}>
                    <TableCell className="font-medium">{terminal.name}</TableCell>
                    <TableCell>
                      <Badge variant={terminal.status === "open" ? "default" : "outline"}>
                        {terminal.status === "open" ? "Open" : "Closed"}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      <span className="font-medium">{terminal.waitingCount}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        E-Trike {terminal.waitingByClass.etrike} · C-Trike {terminal.waitingByClass.ctrike}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums">{walkUpsToday(terminal.id) ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Trips per terminal per day</CardTitle>
          <p className="text-sm text-muted-foreground">
            Completed trips booked from each terminal over the last {STATS_DAYS} days (Manila dates). Walk-ups are shown under the trips.
          </p>
        </CardHeader>
        <CardContent className="p-0">
          {stats.isLoading || isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : stats.isError ? (
            <div className="p-8 text-center text-sm">
              <p className="text-destructive">Could not load trip counts.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void stats.refetch()}>Retry</Button>
            </div>
          ) : terminals.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">No terminals yet. Add the first one.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  {terminals.map((terminal) => (
                    <TableHead key={terminal.id} className="text-right">{terminal.name}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {dates.map((date) => (
                  <TableRow key={date}>
                    <TableCell className="tabular-nums">{date}{date === today ? " (today)" : ""}</TableCell>
                    {terminals.map((terminal) => {
                      const cell = counts.get(`${date}|${terminal.id}`)
                      return (
                        <TableCell key={terminal.id} className="text-right tabular-nums">
                          <span className={cn(!cell?.trips && "text-muted-foreground")}>{cell?.trips ?? 0}</span>
                          {cell && cell.walkUps > 0 && (
                            <span className="block text-xs text-muted-foreground">+{cell.walkUps} walk-up{cell.walkUps === 1 ? "" : "s"}</span>
                          )}
                          {cell && cell.terminalPickups > 0 && (
                            <span className="block text-xs text-muted-foreground">{cell.terminalPickups} from terminal default</span>
                          )}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={(open) => !isSaving && setDialogOpen(open)}>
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
                <Label htmlFor="terminal-radius">Radius (m)</Label>
                <Input id="terminal-radius" inputMode="numeric" value={form.radiusM} onChange={(e) => patch({ radiusM: e.target.value })} />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="terminal-notes">Notes</Label>
              <Textarea id="terminal-notes" value={form.notes} maxLength={500} onChange={(e) => patch({ notes: e.target.value })} />
            </div>

            <label className="flex items-center gap-2 text-sm">
              <Switch checked={form.isOpen} onCheckedChange={(checked) => patch({ isOpen: checked })} />
              {form.isOpen ? "Open" : "Closed"}
            </label>
            {closingWithQueue && (
              <p className="text-sm text-amber-700">
                Closing this terminal removes the {editing!.waitingCount} waiting driver{editing!.waitingCount === 1 ? "" : "s"} from the queue and notifies them.
              </p>
            )}

            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={isSaving}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editing ? "Save changes" : "Add terminal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

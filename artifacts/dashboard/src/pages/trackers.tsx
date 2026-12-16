import { useEffect, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getListFleetVehiclesQueryKey,
  getListTrackerAlertsQueryKey,
  getListTrackersQueryKey,
  useAcknowledgeTrackerAlert,
  useListFleetVehicles,
  useListTrackerAlerts,
  useListTrackers,
  useRegisterTracker,
  type Tracker,
  type TrackerAlert,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import {
  ALERT_KIND_LABEL,
  CHIP_CLASSES,
  formatRelativeSeen,
  formatVoltage,
  trackerStatusChip,
  vehiclePositionUrl,
} from "@/lib/tracker-display"
import { cn, formatDate } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Skeleton } from "@/components/ui/skeleton"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ExternalLink, Loader2, PlusCircle, Radio } from "lucide-react"

function errorMessage(error: unknown, fallback: string): string {
  const e = error as { data?: { error?: string }; message?: string } | null
  return e?.data?.error ?? e?.message ?? fallback
}

function StatusChip({ tracker, now }: { tracker: Tracker; now: number }) {
  const chip = trackerStatusChip(tracker.status, tracker.lastSeenAt, now)
  return <Badge variant="outline" className={cn("font-medium", CHIP_CLASSES[chip.tone])}>{chip.label}</Badge>
}

export default function Trackers() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [showHistory, setShowHistory] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [vehicleId, setVehicleId] = useState("")
  const [imei, setImei] = useState("")
  const [label, setLabel] = useState("")
  const [formError, setFormError] = useState<string | null>(null)

  const trackersQuery = useListTrackers({
    query: { queryKey: getListTrackersQueryKey(), refetchInterval: 60_000, refetchIntervalInBackground: false },
  })
  const alertsParams = { status: showHistory ? ("all" as const) : ("open" as const) }
  const alertsQuery = useListTrackerAlerts(alertsParams, {
    query: {
      queryKey: getListTrackerAlertsQueryKey(alertsParams),
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
    },
  })
  const fleetParams = { withoutTracker: true }
  const fleetQuery = useListFleetVehicles(fleetParams, {
    query: { queryKey: getListFleetVehiclesQueryKey(fleetParams), enabled: dialogOpen },
  })
  const registerMutation = useRegisterTracker()
  const acknowledgeMutation = useAcknowledgeTrackerAlert()

  const trackers = trackersQuery.data?.trackers ?? []
  const alerts = alertsQuery.data?.alerts ?? []
  const now = Date.now()

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: getListTrackersQueryKey() })
    void queryClient.invalidateQueries({ queryKey: [getListFleetVehiclesQueryKey()[0]] })
    // Prefix key: refreshes the open list, the history list and the nav badge.
    void queryClient.invalidateQueries({ queryKey: [getListTrackerAlertsQueryKey()[0]] })
  }

  // Active vehicles with no active tracker (a vehicle can have one). A driver is optional.
  const vehicleOptions = useMemo(
    () =>
      (fleetQuery.data?.vehicles ?? [])
        .filter((v) => v.isActive && !v.hasActiveTracker)
        .map((v) => ({
          id: v.id,
          text: `${v.plateNumber} · ${v.vehicleType}${v.assignedDriverName ? ` · ${v.assignedDriverName}` : ""}`,
        })),
    [fleetQuery.data],
  )

  // After a 409 (or any refetch) the picked vehicle may have just got a tracker:
  // drop the selection once fresh data no longer lists it.
  useEffect(() => {
    if (
      vehicleId &&
      fleetQuery.data &&
      !fleetQuery.isFetching &&
      !vehicleOptions.some((v) => v.id === vehicleId)
    ) {
      setVehicleId("")
    }
  }, [vehicleId, vehicleOptions, fleetQuery.data, fleetQuery.isFetching])

  const openRegister = () => {
    setVehicleId("")
    setImei("")
    setLabel("")
    setFormError(null)
    setDialogOpen(true)
  }

  const handleRegister = () => {
    setFormError(null)
    if (!vehicleId) return setFormError("Pick a vehicle.")
    if (!/^[0-9]{15}$/.test(imei.trim())) return setFormError("The IMEI is 15 digits.")
    const trimmedLabel = label.trim()
    if (trimmedLabel !== "" && trimmedLabel.length < 2) return setFormError("The label needs at least 2 characters.")
    registerMutation.mutate(
      { data: { vehicleId, imei: imei.trim(), ...(trimmedLabel ? { label: trimmedLabel } : {}) } },
      {
        onSuccess: () => {
          refreshAll()
          setDialogOpen(false)
          toast({ title: "Tracker registered" })
        },
        onError: (error) => {
          // 409: the vehicle already has an active tracker, or the IMEI exists.
          if ((error as { status?: number }).status === 409) refreshAll()
          setFormError(errorMessage(error, "Could not register this tracker."))
        },
      },
    )
  }

  const handleAcknowledge = (alert: TrackerAlert) => {
    acknowledgeMutation.mutate(
      { id: alert.id },
      {
        onSuccess: () => {
          refreshAll()
          toast({ title: "Alert acknowledged" })
        },
        onError: (error) => {
          // 409: already closed, or another admin acknowledged it. Refetch to show the truth.
          if ((error as { status?: number }).status === 409) {
            refreshAll()
            toast({ title: "Alert already handled", description: errorMessage(error, "This alert changed."), variant: "destructive" })
          } else {
            toast({ title: "Could not acknowledge", description: errorMessage(error, "Try again."), variant: "destructive" })
          }
        },
      },
    )
  }

  const sortedAlerts = [...alerts].sort((a, b) => {
    const aOpen = a.endedAt === null ? 0 : 1
    const bOpen = b.endedAt === null ? 0 : 1
    return aOpen - bOpen || Date.parse(b.startedAt) - Date.parse(a.startedAt)
  })

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Radio className="h-6 w-6 text-orange-500" /> Trackers
          </h1>
          <p className="text-sm text-muted-foreground">Hard-wired GPS trackers on e-trikes. Silent and power-cut alerts appear here.</p>
        </div>
        <Button onClick={openRegister}>
          <PlusCircle className="mr-2 h-4 w-4" /> Register tracker
        </Button>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Alerts</CardTitle>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={showHistory} onCheckedChange={setShowHistory} />
            Show history
          </label>
        </CardHeader>
        <CardContent className="p-0">
          {alertsQuery.isLoading ? (
            <div className="space-y-2 p-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
          ) : alertsQuery.isError ? (
            <div className="p-6 text-center text-sm">
              <p className="text-destructive">Could not load alerts.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void alertsQuery.refetch()}>Retry</Button>
            </div>
          ) : sortedAlerts.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">{showHistory ? "No tracker alerts yet." : "No open alerts."}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Vehicle</TableHead>
                  <TableHead>Alert</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedAlerts.map((alert) => {
                  const isOpen = alert.endedAt === null
                  return (
                    <TableRow key={alert.id}>
                      <TableCell className="font-medium">
                        {alert.plateNumber}
                        <div className="text-xs font-normal text-muted-foreground">{alert.deviceLabel ?? alert.externalId}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cn(CHIP_CLASSES.red)}>{ALERT_KIND_LABEL[alert.kind]}</Badge>
                      </TableCell>
                      <TableCell>{formatDate(alert.startedAt)}</TableCell>
                      <TableCell className="text-sm">
                        {isOpen ? "Open" : `Closed ${formatDate(alert.endedAt as string)}`}
                        {alert.acknowledgedAt && (
                          <div className="text-xs text-muted-foreground">Acknowledged by {alert.acknowledgedByName ?? "an admin"}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {isOpen && !alert.acknowledgedAt && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={acknowledgeMutation.isPending}
                            onClick={() => handleAcknowledge(alert)}
                          >
                            Acknowledge
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {trackersQuery.isLoading ? (
            <div className="space-y-2 p-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
          ) : trackersQuery.isError ? (
            <div className="p-8 text-center text-sm">
              <p className="text-destructive">Could not load trackers.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void trackersQuery.refetch()}>Retry</Button>
            </div>
          ) : trackers.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">No trackers registered yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Plate</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead>IMEI</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Voltage</TableHead>
                  <TableHead>Map</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trackers.map((tracker) => {
                  const mapUrl = vehiclePositionUrl(tracker.currentLat, tracker.currentLon)
                  return (
                    <TableRow key={tracker.id}>
                      <TableCell className="font-medium">{tracker.plateNumber}</TableCell>
                      <TableCell>{tracker.label ?? tracker.vehicleLabel ?? "—"}</TableCell>
                      <TableCell className="tabular-nums">{tracker.externalId}</TableCell>
                      <TableCell><StatusChip tracker={tracker} now={now} /></TableCell>
                      <TableCell>{formatRelativeSeen(tracker.lastSeenAt, now)}</TableCell>
                      <TableCell className="tabular-nums">{formatVoltage(tracker.lastExternalVoltage)}</TableCell>
                      <TableCell>
                        {mapUrl ? (
                          <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
                            View on map <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-sm text-muted-foreground">No position</span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={(open) => !registerMutation.isPending && setDialogOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Register tracker</DialogTitle>
            <DialogDescription>Link a GPS tracker (by IMEI) to a vehicle. A vehicle can have one active tracker.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Vehicle</Label>
              <Select value={vehicleId} onValueChange={setVehicleId}>
                <SelectTrigger><SelectValue placeholder={fleetQuery.isLoading ? "Loading vehicles..." : vehicleOptions.length ? "Pick a vehicle" : "No vehicles without a tracker"} /></SelectTrigger>
                <SelectContent>
                  {vehicleOptions.map((v) => <SelectItem key={v.id} value={v.id}>{v.text}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tracker-imei">IMEI</Label>
              <Input id="tracker-imei" inputMode="numeric" maxLength={15} value={imei} onChange={(e) => setImei(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tracker-label">Label (optional)</Label>
              <Input id="tracker-label" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={registerMutation.isPending}>Cancel</Button>
            <Button onClick={handleRegister} disabled={registerMutation.isPending}>
              {registerMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Register
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

import { useEffect, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getListFleetVehiclesQueryKey,
  getListTrackerAlertsQueryKey,
  getListTrackersQueryKey,
  registerTracker,
  useAcknowledgeTrackerAlert,
  useListFleetVehicles,
  useListTrackerAlerts,
  useListTrackers,
  useRegisterTracker,
  type Tracker,
  type TrackerAlert,
} from "@workspace/api-client-react"
import { useDoubleClickGuard } from "@/hooks/use-double-click-guard"
import { useListState } from "@/hooks/use-list-state"
import { useToast } from "@/hooks/use-toast"
import {
  ALERT_KIND_LABEL,
  formatRelativeSeen,
  formatVoltage,
  trackerStatusChip,
  vehiclePositionUrl,
} from "@/lib/tracker-display"
import { dateTime } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { failedTitle, givesUp, requestErrorText } from "@/lib/request-error"
import { askWaitsAgain } from "@/lib/waits-query"
import { vehicleKind } from "@/lib/vehicle-icon"
import { VehicleIcon } from "@/components/vehicle-icon"
import { toneFromChip, type StatusTone } from "@/lib/status-display"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { CountBadge } from "@/components/count-badge"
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
import { BellOff, ExternalLink, Loader2, PlusCircle, Radio } from "lucide-react"

const ALERT_COLUMNS = 5
const TRACKER_COLUMNS = 7

function StatusChip({ tracker, now }: { tracker: Tracker; now: number }) {
  const chip = trackerStatusChip(tracker.status, tracker.lastSeenAt, now)
  return <ToneBadge tone={toneFromChip(chip.tone)} dot>{chip.label}</ToneBadge>
}

/** Open and not yet acknowledged = act now; acknowledged = being handled; closed = history. */
function alertTone(alert: TrackerAlert): StatusTone {
  if (alert.endedAt !== null) return "neutral"
  return alert.acknowledgedAt ? "warning" : "danger"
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
  const registerMutation = useRegisterTracker({
    mutation: { mutationFn: givesUp(({ data }, options) => registerTracker(data, options)) },
  })

  const trackers = trackersQuery.data?.trackers ?? []
  const alerts = alertsQuery.data?.alerts ?? []
  const trackersState = loadState(trackersQuery)
  const alertsState = useListState(alertsQuery, {
    part: "trackers",
    counted: alertsQuery.data?.unacknowledgedOpenCount ?? null,
    shown: alerts.length,
  })
  const now = Date.now()

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: getListTrackersQueryKey() })
    void queryClient.invalidateQueries({ queryKey: [getListFleetVehiclesQueryKey()[0]] })
    // Prefix key: refreshes the open list and the history list.
    void queryClient.invalidateQueries({ queryKey: [getListTrackerAlertsQueryKey()[0]] })
  }

  const acknowledgeMutation = useAcknowledgeTrackerAlert({
    mutation: {
      // Also after an error: somebody else was faster, or it is saved all the same.
      onSettled: () => {
        refreshAll()
        askWaitsAgain(queryClient)
      },
    },
  })

  // Active vehicles with no active tracker (a vehicle can have one). A driver is optional.
  const vehicleOptions = useMemo(
    () =>
      (fleetQuery.data?.vehicles ?? [])
        .filter((v) => v.isActive && !v.hasActiveTracker)
        .map((v) => ({
          id: v.id,
          kind: vehicleKind(v.vehicleType),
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
          setFormError(requestErrorText(error))
        },
      },
    )
  }

  const handleAcknowledge = (alert: TrackerAlert) => {
    acknowledgeMutation.mutate(
      { id: alert.id },
      {
        onSuccess: () => {
          toast({ title: "Alert acknowledged", description: alert.plateNumber })
        },
        onError: (error) => {
          // 409: already closed, or another admin acknowledged it.
          if ((error as { status?: number }).status === 409) {
            toast({ title: "Alert already handled", description: requestErrorText(error), variant: "destructive" })
          } else {
            toast({
              title: failedTitle(error, "Could not acknowledge", "the alert was acknowledged"),
              description: requestErrorText(error),
              variant: "destructive",
            })
          }
        },
      },
    )
  }

  /** First what nobody has acknowledged, then what somebody takes care of, then what is over. */
  const rank = ({ endedAt, acknowledgedAt }: TrackerAlert) => (endedAt !== null ? 2 : acknowledgedAt ? 1 : 0)
  const sortedAlerts = [...alerts].sort(
    (a, b) => rank(a) - rank(b) || Date.parse(b.startedAt) - Date.parse(a.startedAt),
  )

  // An acknowledged alert moves down, and the next one comes up with a button at the same place.
  const guard = useDoubleClickGuard(sortedAlerts.map(({ id }) => id).join())

  const openUnacknowledged = alerts.filter((alert) => alert.endedAt === null && !alert.acknowledgedAt).length

  return (
    <div className="space-y-6">
      <PageHeader
        title="Trackers"
        icon={Radio}
        description="GPS trackers built into the e-trikes. An alert appears here when one is silent or has no power."
        meta={["Refreshes every minute"]}
        actions={
          <Button onClick={openRegister}>
            <PlusCircle className="mr-2 h-4 w-4" aria-hidden="true" /> Register tracker
          </Button>
        }
      />

      <SectionCard
        title={
          <span className="inline-flex items-center gap-2">
            {showHistory ? "Alerts (open and closed)" : "Open alerts"}
            {openUnacknowledged > 0 && (
              <CountBadge
                count={openUnacknowledged}
                tone="danger"
                label={(text) => `${text} not acknowledged`}
              />
            )}
          </span>
        }
        description="Open alerts that nobody has acknowledged come first."
        flush
        actions={
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={showHistory} onCheckedChange={setShowHistory} />
            Show history
          </label>
        }
      >
        {alertsState !== "failed" && <NotUpToDate query={alertsQuery} className="m-4" />}
        <Table className="min-w-[680px]" {...guard}>
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Vehicle</TableHead>
              <TableHead scope="col">Alert</TableHead>
              <TableHead scope="col">Started</TableHead>
              <TableHead scope="col">State</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {alertsState === "loading" ? (
              <TableSkeletonRows columns={ALERT_COLUMNS} rows={2} label="Loading tracker alerts" />
            ) : alertsState === "failed" ? (
              <TableStateRow colSpan={ALERT_COLUMNS}>
                <ErrorState
                  className="m-4"
                  title="Tracker alerts could not be loaded"
                  message="An empty list here would not mean there are no alerts. Try again before relying on it."
                  onRetry={() => alertsQuery.refetch()}
                  retrying={alertsQuery.isFetching}
                />
              </TableStateRow>
            ) : sortedAlerts.length === 0 ? (
              <TableStateRow colSpan={ALERT_COLUMNS}>
                <EmptyState
                  compact
                  icon={BellOff}
                  title={showHistory ? "No tracker alerts yet" : "No open alerts"}
                  description={showHistory ? undefined : "No silent or power-cut alert is open. Turn on Show history to see past alerts."}
                />
              </TableStateRow>
            ) : (
              sortedAlerts.map((alert) => {
                const isOpen = alert.endedAt === null
                const tone = alertTone(alert)
                return (
                  <TableRow key={alert.id} className={tone === "danger" ? "bg-destructive/5 hover:bg-destructive/10" : undefined}>
                    <TableCell className="font-medium">
                      {alert.plateNumber}
                      <div className="text-xs font-normal text-muted-foreground">{alert.deviceLabel ?? alert.externalId}</div>
                    </TableCell>
                    <TableCell>
                      <ToneBadge tone={tone}>{ALERT_KIND_LABEL[alert.kind]}</ToneBadge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm tabular-nums">{dateTime(alert.startedAt)}</TableCell>
                    <TableCell className="text-sm">
                      {isOpen ? (
                        <span className="font-medium">{alert.acknowledgedAt ? "Open, being handled" : "Open"}</span>
                      ) : (
                        <span className="text-muted-foreground">Closed {dateTime(alert.endedAt)}</span>
                      )}
                      {alert.acknowledgedAt && (
                        <div className="text-xs text-muted-foreground">Acknowledged by {alert.acknowledgedByName ?? "an admin"}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {isOpen && !alert.acknowledgedAt && (
                        <Button
                          size="sm"
                          className="h-11 sm:h-9"
                          disabled={acknowledgeMutation.isPending}
                          onClick={() => handleAcknowledge(alert)}
                          aria-label={`Acknowledge ${ALERT_KIND_LABEL[alert.kind].toLowerCase()} alert for ${alert.plateNumber}`}
                        >
                          Acknowledge
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </SectionCard>

      <SectionCard
        title="Registered trackers"
        description="The status comes from the last time each tracker sent something."
        flush
        footer={
          trackers.length > 0
            ? `${trackers.length} tracker${trackers.length === 1 ? "" : "s"}`
            : undefined
        }
      >
        <NotUpToDate query={trackersQuery} className="m-4" />
        <Table className="min-w-[820px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Plate</TableHead>
              <TableHead scope="col">Label</TableHead>
              <TableHead scope="col">IMEI</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">Last seen</TableHead>
              <TableHead scope="col" className="text-right">Voltage</TableHead>
              <TableHead scope="col">Map</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {trackersState === "loading" ? (
              <TableSkeletonRows columns={TRACKER_COLUMNS} rows={3} label="Loading trackers" />
            ) : trackersState === "failed" ? (
              <TableStateRow colSpan={TRACKER_COLUMNS}>
                <ErrorState
                  className="m-4"
                  title="Trackers could not be loaded"
                  onRetry={() => trackersQuery.refetch()}
                  retrying={trackersQuery.isFetching}
                />
              </TableStateRow>
            ) : trackers.length === 0 ? (
              <TableStateRow colSpan={TRACKER_COLUMNS}>
                <EmptyState
                  compact
                  icon={Radio}
                  title="No trackers registered yet"
                  description="Register a tracker by its IMEI to link it to a vehicle."
                  action={
                    <Button variant="outline" size="sm" onClick={openRegister}>
                      <PlusCircle className="mr-2 h-4 w-4" aria-hidden="true" /> Register tracker
                    </Button>
                  }
                />
              </TableStateRow>
            ) : (
              trackers.map((tracker) => {
                const mapUrl = vehiclePositionUrl(tracker.currentLat, tracker.currentLon)
                return (
                  <TableRow key={tracker.id}>
                    <TableCell className="font-medium">{tracker.plateNumber}</TableCell>
                    <TableCell>{tracker.label ?? tracker.vehicleLabel ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">{tracker.externalId}</TableCell>
                    <TableCell><StatusChip tracker={tracker} now={now} /></TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{formatRelativeSeen(tracker.lastSeenAt, now)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatVoltage(tracker.lastExternalVoltage)}</TableCell>
                    <TableCell>
                      {mapUrl ? (
                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-medium text-primary-strong underline-offset-2 hover:underline"
                        >
                          View on map <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          <span className="sr-only">for {tracker.plateNumber} (opens in a new tab)</span>
                        </a>
                      ) : (
                        <span className="text-sm text-muted-foreground">No position</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </SectionCard>

      <Dialog open={dialogOpen} onOpenChange={(open) => !registerMutation.isPending && setDialogOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Register tracker</DialogTitle>
            <DialogDescription>Link a GPS tracker (by IMEI) to a vehicle. A vehicle can have one active tracker.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="tracker-vehicle">Vehicle</Label>
              <Select value={vehicleId} onValueChange={setVehicleId}>
                <SelectTrigger id="tracker-vehicle"><SelectValue
                  placeholder={
                    fleetQuery.isLoading ? "Loading vehicles…"
                      : !fleetQuery.data ? "The vehicles could not be loaded"
                      : vehicleOptions.length ? "Pick a vehicle"
                      : "No vehicles without a tracker"
                  }
                /></SelectTrigger>
                <SelectContent>
                  {vehicleOptions.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <VehicleIcon kind={v.kind} className="h-4 w-4 shrink-0" />
                        <span className="truncate">{v.text}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tracker-imei">IMEI</Label>
              <Input id="tracker-imei" inputMode="numeric" maxLength={15} value={imei} aria-describedby="tracker-imei-help" className="font-mono tabular-nums" onChange={(e) => setImei(e.target.value.replace(/\D/g, ""))} />
              <p id="tracker-imei-help" className="text-xs text-muted-foreground">15 digits, printed on the tracker. {imei.length}/15</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tracker-label">Label (optional)</Label>
              <Input id="tracker-label" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            {formError && (
              <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive-strong">
                {formError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={registerMutation.isPending}>Cancel</Button>
            <Button onClick={handleRegister} disabled={registerMutation.isPending}>
              {registerMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Register
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

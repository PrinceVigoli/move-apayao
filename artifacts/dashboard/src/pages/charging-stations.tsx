import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  createChargingStation,
  getListAdminChargingStationsQueryKey,
  updateChargingStation,
  useCreateChargingStation,
  useListAdminChargingStations,
  useUpdateChargingStation,
  type ChargingStation,
  type DriverServiceClass,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { dateTime } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { readAgain } from "@/lib/change-loaded"
import { givesUp, isListFromBefore, maybeSaved, NEW_NOT_SURE, requestErrorText } from "@/lib/request-error"
import { SERVICE_CLASS_LABEL } from "@/lib/service-class"
import { StationMapPicker } from "@/components/station-map-picker"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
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
import { BatteryCharging, Loader2, Pencil } from "lucide-react"

const COLUMN_COUNT = 7

const SERVICE_CLASSES: Array<{ value: DriverServiceClass; label: string }> = (
  ["ejeep", "ctrike", "etrike"] as const
).map((value) => ({ value, label: SERVICE_CLASS_LABEL[value] }))

interface FormState {
  name: string
  serves: DriverServiceClass[]
  lat: string
  lon: string
  chargerType: string
  spots: string
  openingHours: string
  contactName: string
  contactPhone: string
  notes: string
  isActive: boolean
}

const EMPTY_FORM: FormState = {
  name: "",
  serves: [],
  lat: "",
  lon: "",
  chargerType: "",
  spots: "",
  openingHours: "",
  contactName: "",
  contactPhone: "",
  notes: "",
  isActive: true,
}

function formFromStation(station: ChargingStation): FormState {
  return {
    name: station.name,
    serves: station.serves,
    lat: String(station.lat),
    lon: String(station.lon),
    chargerType: station.chargerType ?? "",
    spots: station.spots === null ? "" : String(station.spots),
    openingHours: station.openingHours ?? "",
    contactName: station.contactName ?? "",
    contactPhone: station.contactPhone ?? "",
    notes: station.notes ?? "",
    isActive: station.isActive,
  }
}

function parseCoord(value: string): number | null {
  if (value.trim() === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const emptyToNull = (value: string) => (value.trim() === "" ? null : value.trim())

/** The answer for a new one got lost. Nobody presses again before the look in the list. */
const NOT_SURE = `It is not sure that the station was saved. ${NEW_NOT_SURE}`

export default function ChargingStations() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const list = useListAdminChargingStations()
  const { data, isFetching, refetch } = list
  const state = loadState(list)
  const createMutation = useCreateChargingStation({
    mutation: { mutationFn: givesUp(({ data }, options) => createChargingStation(data, options)) },
  })
  const updateMutation = useUpdateChargingStation({
    mutation: { mutationFn: givesUp(({ id, data }, options) => updateChargingStation(id, data, options)) },
  })

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ChargingStation | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  // A new one whose answer got lost: under which name it was sent, from when the list was, and what stands in the form by now.
  const [unsure, setUnsure] = useState<{ name: string; listFrom: number; form: FormState } | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const stations = data ?? []
  const isSaving = createMutation.isPending || updateMutation.isPending

  const patch = (changes: Partial<FormState>) => setForm((current) => ({ ...current, ...changes }))

  const openCreate = () => {
    setEditing(null)
    // Is it in the list, then it was saved. Else nobody types it twice.
    const isSaved = stations.some((station) => station.name === unsure?.name)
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

  const openEdit = (station: ChargingStation) => {
    setEditing(station)
    setForm(formFromStation(station))
    setFormError(null)
    setDialogOpen(true)
  }

  const toggleServes = (value: DriverServiceClass, checked: boolean) =>
    patch({
      serves: checked
        ? SERVICE_CLASSES.map((c) => c.value).filter((v) => v === value || form.serves.includes(v))
        : form.serves.filter((v) => v !== value),
    })

  const lat = parseCoord(form.lat)
  const lon = parseCoord(form.lon)

  const handleSave = () => {
    setFormError(null)
    if (form.name.trim() === "") return setFormError("Enter a station name.")
    if (form.serves.length === 0) return setFormError("Pick at least one service class.")
    if (lat === null || lon === null) return setFormError("Pin the station on the map or enter latitude and longitude.")
    let spots: number | null = null
    if (form.spots.trim() !== "") {
      spots = Number(form.spots)
      if (!Number.isInteger(spots) || spots < 1 || spots > 100) return setFormError("Spots must be a whole number from 1 to 100.")
    }

    const body = {
      name: form.name.trim(),
      lat,
      lon,
      serves: form.serves,
      chargerType: emptyToNull(form.chargerType),
      spots,
      openingHours: emptyToNull(form.openingHours),
      contactName: emptyToNull(form.contactName),
      contactPhone: emptyToNull(form.contactPhone),
      notes: emptyToNull(form.notes),
      isActive: form.isActive,
    }
    const callbacks = {
      onSuccess: () => {
        readAgain(queryClient, { queryKey: getListAdminChargingStationsQueryKey() })
        if (!editing) setUnsure(null)
        setDialogOpen(false)
        toast({ title: editing ? "Station updated" : "Station added" })
      },
      onError: (error: unknown) => {
        if (editing || !maybeSaved(error)) return setFormError(requestErrorText(error))
        // Pressed again, a new one that was saved after all would be made twice.
        readAgain(queryClient, { queryKey: getListAdminChargingStationsQueryKey() })
        setUnsure({ name: body.name, listFrom: queryClient.getQueryState(getListAdminChargingStationsQueryKey())?.dataUpdatedAt ?? 0, form })
        setFormError(NOT_SURE)
      },
    }
    if (editing) updateMutation.mutate({ id: editing.id, data: body }, callbacks)
    else createMutation.mutate({ data: body }, callbacks)
  }

  const activeCount = stations.filter((station) => station.isActive).length

  const waits = isListFromBefore(unsure?.listFrom, list)
  const newButton = (small = false) => (
    <NewButton variant={small ? "outline" : "default"} size={small ? "sm" : "default"} onClick={openCreate} waits={waits}>
      Add station
    </NewButton>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Charging stations"
        icon={BatteryCharging}
        description="Pin where E-jeep and trike drivers can charge."
        actions={newButton()}
      />

      <SectionCard
        title="Stations"
        description="Drivers see only active stations in their app. Use Edit to change a station or turn it off."
        flush
        footer={
          stations.length > 0
            ? `${stations.length} station${stations.length === 1 ? "" : "s"}, ${activeCount} active`
            : undefined
        }
      >
        <NotUpToDate query={list} className="m-4" />
        <Table className="min-w-[860px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col">Serves</TableHead>
              <TableHead scope="col">Location</TableHead>
              <TableHead scope="col">Hours</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">Updated</TableHead>
              <TableHead scope="col" className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} rows={3} label="Loading charging stations" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Charging stations could not be loaded"
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : stations.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={BatteryCharging}
                  title="No charging stations yet"
                  description="Add the first station so drivers know where to charge."
                  action={newButton(true)}
                />
              </TableStateRow>
            ) : (
              stations.map((station) => (
                <TableRow key={station.id}>
                  <TableCell className="font-medium">{station.name}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {SERVICE_CLASSES.filter((c) => station.serves.includes(c.value)).map((c) => (
                        <ToneBadge key={c.value} tone="neutral">{c.label}</ToneBadge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {station.lat.toFixed(5)}, {station.lon.toFixed(5)}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">{station.openingHours ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell>
                    <StatusBadge domain="facility" status={station.isActive ? "active" : "inactive"} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">{dateTime(station.updatedAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEdit(station)}
                      aria-label={`Edit ${station.name}`}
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

      <Dialog open={dialogOpen} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit charging station" : "Add charging station"}</DialogTitle>
            <DialogDescription>Click the map to place the pin, or type the coordinates.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="station-name">Name</Label>
              <Input id="station-name" value={form.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium leading-none">Serves</legend>
              <div className="flex flex-wrap gap-4 pt-1">
                {SERVICE_CLASSES.map((c) => (
                  <label key={c.value} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.serves.includes(c.value)}
                      onCheckedChange={(checked) => toggleServes(c.value, checked === true)}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <StationMapPicker
              lat={lat}
              lon={lon}
              onChange={(newLat, newLon) => patch({ lat: newLat.toFixed(6), lon: newLon.toFixed(6) })}
            />

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="station-lat">Latitude</Label>
                <Input id="station-lat" inputMode="decimal" value={form.lat} onChange={(e) => patch({ lat: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="station-lon">Longitude</Label>
                <Input id="station-lon" inputMode="decimal" value={form.lon} onChange={(e) => patch({ lon: e.target.value })} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="station-charger">Charger type</Label>
                <Input id="station-charger" value={form.chargerType} maxLength={200} onChange={(e) => patch({ chargerType: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="station-spots">Spots <span className="font-normal text-muted-foreground">(1–100, optional)</span></Label>
                <Input id="station-spots" inputMode="numeric" value={form.spots} onChange={(e) => patch({ spots: e.target.value })} />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="station-hours">Opening hours</Label>
              <Input id="station-hours" value={form.openingHours} maxLength={200} onChange={(e) => patch({ openingHours: e.target.value })} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="station-contact">Contact name</Label>
                <Input id="station-contact" value={form.contactName} maxLength={200} onChange={(e) => patch({ contactName: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="station-phone">Contact phone</Label>
                <Input id="station-phone" value={form.contactPhone} maxLength={200} onChange={(e) => patch({ contactPhone: e.target.value })} />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="station-notes">Notes</Label>
              <Textarea id="station-notes" value={form.notes} maxLength={200} onChange={(e) => patch({ notes: e.target.value })} />
            </div>

            <label className="flex items-center gap-3 rounded-lg border bg-surface-sunken p-3 text-sm">
              <Switch checked={form.isActive} onCheckedChange={(checked) => patch({ isActive: checked })} />
              <span>
                <span className="font-medium">Active</span>
                <span className="block text-xs text-muted-foreground">Drivers only see active stations.</span>
              </span>
            </label>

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
              {editing ? "Save changes" : "Add station"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

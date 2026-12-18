import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getListAdminChargingStationsQueryKey,
  useCreateChargingStation,
  useListAdminChargingStations,
  useUpdateChargingStation,
  type ChargingStation,
  type DriverServiceClass,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { formatDate } from "@/lib/utils"
import { StationMapPicker } from "@/components/station-map-picker"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { BatteryCharging, Loader2, PlusCircle } from "lucide-react"

const SERVICE_CLASSES: Array<{ value: DriverServiceClass; label: string }> = [
  { value: "ejeep", label: "E-Jeep" },
  { value: "ctrike", label: "C-Trike" },
  { value: "etrike", label: "E-Trike" },
]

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

export default function ChargingStations() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const { data, isLoading, isError, refetch } = useListAdminChargingStations()
  const createMutation = useCreateChargingStation()
  const updateMutation = useUpdateChargingStation()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ChargingStation | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)

  const stations = data ?? []
  const isSaving = createMutation.isPending || updateMutation.isPending

  const patch = (changes: Partial<FormState>) => setForm((current) => ({ ...current, ...changes }))

  const openCreate = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError(null)
    setDialogOpen(true)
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
        void queryClient.invalidateQueries({ queryKey: getListAdminChargingStationsQueryKey() })
        setDialogOpen(false)
        toast({ title: editing ? "Station updated" : "Station added" })
      },
      onError: (error: any) =>
        setFormError(error?.data?.error ?? error?.message ?? "Could not save this station."),
    }
    if (editing) updateMutation.mutate({ id: editing.id, data: body }, callbacks)
    else createMutation.mutate({ data: body }, callbacks)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <BatteryCharging className="h-6 w-6 text-orange-500" /> Charging stations
          </h1>
          <p className="text-sm text-muted-foreground">Pin where E-Jeep and trike drivers can charge.</p>
        </div>
        <Button onClick={openCreate}>
          <PlusCircle className="mr-2 h-4 w-4" /> Add station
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
              <p className="text-destructive">Could not load charging stations.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>Retry</Button>
            </div>
          ) : stations.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">No charging stations yet. Add the first one.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Serves</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Hours</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stations.map((station) => (
                  <TableRow key={station.id} className="cursor-pointer" onClick={() => openEdit(station)}>
                    <TableCell className="font-medium">{station.name}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {SERVICE_CLASSES.filter((c) => station.serves.includes(c.value)).map((c) => (
                          <Badge key={c.value} variant="secondary">{c.label}</Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums">{station.lat.toFixed(5)}, {station.lon.toFixed(5)}</TableCell>
                    <TableCell>{station.openingHours ?? "—"}</TableCell>
                    <TableCell>
                      <Badge variant={station.isActive ? "default" : "outline"}>{station.isActive ? "Active" : "Off"}</Badge>
                    </TableCell>
                    <TableCell>{formatDate(station.updatedAt)}</TableCell>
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
            <DialogTitle>{editing ? "Edit charging station" : "Add charging station"}</DialogTitle>
            <DialogDescription>Click the map to place the pin, or type the coordinates.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="station-name">Name</Label>
              <Input id="station-name" value={form.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} />
            </div>

            <div className="space-y-2">
              <Label>Serves</Label>
              <div className="flex flex-wrap gap-4">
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
            </div>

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
                <Label htmlFor="station-spots">Spots</Label>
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

            <label className="flex items-center gap-2 text-sm">
              <Switch checked={form.isActive} onCheckedChange={(checked) => patch({ isActive: checked })} />
              Active
            </label>

            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={isSaving}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editing ? "Save changes" : "Add station"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

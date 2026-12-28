import { PlaceKind, type Municipality, type PlacesArea } from "@workspace/api-client-react"
import { MapPin } from "lucide-react"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import { KIND_LABEL, formPin, isOutside, pinText, type PlaceForm } from "@/lib/places"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

interface FormProps {
  form: PlaceForm
  /** The town of a municipal admin; null when the admin chooses one. */
  ownTown: Municipality | null
  area: PlacesArea
  onChange: (change: Partial<PlaceForm>) => void
  onSave: () => void
  onCancel: () => void
}

/** The form for one place. No hooks, so tests can press Save without a browser. */
export function PlaceFormPanel({ form, ownTown, area, onChange, onSave, onCancel }: FormProps) {
  const pin = formPin(form)
  const text = (field: "name" | "otherNames" | "lat" | "lon") => ({
    value: form[field],
    readOnly: form.saving,
    autoComplete: "off",
    className: "text-base md:text-sm",
    onChange: (event: { target: { value: string } }) => onChange({ [field]: event.target.value }),
  })
  return (
    <form
      noValidate
      aria-labelledby="place-form-title"
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        if (!form.saving) onSave()
      }}
    >
      <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="space-y-1">
          <h2 id="place-form-title" tabIndex={-1} className="text-base font-semibold tracking-tight outline-none">
            {form.place ? "Change a place" : "Add a place"}
          </h2>
          <p className="text-xs text-muted-foreground">
            Everybody can see this list. No private homes, nothing copied from Google.
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="place-name">Name</Label>
          <Input id="place-name" {...text("name")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="place-other-names">
            Other names people use <span className="font-normal text-muted-foreground">(not needed, comma between two)</span>
          </Label>
          <Input id="place-other-names" {...text("otherNames")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="place-kind">Kind</Label>
          <Select value={form.kind} disabled={form.saving} onValueChange={(kind) => onChange({ kind: kind as PlaceKind })}>
            <SelectTrigger id="place-kind">
              <SelectValue placeholder="Choose a kind" />
            </SelectTrigger>
            <SelectContent>
              {Object.values(PlaceKind).map((kind) => (
                <SelectItem key={kind} value={kind}>{KIND_LABEL[kind]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {ownTown ? (
          <div className="grid gap-1.5 text-sm">
            <p className="font-medium leading-none">Town</p>
            <p>{ownTown}</p>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="place-town">Town</Label>
            <Select value={form.town} disabled={form.saving} onValueChange={(town) => onChange({ town: town as Municipality })}>
              <SelectTrigger id="place-town">
                <SelectValue placeholder="Choose a town" />
              </SelectTrigger>
              <SelectContent>
                {MUNICIPALITY_OPTIONS.map((town) => (
                  <SelectItem key={town} value={town}>{town}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words tabular-nums">{pinText(form)}</span>
            <Button
              type="button"
              variant="link"
              className="shrink-0 px-1 text-primary-strong underline"
              aria-expanded={form.typing}
              onClick={() => onChange({ typing: !form.typing })}
            >
              Type it<span className="sr-only">: latitude and longitude</span>
            </Button>
          </div>
          {form.typing && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="grid gap-1.5">
                <Label htmlFor="place-lat">Latitude</Label>
                <Input id="place-lat" inputMode="decimal" placeholder="18.32412" {...text("lat")} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="place-lon">Longitude</Label>
                <Input id="place-lon" inputMode="decimal" placeholder="121.37098" {...text("lon")} />
              </div>
            </div>
          )}
          {pin && isOutside(pin, area) && (
            <p role="status" className="pt-1 text-sm font-medium text-warning">Passengers can't book there yet</p>
          )}
        </div>
        <div className="relative flex items-center gap-3 rounded-lg border bg-surface-sunken p-3">
          <Switch
            id="place-shown"
            checked={form.shown}
            disabled={form.saving}
            aria-describedby="place-shown-note"
            onCheckedChange={(shown) => onChange({ shown })}
          />
          <div className="min-w-0 flex-1">
            {/* The label covers the whole box: the switch alone is too small for a finger. */}
            <Label htmlFor="place-shown" className="cursor-pointer font-semibold after:absolute after:inset-0">Shown in the app</Label>
            <p id="place-shown-note" className="pt-1 text-xs text-muted-foreground">Switch off to hide a place. Nothing is lost.</p>
          </div>
        </div>
      </div>
      <div className="space-y-3 border-t p-4">
        {form.error && (
          <p role="alert" className="text-sm text-destructive-strong">{form.error}</p>
        )}
        {/* Not `disabled` while saving: a button that is switched off loses the keyboard focus. */}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" aria-disabled={form.saving || undefined} onClick={() => { if (!form.saving) onCancel() }}>
            Cancel
          </Button>
          <Button type="submit" aria-disabled={form.saving || undefined}>
            {form.saving ? "Saving…" : form.place ? "Save changes" : "Add place"}
          </Button>
        </div>
      </div>
    </form>
  )
}

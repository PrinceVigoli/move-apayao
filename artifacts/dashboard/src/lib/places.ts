/**
 * The "Places" page's rules and words. Pure. The server decides which names,
 * towns and positions it takes; the page shows its sentence in the form.
 */
import type { Municipality, Place, PlaceBody, PlaceKind, PlacesArea, PlacesResponse } from "@workspace/api-client-react"
import { parsePinInput, type Pin } from "./ejeep-stops"
import { maybeSaved } from "./request-error"
import type { MapPin, PinTone } from "./places-map"

export const LEAVE_MESSAGE = "You have a place that is not saved. Leave this page and lose it?"
export const SAVE_FAILED_TEXT = "The place could not be saved. Check your connection and try again."

export const KIND_LABEL: Record<PlaceKind, string> = {
  barangay: "Barangay",
  school: "School",
  health: "Hospital or clinic",
  office: "Office",
  church: "Church",
  market: "Market",
  store: "Store",
  fuel: "Fuel station",
  terminal: "Terminal",
  landmark: "Landmark",
  other: "Other",
}

export interface PlaceFilter {
  search: string
  town: Municipality | "all"
  kind: PlaceKind | "all"
}

export const NO_FILTER: PlaceFilter = { search: "", town: "all", kind: "all" }

/** Small letters without accents: "Doña" is found by "dona". */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

export function filterPlaces(places: Place[], { search, town, kind }: PlaceFilter): Place[] {
  const words = plain(search).split(/\s+/)
  return places.filter((place) => {
    if (town !== "all" && place.municipality !== town) return false
    if (kind !== "all" && place.kind !== kind) return false
    const text = plain([place.name, ...place.otherNames, placeLine(place)].join(" "))
    return words.every((word) => text.includes(word))
  })
}

/** Why passengers don't see a place; null when they do. */
export function unseenBecause({ shown, inServiceArea }: Place): "hidden" | "outside the area" | null {
  if (!shown) return "hidden"
  return inServiceArea ? null : "outside the area"
}

/** "School · Flora", and why passengers don't see the place. */
export function placeLine(place: Place): string {
  return [KIND_LABEL[place.kind], place.municipality, unseenBecause(place)].filter(Boolean).join(" · ")
}

export function placeTone({ kind, shown }: Place): PinTone {
  if (!shown) return "hidden"
  return kind === "barangay" || kind === "school" ? kind : "other"
}

export function placePins(places: Place[]): MapPin[] {
  return places.map((place) => ({ id: String(place.id), lat: place.lat, lon: place.lon, tone: placeTone(place) }))
}

/** What stands in the form, apart from the list: reading the list again never touches it. */
export interface PlaceForm {
  /** The place as it was when the form was opened; null for a new one. */
  place: Place | null
  name: string
  otherNames: string
  kind: PlaceKind | ""
  town: Municipality | ""
  lat: string
  lon: string
  shown: boolean
  /** The fields for latitude and longitude are open. */
  typing: boolean
  saving: boolean
  error: string | null
}

/** `ownTown` is the town of a municipal admin; null for a provincial admin. */
export function openForm(place: Place | null, ownTown: Municipality | null): PlaceForm {
  return {
    place,
    name: place?.name ?? "",
    otherNames: place?.otherNames.join(", ") ?? "",
    kind: place?.kind ?? "",
    town: place?.municipality ?? ownTown ?? "",
    lat: place ? String(place.lat) : "",
    lon: place ? String(place.lon) : "",
    shown: place?.shown ?? true,
    typing: false,
    saving: false,
    error: null,
  }
}

const SAVED_FIELDS = ["name", "otherNames", "kind", "town", "lat", "lon", "shown"] as const

export function hasUnsavedPlace(form: PlaceForm | null, ownTown: Municipality | null): boolean {
  if (!form) return false
  const start = openForm(form.place, ownTown)
  return SAVED_FIELDS.some((field) => form[field] !== start[field])
}

/** The form with the newest value wherever nothing was changed, or saving would undo what somebody else changed meanwhile. */
export function withNewest(form: PlaceForm, items: Place[]): PlaceForm {
  const newest = items.find((item) => item.id === form.place?.id)
  if (!newest) return form
  const start = openForm(form.place, null)
  const latest = openForm(newest, null)
  const pinMoved = form.lat !== start.lat || form.lon !== start.lon
  const untouched = SAVED_FIELDS.filter((field) => (field === "lat" || field === "lon" ? !pinMoved : form[field] === start[field]))
  return { ...form, ...Object.fromEntries(untouched.map((field) => [field, latest[field]])) }
}

/** The form after a save: closed, or open with the saved place when the pin was moved while the save was on its way. */
export function afterSave(sent: PlaceForm, now: PlaceForm | null, place: Place): PlaceForm | null {
  if (!now || (now.lat === sent.lat && now.lon === sent.lon)) return null
  return { ...openForm(place, null), lat: now.lat, lon: now.lon }
}

/** The pin of the form; null while there is none, or while its position is half typed. */
export function formPin({ lat, lon }: PlaceForm): Pin | null {
  const typed = parsePinInput(lat, lon)
  return "pin" in typed ? typed.pin : null
}

export function pinText(form: PlaceForm): string {
  const pin = formPin(form)
  if (!pin) return "No pin yet. Tap the map."
  const moved = form.place && (pin.lat !== form.place.lat || pin.lon !== form.place.lon)
  return `Pin ${moved ? "moved to" : "at"} ${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)}`
}

/** Measured like haversineKm on the server, or a pin near the edge gets the wrong note. */
export function isOutside(pin: Pin, area: PlacesArea): boolean {
  const rad = Math.PI / 180
  const a =
    Math.sin(((pin.lat - area.lat) * rad) / 2) ** 2 +
    Math.cos(area.lat * rad) * Math.cos(pin.lat * rad) * Math.sin(((pin.lon - area.lon) * rad) / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(a)) > area.radiusKm
}

/** What to send, or the first thing that is missing. */
export function checkForm(form: PlaceForm): { body: PlaceBody } | { problem: string } {
  const name = form.name.trim()
  if (!name) return { problem: "Enter a name." }
  if (!form.kind) return { problem: "Choose a kind." }
  if (!form.town) return { problem: "Choose a town." }
  const typed = parsePinInput(form.lat, form.lon)
  if ("error" in typed) return { problem: "Latitude and longitude must be numbers, like 18.32412 and 121.37098." }
  if (!typed.pin) return { problem: "Tap the map where the place is, or type its position." }
  const otherNames = form.otherNames.split(",").map((other) => other.trim()).filter(Boolean)
  return { body: { name, otherNames, kind: form.kind, municipality: form.town, ...typed.pin, shown: form.shown } }
}

export function withSavedPlace(list: PlacesResponse | undefined, place: Place): PlacesResponse | undefined {
  return list && {
    ...list,
    items: [...list.items.filter((item) => item.id !== place.id), place].sort((a, b) => a.name.localeCompare(b.name)),
  }
}

/** The server's own sentence for a refused place; else that it did not work, or that nobody knows. */
export function saveErrorText(error: unknown): string {
  const data = (error as { data?: { error?: unknown; code?: unknown } | null } | null)?.data
  const known = typeof data?.code === "string" && data.code.startsWith("PLACE_")
  if (known && typeof data?.error === "string") return data.error
  return maybeSaved(error) ? "It is not sure that the place was saved. Check your connection and save again." : SAVE_FAILED_TEXT
}

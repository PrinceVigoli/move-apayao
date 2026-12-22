import { Bus, Motorbike, Truck, Zap, type LucideIcon } from "lucide-react"
import { SERVICE_CLASS_LABEL } from "./service-class"

/**
 * Which icon a vehicle gets, decided in one place (pure, so it is tested
 * without React).
 *
 * lucide-react has no jeepney or tricycle glyph and no icon package may be
 * added, so:
 * - E-jeep: Bus.
 * - C-trike, and a trike of unknown class ("any"...): Motorbike.
 * - E-trike: Motorbike with a small Zap (charge) badge, see `chargeBadge`.
 * - Anything else: Truck, the neutral vehicle icon the dashboard used before.
 */
export type VehicleKind = "ejeep" | "etrike" | "ctrike" | "trike" | "vehicle"

export const VEHICLE_KINDS: readonly VehicleKind[] = ["ejeep", "etrike", "ctrike", "trike", "vehicle"]

/** Accessible name for each kind; the three classes use the agreed spelling. */
export const VEHICLE_KIND_LABEL: Readonly<Record<VehicleKind, string>> = {
  ejeep: SERVICE_CLASS_LABEL.ejeep,
  etrike: SERVICE_CLASS_LABEL.etrike,
  ctrike: SERVICE_CLASS_LABEL.ctrike,
  trike: "Trike",
  vehicle: "Vehicle",
}

/** The base glyph. An E-trike also carries `CHARGE_BADGE_ICON` (see `chargeBadge`). */
export const VEHICLE_KIND_ICON: Readonly<Record<VehicleKind, LucideIcon>> = {
  ejeep: Bus,
  etrike: Motorbike,
  ctrike: Motorbike,
  trike: Motorbike,
  vehicle: Truck,
}

export const CHARGE_BADGE_ICON: LucideIcon = Zap

/** True when the kind's icon carries the small charge (Zap) badge. */
export function chargeBadge(kind: VehicleKind): boolean {
  return kind === "etrike"
}

/** "  E-Jeepney " -> "ejeepney"; "c_trike" -> "ctrike". */
function squash(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "")
}

function classify(value: string | null | undefined): VehicleKind {
  if (value == null) return "vehicle"
  const v = squash(value)
  if (v === "") return "vehicle"
  if (v === "ejeep" || v === "ejeepney" || v === "jeepney" || v === "jeep") return "ejeep"
  // "tricycle" is an LGU e-trike, as on the server (serviceClassForVehicleType).
  if (v === "etrike" || v === "etricycle" || v === "tricycle") return "etrike"
  if (v === "ctrike" || v === "ctricycle") return "ctrike"
  if (v === "any" || v.includes("trike") || v.includes("tricycle")) return "trike"
  if (v.includes("jeep")) return "ejeep"
  return "vehicle"
}

/**
 * The kind for a vehicle, from any number of descriptions in order of trust,
 * e.g. `vehicleKind(driver.serviceClass, driver.vehicleType)`. The first one
 * that names a class (E-jeep, E-trike, C-trike) wins; failing that, any that
 * says "trike" gives the plain trike; otherwise the neutral vehicle.
 */
export function vehicleKind(...values: Array<string | null | undefined>): VehicleKind {
  let fallback: VehicleKind = "vehicle"
  for (const value of values) {
    const kind = classify(value)
    if (kind === "ejeep" || kind === "etrike" || kind === "ctrike") return kind
    if (kind === "trike") fallback = "trike"
  }
  return fallback
}

/*
 * Map-marker glyphs. A marker is an SVG data URI, so it cannot render a React
 * icon: these are the same lucide 0.545 shapes (Bus, Motorbike, Zap) as
 * markup, in a 24-unit box, drawn white on the coloured pin.
 */
const BUS_SHAPES =
  '<path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/>' +
  '<path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/>' +
  '<circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>'
const MOTORBIKE_SHAPES =
  '<path d="m18 14-1-3"/><path d="m3 9 6 2a2 2 0 0 1 2-2h2a2 2 0 0 1 1.99 1.81"/>' +
  '<path d="M8 17h3a1 1 0 0 0 1-1 6 6 0 0 1 6-6 1 1 0 0 0 1-1v-.75A5 5 0 0 0 17 5"/>' +
  '<circle cx="19" cy="17" r="3"/><circle cx="5" cy="17" r="3"/>'
const ZAP_PATH =
  "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
/** The fleet map's original glyph, kept for a vehicle of unknown kind. */
const NEUTRAL_MARKER_GLYPH =
  '<path d="M13 18.5h16l-2-5.5H15l-2 5.5Zm1 1.5v8m14-8v8M12 22h18v5H12z" fill="white"/>' +
  '<circle cx="15.5" cy="27.5" r="2" fill="#25332d"/><circle cx="26.5" cy="27.5" r="2" fill="#25332d"/>'

/** A lucide shape set, centred on the pin head (centre 21,19 of the 42x48 marker). */
function strokedGlyph(shapes: string): string {
  return `<g transform="translate(12 10) scale(.75)" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${shapes}</g>`
}

/**
 * SVG markup for the glyph inside the fleet-map pin (42x48 viewBox, pin head
 * centred at 21,19). Only the glyph varies by kind; the pin stays the same.
 */
export function vehicleMarkerGlyph(kind: VehicleKind): string {
  switch (kind) {
    case "ejeep":
      return strokedGlyph(BUS_SHAPES)
    case "etrike":
      return (
        strokedGlyph(MOTORBIKE_SHAPES) +
        `<path transform="translate(11 7.5) scale(.34)" d="${ZAP_PATH}" fill="white" stroke="white" stroke-width="2" stroke-linejoin="round"/>`
      )
    case "ctrike":
    case "trike":
      return strokedGlyph(MOTORBIKE_SHAPES)
    default:
      return NEUTRAL_MARKER_GLYPH
  }
}

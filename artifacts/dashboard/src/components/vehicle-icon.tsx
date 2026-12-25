import { cn } from "@/lib/utils"
import { VEHICLE_KIND_ICON, VEHICLE_KIND_LABEL, type VehicleKind } from "@/lib/vehicle-icon"

/**
 * A vehicle's icon, chosen by `vehicleKind` (lib/vehicle-icon.ts). Size and
 * colour come from `className` exactly as for a plain lucide icon. Decorative
 * by default; pass `labelled` where the icon is the only place the kind is
 * shown, so screen readers hear "E-trike", "E-jeep"...
 */
export function VehicleIcon({
  kind,
  className,
  labelled = false,
}: {
  kind: VehicleKind
  className?: string
  labelled?: boolean
}) {
  const Glyph = VEHICLE_KIND_ICON[kind]
  const a11y = labelled
    ? { role: "img" as const, "aria-label": VEHICLE_KIND_LABEL[kind] }
    : { "aria-hidden": true as const }

  return <Glyph className={cn(className, kind === "etrike" && "fill-current")} {...a11y} />
}

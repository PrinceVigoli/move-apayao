import { cn } from "@/lib/utils"
import {
  CHARGE_BADGE_ICON,
  VEHICLE_KIND_ICON,
  VEHICLE_KIND_LABEL,
  chargeBadge,
  type VehicleKind,
} from "@/lib/vehicle-icon"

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

  if (!chargeBadge(kind)) return <Glyph className={className} {...a11y} />

  const Badge = CHARGE_BADGE_ICON
  return (
    <span className={cn("relative inline-block shrink-0", className)} {...a11y}>
      <Glyph className="h-full w-full" aria-hidden="true" />
      {/* Charge badge in the empty top-left corner of the motorbike glyph. */}
      <Badge className="absolute left-0 top-0 h-[42%] w-[42%] fill-current" strokeWidth={1.5} aria-hidden="true" />
    </span>
  )
}

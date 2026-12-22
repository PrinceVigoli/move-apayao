/**
 * Which icon to draw for a vehicle, so an e-jeep, an e-trike and a c-trike
 * no longer all show the same generic truck. Pure (no React Native import)
 * so it can be unit-tested; the names are MaterialCommunityIcons glyphs from
 * @expo/vector-icons, checked by tsc where they are rendered.
 *
 * Inputs, strongest first: the driver's service class ("ejeep", "etrike",
 * "ctrike"), then the vehicle type code ("e-jeepney", "jeepney", "e-trike",
 * "c-trike", "tricycle"), then the build ("ejeep" or "trike") as a hint for
 * a vehicle whose own type is not known. Matching ignores case, spaces,
 * hyphens and underscores.
 */
export type VehicleKind = "ejeep" | "etrike" | "ctrike" | "trike" | "unknown";

export type VehicleIconName = "jeepney" | "rickshaw-electric" | "rickshaw" | "car";

export interface VehicleIconInput {
  serviceClass?: string | null;
  vehicleType?: string | null;
  /** The app build, used only when neither of the above is recognised. */
  variant?: "ejeep" | "trike" | null;
}

const KINDS: Record<string, Exclude<VehicleKind, "unknown">> = {
  ejeep: "ejeep",
  ejeepney: "ejeep",
  jeepney: "ejeep",
  jeep: "ejeep",
  etrike: "etrike",
  ctrike: "ctrike",
  tricycle: "etrike", // an LGU e-trike, as on the server (serviceClassForVehicleType)
  trike: "trike",
};

const ICONS: Record<VehicleKind, VehicleIconName> = {
  ejeep: "jeepney",
  etrike: "rickshaw-electric",
  ctrike: "rickshaw",
  trike: "rickshaw",
  unknown: "car",
};

const LABELS: Record<VehicleKind, string> = {
  ejeep: "E-jeep",
  etrike: "E-trike",
  ctrike: "C-trike",
  trike: "Trike",
  unknown: "Vehicle",
};

function kindOf(code: string | null | undefined): VehicleKind {
  if (typeof code !== "string") return "unknown";
  const key = code.toLowerCase().replace(/[\s_-]+/g, "");
  return KINDS[key] ?? "unknown";
}

/** The vehicle's kind; "trike" when only "some trike" is known. */
export function vehicleKind(input: VehicleIconInput): VehicleKind {
  const fromClass = kindOf(input.serviceClass);
  if (fromClass !== "unknown") return fromClass;
  const fromType = kindOf(input.vehicleType);
  if (fromType !== "unknown") return fromType;
  if (input.variant === "trike") return "trike";
  if (input.variant === "ejeep") return "ejeep";
  return "unknown";
}

/** The MaterialCommunityIcons glyph for the vehicle. */
export function vehicleIconName(input: VehicleIconInput): VehicleIconName {
  return ICONS[vehicleKind(input)];
}

/** Short spoken name for the vehicle ("E-trike", "E-jeep", "Trike", "Vehicle"). */
export function vehicleKindLabel(input: VehicleIconInput): string {
  return LABELS[vehicleKind(input)];
}

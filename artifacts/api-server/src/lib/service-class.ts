export const SERVICE_CLASSES = ["ejeep", "ctrike", "etrike"] as const;
export const REQUESTED_CLASSES = ["any", "ctrike", "etrike"] as const;

export type ServiceClass = (typeof SERVICE_CLASSES)[number];
export type RequestedClass = (typeof REQUESTED_CLASSES)[number];

export function serviceClassForVehicleType(vehicleType: string | null | undefined): ServiceClass {
  const normalized = vehicleType?.trim().toLowerCase();
  return normalized === "jeepney" || normalized === "e-jeepney" ? "ejeep" : "etrike";
}

/** Driver classes a trike trip may be matched to. Never includes ejeep. */
export function allowedClassesFor(requested: RequestedClass | null | undefined): ServiceClass[] {
  if (requested === "etrike") return ["etrike"];
  if (requested === "ctrike") return ["ctrike"];
  return ["ctrike", "etrike"];
}

export const SERVICE_CLASSES = ["ejeep", "ctrike", "etrike"] as const;
export const REQUESTED_CLASSES = ["any", "ctrike", "etrike"] as const;

export type ServiceClass = (typeof SERVICE_CLASSES)[number];
export type RequestedClass = (typeof REQUESTED_CLASSES)[number];

/** Classes that take on-demand trips. E-trikes run fixed LGU routes instead. */
export const ON_DEMAND_CLASSES = ["ctrike"] as const;
export type OnDemandClass = (typeof ON_DEMAND_CLASSES)[number];

export function isOnDemandClass(serviceClass: string): serviceClass is OnDemandClass {
  return (ON_DEMAND_CLASSES as readonly string[]).includes(serviceClass);
}

/** Body of the refusal sent to an old passenger app that asks for an e-trike ride. */
export const ETRIKE_HOP_ON_BODY = {
  code: "ETRIKE_HOP_ON",
  error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them.",
} as const;

/** Only an explicit e-trike is an e-trike; tricycles and unknown types are c-trikes. */
export function serviceClassForVehicleType(vehicleType: string | null | undefined): ServiceClass {
  const normalized = vehicleType?.trim().toLowerCase();
  if (normalized === "jeepney" || normalized === "e-jeepney") return "ejeep";
  if (normalized === "e-trike") return "etrike";
  return "ctrike";
}

/** Driver classes a trike trip may be matched to. Never includes ejeep or etrike. */
export function allowedClassesFor(requested: RequestedClass | null | undefined): ServiceClass[] {
  if (requested === "etrike") return [];
  return [...ON_DEMAND_CLASSES];
}

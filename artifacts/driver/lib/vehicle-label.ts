/**
 * Display names for the API's vehicle type codes, in the house style
 * ("E-trike", "C-trike", "E-jeep"). Display only: the codes sent to and
 * stored by the API stay as they are. An unknown code is shown as given.
 */
const VEHICLE_LABELS: Record<string, string> = {
  "e-trike": "E-trike",
  "c-trike": "C-trike",
  "e-jeepney": "E-jeep",
  jeepney: "Jeepney",
};

export function vehicleTypeLabel(code: string | null | undefined): string {
  const trimmed = code?.trim();
  if (!trimmed) return "—";
  return VEHICLE_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

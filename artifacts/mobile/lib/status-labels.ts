/**
 * Human labels and colour tones for status enums the API returns (trip,
 * e-jeep run, e-jeep reservation, account role). Presentation only: the
 * values themselves are never changed, only how they read on screen.
 *
 * Before this, screens showed raw enums ("In_progress" via CSS capitalise,
 * or `status.replace("_", " ")`, which only replaced the first underscore).
 */

export type StatusToneName =
  | "brand"
  | "success"
  | "warning"
  | "destructive"
  | "info"
  | "neutral";

type StatusInfo = { label: string; tone: StatusToneName };

const STATUS: Record<string, StatusInfo> = {
  // Trike trips (TripStatus)
  requested: { label: "Requested", tone: "info" },
  // An offer is out (older servers only): no driver has said yes.
  matched: { label: "Requested", tone: "info" },
  accepted: { label: "Accepted", tone: "brand" },
  arrived: { label: "Driver arrived", tone: "success" },
  in_progress: { label: "In progress", tone: "warning" },
  completing: { label: "Completing", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "destructive" },
  // E-jeep reservations (FixedLoopReservationStatus)
  confirmed: { label: "Confirmed", tone: "brand" },
  boarded: { label: "Boarded", tone: "success" },
  no_show: { label: "No show", tone: "destructive" },
  // E-jeep runs and vehicle (FixedLoopRunStatus, vehicleStatus)
  scheduled: { label: "Scheduled", tone: "info" },
  boarding: { label: "Boarding", tone: "success" },
  on_route: { label: "On route", tone: "brand" },
  off_duty: { label: "Off duty", tone: "neutral" },
  // Account roles (UserRole)
  passenger: { label: "Passenger", tone: "neutral" },
  driver_applicant: { label: "Driver applicant", tone: "neutral" },
  driver: { label: "Driver", tone: "neutral" },
  admin: { label: "Admin", tone: "neutral" },
  superadmin: { label: "Super admin", tone: "neutral" },
  developer: { label: "Developer", tone: "neutral" },
  municipal_admin: { label: "Municipal admin", tone: "neutral" },
};

/**
 * Turns an unknown enum into sentence case: "some_new_value" → "Some new
 * value". Every underscore is replaced, not just the first.
 */
export function humanizeEnum(value: string): string {
  const words = value.trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!words) return "";
  return words[0].toUpperCase() + words.slice(1).toLowerCase();
}

/** Readable label for a status/role enum; unknown values are humanised. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return "";
  return STATUS[status]?.label ?? humanizeEnum(status);
}

/** Colour tone for a status/role enum; unknown values are neutral. */
export function statusTone(status: string | null | undefined): StatusToneName {
  if (!status) return "neutral";
  return STATUS[status]?.tone ?? "neutral";
}

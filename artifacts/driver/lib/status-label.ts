/**
 * Friendly words and a colour tone for the raw status strings the API sends
 * (trips, walk-ups, e-jeep runs and tickets), for components/ui/StatusPill.
 * Kept free of React Native imports so it can be unit tested with node:test.
 *
 * Display only: never branch on these labels; compare the raw status.
 */

export type StatusTone = "neutral" | "success" | "warning" | "danger" | "info";

const STATUS: Readonly<Record<string, { label: string; tone: StatusTone }>> = {
  // Trips (Trike) and walk-ups
  requested: { label: "Requested", tone: "neutral" },
  matched: { label: "New request", tone: "warning" },
  accepted: { label: "Accepted", tone: "info" },
  arrived: { label: "At pickup", tone: "info" },
  in_progress: { label: "In progress", tone: "info" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "danger" },
  expired: { label: "Expired", tone: "neutral" },
  // E-Jeep runs
  scheduled: { label: "Scheduled", tone: "neutral" },
  boarding: { label: "Boarding", tone: "info" },
  on_route: { label: "On route", tone: "info" },
  // E-Jeep tickets
  pending: { label: "Pending", tone: "neutral" },
  confirmed: { label: "Confirmed", tone: "neutral" },
  boarded: { label: "Boarded", tone: "success" },
  no_show: { label: "No-show", tone: "danger" },
  failed: { label: "Failed", tone: "danger" },
};

/** "in_progress" -> "In progress"; an unknown status is humanised, every underscore replaced. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) return "Unknown";
  const known = lookup(status);
  if (known) return known.label;
  const words = status.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Unknown";
}

/** The pill colour for a raw status; neutral when unknown. */
export function statusTone(status: string | null | undefined): StatusTone {
  return lookup(status)?.tone ?? "neutral";
}

function lookup(status: string | null | undefined) {
  return status && Object.prototype.hasOwnProperty.call(STATUS, status) ? STATUS[status] : undefined;
}

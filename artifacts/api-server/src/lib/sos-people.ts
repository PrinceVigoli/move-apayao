import { RUN_ACTIVE } from "./run-status";

/**
 * Who was in the vehicle when the driver pressed SOS, from the ride it had
 * then. Null when the system does not know: that is not an empty vehicle.
 */
export function sosPeople({ trip, walkUp, run }: {
  /** `sameDriver`: a driver can give a ride back, and then its people are with somebody else. */
  trip: { status: string; passengerCount: number; startedAt: Date | null; sameDriver: boolean } | null;
  walkUp: { status: string; passengerCount: number } | null;
  /** `boarded`: as many as the driver has marked. */
  run: { status: string; boarded: number } | null;
}): { count: number; state: "not_picked_up" | "on_board" | "ended" } | null {
  if (trip) {
    if (!trip.sameDriver) return null;
    const count = trip.passengerCount;
    if (trip.status === "accepted" || trip.status === "arrived") return { count, state: "not_picked_up" };
    if (trip.status === "in_progress") return { count, state: "on_board" };
    if (trip.status === "completed" || (trip.status === "cancelled" && trip.startedAt)) return { count, state: "ended" };
    return null;
  }
  if (walkUp) return { count: walkUp.passengerCount, state: walkUp.status === "in_progress" ? "on_board" : "ended" };
  if (run && (RUN_ACTIVE as readonly string[]).includes(run.status)) return { count: run.boarded, state: "on_board" };
  return null;
}

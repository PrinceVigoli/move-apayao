/**
 * Cancellation counts for the dashboard (Part 23): split by who cancelled,
 * so a driver is never marked down for a passenger-side cancel. Information
 * only; nothing here flags or penalises anyone. A ride the passenger ended
 * because of a higher fare (`declined`, release 2) counts for neither side,
 * whatever reason they gave, so both summaries leave it out.
 */

export const CANCEL_STATS_WINDOW_DAYS = 30;

export type CancelStatsRow = {
  status: string;
  acceptedAt: Date | null;
  cancelledByRole: string | null;
  cancelReasonCode: string | null;
  fareConfirmStatus: string | null;
};

const withoutDeclinedFares = (rows: CancelStatsRow[]) => rows.filter((r) => r.fareConfirmStatus !== "declined");

export type ReasonCount = { reason: string; count: number };

/** Counts by reason, most frequent first, then by reason code. */
function byReason(rows: CancelStatsRow[]): ReasonCount[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const reason = row.cancelReasonCode ?? "unknown";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

const cancelledBy = (rows: CancelStatsRow[], role: string) =>
  rows.filter((r) => r.status === "cancelled" && r.cancelledByRole === role);

/**
 * One driver's trips in the window. The driver cancel rate is the driver's
 * own cancels over the trips they accepted. A `passenger_no_show` is the
 * passenger's: it is counted as a no-show, never against the driver.
 */
export function summarizeDriverCancellations(allRows: CancelStatsRow[]) {
  const rows = withoutDeclinedFares(allRows);
  const acceptedTrips = rows.filter((r) => r.acceptedAt != null).length;
  const driverCancels = cancelledBy(rows, "driver");
  const counted = driverCancels.filter((r) => r.cancelReasonCode !== "passenger_no_show");
  const passengerCancels = cancelledBy(rows, "passenger");
  return {
    acceptedTrips,
    driverCancellations: { total: counted.length, byReason: byReason(counted) },
    driverCancelRate: acceptedTrips === 0 ? 0 : Math.round((counted.length / acceptedTrips) * 10_000) / 10_000,
    passengerNoShows: driverCancels.length - counted.length,
    passengerCancellations: { total: passengerCancels.length, byReason: byReason(passengerCancels) },
  };
}

/** One passenger's trips in the window: their own cancels, and their no-shows. */
export function summarizePassengerCancellations(allRows: CancelStatsRow[]) {
  const rows = withoutDeclinedFares(allRows);
  const own = cancelledBy(rows, "passenger");
  return {
    trips: rows.length,
    passengerCancellations: { total: own.length, byReason: byReason(own) },
    noShows: cancelledBy(rows, "driver").filter((r) => r.cancelReasonCode === "passenger_no_show").length,
  };
}

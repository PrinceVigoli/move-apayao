/**
 * Selection of the one item a passenger must rate next. Only completed
 * items from the last 7 days count, so old rides do not nag forever.
 */
export const PENDING_RATING_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PendingTripCandidate = {
  id: number;
  completedAt: Date | null;
  title: string;
  driverId: string | null;
  driverName: string | null;
  vehiclePlate: string | null;
  /** What the passenger paid. */
  fareAmount: number | null;
  rated: boolean;
};

export type PendingReservationCandidate = {
  id: number;
  completedAt: Date | null;
  title: string;
  driverName: string | null;
  vehiclePlate: string | null;
  rated: boolean;
};

export type PendingRatingItem = {
  kind: "trip" | "reservation";
  id: number;
  completedAt: string;
  title: string;
  driverName: string | null;
  vehiclePlate: string | null;
  /** The fare paid, for on-demand trips only: e-jeep reservations store none. */
  fareAmount: number | null;
};

type Ranked = { at: number; kindOrder: number; item: PendingRatingItem };

export function pickPendingRating(
  trips: PendingTripCandidate[],
  reservations: PendingReservationCandidate[],
  now: Date,
): PendingRatingItem | null {
  const cutoff = now.getTime() - PENDING_RATING_WINDOW_DAYS * DAY_MS;
  const candidates: Ranked[] = [];

  for (const trip of trips) {
    if (trip.rated || !trip.driverId || !trip.completedAt) continue;
    const at = trip.completedAt.getTime();
    if (at < cutoff) continue;
    candidates.push({
      at,
      kindOrder: 0,
      item: {
        kind: "trip",
        id: trip.id,
        completedAt: trip.completedAt.toISOString(),
        title: trip.title,
        driverName: trip.driverName,
        vehiclePlate: trip.vehiclePlate,
        fareAmount: trip.fareAmount,
      },
    });
  }

  for (const reservation of reservations) {
    if (reservation.rated || !reservation.completedAt) continue;
    const at = reservation.completedAt.getTime();
    if (at < cutoff) continue;
    candidates.push({
      at,
      kindOrder: 1,
      item: {
        kind: "reservation",
        id: reservation.id,
        completedAt: reservation.completedAt.toISOString(),
        title: reservation.title,
        driverName: reservation.driverName,
        vehiclePlate: reservation.vehiclePlate,
        fareAmount: null,
      },
    });
  }

  candidates.sort((a, b) => a.at - b.at || a.kindOrder - b.kindOrder || a.item.id - b.item.id);
  return candidates[0]?.item ?? null;
}

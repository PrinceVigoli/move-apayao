import { sql } from "drizzle-orm";
import type { db } from "@workspace/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Final review A-I1: e-jeep reservation rating comments and tags (0007) go
 * like trip_ratings comments, whether the account wrote the rating or is the
 * driver it is about. The star rating stays for driver averages. The 0024
 * insert guard stops an in-flight rate request from adding a row afterwards.
 */
export async function eraseReservationRatingText(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`update fixed_loop_reservation_ratings set comment=null,tags='{}'::text[] where passenger_id=${userId} or driver_id=${userId}`);
}

/** Decimal places kept for a deleted passenger's trip end points (about 1 km). */
export const DELETED_TRIP_COORD_DECIMALS = 2;

/**
 * Final review A-I3 (ruling, user question 22): a deleted passenger's trips
 * stay as operational records (fare, km, times, status), but the places are
 * coarsened. A home pickup point would otherwise re-identify the anonymised
 * account. The pickup and drop-off text and the planned route polyline (which
 * encodes both end points exactly) are cleared, and the coordinates are
 * rounded to 2 decimals. Trips the account drove keep their points: those
 * are the other passenger's data. No active trip exists here (the deletion
 * route refuses one).
 */
export async function coarsenDeletedPassengerTrips(tx: Tx, userId: string): Promise<void> {
  const d = DELETED_TRIP_COORD_DECIMALS;
  await tx.execute(sql`update trips set
    pickup_address=null,
    dropoff_address=null,
    route_polyline=null,
    pickup_lat=round(pickup_lat::numeric, ${d}::int)::double precision,
    pickup_lon=round(pickup_lon::numeric, ${d}::int)::double precision,
    dropoff_lat=round(dropoff_lat::numeric, ${d}::int)::double precision,
    dropoff_lon=round(dropoff_lon::numeric, ${d}::int)::double precision
    where passenger_id=${userId}`);
}

/**
 * Release 2: the points on the road where a deleted passenger got on or off
 * the e-jeep, or waited for an e-trike, are coarsened like their trips. The
 * stops, times and counts stay for the LGU's reports; the metres along the
 * road go, as they say exactly where the point was.
 */
export async function coarsenDeletedPassengerSpots(tx: Tx, userId: string): Promise<void> {
  const d = DELETED_TRIP_COORD_DECIMALS;
  await tx.execute(sql`update fixed_loop_reservations set
    pickup_lat=round(pickup_lat::numeric, ${d}::int)::double precision,
    pickup_lon=round(pickup_lon::numeric, ${d}::int)::double precision,
    dropoff_lat=round(dropoff_lat::numeric, ${d}::int)::double precision,
    dropoff_lon=round(dropoff_lon::numeric, ${d}::int)::double precision,
    pickup_measure_m=null
    where passenger_id=${userId} and 'spot' in (pickup_kind,dropoff_kind)`);
  await tx.execute(sql`update etrike_waits set
    spot_lat=round(spot_lat::numeric, ${d}::int)::double precision,
    spot_lon=round(spot_lon::numeric, ${d}::int)::double precision,
    spot_measure_m=null
    where passenger_id=${userId} and spot_lat is not null`);
}

/**
 * Part 20: a deleted driver's name and plate, kept on trips and reservations
 * so receipts do not change, go with the account. Receipts then show them
 * blank, as they do when the profile name is null. Runs in the deletion
 * transaction.
 */
export async function eraseDriverReceiptSnapshots(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`update trips set driver_name_snapshot=null,plate_snapshot=null where driver_id=${userId}`);
  await tx.execute(sql`update fixed_loop_reservations set driver_name_snapshot=null where run_id in (select id from fixed_loop_runs where driver_id=${userId})`);
}

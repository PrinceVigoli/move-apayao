import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
const helpers = readFileSync(new URL("./account-deletion-erase.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../../../../lib/db/drizzle/0024_reservation_rating_guard.sql", import.meta.url), "utf8");

// Final review A-I1.
test("account deletion erases e-jeep reservation rating text for rater and driver", () => {
  assert.match(route, /await eraseReservationRatingText\(tx,uid\)/);
  assert.match(helpers, /update fixed_loop_reservation_ratings set comment=null,tags='\{\}'::text\[\] where passenger_id=\$\{userId\} or driver_id=\$\{userId\}/);
});

test("0024 adds the deleted-account insert guard to fixed_loop_reservation_ratings", () => {
  assert.match(migration, /CREATE TRIGGER fixed_loop_reservation_ratings_deleted_account_guard BEFORE INSERT ON fixed_loop_reservation_ratings FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write\('passenger_id'\)/);
});

// Final review A-I3 (user question 22).
test("account deletion coarsens the deleted passenger's trips and keeps them", () => {
  assert.match(route, /await coarsenDeletedPassengerTrips\(tx,uid\)/);
  for (const col of ["pickup_address=null", "dropoff_address=null", "route_polyline=null"]) {
    assert.ok(helpers.includes(col), `${col} must be cleared`);
  }
  for (const col of ["pickup_lat", "pickup_lon", "dropoff_lat", "dropoff_lon"]) {
    assert.match(helpers, new RegExp(`${col}=round\\(${col}::numeric, \\$\\{d\\}::int\\)`), `${col} must be rounded`);
  }
  // The trip row stays: no delete, and fare/km are not touched.
  assert.doesNotMatch(helpers, /delete from trips/);
  assert.doesNotMatch(helpers, /fare_amount|travelled_km|distance_km/);
  // Only trips the account rode, never ones it drove (other passengers' data).
  assert.match(helpers, /where passenger_id=\$\{userId\}`\)/);
});

// Part 20 (fix round 2): the driver's name and plate kept for receipts are erased with the account.
test("account deletion erases the driver's receipt snapshots in the same transaction", () => {
  assert.match(route, /await eraseDriverReceiptSnapshots\(tx,uid\)/);
  assert.match(helpers, /update trips set driver_name_snapshot=null,plate_snapshot=null where driver_id=\$\{userId\}/);
  assert.match(helpers, /update fixed_loop_reservations set driver_name_snapshot=null where run_id in \(select id from fixed_loop_runs where driver_id=\$\{userId\}\)/);
  assert.ok(route.indexOf("eraseDriverReceiptSnapshots(tx,uid)") < route.indexOf("email:`deleted-${uid}@deleted.invalid`"));
});

test("the coarsening runs before the users row is anonymised", () => {
  const anonymise = route.indexOf("email:`deleted-${uid}@deleted.invalid`");
  for (const call of ["coarsenDeletedPassengerTrips(tx,uid)", "coarsenDeletedPassengerSpots(tx,uid)"]) {
    const coarsen = route.indexOf(`await ${call}`);
    assert.ok(coarsen > 0 && anonymise > coarsen, call);
  }
});

// Release 2: a hop tap keeps the driver's (or admin's) account id, also when it only ever took someone off.
test("an account with e-jeep hop taps needs a retention reason, like other service records", () => {
  assert.match(route, /\(select count\(\*\) from fixed_loop_taps where actor_id=\$\{uid\}\)[^;]*as history/);
});

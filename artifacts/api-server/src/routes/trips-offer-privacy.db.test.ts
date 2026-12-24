import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createTripKit, tripTestSkip as skip, type DriverAccount, type TripKit } from "../lib/trip-test-kit";

/**
 * Release 2, contract 3.1 and 3.2: while an offer is out the passenger never
 * learns who was asked, in any answer; the driver and an admin do. The pickup
 * PIN is never sent to anyone. Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.13, lon: 121.4 };
let kit: TripKit;

before(async () => {
  if (!skip) kit = await createTripKit(SPOT);
});
after(async () => {
  if (!skip) await kit.close();
});

function assertHidesDriver(text: string, driver: DriverAccount, what: string) {
  for (const secret of [driver.id, driver.vehicleId, driver.name, driver.plate, driver.color]) {
    assert.ok(!text.includes(secret), `${what} holds ${secret}`);
  }
}

function assertNoPin(text: string, json: any, what: string) {
  assert.equal(json.trip.pickupCode, null, `${what}: pickupCode`);
  assert.ok(!text.includes('"4821"'), `${what}: the stored PIN is in the body`);
  for (const raw of ["fareConfirmSupported", "fareConfirmStatus", "fareConfirmExpiresAt"]) {
    assert.ok(!(raw in json.trip), `${what}: raw ${raw}`);
  }
}

test("create, replay, list, detail and cancel never name the driver who was asked", { skip }, async () => {
  const driver = await kit.createDriver();
  const passenger = await kit.createUser("passenger");
  const admin = await kit.createUser("admin");
  await kit.goOnline(driver);
  await kit.seedRoute(SPOT, kit.dropoff, 2);

  const body = kit.bookingBody();
  const created = await kit.call("POST", "/trips", passenger.token, body);
  assert.equal(created.status, 201);
  const id = created.json.trip.id;
  const [stored] = await kit.rows(kit.sql`select status, driver_id, vehicle_id from trips where id = ${id}`);
  assert.deepEqual(stored, { status: "matched", driver_id: driver.id, vehicle_id: driver.vehicleId }, "the offer is really out");
  await kit.db.execute(kit.sql`update trips set pickup_code = '4821', pickup_leg_km = 1.4, pickup_leg_source = 'osrm',
    fare_amount = 77, estimated_fare_amount = 60 where id = ${id}`);

  const replay = await kit.call("POST", "/trips", passenger.token, body);
  assert.equal(replay.status, 200);
  assert.equal(replay.json.idempotentReplay, true);
  const detail = await kit.call("GET", `/trips/${id}`, passenger.token);
  const list = await kit.call("GET", "/trips", passenger.token);
  const listed = { trip: list.json.trips.find((t: any) => t.id === id) };

  for (const [what, text, json] of [
    ["create", created.text, created.json],
    ["replay", replay.text, replay.json],
    ["detail", detail.text, detail.json],
    ["list", list.text, listed],
  ] as const) {
    assertHidesDriver(text, driver, what);
    assertNoPin(text, json, what);
    assert.equal(json.trip.status, "requested", what);
    assert.equal(json.trip.offerPending, true, what);
    for (const key of ["driverId", "vehicleId", "vehicleClass", "matchedAt", "offerExpiresAt", "pickupLegKm", "pickupLegSource"]) {
      assert.equal(json.trip[key], null, `${what}: ${key}`);
    }
  }
  assert.equal(created.json.trip.distanceKm, 2);
  for (const json of [replay.json, detail.json, listed]) assert.equal(json.trip.fareAmount, 60, "the estimate, not this driver's fare");
  assert.equal(detail.json.driver, null);
  assert.equal(detail.json.passenger.id, passenger.id);

  // The offered driver and an admin still see the whole offer.
  for (const viewer of [driver, admin]) {
    const seen = await kit.call("GET", `/trips/${id}`, viewer.token);
    assertNoPin(seen.text, seen.json, "offer");
    assert.equal(seen.json.trip.status, "matched");
    assert.equal(seen.json.trip.driverId, driver.id);
    assert.equal(seen.json.trip.fareAmount, 77);
    assert.equal(seen.json.trip.pickupLegKm, 1.4);
    assert.equal(seen.json.driver.plateNumber, driver.plate);
  }

  const cancelBody = { reason: "changed_mind", clientRequestId: `privacy-${randomUUID()}` };
  const cancelled = await kit.call("POST", `/trips/${id}/cancel`, passenger.token, cancelBody);
  assert.equal(cancelled.status, 200);
  const again = await kit.call("POST", `/trips/${id}/cancel`, passenger.token, cancelBody);
  assert.equal(again.json.idempotentReplay, true);
  const history = await kit.call("GET", "/trips", passenger.token);
  const later = await kit.call("GET", `/trips/${id}`, passenger.token);
  for (const [what, text, json] of [
    ["cancel", cancelled.text, cancelled.json],
    ["cancel replay", again.text, again.json],
    ["history", history.text, { trip: history.json.trips.find((t: any) => t.id === id) }],
    ["ended detail", later.text, later.json],
  ] as const) {
    assertHidesDriver(text, driver, what);
    assertNoPin(text, json, what);
    assert.equal(json.trip.status, "cancelled", what);
    assert.equal(json.trip.offerPending, false, what);
  }
  const forAdmin = await kit.call("GET", `/trips/${id}`, admin.token);
  assert.equal(forAdmin.json.trip.driverId, driver.id, "the office still sees who was asked");
});

test("after accept the passenger sees the driver; accept, arrive, start and complete never send the PIN", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("matched", driver);
  const accepted = await kit.call("POST", `/trips/${id}/accept`, driver.token);
  assert.equal(accepted.status, 200);
  assertNoPin(accepted.text, accepted.json, "accept");
  assert.equal(accepted.json.trip.status, "accepted");
  assert.equal(accepted.json.trip.offerPending, false);

  const seen = await kit.call("GET", `/trips/${id}`, passenger.token);
  assertNoPin(seen.text, seen.json, "accepted detail");
  assert.equal(seen.json.trip.status, "accepted");
  assert.equal(seen.json.trip.driverId, driver.id);
  assert.equal(seen.json.driver.plateNumber, driver.plate);

  const arrived = await kit.call("POST", `/trips/${id}/arrive`, driver.token);
  assert.equal(arrived.status, 200);
  assertNoPin(arrived.text, arrived.json, "arrive");
  const started = await kit.call("POST", `/trips/${id}/start`, driver.token, { pickupCode: "4821" });
  assert.equal(started.status, 200);
  assertNoPin(started.text, started.json, "start");
  await kit.db.execute(kit.sql`update trips set started_at = now() - interval '10 minutes' where id = ${id}`);
  const completed = await kit.call("POST", `/trips/${id}/complete`, driver.token);
  assert.equal(completed.status, 200);
  assertNoPin(completed.text, completed.json, "complete");
  assert.equal((await kit.call("GET", `/trips/${id}`, passenger.token)).json.trip.driverId, driver.id);
});

test("decline and force-close answers are shaped too", { skip }, async () => {
  const driver = await kit.createDriver();
  const admin = await kit.createUser("admin");
  const offered = await kit.createTrip("matched", driver);
  const declined = await kit.call("POST", `/trips/${offered.id}/decline`, driver.token, { reason: "too_far" });
  assert.equal(declined.status, 200);
  assertNoPin(declined.text, declined.json, "decline");
  assert.equal(declined.json.trip.status, "requested");

  const other = await kit.createDriver();
  const stuck = await kit.createTrip("matched", other);
  const path = `/admin/trips/${stuck.id}/force-close`;
  const closed = await kit.call("POST", path, admin.token, { outcome: "cancelled", reason: "Phone died" });
  assert.equal(closed.status, 200);
  assertNoPin(closed.text, closed.json, "force-close");
  assert.equal(closed.json.trip.driverId, other.id);
  const replay = await kit.call("POST", path, admin.token, { outcome: "cancelled", reason: "Phone died" });
  assert.equal(replay.json.idempotentReplay, true);
  assertNoPin(replay.text, replay.json, "force-close replay");
  const seen = await kit.call("GET", `/trips/${stuck.id}`, stuck.passenger.token);
  assertHidesDriver(seen.text, other, "force-closed offer");
});

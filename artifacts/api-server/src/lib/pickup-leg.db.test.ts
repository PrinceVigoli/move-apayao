import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { haversineKm } from "./service-area";
import { createTripKit, tripTestSkip as skip, type DriverAccount, type TripKit } from "./trip-test-kit";

/**
 * Release 2, contract 3.3: whose road to the pickup an estimate uses. It must
 * be the c-trike dispatch would ask first, at a place they were in the last 3
 * minutes. Without OSRM here, a leg is the straight line x 1.3. Needs
 * TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.0, lon: 121.25 };
let kit: TripKit;
let lib: typeof import("./pickup-leg");
const savedUrl = process.env.OSRM_URL;

before(async () => {
  if (skip) return;
  delete process.env.OSRM_URL;
  kit = await createTripKit(SPOT);
  lib = await import("./pickup-leg");
});
after(async () => {
  if (savedUrl !== undefined) process.env.OSRM_URL = savedUrl;
  if (!skip) await kit.close();
});
let onlineIds: string[] = [];
beforeEach(async () => {
  for (const id of onlineIds) await kit.redis.removeDriverGeo(id);
  onlineIds = [];
});

/** A c-trike this many degrees of latitude north of the pickup (0.01 is about 1.1 km), open for rides. */
const online = async (north: number): Promise<DriverAccount> => {
  const driver = await kit.createDriver({ lat: SPOT.lat + north, lon: SPOT.lon });
  onlineIds.push(driver.id);
  await kit.goOnline(driver);
  return driver;
};
const nearest = (passengers = 1) => lib.quoteNearestPickupLeg(SPOT, passengers, "any", 10);
/** The guess for a driver that far north, as the server rounds it. */
const guess = (north: number) => Math.round(haversineKm(SPOT, { lat: SPOT.lat + north, lon: SPOT.lon }) * 1.3 * 1000) / 1000;

test("nobody online, or nobody within reach, is null", { skip }, async () => {
  assert.equal(await nearest(), null);
  await online(0.12);
  assert.equal(await nearest(), null);
});

test("the nearest c-trike counts, and only one with enough seats", { skip }, async () => {
  await online(0.03);
  const small = await online(0.01);
  assert.deepEqual(await nearest(), { km: guess(0.01), source: "straight_line" });
  await kit.db.execute(kit.sql`update driver_profiles set capacity = 2 where user_id = ${small.id}`);
  assert.deepEqual(await nearest(3), { km: guess(0.03), source: "straight_line" });
});

test("a driver who went off duty or on a ride, but is still in Redis, does not count", { skip }, async () => {
  const off = await online(0.01);
  await kit.db.execute(kit.sql`update driver_profiles set is_on_shift = false where user_id = ${off.id}`);
  const busy = await online(0.012);
  await kit.createTrip("accepted", busy);
  assert.equal(await nearest(), null);
});

test("an e-trike request has no c-trike leg", { skip }, async () => {
  await online(0.01);
  assert.equal(await lib.quoteNearestPickupLeg(SPOT, 1, "etrike", 10), null);
});

test("a position over 3 minutes old, or none, is no position", { skip }, async () => {
  const [fresh, old, unknown] = [await kit.createDriver(), await kit.createDriver(), await kit.createDriver()];
  await kit.db.execute(kit.sql`update driver_profiles set last_location_at = now() - interval '170 seconds' where user_id = ${fresh.id}`);
  await kit.db.execute(kit.sql`update driver_profiles set last_location_at = now() - interval '190 seconds' where user_id = ${old.id}`);
  await kit.db.execute(kit.sql`update driver_profiles set current_lat = null, current_lon = null, last_location_at = null where user_id = ${unknown.id}`);
  const found = await lib.freshDriverPositions([fresh.id, old.id, unknown.id]);
  assert.deepEqual([...found], [[fresh.id, { driverId: fresh.id, ...SPOT }]]);
});

test("a tracker on the vehicle wins over the phone, as in dispatch", { skip }, async () => {
  const driver = await online(0.02);
  await kit.db.execute(kit.sql`update fleet_vehicles set current_lat = ${SPOT.lat + 0.01}, current_lon = ${SPOT.lon}, last_location_at = now()
    where id in (select vehicle_id from vehicle_driver_assignments where driver_id = ${driver.id})`);
  assert.deepEqual(await nearest(), { km: guess(0.01), source: "straight_line" });
});

test("a failed search is null, never an error", { skip }, async () => {
  await online(0.01);
  const client = kit.redis.getRedis();
  const real = client.georadius;
  client.georadius = (() => Promise.reject(new Error("redis is down"))) as never;
  try {
    assert.equal(await nearest(), null);
  } finally {
    client.georadius = real;
  }
});

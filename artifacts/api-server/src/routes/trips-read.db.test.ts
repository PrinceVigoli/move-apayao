import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { callerAddress } from "../lib/ejeep-test-kit";
import { createTripKit, tripTestSkip as skip, type Account, type DriverAccount, type TripKit } from "../lib/trip-test-kit";

/**
 * What the apps read again and again about their rides: `GET /trips?open=true`
 * has only the rides that are not over, a searching passenger is told how long
 * the search has gone on, and the passenger's photo comes from its own route
 * and is in no other answer for the driver or the passenger. Needs
 * TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 17.8, lon: 121.4 };
const PHOTO = "data:image/jpeg;base64,PHOTO";
let kit: TripKit;

before(async () => {
  if (!skip) kit = await createTripKit(SPOT);
});
after(async () => {
  if (!skip) await kit.close();
});

/** A ride that got as far as `from` and is then over. */
async function endedRide(from: string, outcome: "completed" | "cancelled", driver: DriverAccount, passenger: Account) {
  const { id } = await kit.createTrip(from, driver, passenger);
  await kit.db.execute(
    outcome === "completed"
      ? kit.sql`update trips set status = 'completed', completed_at = now() where id = ${id}`
      : kit.sql`update trips set status = 'cancelled', cancelled_at = now(), cancelled_by_role = 'passenger', cancel_stage = ${from} where id = ${id}`,
  );
  return id;
}

async function passengerWithPhoto() {
  const passenger = await kit.createUser("passenger");
  await kit.db.execute(kit.sql`update users set avatar_url = ${PHOTO} where id = ${passenger.id}`);
  return passenger;
}

const list = async (who: Account, query: string): Promise<any[]> => {
  const res = await kit.call("GET", `/trips${query}`, who.token);
  assert.equal(res.status, 200, query);
  return res.json.trips;
};
const ids = async (who: Account, query: string): Promise<number[]> => (await list(who, query)).map((trip) => trip.id);
const photo = (id: number | string, who: Account) => kit.call("GET", `/trips/${id}/passenger-photo`, who.token);

test("open=true answers only the rides that are not over, for the passenger, the driver and the office", { skip }, async () => {
  const driver = await kit.createDriver();
  const passenger = await kit.createUser("passenger");
  const admin = await kit.createUser("admin");
  const completed = await endedRide("in_progress", "completed", driver, passenger);
  const cancelled = await endedRide("accepted", "cancelled", driver, passenger);
  const { id: open } = await kit.createTrip("arrived", driver, passenger);

  for (const who of [passenger, driver]) {
    assert.deepEqual(await ids(who, "?open=true"), [open]);
    for (const query of ["", "?open=false", "?open=", "?open=1", "?open=true&open=true"]) {
      assert.deepEqual(await ids(who, query), [open, cancelled, completed], query || "no query");
    }
    assert.deepEqual(await ids(who, "?limit=1&offset=1"), [cancelled]);
    assert.deepEqual(await ids(who, "?open=true&limit=1&offset=1"), [], "pages of the open rides only");
  }

  // Other test files book rides at the same time, so the office's list is checked for these three only.
  const newest = await ids(admin, "?limit=100");
  for (const id of [open, cancelled, completed]) assert.ok(newest.includes(id), `the whole list has ${id}`);
  const openRides = await list(admin, "?open=true&limit=100");
  assert.ok(openRides.some((trip) => trip.id === open));
  assert.ok(openRides.every((trip) => trip.status !== "completed" && trip.status !== "cancelled"));

  await kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() where id = ${open}`);
  for (const who of [passenger, driver]) assert.deepEqual(await ids(who, "?open=true"), []);
});

test("a ride that still looks for a driver is open, and tells its passenger how long the search has gone on", { skip }, async () => {
  const { REQUEST_TTL_MS } = await import("../lib/dispatch");
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("requested", null);
  await kit.db.execute(kit.sql`update trips set created_at = now() - interval '100 seconds' where id = ${id}`);

  const assertSearching = async (what: string) => {
    const [listed] = await list(passenger, "?open=true");
    for (const trip of [listed, (await kit.call("GET", `/trips/${id}`, passenger.token)).json.trip]) {
      assert.equal(trip.id, id, what);
      assert.equal(trip.status, "requested", what);
      // Some seconds of room: the database's clock and this computer's can differ.
      assert.ok(trip.searchElapsedSeconds >= 90 && trip.searchElapsedSeconds < 130, `${what}: ${trip.searchElapsedSeconds}`);
      assert.equal(trip.searchLimitSeconds, REQUEST_TTL_MS / 1000, what);
    }
  };
  await assertSearching("no offer yet");
  assert.deepEqual(await ids(driver, "?open=true"), [], "nobody was asked");

  await kit.db.execute(kit.sql`
    update trips set status = 'matched', driver_id = ${driver.id}, vehicle_id = ${driver.vehicleId}, vehicle_class = 'ctrike',
      matched_at = now(), offer_expires_at = now() + interval '30 seconds' where id = ${id}`);
  await assertSearching("an offer is out");
  const [offer] = await list(driver, "?open=true");
  assert.equal(offer.id, id);
  assert.equal(offer.status, "matched");
  assert.equal(offer.searchElapsedSeconds, null, "the search time is for the passenger");
  assert.equal(offer.searchLimitSeconds, null);
});

test("the driver of the ride reads the passenger's photo from Accept until the ride ends", { skip }, async () => {
  for (const outcome of ["completed", "cancelled"] as const) {
    const driver = await kit.createDriver();
    const passenger = await passengerWithPhoto();
    const { id } = await kit.createTrip("matched", driver, passenger);
    const asked = await photo(id, driver);
    assert.equal(asked.status, 409, "asked, not accepted yet");
    assert.ok(!asked.text.includes("PHOTO"));

    assert.equal((await kit.call("POST", `/trips/${id}/accept`, driver.token)).status, 200);
    for (const status of ["accepted", "arrived", "in_progress"]) {
      await kit.db.execute(kit.sql`update trips set status = ${status} where id = ${id}`);
      const res = await photo(id, driver);
      assert.equal(res.status, 200, status);
      assert.deepEqual(res.json, { avatarUrl: PHOTO }, status);
    }
    const raw = await kit.realFetch(`${kit.baseUrl}/trips/${id}/passenger-photo`, {
      headers: { ...callerAddress, authorization: `Bearer ${driver.token}` },
    });
    assert.equal(raw.headers.get("cache-control"), "no-store");
    await raw.text();

    await kit.db.execute(kit.sql`
      update trips set status = ${outcome}, cancelled_by_role = ${outcome === "cancelled" ? "admin" : null} where id = ${id}`);
    const over = await photo(id, driver);
    assert.equal(over.status, 409, outcome);
    assert.ok(!over.text.includes("PHOTO"));
  }
});

test("no photo, and a switched-off account, answer null", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const assertNull = async (what: string) => {
    const res = await photo(id, driver);
    assert.equal(res.status, 200, what);
    assert.deepEqual(res.json, { avatarUrl: null }, what);
  };
  await assertNull("no photo");
  await kit.db.execute(kit.sql`update users set avatar_url = ${PHOTO} where id = ${passenger.id}`);
  assert.deepEqual((await photo(id, driver)).json, { avatarUrl: PHOTO });
  await kit.db.execute(kit.sql`update users set is_active = false where id = ${passenger.id}`);
  await assertNull("switched off");
});

test("nobody else reads the photo: another driver, one who was only asked, the passenger, the office", { skip }, async () => {
  const driver = await kit.createDriver();
  const passenger = await passengerWithPhoto();
  const { id } = await kit.createTrip("accepted", driver, passenger);
  for (const who of [await kit.createDriver(), passenger, await kit.createUser("admin")]) {
    const res = await photo(id, who);
    assert.equal(res.status, 403);
    assert.ok(!res.text.includes("PHOTO"));
  }

  const asked = await kit.createDriver();
  const other = await passengerWithPhoto();
  const missed = await endedRide("matched", "cancelled", asked, other);
  assert.equal((await photo(missed, asked)).status, 403, "the ride ended before this driver answered");

  assert.equal((await photo(2_147_483_647, driver)).status, 404);
  for (const bad of ["abc", "0", "-1", "1.5"]) assert.equal((await photo(bad, driver)).status, 400, bad);
});

test("no other answer has the photo for the driver or the passenger; the office keeps it", { skip }, async () => {
  const driver = await kit.createDriver();
  const passenger = await passengerWithPhoto();
  const admin = await kit.createUser("admin");
  const { id } = await kit.createTrip("accepted", driver, passenger);
  for (const who of [driver, passenger]) {
    const detail = await kit.call("GET", `/trips/${id}`, who.token);
    assert.equal(detail.json.passenger.id, passenger.id);
    assert.equal(detail.json.passenger.avatarUrl, null);
    const rides = await kit.call("GET", "/trips?open=true", who.token);
    assert.equal(rides.json.trips[0].id, id);
    for (const text of [detail.text, rides.text]) assert.ok(!text.includes("PHOTO"));
  }
  assert.equal((await kit.call("GET", `/trips/${id}`, admin.token)).json.passenger.avatarUrl, PHOTO);
});

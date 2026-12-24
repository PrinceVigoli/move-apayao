import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { LEGACY_DEFAULT_FARE_POLICY, estimateFare } from "./fare";
import { haversineKm } from "./service-area";
import { createTripKit, tripTestSkip as skip, type DriverAccount, type TripKit } from "./trip-test-kit";

/**
 * Release 2, contract 3.3 and 3.4: an offer carries the asked driver's own road
 * to the pickup and the fare with it. Accepting fixes that fare, and only a
 * fare more than 10 pesos over the estimate opens the question. OSRM is a
 * small local server. Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.38, lon: 121.5 };
const TRIP_KM = 2;
let kit: TripKit;
let dispatch: typeof import("./dispatch");
let osrm: Server;
let osrmCalls = 0;
/** Road metres by the driver's latitude; "error" = OSRM fails. */
let road: (lat: number) => number | null | "error" | Promise<number | null | "error"> = () => 1500;
let onlineIds: string[] = [];
const savedUrl = process.env.OSRM_URL;

before(async () => {
  if (skip) return;
  kit = await createTripKit(SPOT);
  dispatch = await import("./dispatch");
  osrm = createServer(async (req, res) => {
    osrmCalls += 1;
    const from = new URL(req.url!, "http://osrm").pathname.split("/").at(-1)!.split(";")[0]!;
    const meters = await road(Number(from.split(",")[1]));
    res.writeHead(meters === "error" ? 500 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(meters === "error" ? { code: "Error" } : { code: "Ok", distances: [[meters]] }));
  });
  await new Promise<void>((resolve) => osrm.listen(0, "127.0.0.1", resolve));
  process.env.OSRM_URL = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}`;
});
after(async () => {
  if (savedUrl === undefined) delete process.env.OSRM_URL;
  else process.env.OSRM_URL = savedUrl;
  if (skip) return;
  osrm.closeAllConnections();
  await new Promise((resolve) => osrm.close(resolve));
  await kit.close();
});
beforeEach(async () => {
  if (skip) return;
  road = () => 1500;
  osrmCalls = 0;
  for (const id of onlineIds) await kit.redis.removeDriverGeo(id);
  onlineIds = [];
});

const fare = (km: number, passengers = 1) => estimateFare(km, passengers, LEGACY_DEFAULT_FARE_POLICY);
const guess = (north: number) => Math.round(haversineKm(SPOT, { lat: SPOT.lat + north, lon: SPOT.lon }) * 1.3 * 1000) / 1000;
/** A c-trike this far north of the pickup (0.01 is about 1.1 km), open for rides. */
const online = async (north = 0.01): Promise<DriverAccount> => {
  const driver = await kit.createDriver({ lat: SPOT.lat + north, lon: SPOT.lon });
  onlineIds.push(driver.id);
  await kit.goOnline(driver);
  return driver;
};
/** A ride booked since release 2: the estimate is on the row. */
const booked = async (estimate = fare(TRIP_KM), canConfirm = true) => {
  const trip = await kit.createTrip("requested", null);
  await kit.db.execute(kit.sql`update trips set fare_amount = ${estimate}, estimated_fare_amount = ${estimate},
    fare_confirm_supported = ${canConfirm}, pickup_address = 'Market', dropoff_address = 'School' where id = ${trip.id}`);
  return trip;
};
const row = async (id: number) => (await kit.rows(kit.sql`select * from trips where id = ${id}`))[0]!;
const attempt = async (id: number, driver: DriverAccount) =>
  (await kit.rows(kit.sql`select * from trip_offer_attempts where trip_id = ${id} and driver_id = ${driver.id}`))[0];
const accept = (id: number, driver: DriverAccount) => kit.call("POST", `/trips/${id}/accept`, driver.token);
const pushTo = (phone: string) => kit.waitFor(() => kit.pushes.find((p) => p.to === phone), "the push");
const quote = (fareAmount: number, pickupLegKm = 1.5) => ({ pickupLegKm, pickupLegSource: "osrm" as const, fareAmount });
const target = (driver: DriverAccount) => ({ driverId: driver.id, ttlMs: 30_000, mode: "nearest" as const, serviceClass: "ctrike" });
/** Out on offer at `newFare`, without dispatch. */
const offered = async (driver: DriverAccount, estimate: number, newFare: number, canConfirm = true) => {
  const trip = await booked(estimate, canConfirm);
  const result = await dispatch.commitOffer(trip.id, target(driver), driver.vehicleId, quote(newFare));
  assert.equal(result.kind, "matched");
  return trip;
};

test("offer: the leg and the fare are on the trip and the attempt; only the driver sees them", { skip }, async () => {
  const driver = await online();
  const { id, passenger } = await booked();
  const phone = await kit.registerPhone(driver);
  const offer = await dispatch.offerTrip(id);
  assert.equal(offer?.driverId, driver.id);

  for (const stored of [await row(id), await attempt(id, driver)]) {
    assert.equal(stored.pickup_leg_km, 1.5);
    assert.equal(stored.pickup_leg_source, "osrm");
    assert.equal(stored.fare_amount, fare(3.5));
  }
  assert.equal((await row(id)).estimated_fare_amount, fare(TRIP_KM));
  assert.equal((await row(id)).distance_km, TRIP_KM);

  const forDriver = (await kit.call("GET", `/trips/${id}`, driver.token)).json.trip;
  assert.equal(forDriver.fareAmount, fare(3.5));
  assert.equal(forDriver.pickupLegKm, 1.5);
  assert.equal(forDriver.pickupLegApproximate, false);
  const forPassenger = (await kit.call("GET", `/trips/${id}`, passenger.token)).json.trip;
  assert.equal(forPassenger.fareAmount, fare(TRIP_KM));
  assert.equal(forPassenger.pickupLegKm, null);

  const push = await pushTo(phone);
  assert.equal(push.title, "New ride request");
  assert.equal(push.body, "To pickup 1.5 km · Trip 2.0 km · ₱68\nMarket → School");
  assert.deepEqual(push.data, { type: "trip_offer", tripId: id, ttlMs: 30_000 });
  assert.equal(push.channelId, "ride-offers-v1");
  assert.equal(push.ttl, 30);
});

test("offer: no OSRM answer gives the straight line x 1.3, marked approximate", { skip }, async () => {
  road = () => "error";
  const driver = await online(0.02);
  const phone = await kit.registerPhone(driver);
  const { id } = await booked();
  await dispatch.offerTrip(id);
  const stored = await row(id);
  assert.equal(stored.pickup_leg_km, guess(0.02));
  assert.equal(stored.pickup_leg_source, "straight_line");
  assert.equal(stored.fare_amount, fare(TRIP_KM + guess(0.02)));
  assert.match((await pushTo(phone)).body, /^To pickup about 2\.9 km · Trip 2\.0 km · ₱/);
  assert.equal((await kit.call("GET", `/trips/${id}`, driver.token)).json.trip.pickupLegApproximate, true);
});

test("decline: the fare goes back to the estimate, and the next driver gets their own", { skip }, async () => {
  const first = await online(0.01);
  const { id } = await booked(fare(TRIP_KM) + 2);
  await dispatch.offerTrip(id);
  const declined = await kit.call("POST", `/trips/${id}/decline`, first.token, { reason: "too_far" });
  assert.equal(declined.status, 200);
  assert.equal(declined.json.trip.fareAmount, fare(TRIP_KM) + 2);
  const released = await row(id);
  assert.equal(released.status, "requested");
  assert.equal(released.fare_amount, fare(TRIP_KM) + 2);
  assert.equal(released.pickup_leg_km, null);
  assert.equal(released.pickup_leg_source, null);

  road = () => 3000;
  const second = await online(0.02);
  assert.equal((await dispatch.offerTrip(id))?.driverId, second.id);
  assert.equal((await row(id)).fare_amount, fare(5));
  assert.equal((await row(id)).pickup_leg_km, 3);
  assert.equal((await attempt(id, second)).fare_amount, fare(5));
  assert.equal((await attempt(id, first)).fare_amount, fare(3.5), "the first offer stays on record");
});

test("time-out: the fare goes back to the estimate too", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await offered(driver, 60, 82);
  await kit.db.execute(kit.sql`update trips set offer_expires_at = now() - interval '1 second' where id = ${id}`);
  assert.ok(await kit.db.transaction((trx) => dispatch.rematchTrip(trx, id, driver.id, "expired")));
  const released = await row(id);
  assert.equal(released.fare_amount, 60);
  assert.equal(released.pickup_leg_km, null);
});

test("accept keeps the offered fare and leg, wherever the driver is by then", { skip }, async () => {
  const driver = await online();
  const { id } = await booked(fare(3.5));
  await dispatch.offerTrip(id);
  road = () => 9000;
  await kit.db.execute(kit.sql`update driver_profiles set current_lat = ${SPOT.lat + 0.05} where user_id = ${driver.id}`);
  const calls = osrmCalls;
  const res = await accept(id, driver);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.trip.fareAmount, fare(3.5));
  assert.equal(res.json.trip.pickupLegKm, 1.5);
  assert.equal(res.json.trip.fareConfirm, null);
  assert.equal((await row(id)).fare_amount, fare(3.5));
  assert.equal(osrmCalls, calls);
});

test("accept: more than 10 pesos over the estimate asks; exactly 10, less or lower does not", { skip }, async () => {
  for (const [newFare, asks] of [[71, true], [70, false], [61, false], [50, false]] as const) {
    const driver = await kit.createDriver();
    const { id, passenger } = await offered(driver, 60, newFare);
    const phone = await kit.registerPhone(passenger);
    const res = await accept(id, driver);
    assert.equal(res.status, 200);
    assert.equal(res.json.trip.fareAmount, newFare);
    const question = res.json.trip.fareConfirm;
    const push = await pushTo(phone);
    assert.deepEqual(push.data, { type: "trip_status", tripId: id, status: "accepted" });
    const [{ left }] = await kit.rows(kit.sql`select extract(epoch from fare_confirm_expires_at - now())::float8 as left from trips where id = ${id}`);
    if (asks) {
      assert.equal(question.status, "pending");
      assert.equal(question.estimateFareAmount, 60);
      assert.equal(question.newFareAmount, 71);
      assert.ok(left > 20 && left <= 30, String(left));
      assert.equal(push.title, "New fare ₱71");
      assert.equal(push.body, "Your driver is farther away. Keep the ride or cancel for free within 30 seconds.");
    } else {
      assert.equal(question, null, String(newFare));
      assert.equal(left, null);
      assert.equal(push.title, "Your driver accepted");
      assert.equal(push.body, `Your driver is on the way. Fare ₱${newFare}.`);
    }
  }
});

test("accept: an old passenger app is never asked, so its driver never waits", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await offered(driver, 60, 120, false);
  const res = await accept(id, driver);
  assert.equal(res.json.trip.fareConfirm, null);
  assert.equal(res.json.trip.fareAmount, 120);
  assert.equal((await kit.call("POST", `/trips/${id}/start`, driver.token)).json.code, "NOT_ARRIVED");
});

test("a ride booked before the update keeps its fare and gets no leg", { skip }, async () => {
  const driver = await online();
  const phone = await kit.registerPhone(driver);
  const { id } = await kit.createTrip("requested", null);
  await kit.db.execute(kit.sql`update trips set pickup_address = 'Market', dropoff_address = 'School', fare_confirm_supported = true where id = ${id}`);
  assert.equal((await dispatch.offerTrip(id))?.driverId, driver.id);
  for (const stored of [await row(id), await attempt(id, driver)]) {
    assert.equal(stored.pickup_leg_km, null);
    assert.equal(stored.pickup_leg_source, null);
  }
  assert.equal((await row(id)).fare_amount, 60);
  assert.equal(osrmCalls, 0);
  assert.equal((await pushTo(phone)).body, "Trip 2.0 km · ₱60\nMarket → School");
  const res = await accept(id, driver);
  assert.equal(res.json.trip.fareAmount, 60);
  assert.equal(res.json.trip.fareConfirm, null);
});

test("a ride out on offer at the update keeps its fare when it comes back", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await kit.createTrip("matched", driver);
  assert.ok(await kit.db.transaction((trx) => dispatch.rematchTrip(trx, id, driver.id, "declined")));
  assert.equal((await row(id)).fare_amount, 60);
});

test("the fare uses the policy the ride was booked with, and its seats", { skip }, async () => {
  const [policy] = await kit.rows(kit.sql`insert into fare_policies (name, base_fare, per_km_fare, minimum_fare, extra_passenger_fare, is_active)
    values ('Offer fare test', 100, 20, 100, 5, false) returning id`);
  const { id } = await booked(140);
  try {
    await online();
    await kit.db.execute(kit.sql`update trips set fare_policy_id = ${policy.id}, passenger_count = 3 where id = ${id}`);
    await dispatch.offerTrip(id);
    assert.equal((await row(id)).fare_amount, 100 + 3.5 * 20 + 2 * 5);
  } finally {
    await kit.db.execute(kit.sql`update trips set fare_policy_id = null where id = ${id}`);
    await kit.db.execute(kit.sql`delete from fare_policies where id = ${policy.id}`);
  }
});

test("OSRM is asked outside every transaction: the trip and the driver are free meanwhile", { skip }, async () => {
  const driver = await online();
  const { id } = await booked();
  let free: unknown = "never asked";
  road = async () => {
    try {
      free = await kit.db.transaction(async (trx) => {
        await trx.execute(kit.sql`select id from trips where id = ${id} for update nowait`);
        const { rows } = await trx.execute<{ ok: boolean }>(kit.sql`select pg_try_advisory_xact_lock(hashtext(${`driver:${driver.id}`})) as ok`);
        return rows[0]!.ok;
      });
    } catch (err) {
      free = err;
    }
    return 1500;
  };
  assert.ok(await dispatch.offerTrip(id));
  assert.equal(free, true);
});

test("the passenger cancels while OSRM is asked: no offer, and the driver is free again", { skip }, async () => {
  const driver = await online();
  const { id } = await booked();
  road = async () => {
    await kit.db.execute(kit.sql`update trips set status = 'cancelled', cancelled_by_role = 'passenger' where id = ${id}`);
    return 1500;
  };
  assert.equal(await dispatch.offerTrip(id), null);
  assert.equal((await row(id)).status, "cancelled");
  assert.equal(await attempt(id, driver), undefined);
  assert.equal(await kit.redis.claimDriver(driver.id), true, "back in the index");
});

test("a driver with no known place, or one over 3 minutes old, is skipped as busy", { skip }, async () => {
  const unknown = await online(0.005);
  await kit.db.execute(kit.sql`update driver_profiles set current_lat = null, current_lon = null where user_id = ${unknown.id}`);
  const slow = await online(0.01);
  const old = await online(0.02);
  const fresh = await online(0.03);
  const { id } = await booked();
  // While the first quote runs, that driver goes off duty and the next one's place grows old.
  road = async (lat) => {
    if (lat > SPOT.lat + 0.015) return 1500;
    await kit.db.execute(kit.sql`update driver_profiles set is_on_shift = false where user_id = ${slow.id}`);
    await kit.db.execute(kit.sql`update driver_profiles set last_location_at = now() - interval '4 minutes' where user_id = ${old.id}`);
    return 1500;
  };
  assert.equal((await dispatch.offerTrip(id))?.driverId, fresh.id);
  for (const skipped of [unknown, slow, old]) assert.equal(await attempt(id, skipped), undefined, "not counted as an offer");
  assert.equal(osrmCalls, 2, "no quote without a place");
});

test("a driver over 10 km from the pickup is not offered the ride, and keeps their place in the terminal line", { skip }, async () => {
  const [terminal] = await kit.rows(kit.sql`insert into trike_terminals (name, position)
    values (${`Far terminal ${Date.now()}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326)) returning id`);
  const inLine = async (north: number) => {
    const driver = await online(north);
    await kit.db.execute(kit.sql`insert into trike_terminal_queue (terminal_id, driver_id, service_class) values (${terminal.id}, ${driver.id}, 'ctrike')`);
    return driver;
  };
  try {
    // First in line, but their phone says 50 km away; the next one is a bit under 10 km away, 11 km by road.
    road = () => 11_000;
    const far = await inLine(0.45);
    const next = await inLine(0.089);
    // Also a ride booked before release 2, which keeps its fare.
    const rides = [{ ...(await booked()), newFare: fare(TRIP_KM + 11) }, { ...(await kit.createTrip("requested", null)), newFare: 60 }];
    for (const { id, newFare } of rides) {
      await kit.db.execute(kit.sql`update trips set terminal_id = ${terminal.id} where id = ${id}`);
      assert.equal((await dispatch.offerTrip(id))?.driverId, next.id);
      assert.equal((await attempt(id, next)).mode, "terminal");
      assert.equal((await row(id)).fare_amount, newFare);
      assert.equal(await attempt(id, far), undefined, "not counted as an offer");
      const [place] = await kit.rows(kit.sql`select left_at, consecutive_expired_offers from trike_terminal_queue where driver_id = ${far.id}`);
      assert.deepEqual(place, { left_at: null, consecutive_expired_offers: 0 });
      await kit.db.execute(kit.sql`update trips set status = 'cancelled', cancelled_by_role = 'passenger' where id = ${id}`);
      await kit.goOnline(next);
    }
    // Alone in the line: nobody is offered the ride, and it goes on looking.
    await kit.db.execute(kit.sql`update driver_profiles set is_on_shift = false where user_id = ${next.id}`);
    const { id } = await booked();
    await kit.db.execute(kit.sql`update trips set terminal_id = ${terminal.id} where id = ${id}`);
    assert.equal(await dispatch.offerTrip(id), null);
    assert.equal((await row(id)).status, "requested");
  } finally {
    await kit.db.execute(kit.sql`update trips set terminal_id = null where terminal_id = ${terminal.id}`);
    await kit.db.execute(kit.sql`delete from trike_terminal_queue where terminal_id = ${terminal.id}`);
    await kit.db.execute(kit.sql`delete from trike_terminals where id = ${terminal.id}`);
  }
});

test("OSRM is waited for once per run after it fails; one missing road does not stop it", { skip }, async () => {
  for (const [answer, calls, source] of [["error", 1, "straight_line"], [null, 2, "osrm"]] as const) {
    for (const id of onlineIds) await kit.redis.removeDriverGeo(id);
    onlineIds = [];
    const first = await online(0.01);
    const second = await online(0.02);
    const { id } = await booked();
    osrmCalls = 0;
    road = async (lat) => {
      if (lat > SPOT.lat + 0.015) return 2500;
      await kit.db.execute(kit.sql`update driver_profiles set is_on_shift = false where user_id = ${first.id}`);
      return answer;
    };
    assert.equal((await dispatch.offerTrip(id))?.driverId, second.id);
    assert.equal(osrmCalls, calls);
    assert.equal((await row(id)).pickup_leg_source, source);
  }
});

test("a booking through the API is offered at the driver's own fare, and shows the passenger the estimate", { skip }, async () => {
  await kit.seedRoute(kit.spot, kit.dropoff, TRIP_KM);
  const driver = await online();
  const passenger = await kit.createUser("passenger");
  const res = await kit.call("POST", "/trips", passenger.token, kit.bookingBody({ shownFareAmount: 60, shownPickupLegKm: null, canConfirmFare: true }));
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.trip.status, "requested");
  assert.equal(res.json.trip.fareAmount, 60);
  const stored = await row(res.json.trip.id);
  assert.equal(stored.driver_id, driver.id);
  assert.equal(stored.pickup_leg_km, 1.5);
  const accepted = await accept(stored.id, driver);
  assert.equal(accepted.json.trip.fareAmount, stored.fare_amount);
  assert.equal(accepted.json.trip.fareConfirm === null, stored.fare_amount <= 70);
});

test("accept remembers the queue place it closed", { skip }, async () => {
  const driver = await kit.createDriver();
  const [terminal] = await kit.rows(kit.sql`insert into trike_terminals (name, position)
    values (${`Offer terminal ${driver.id}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326)) returning id`);
  try {
    const [entry] = await kit.rows(kit.sql`insert into trike_terminal_queue (terminal_id, driver_id, service_class)
      values (${terminal.id}, ${driver.id}, 'ctrike') returning id`);
    const queued = await offered(driver, 60, 65);
    assert.equal((await accept(queued.id, driver)).status, 200);
    assert.equal((await attempt(queued.id, driver)).closed_queue_entry_id, entry.id);
    assert.equal((await attempt(queued.id, driver)).outcome, "accepted");
  } finally {
    await kit.db.execute(kit.sql`delete from trike_terminal_queue where terminal_id = ${terminal.id}`);
    await kit.db.execute(kit.sql`delete from trike_terminals where id = ${terminal.id}`);
  }
  const plain = await kit.createDriver();
  const other = await offered(plain, 60, 65);
  assert.equal((await accept(other.id, plain)).status, 200);
  assert.equal((await attempt(other.id, plain)).closed_queue_entry_id, null);
});

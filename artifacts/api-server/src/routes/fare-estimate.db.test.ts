import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { estimateFare, type FarePolicyParts } from "../lib/fare";
import { decodePolyline, encodePolyline } from "../lib/road-match";
import { haversineKm } from "../lib/service-area";
import { createTripKit, tripTestSkip as skip, type DriverAccount, type TripKit } from "../lib/trip-test-kit";

/**
 * Release 2, contract 3.3: the fare pays for the driver's road to the pickup.
 * The estimate, the booking and the c-trike cards all count it, and a booking
 * keeps the fare the passenger saw together with the leg that was in it. OSRM
 * is a small local server. Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.25, lon: 121.3 };
const TRIP_KM = 2;
let kit: TripKit;
let policy: FarePolicyParts;
let osrm: Server;
let osrmUrl: string;
let osrmCalls = 0;
/** Road metres OSRM gives every driver, or by the driver's latitude; null = OSRM answers with an error. */
let roadMeters: number | ((lat: number) => number) | null = 1500;
/** The road OSRM gives from the pickup to the destination; null = it has none. Google never has one here. */
let ownRoad: { meters: number; seconds: number } | null = null;
let onlineIds: string[] = [];
const savedUrl = process.env.OSRM_URL;

before(async () => {
  if (skip) return;
  kit = await createTripKit(SPOT);
  await kit.seedRoute(kit.spot, kit.dropoff, TRIP_KM);
  const { getActiveFarePolicy } = await import("./fare-policy");
  policy = await getActiveFarePolicy();
  osrm = createServer((req, res) => {
    const { pathname } = new URL(req.url!, "http://osrm");
    const points = pathname.split("/").at(-1)!.split(";");
    if (pathname.startsWith("/route/")) {
      const line = points.map((point) => point.split(",").map(Number).reverse() as [number, number]);
      const legs = [{ distance: ownRoad?.meters, duration: ownRoad?.seconds }];
      res.writeHead(ownRoad ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(ownRoad ? { code: "Ok", routes: [{ geometry: encodePolyline(line), legs }] } : { code: "NoRoute" }));
      return;
    }
    osrmCalls += 1;
    const driverLats = points.slice(0, -1).map((point) => Number(point.split(",")[1]));
    const meters = (lat: number) => (typeof roadMeters === "function" ? roadMeters(lat) : roadMeters);
    res.writeHead(roadMeters === null ? 500 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(roadMeters === null ? { code: "Error" } : { code: "Ok", distances: driverLats.map((lat) => [meters(lat)]) }));
  });
  await new Promise<void>((resolve) => osrm.listen(0, "127.0.0.1", resolve));
  osrmUrl = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}`;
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
  process.env.OSRM_URL = osrmUrl;
  roadMeters = 1500;
  ownRoad = null;
  osrmCalls = 0;
  for (const id of onlineIds) await kit.redis.removeDriverGeo(id);
  onlineIds = [];
});

const online = async (north = 0.01): Promise<DriverAccount> => {
  const driver = await kit.createDriver({ lat: SPOT.lat + north, lon: SPOT.lon });
  onlineIds.push(driver.id);
  await kit.goOnline(driver);
  return driver;
};
const fare = (km: number, passengers = 1) => estimateFare(km, passengers, policy);
const guess = (north: number) => Math.round(haversineKm(SPOT, { lat: SPOT.lat + north, lon: SPOT.lon }) * 1.3 * 1000) / 1000;
const estimate = async (extra: Record<string, unknown> = {}) => {
  const passenger = await kit.createUser("passenger");
  const { clientRequestId: _unused, ...body } = kit.bookingBody(extra);
  return kit.call("POST", "/trips/fare-estimate", passenger.token, body);
};
/** Books as a fresh passenger; gives the answer and the row as stored. */
const book = async (extra: Record<string, unknown> = {}) => {
  const passenger = await kit.createUser("passenger");
  const body = kit.bookingBody(extra);
  const res = await kit.call("POST", "/trips", passenger.token, body);
  const [row] = await kit.rows(kit.sql`select * from trips where passenger_id = ${passenger.id}`);
  return { res, row, passenger, body };
};
const near = async (query: string) => {
  const passenger = await kit.createUser("passenger");
  return kit.call("GET", `/drivers/nearby?lat=${SPOT.lat}&lon=${SPOT.lon}${query}`, passenger.token);
};

test("estimate: adds the nearest c-trike's road to the pickup", { skip }, async () => {
  await online();
  const res = await estimate();
  assert.equal(res.status, 200, res.text);
  const { route, ...rest } = res.json;
  assert.deepEqual(rest, {
    fareAmount: fare(3.5),
    tripKm: TRIP_KM,
    pickupLegKm: 1.5,
    pickupLegApproximate: false,
    tripOnlyFareAmount: fare(TRIP_KM),
  });
  // The route stays the passenger's own trip: old apps draw it.
  assert.equal(route.distanceKm, TRIP_KM);
  assert.equal(route.source, "google_routes");
});

test("estimate: counts the seats in both fares", { skip }, async () => {
  await online();
  const res = await estimate({ passengerCount: 3 });
  assert.equal(res.json.fareAmount, fare(3.5, 3));
  assert.equal(res.json.tripOnlyFareAmount, fare(TRIP_KM, 3));
});

test("estimate: OSRM down gives the straight line x 1.3, marked approximate", { skip }, async () => {
  await online(0.02);
  roadMeters = null;
  const res = await estimate();
  assert.equal(res.status, 200);
  assert.equal(res.json.pickupLegKm, guess(0.02));
  assert.equal(res.json.pickupLegApproximate, true);
  assert.equal(res.json.fareAmount, fare(TRIP_KM + guess(0.02)));
});

test("estimate: nobody online gives a null leg and the trip-only fare", { skip }, async () => {
  const res = await estimate();
  assert.equal(res.status, 200);
  assert.equal(res.json.pickupLegKm, null);
  assert.equal(res.json.pickupLegApproximate, false);
  assert.equal(res.json.fareAmount, fare(TRIP_KM));
  assert.equal(res.json.tripOnlyFareAmount, fare(TRIP_KM));
  assert.equal(osrmCalls, 0);
});

test("estimate: no road route is still 503, whoever is online", { skip }, async () => {
  await online();
  const res = await estimate({ dropoffLat: SPOT.lat - 0.02 });
  assert.equal(res.status, 503);
  assert.equal(typeof res.json.error, "string");
});

test("estimate: Google gives no road, so the fare is made from our own road", { skip }, async () => {
  await online();
  ownRoad = { meters: 2600, seconds: 400 };
  const res = await estimate({ dropoffLat: SPOT.lat - 0.021 });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.route.source, "osrm");
  assert.equal(res.json.route.durationSeconds, 400);
  assert.equal(res.json.tripKm, 2.6);
  assert.equal(res.json.fareAmount, fare(2.6 + 1.5));
  assert.equal(res.json.tripOnlyFareAmount, fare(2.6));
});

test("booking: no road from anyone books nothing; our own road is kept with the trip", { skip }, async () => {
  const dropoffLat = SPOT.lat - 0.022;
  const refused = await book({ dropoffLat });
  assert.equal(refused.res.status, 503);
  assert.equal(refused.row, undefined);

  ownRoad = { meters: 2600, seconds: 400 };
  const { res, row } = await book({ dropoffLat });
  assert.equal(res.status, 201, res.text);
  assert.equal(row.distance_km, 2.6);
  assert.equal(row.distance_source, "osrm");
  assert.equal(row.route_duration_seconds, 400);
  assert.equal(row.estimated_fare_amount, fare(2.6));
  assert.deepEqual(decodePolyline(row.route_polyline, 5), [[SPOT.lat, SPOT.lon], [dropoffLat, SPOT.lon]]);
  assert.equal(res.json.trip.distanceSource, "osrm");
});

test("booking: the shown fare is stored with the shown leg", { skip }, async () => {
  await online();
  const shown = fare(TRIP_KM + 0.9);
  const { res, row } = await book({ shownFareAmount: shown, shownPickupLegKm: 0.9, canConfirmFare: true });
  assert.equal(res.status, 201, res.text);
  assert.equal(row.estimated_fare_amount, shown);
  assert.equal(row.estimated_pickup_leg_km, 0.9);
  assert.equal(row.fare_confirm_supported, true);
  assert.equal(row.distance_km, TRIP_KM);
  assert.equal(res.json.trip.estimatedFareAmount, shown);
  assert.equal(res.json.trip.estimatedPickupLegKm, 0.9);
  assert.equal(res.json.trip.fareAmount, shown);
  assert.equal(res.json.trip.fareConfirm, null);
});

test("booking: a shown null leg stays null, also when a c-trike came online since", { skip }, async () => {
  await online();
  const { row } = await book({ shownFareAmount: fare(TRIP_KM), shownPickupLegKm: null });
  assert.equal(row.estimated_fare_amount, fare(TRIP_KM));
  assert.equal(row.estimated_pickup_leg_km, null);
});

test("booking: a shown leg is kept when the c-trike went off duty since", { skip }, async () => {
  const { row } = await book({ shownFareAmount: fare(3.5), shownPickupLegKm: 1.5 });
  assert.equal(row.estimated_fare_amount, fare(3.5));
  assert.equal(row.estimated_pickup_leg_km, 1.5);
  assert.equal(row.fare_amount, fare(3.5));
});

test("booking: a shown fare without its leg takes the server's leg", { skip }, async () => {
  await online();
  const { row } = await book({ shownFareAmount: fare(3.5) + 3 });
  assert.equal(row.estimated_fare_amount, fare(3.5) + 3);
  assert.equal(row.estimated_pickup_leg_km, 1.5);
});

test("booking: a shown fare under the trip-only fare is ignored, and so is its leg", { skip }, async () => {
  for (const shownPickupLegKm of [0.1, null]) {
    await online();
    const { res, row } = await book({ shownFareAmount: fare(TRIP_KM) - 1, shownPickupLegKm });
    assert.equal(res.status, 201);
    assert.equal(row.estimated_fare_amount, fare(3.5));
    assert.equal(row.estimated_pickup_leg_km, 1.5);
  }
});

test("booking: an old app sends none of it: the server's own estimate, and never asked", { skip }, async () => {
  await online();
  const withDriver = await book();
  assert.equal(withDriver.row.estimated_fare_amount, fare(3.5));
  assert.equal(withDriver.row.estimated_pickup_leg_km, 1.5);
  assert.equal(withDriver.row.fare_confirm_supported, false);
  assert.equal(withDriver.res.json.trip.fareAmount, fare(3.5));
  const nobody = await book();
  assert.equal(nobody.row.status, "requested");
  assert.equal(nobody.row.estimated_fare_amount, fare(TRIP_KM));
  assert.equal(nobody.row.estimated_pickup_leg_km, null);
  assert.equal(nobody.row.fare_amount, fare(TRIP_KM));
});

test("booking: sending it again keeps the first estimate", { skip }, async () => {
  const { row, passenger, body } = await book({ shownFareAmount: fare(3.5), shownPickupLegKm: 1.5 });
  const again = await kit.call("POST", "/trips", passenger.token, { ...body, shownFareAmount: fare(9), shownPickupLegKm: 7 });
  assert.equal(again.status, 200);
  assert.equal(again.json.idempotentReplay, true);
  assert.equal(again.json.trip.id, row.id);
  assert.equal(again.json.trip.estimatedFareAmount, fare(3.5));
  assert.equal(again.json.trip.estimatedPickupLegKm, 1.5);
});

test("booking: impossible shown values are a 400 and book nothing", { skip }, async () => {
  for (const extra of [{ shownFareAmount: -1 }, { shownFareAmount: 10_001 }, { shownFareAmount: 60, shownPickupLegKm: 201 }, { canConfirmFare: "yes" }]) {
    const { res, row } = await book(extra);
    assert.equal(res.status, 400, JSON.stringify(extra));
    assert.equal(row, undefined);
  }
});

test("nearby: each c-trike has its own fare, only when tripKm is sent", { skip }, async () => {
  const drivers = [await online(0.01), await online(0.02)];
  const card = (res: Awaited<ReturnType<typeof near>>, id: string) => res.json.drivers.find((d: any) => d.userId === id);

  const plain = await near("");
  assert.equal(plain.status, 200);
  for (const d of drivers) assert.equal(card(plain, d.id).fareEstimate, null);
  assert.equal(osrmCalls, 0);

  roadMeters = (lat) => (lat < SPOT.lat + 0.015 ? 1500 : 2750);
  const priced = await near(`&tripKm=${TRIP_KM}`);
  assert.deepEqual(card(priced, drivers[0]!.id).fareEstimate, { fareAmount: fare(3.5), pickupLegKm: 1.5, approximate: false });
  assert.deepEqual(card(priced, drivers[1]!.id).fareEstimate, { fareAmount: fare(4.75), pickupLegKm: 2.75, approximate: false });
  assert.equal(osrmCalls, 1, "one call for every driver");

  const party = await near(`&tripKm=${TRIP_KM}&passengerCount=3`);
  assert.equal(card(party, drivers[0]!.id).fareEstimate.fareAmount, fare(3.5, 3));

  roadMeters = null;
  const rough = await near(`&tripKm=${TRIP_KM}`);
  assert.deepEqual(card(rough, drivers[1]!.id).fareEstimate, {
    fareAmount: fare(TRIP_KM + guess(0.02)),
    pickupLegKm: guess(0.02),
    approximate: true,
  });
});

test("nearby: an impossible tripKm or passengerCount is a 400", { skip }, async () => {
  for (const query of ["&tripKm=-1", "&tripKm=201", "&tripKm=abc", "&tripKm=2&passengerCount=0", "&tripKm=2&passengerCount=16"]) {
    assert.equal((await near(query)).status, 400, query);
  }
});

test("one passenger gets 30 estimates a minute, and does not use up somebody else's", { skip }, async () => {
  // Every new pair of places is a paid call to Google.
  const [busy, other] = [await kit.createUser("passenger"), await kit.createUser("passenger")];
  const { clientRequestId: _unused, ...body } = kit.bookingBody();
  const ask = (token: string) => kit.call("POST", "/trips/fare-estimate", token, body);
  for (let n = 1; n <= 30; n++) assert.equal((await ask(busy.token)).status, 200, `estimate ${n}`);
  const refused = await ask(busy.token);
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.json, { error: "Too many fare checks. Try again in a minute.", code: "FARE_RATE_LIMITED" });
  assert.equal((await ask(other.token)).status, 200);
});

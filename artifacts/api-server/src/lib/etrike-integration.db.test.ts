import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import type { SQL } from "drizzle-orm";

/**
 * End-to-end proofs of spec §8 for release step 1, against a real Postgres
 * with the migrated schema (0031) and a real Redis (the dispatch geo index
 * and the e-trike live store are not replaced):
 * - an online e-trike is never available, never in the geo index, never
 *   listed near a passenger and never offered a ride, even from a terminal
 *   queue row;
 * - the installed passenger v6 / driver v8 `/fixed-loop/*` responses are
 *   byte-identical before and after e-trike activity around them (the
 *   compatibility substitute: no recorded v6/v8 request log exists).
 * Skipped unless both TEST_DATABASE_URL and REDIS_URL are set. The Google
 * keys are removed for the whole file (the route is created over HTTP, so no
 * billed call; legs fall back to straight lines); the booking test sets a
 * dummy key with the road route already in the shared cache and refuses any
 * Google request. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_DATABASE_URL
  ? "TEST_DATABASE_URL is not set"
  : !process.env.REDIS_URL
    ? "REDIS_URL is not set"
    : false;

/**
 * Where this file's drivers, terminal and trip are. The dispatch geo index in
 * Redis is shared by every test file running at the same time, and other files
 * put online c-trikes at 18.2/121.1, so this spot is one no other file uses and
 * more than 10 km (the match radius) from theirs.
 */
const SPOT = { lat: 18.452, lon: 121.243 };
/** The c-trike booking: inside the pilot area, over 10 km from every other file's drivers. */
const BOOKING = { pickup: { lat: 18.43, lon: 121.4 }, dropoff: { lat: 18.44, lon: 121.4 } };
/** Three stops in Luna, each pair (and last to first) well over 60 m apart. */
const STOPS = [
  { name: "Market", lat: 18.3, lon: 121.37, isEnd: false },
  { name: "School", lat: 18.305, lon: 121.37, isEnd: false },
  { name: "Plaza", lat: 18.305, lon: 121.376, isEnd: true },
];

const GOOGLE_KEYS = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY"] as const;
const savedKeys = new Map<string, string | undefined>();

type Account = { id: string; token: string };

const run = randomUUID().slice(0, 8);
const userIds: string[] = [];
const routeIds: number[] = [];
const terminalIds: number[] = [];
let server: Server;
let baseUrl: string;

let db: typeof import("@workspace/db").db;
let sql: typeof import("drizzle-orm").sql;
let signAccessToken: typeof import("./tokens").signAccessToken;
let offerTrip: typeof import("./dispatch").offerTrip;
let redis: typeof import("./redis");
let clearEtrikeLiveState: typeof import("./etrike-live").clearEtrikeLiveState;

async function rows<T = any>(query: SQL): Promise<T[]> {
  const { rows: result } = await db.execute(query);
  return result as T[];
}
const count = async (query: SQL) => (await rows<{ n: number }>(query))[0]!.n;

async function api(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** The raw response body, as an installed app receives it. */
async function text(path: string, token: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, path);
  return res.text();
}

async function createUser(role: string): Promise<Account> {
  const email = `etrike-int-${run}-${userIds.length}@example.test`;
  const [user] = await rows<{ id: string }>(
    sql`insert into users (email, role, full_name) values (${email}, ${role}, ${`User ${run}`}) returning id`,
  );
  userIds.push(user!.id);
  return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
}

/** An approved, subscribed, off-shift driver whose last fix is at SPOT and fresh. */
async function createDriver(serviceClass: "etrike" | "ctrike" | "ejeep"): Promise<Account> {
  const d = await createUser("driver");
  const vehicleType = { etrike: "e-trike", ctrike: "c-trike", ejeep: "e-jeepney" }[serviceClass];
  await db.execute(sql`
    insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number,
                                 plate_number, is_on_shift, is_available, current_lat, current_lon, last_location_at)
    values (${d.id}, ${vehicleType}, ${serviceClass}, 'approved', 'Luna', 'LIC', ${`PL-${run}`}, false, false,
            ${SPOT.lat}, ${SPOT.lon}, now())`);
  await db.execute(sql`
    insert into subscriptions (user_id, status, starts_at, expires_at)
    values (${d.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
  return d;
}

/** An active e-trike route with one stop, by SQL; the driver is assigned through loop_vehicles. */
async function sqlRouteWith(driverId: string): Promise<number> {
  const [route] = await rows<{ id: number }>(
    sql`insert into loop_routes (name, service, is_active) values (${`Integration ${run}`}, 'etrike', true) returning id`,
  );
  routeIds.push(route!.id);
  const stop = STOPS[0]!;
  await db.execute(sql`
    insert into loop_stops (route_id, name, sequence, lat, lon) values (${route!.id}, ${stop.name}, 1, ${stop.lat}, ${stop.lon})`);
  await db.execute(sql`insert into loop_vehicles (route_id, driver_id) values (${route!.id}, ${driverId})`);
  return route!.id;
}

async function terminal(): Promise<number> {
  const [row] = await rows<{ id: number }>(sql`
    insert into trike_terminals (name, position)
    values (${`Integration terminal ${run}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326))
    returning id`);
  terminalIds.push(row!.id);
  return row!.id;
}

/** A requested trip (requested class "any") for a fresh passenger at the terminal. */
async function requestedTrip(terminalId: number): Promise<number> {
  const p = await createUser("passenger");
  const [trip] = await rows<{ id: number }>(sql`
    insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, terminal_id)
    values (${p.id}, ${SPOT.lat}, ${SPOT.lon}, ${SPOT.lat + 0.01}, ${SPOT.lon}, 'requested', ${terminalId})
    returning id`);
  return trip!.id;
}

before(async () => {
  for (const key of GOOGLE_KEYS) {
    savedKeys.set(key, process.env[key]);
    delete process.env[key];
  }
  if (skip) return;
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  ({ sql } = await import("drizzle-orm"));
  ({ db } = await import("@workspace/db"));
  ({ signAccessToken } = await import("./tokens"));
  ({ offerTrip } = await import("./dispatch"));
  ({ clearEtrikeLiveState } = await import("./etrike-live"));
  redis = await import("./redis");
  const { default: app } = await import("../app");
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  for (const key of GOOGLE_KEYS) {
    const value = savedKeys.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (skip) return;
  if (server) await new Promise((resolve) => server.close(resolve));
  // A Redis error must not stop the SQL cleanup below: leftover rows would leave an
  // approved, subscribed, available c-trike for later runs.
  for (const id of userIds) {
    await redis.removeDriverGeo(id).catch(() => undefined);
    await clearEtrikeLiveState(id).catch(() => undefined);
  }
  const list = <T>(values: T[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
  if (userIds.length) {
    const ids = list(userIds);
    await db.execute(sql`delete from trip_offer_attempts where driver_id in (${ids})
                         or trip_id in (select id from trips where passenger_id in (${ids}) or driver_id in (${ids}))`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from etrike_waits where passenger_id in (${ids})`);
    await db.execute(sql`delete from etrike_duty_sessions where driver_id in (${ids})`);
    await db.execute(sql`delete from driver_location_points where driver_id in (${ids})`);
    await db.execute(sql`delete from loop_vehicles where driver_id in (${ids})`);
  }
  if (routeIds.length) {
    const ids = list(routeIds);
    await db.execute(sql`delete from etrike_waits where route_id in (${ids})`);
    await db.execute(sql`delete from etrike_duty_sessions where route_id in (${ids})`);
    await db.execute(sql`delete from loop_vehicles where route_id in (${ids})`);
    await db.execute(sql`delete from loop_stops where route_id in (${ids})`);
    await db.execute(sql`delete from loop_routes where id in (${ids})`);
  }
  if (terminalIds.length) await db.execute(sql`delete from trike_terminals where id in (${list(terminalIds)})`);
  if (userIds.length) {
    const ids = list(userIds);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from subscriptions where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  }
});

test("an online e-trike is never in /drivers/nearby and never offered", { skip }, async () => {
  const passenger = await createUser("passenger");
  const etrike = await createDriver("etrike");
  const ctrike = await createDriver("ctrike");
  await sqlRouteWith(etrike.id);
  for (const d of [etrike, ctrike]) {
    assert.equal((await api("PUT", "/drivers/availability", d.token, { isAvailable: true })).status, 200);
    assert.equal((await api("PUT", "/drivers/location", d.token, SPOT)).status, 200);
  }
  // Eligibility itself, not only the class filters downstream:
  const avail = await rows(sql`select user_id, is_available from driver_profiles where user_id in (${etrike.id}, ${ctrike.id})`);
  assert.deepEqual(Object.fromEntries(avail.map((r: any) => [r.user_id, r.is_available])), { [etrike.id]: false, [ctrike.id]: true });
  const geo = (await redis.findNearestDrivers(SPOT.lat, SPOT.lon, 10, 50)).map((n) => n.driverId);
  assert.ok(!geo.includes(etrike.id));
  assert.ok(geo.includes(ctrike.id));
  for (const vc of ["any", "ctrike", "etrike"]) {
    const r = await api("GET", `/drivers/nearby?lat=${SPOT.lat}&lon=${SPOT.lon}&radius=10&vehicleClass=${vc}`, passenger.token);
    assert.equal(r.status, 200);
    const ids = r.json.drivers.map((x: any) => x.userId);
    assert.ok(!ids.includes(etrike.id), vc);
    assert.equal(ids.includes(ctrike.id), vc !== "etrike", vc);
    // Installed passenger v6 reads minimumFare, here on the non-empty list too.
    assert.equal(typeof r.json.minimumFare, "number", vc);
  }
  // A requested "any" trip at a terminal where the e-trike holds an open queue row.
  const terminalId = await terminal();
  await db.execute(sql`
    insert into trike_terminal_queue (terminal_id, driver_id, service_class) values (${terminalId}, ${etrike.id}, 'etrike')`);
  const tripId = await requestedTrip(terminalId);
  const matched = await offerTrip(tripId);
  assert.equal(matched?.driverId, ctrike.id);
  assert.equal(await count(sql`select count(*)::int as n from trip_offer_attempts where driver_id = ${etrike.id}`), 0);
});

test("/fixed-loop responses are byte-identical with e-trike activity around them", { skip }, async (ctx) => {
  const { FIXED_LOOP_KEY } = await import("./fixed-loop-schedule");
  const { manilaDate } = await import("./manila-time");
  const { withPilotServiceLock } = await import("./fixtures/pilot-service-lock");
  // fixed-loop-stops.db.test.ts creates and removes the same pilot service: the two take turns, so
  // neither skips because of the other and neither insert fails on the unique key.
  await withPilotServiceLock(async () => {
    const [existing] = await rows<{ id: number }>(sql`select id from fixed_loop_services where key = ${FIXED_LOOP_KEY}`);
    if (existing) {
      ctx.skip("this database already has the pilot service; the test only runs where it can create and remove it");
      return;
    }
    // The pilot e-jeep service, its driver off shift (pattern of fixed-loop-stops.db.test.ts).
    const ejeep = await createDriver("ejeep");
    const [legacy] = await rows<{ id: number }>(sql`insert into loop_routes (name) values (${`Pilot ${run}`}) returning id`);
    routeIds.push(legacy!.id);
    const [vehicle] = await rows<{ id: number }>(
      sql`insert into loop_vehicles (route_id, driver_id, status) values (${legacy!.id}, ${ejeep.id}, 'off_duty') returning id`);
    const outbound = [{ key: "market", name: "Market" }, { key: "college", name: "College", lat: 18.3321469, lon: 121.3779476 }];
    const [service] = await rows<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops, enabled)
      values (${FIXED_LOOP_KEY}, ${`Pilot ${run}`}, ${vehicle!.id}, 'EJ-1', ${JSON.stringify(outbound)}::jsonb,
              ${JSON.stringify([...outbound].reverse())}::jsonb, true)
      returning id`);
    try {
      const passenger = await createUser("passenger");
      const today = manilaDate();
      const paths = ["/fixed-loop/service", `/fixed-loop/runs?date=${today}`];
      const before = await Promise.all(paths.map((p) => text(p, passenger.token)));
      assert.notEqual(JSON.parse(before[0]!).service, null, "the pilot service is published");
      assert.ok(JSON.parse(before[1]!).runs.length > 0, "today's departures exist");

      // E-trike activity: a route made over HTTP, a driver assigned and online, a fix at stop 1, a wait at stop 2.
      const admin = await createUser("admin");
      const etrike = await createDriver("etrike");
      const created = await api("POST", "/admin/etrike/routes", admin.token, { name: `Integration HTTP ${run}`, fare: 20, stops: STOPS });
      assert.equal(created.status, 201);
      const routeId = created.json.id as number;
      routeIds.push(routeId);
      const [stop1, stop2] = created.json.stops as { id: number }[];
      assert.equal((await api("POST", `/admin/etrike/routes/${routeId}/drivers`, admin.token, { driverId: etrike.id })).status, 201);
      assert.equal((await api("PUT", "/drivers/availability", etrike.token, { isAvailable: true })).status, 200);
      assert.equal((await api("PUT", "/drivers/location", etrike.token, { lat: STOPS[0]!.lat, lon: STOPS[0]!.lon, accuracyM: 5 })).status, 200);
      const wait = await api("POST", "/etrike/waits", passenger.token, { routeId, stopId: stop2!.id, clientRequestId: `int-${run}-wait` });
      assert.equal(wait.status, 201);
      const detail = await api("GET", `/etrike/routes/${routeId}`, passenger.token);
      assert.equal(detail.status, 200);
      assert.deepEqual(detail.json.vehicles.map((v: any) => v.lastStopId), [stop1!.id]);
      assert.equal(detail.json.stops.find((s: any) => s.id === stop2!.id).waitingCount, 1);

      const after = await Promise.all(paths.map((p) => text(p, passenger.token)));
      assert.deepEqual(after, before);
    } finally {
      await db.execute(sql`delete from fixed_loop_runs where service_id = ${service!.id}`);
      await db.execute(sql`delete from fixed_loop_services where id = ${service!.id}`);
      await db.execute(sql`delete from loop_vehicles where id = ${vehicle!.id}`);
    }
  });
});

test("booking a c-trike ends the passenger's live e-trike wait (spec §5.3)", { skip }, async () => {
  const passenger = await createUser("passenger");
  const [route] = await rows<{ id: number }>(
    sql`insert into loop_routes (name, service, is_active) values (${`Integration booking ${run}`}, 'etrike', true) returning id`,
  );
  routeIds.push(route!.id);
  const [stop] = await rows<{ id: number }>(sql`
    insert into loop_stops (route_id, name, sequence, lat, lon) values (${route!.id}, 'Market', 1, ${STOPS[0]!.lat}, ${STOPS[0]!.lon})
    returning id`);
  const waited = await api("POST", "/etrike/waits", passenger.token, { routeId: route!.id, stopId: stop!.id, clientRequestId: `int-${run}-book` });
  assert.equal(waited.status, 201);
  const waitingAtStop = async () =>
    (await api("GET", `/etrike/routes/${route!.id}`, passenger.token)).json.stops.find((s: any) => s.id === stop!.id).waitingCount;
  assert.equal(await waitingAtStop(), 1);

  // POST /trips needs a road route: put one in the shared route cache, set a dummy key and refuse any Google request.
  const { pickup, dropoff } = BOOKING;
  const cacheKey = `google:route:${[pickup, dropoff].map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join("|")}`;
  await redis.getRedis().set(cacheKey, JSON.stringify({ distanceKm: 1.2, durationSeconds: 240, encodedPolyline: null, source: "google_routes" }), "EX", 600);
  const realFetch = globalThis.fetch;
  let googleCalls = 0;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("googleapis.com")) {
      googleCalls += 1;
      return Promise.resolve(new Response("{}", { status: 500 }));
    }
    return realFetch(input, init);
  }) as typeof fetch;
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "test";
  try {
    const booked = await api("POST", "/trips", passenger.token, {
      pickupLat: pickup.lat, pickupLon: pickup.lon, dropoffLat: dropoff.lat, dropoffLon: dropoff.lon,
      vehicleClass: "ctrike", clientRequestId: `int-${run}-trip`,
    });
    assert.equal(booked.status, 201, JSON.stringify(booked.json));
    assert.equal(googleCalls, 0);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    await redis.getRedis().del(cacheKey).catch(() => undefined);
  }

  // The wait ended with the booking: it no longer counts at the stop and can never be served.
  const current = await api("GET", "/etrike/waits/current", passenger.token);
  assert.equal(current.json.wait?.id, waited.json.wait.id);
  assert.equal(current.json.wait.status, "cancelled");
  assert.equal(current.json.wait.endedReason, "passenger_cancelled");
  assert.equal(await waitingAtStop(), 0);
  assert.equal(await count(sql`select count(*)::int as n from etrike_waits where passenger_id = ${passenger.id} and status = 'waiting'`), 0);
});

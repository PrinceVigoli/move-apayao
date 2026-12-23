import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import type { SQL } from "drizzle-orm";

/**
 * On-demand service is c-trike only (spec §5, contract §1): e-trike and
 * e-jeep drivers are never dispatchable, listed near a passenger, queued at a
 * terminal or allowed a walk-up; an old passenger app asking for an e-trike
 * ride gets 409 ETRIKE_HOP_ON; the c-trike app always registers c-trikes.
 * Skipped unless TEST_DATABASE_URL points at a disposable, migrated database;
 * the geo-index test also needs REDIS_URL.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const skipRedis = skip || (process.env.REDIS_URL ? false : "REDIS_URL is not set");

const SPOT = { lat: 18.2, lon: 121.1 };
const VEHICLE_TYPE = { etrike: "e-trike", ctrike: "c-trike", ejeep: "jeepney" } as const;

type Account = { id: string; token: string };
type ApiResult = { status: number; json: any };

const run = randomUUID().slice(0, 8);
const userIds: string[] = [];
const geoIds: string[] = [];
let terminalId: number;
let passenger: Account;
let server: Server;
let baseUrl: string;

let db: typeof import("@workspace/db").db;
let sql: typeof import("drizzle-orm").sql;
let signAccessToken: typeof import("./tokens").signAccessToken;
let getEligibleDriverProfiles: typeof import("./driver-eligibility").getEligibleDriverProfiles;
let getActiveFarePolicy: typeof import("../routes/fare-policy").getActiveFarePolicy;
let redis: typeof import("./redis");

async function createUser(role: string): Promise<Account> {
  const email = `on-demand-${run}-${userIds.length}@example.test`;
  const { rows: [user] } = await db.execute<{ id: string }>(
    sql`insert into users (email, role) values (${email}, ${role}) returning id`,
  );
  userIds.push(user!.id);
  return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
}

/** An approved, on-shift, available, freshly located and subscribed driver. */
async function driver(serviceClass: keyof typeof VEHICLE_TYPE): Promise<Account> {
  const d = await createUser("driver");
  await db.execute(sql`
    insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available,
                                 current_lat, current_lon, last_location_at)
    values (${d.id}, ${VEHICLE_TYPE[serviceClass]}, ${serviceClass}, 'approved', true, true,
            ${SPOT.lat}, ${SPOT.lon}, now())`);
  await db.execute(sql`
    insert into subscriptions (user_id, status, starts_at, expires_at)
    values (${d.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
  return d;
}

async function api(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function count(query: SQL): Promise<number> {
  const { rows: [row] } = await db.execute<{ n: number }>(query);
  return row!.n;
}

async function profileOf(userId: string) {
  const { rows: [row] } = await db.execute<{ service_class: string; vehicle_type: string; capacity: number }>(
    sql`select service_class, vehicle_type, capacity from driver_profiles where user_id = ${userId}`,
  );
  return row!;
}
const classOf = async (userId: string) => (await profileOf(userId)).service_class;
const vehicleTypeOf = async (userId: string) => (await profileOf(userId)).vehicle_type;

let registrations = 0;
/** A full driver application, as the new driver apps send it. */
async function register(headers: Record<string, string>, vehicleType: string): Promise<ApiResult> {
  const { PRIVACY_VERSION, TERMS_VERSION } = await import("@workspace/legal-content");
  const res = await api(
    "POST",
    "/auth/register",
    null,
    {
      email: `on-demand-${run}-reg-${registrations++}@example.test`,
      password: "correct-horse-battery",
      fullName: "On Demand Applicant",
      role: "driver_applicant",
      vehicleType,
      licenseNumber: "LIC-0001",
      plateNumber: "PLT-0001",
      municipality: "Luna",
      acceptedTerms: true,
      termsVersion: TERMS_VERSION,
      acceptedPrivacy: true,
      privacyVersion: PRIVACY_VERSION,
      ageConfirmed: true,
    },
    headers,
  );
  if (res.json?.user?.id) userIds.push(res.json.user.id);
  return res;
}

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  ({ sql } = await import("drizzle-orm"));
  ({ db } = await import("@workspace/db"));
  ({ signAccessToken } = await import("./tokens"));
  ({ getEligibleDriverProfiles } = await import("./driver-eligibility"));
  ({ getActiveFarePolicy } = await import("../routes/fare-policy"));
  redis = await import("./redis");
  const { default: app } = await import("../app");
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  passenger = await createUser("passenger");
  const { rows: [terminal] } = await db.execute<{ id: number }>(sql`
    insert into trike_terminals (name, position)
    values (${`On-demand terminal ${run}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326))
    returning id`);
  terminalId = terminal!.id;
  // Sign-ups count against the per-IP sensitive limiter (10 a minute), which
  // survives in Redis across back-to-back local runs: reset only the
  // loopback counters (per-user counters other files assert on are kept).
  if (process.env.REDIS_URL) {
    await redis
      .getRedis()
      .del(...["127.0.0.1", "::ffff:127.0.0.1", "::1"].map((ip) => `move-apayao:rate-limit:sensitive:${ip}`));
  }
});

after(async () => {
  if (skip) return;
  server?.close();
  for (const id of geoIds) await redis.removeDriverGeo(id).catch(() => undefined);
  if (userIds.length > 0) {
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from walk_up_trips where driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from subscriptions where user_id in (${ids})`);
    await db.execute(sql`delete from fare_wallets where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  }
  if (terminalId !== undefined) await db.execute(sql`delete from trike_terminals where id = ${terminalId}`);
});

test("eligibility never returns an online e-trike or e-jeep driver", { skip }, async () => {
  const e = await driver("etrike"), c = await driver("ctrike"), j = await driver("ejeep");
  const ids = (await getEligibleDriverProfiles([e.id, c.id, j.id])).map((p) => p.userId);
  assert.deepEqual(ids, [c.id]);
  assert.deepEqual(await getEligibleDriverProfiles([e.id], { classes: ["etrike"] }), []);
});

test("nearby: etrike is an empty list; an e-trike in the geo index is scrubbed as ineligible", { skip: skipRedis }, async () => {
  const e = await driver("etrike");
  await redis.updateDriverGeo(e.id, SPOT.lat, SPOT.lon);
  geoIds.push(e.id);
  const r = await api("GET", "/drivers/nearby?lat=18.2&lon=121.1&vehicleClass=etrike", passenger.token);
  const minimumFare = (await getActiveFarePolicy()).minimumFare;
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { drivers: [], source: "redis_geo", minimumFare });
  const any = await api("GET", "/drivers/nearby?lat=18.2&lon=121.1&vehicleClass=any", passenger.token);
  assert.equal(any.status, 200);
  assert.ok(!any.json.drivers.some((x: any) => x.userId === e.id));
  assert.equal(any.json.minimumFare, minimumFare);
  assert.ok(!(await redis.findNearestDrivers(SPOT.lat, SPOT.lon, 10, 50)).some((n) => n.driverId === e.id));
});

test("nearby: a c-trike card has the first name and a new-driver flag, never the full name or trip count", { skip: skipRedis }, async () => {
  // Privacy Notice: before booking, a passenger sees the driver's first name,
  // photo, rating and plate (owner decision 2026-12-23).
  const named = async (fullName: string | null, totalTrips: number) => {
    const d = await driver("ctrike");
    await db.execute(sql`update users set full_name = ${fullName} where id = ${d.id}`);
    await db.execute(sql`update driver_profiles set total_trips = ${totalTrips} where user_id = ${d.id}`);
    await redis.updateDriverGeo(d.id, SPOT.lat, SPOT.lon);
    geoIds.push(d.id);
    return d;
  };
  const juan = await named("Juan Dela Cruz", 0);
  const veteran = await named("Pedro Santos", 12);
  const cher = await named("Cher", 3);
  const blank = await named("   ", 1);
  const unnamed = await named(null, 0);

  const r = await api("GET", "/drivers/nearby?lat=18.2&lon=121.1&vehicleClass=ctrike", passenger.token);
  assert.equal(r.status, 200);
  const card = (id: string) => {
    const found = r.json.drivers.find((x: any) => x.userId === id);
    assert.ok(found, `driver ${id} is listed`);
    return found;
  };

  assert.equal(card(juan.id).firstName, "Juan");
  assert.equal(card(juan.id).fullName, "Juan");
  assert.equal(card(juan.id).isNewDriver, true);
  assert.equal(card(veteran.id).firstName, "Pedro");
  assert.equal(card(veteran.id).isNewDriver, false);
  assert.equal(card(cher.id).firstName, "Cher");
  assert.equal(card(cher.id).fullName, "Cher");
  assert.equal(card(blank.id).firstName, null);
  assert.equal(card(blank.id).fullName, null);
  assert.equal(card(unnamed.id).firstName, null);
  assert.equal(card(unnamed.id).isNewDriver, true);
  for (const x of r.json.drivers) {
    assert.ok(!("totalTrips" in x), "no trip count before a booking");
    assert.ok(typeof x.isNewDriver === "boolean");
  }
  assert.ok(!JSON.stringify(r.json).includes("Dela Cruz"), "the surname is never sent");
});

test("POST /trips etrike is 409 ETRIKE_HOP_ON and creates no trip", { skip }, async () => {
  const r = await api("POST", "/trips", passenger.token, {
    pickupLat: 18.2,
    pickupLon: 121.1,
    dropoffLat: 18.21,
    dropoffLon: 121.1,
    vehicleClass: "etrike",
    clientRequestId: "hop-on-0001",
  });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json, {
    code: "ETRIKE_HOP_ON",
    error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them.",
  });
  assert.equal(await count(sql`select count(*)::int as n from trips where passenger_id = ${passenger.id}`), 0);
});

test("an e-trike can neither join a queue nor start a walk-up", { skip }, async () => {
  const e = await driver("etrike");
  const join = await api("POST", `/terminals/${terminalId}/queue/join`, e.token);
  assert.equal(join.status, 403);
  assert.equal(join.json.error, "Terminal queues are for c-trike drivers.");
  const walk = await api("POST", "/drivers/walk-up-trips", e.token, { passengerCount: 1, clientRequestId: "walkup-0001" });
  assert.equal(walk.status, 403);
  assert.equal(walk.json.error, "Walk-up trips are for c-trike drivers.");
});

test("register: trike-driver header always stores ctrike; ejeep-driver refuses tricycle", { skip }, async () => {
  const fromCtrikeApp = await register({ "x-move-app": "trike-driver" }, "e-trike");
  assert.equal(fromCtrikeApp.status, 201);
  assert.equal(await classOf(fromCtrikeApp.json.user.id), "ctrike");
  assert.equal(await vehicleTypeOf(fromCtrikeApp.json.user.id), "c-trike");
  assert.equal((await profileOf(fromCtrikeApp.json.user.id)).capacity, 4);
  const tricycle = await register({ "x-move-app": "ejeep-driver" }, "tricycle");
  assert.equal(tricycle.status, 400);
  assert.equal(tricycle.json.error, "This vehicle type is not available in this app.");
  const lgu = await register({ "x-move-app": "ejeep-driver" }, "E-trike");
  assert.equal(lgu.status, 201);
  assert.equal(await classOf(lgu.json.user.id), "etrike");
});

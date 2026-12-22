import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { SQL } from "drizzle-orm";

/**
 * E-trike lifecycle on an admin reclass (plan ruling R12, contract §4) and on
 * account deletion (spec §5.3: a wait clears when the passenger account is
 * deleted), against a real Postgres with the migrated schema (0031).
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Route
 * fixtures are plain SQL, so no Google call is possible. The e-trike live
 * state uses the memory store; the dispatch geo index is checked only when
 * REDIS_URL is set. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Metres per degree of latitude on the haversine sphere (trail-distance.ts). */
const M_PER_DEG_LAT = (6_371_000 * Math.PI) / 180;
const HERE = { lat: 18.2, lon: 121.1 };
const RETENTION = {
  retentionReason: "E-trike duty and wait records kept for LGU service reports.",
  retentionUntil: () => new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
};

const live = () => import("./etrike-live");

before(async () => {
  if (skip) return;
  // Before the first import that loads @workspace/db.
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { memoryEtrikeLiveStore, setEtrikeLiveStoreForTests } = await live();
  setEtrikeLiveStoreForTests(memoryEtrikeLiveStore());
});

after(async () => {
  if (skip) return;
  (await live()).setEtrikeLiveStoreForTests(null);
});

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { goOnline } = await import("./driver-availability");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];

  /** Runs a tagged SQL statement and returns its rows. */
  const rows = async <T = Record<string, unknown>>(query: SQL) => {
    const { rows: result } = await db.execute(query);
    return result as T[];
  };
  const count = async (query: SQL) => (await rows<{ n: number }>(query))[0]!.n;

  const createUser = async (role: string) => {
    const email = `lifecycle-${run}-${userIds.length}@example.test`;
    const [user] = await rows<{ id: string }>(
      dsql`insert into users (email, role, full_name) values (${email}, ${role}, ${`User ${run}`}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const createRoute = async () => {
    const [route] = await rows<{ id: number }>(
      dsql`insert into loop_routes (name, service, is_active) values (${`Lifecycle ${run}`}, 'etrike', true) returning id`,
    );
    routeIds.push(route!.id);
    const [stop] = await rows<{ id: number }>(
      dsql`insert into loop_stops (route_id, name, sequence, lat, lon) values (${route!.id}, 'Stop 1', 1, ${HERE.lat}, ${HERE.lon}) returning id`,
    );
    return { routeId: route!.id, stopId: stop!.id };
  };

  /** An approved driver with an active subscription and a fresh position, optionally on an e-trike route. */
  const createDriver = async (serviceClass: "etrike" | "ctrike" | "ejeep", routeId: number | null = null) => {
    const driver = await createUser("driver");
    const vehicleType = { etrike: "e-trike", ctrike: "c-trike", ejeep: "e-jeep" }[serviceClass];
    await db.execute(dsql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality,
                                   license_number, plate_number, current_lat, current_lon, last_location_at)
      values (${driver.id}, ${vehicleType}, ${serviceClass}, 'approved', 'Luna', 'LIC', 'PLATE',
              ${HERE.lat}, ${HERE.lon}, now())`);
    await db.execute(dsql`
      insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${driver.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    if (routeId !== null) await db.execute(dsql`insert into loop_vehicles (route_id, driver_id) values (${routeId}, ${driver.id})`);
    return driver;
  };

  /** 12 points northward, 100 m and 20 s apart, the newest 30 s old: about 1.1 km. */
  const points = async (driverId: string) => {
    const now = Date.now();
    for (let i = 0; i < 12; i++) {
      const capturedAt = new Date(now - (30 + (11 - i) * 20) * 1000);
      await db.execute(dsql`
        insert into driver_location_points (driver_id, captured_at, position, accuracy_m)
        values (${driverId}, ${capturedAt}, ST_SetSRID(ST_MakePoint(${HERE.lon}, ${HERE.lat + (i * 100) / M_PER_DEG_LAT}), 4326), 5)`);
    }
  };

  const deletionRequest = async (userId: string) =>
    (await rows<{ id: string }>(dsql`insert into account_deletion_requests (user_id) values (${userId}) returning id`))[0]!.id;

  const cleanup = async () => {
    if (userIds.length) {
      const ids = dsql.join(userIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from etrike_waits where passenger_id in (${ids})`);
      await db.execute(dsql`delete from etrike_duty_sessions where driver_id in (${ids})`);
      await db.execute(dsql`delete from driver_location_points where driver_id in (${ids})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${ids})`);
      await db.execute(dsql`delete from trike_terminal_queue where driver_id in (${ids})`);
      await db.execute(dsql`delete from account_deletion_requests where user_id in (${ids})`);
      await db.execute(dsql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
      await db.execute(dsql`delete from subscriptions where user_id in (${ids})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${ids})`);
      await db.execute(dsql`delete from users where id in (${ids})`);
    }
    if (routeIds.length) {
      const ids = dsql.join(routeIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from etrike_waits where route_id in (${ids})`);
      await db.execute(dsql`delete from etrike_duty_sessions where route_id in (${ids})`);
      await db.execute(dsql`delete from loop_vehicles where route_id in (${ids})`);
      await db.execute(dsql`delete from loop_stops where route_id in (${ids})`);
      await db.execute(dsql`delete from loop_routes where id in (${ids})`);
    }
  };

  const admin = await createUser("admin");
  return { sql: dsql, rows, count, admin, createUser, createRoute, createDriver, points, deletionRequest, goOnline, cleanup };
}

async function withApi<T>(
  fn: (api: (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any }>) => Promise<T>,
): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api = async (method: string, path: string, token: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  try {
    return await fn(api);
  } finally {
    server.close();
  }
}

/** The driver's position in the dispatch geo index, or null; undefined when REDIS_URL is not set. */
async function geoMember(driverId: string): Promise<unknown> {
  if (!process.env.REDIS_URL) return undefined;
  const { getRedis, DRIVER_GEO_KEY } = await import("./redis");
  const [pos] = await getRedis().geopos(DRIVER_GEO_KEY, driverId);
  return pos ?? null;
}

test("reclass from etrike unassigns the route and closes the duty session", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId } = await t.createRoute();
    const d = await t.createDriver("etrike", routeId);
    await t.goOnline(d.id, { app: null });
    assert.equal(await t.count(t.sql`select count(*)::int as n from etrike_duty_sessions where driver_id = ${d.id} and ended_at is null`), 1);
    await withApi(async (api) => {
      const r = await api("PATCH", `/admin/drivers/${d.id}/service-class`, t.admin.token, { serviceClass: "ctrike" });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { userId: d.id, serviceClass: "ctrike" });
    });
    assert.equal(await t.count(t.sql`select count(*)::int as n from loop_vehicles where driver_id = ${d.id}`), 0);
    assert.equal(await t.count(t.sql`select count(*)::int as n from etrike_duty_sessions where driver_id = ${d.id} and ended_at is null`), 0);
    const [audit] = await t.rows<{ metadata: Record<string, unknown> }>(t.sql`
      select metadata from audit_logs where target_user_id = ${d.id} and action = 'driver.service_class_changed'`);
    assert.equal(audit!.metadata.unassignedRouteId, routeId);
    assert.equal(audit!.metadata.endedShift, true);
  } finally {
    await t.cleanup();
  }
});

test("reclass to etrike while online drops availability at once", { skip }, async () => {
  const t = await setup();
  try {
    const c = await t.createDriver("ctrike");
    await t.goOnline(c.id, { app: null });
    const [before] = await t.rows(t.sql`select is_on_shift, is_available from driver_profiles where user_id = ${c.id}`);
    assert.deepEqual(before, { is_on_shift: true, is_available: true });
    if (process.env.REDIS_URL) assert.notEqual(await geoMember(c.id), null);
    await withApi(async (api) => {
      const r = await api("PATCH", `/admin/drivers/${c.id}/service-class`, t.admin.token, { serviceClass: "etrike" });
      assert.equal(r.status, 200);
    });
    const [p] = await t.rows(t.sql`select is_on_shift, is_available from driver_profiles where user_id = ${c.id}`);
    assert.deepEqual(p, { is_on_shift: false, is_available: false });
    if (process.env.REDIS_URL) assert.equal(await geoMember(c.id), null);
    const [audit] = await t.rows<{ metadata: Record<string, unknown> }>(t.sql`
      select metadata from audit_logs where target_user_id = ${c.id} and action = 'driver.service_class_changed'`);
    assert.equal(audit!.metadata.endedShift, true);
    assert.equal("unassignedRouteId" in audit!.metadata, false);
  } finally {
    await t.cleanup();
  }
});

test("reclass of an online e-trike to ctrike ends its shift", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId } = await t.createRoute();
    const e = await t.createDriver("etrike", routeId);
    await t.goOnline(e.id, { app: null });
    const r = await withApi((api) =>
      api("PATCH", `/admin/drivers/${e.id}/service-class`, t.admin.token, { serviceClass: "ctrike" }),
    );
    assert.equal(r.status, 200);
    const [p] = await t.rows(t.sql`select is_on_shift, is_available from driver_profiles where user_id = ${e.id}`);
    assert.deepEqual(p, { is_on_shift: false, is_available: false });
    if (process.env.REDIS_URL) assert.equal(await geoMember(e.id), null);
  } finally {
    await t.cleanup();
  }
});

test("reclass of an online e-trike to ejeep keeps the shift, closes the session and forgets the Full flag", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId } = await t.createRoute();
    const e = await t.createDriver("etrike", routeId);
    await t.goOnline(e.id, { app: null });
    const store = (await live()).getEtrikeLiveStore();
    await store.setFull(e.id, true);
    await withApi(async (api) => {
      const r = await api("PATCH", `/admin/drivers/${e.id}/service-class`, t.admin.token, { serviceClass: "ejeep" });
      assert.equal(r.status, 200);
    });
    // Same app (LGU Driver): the shift stays, but the e-trike route and its duty session end.
    const [p] = await t.rows(t.sql`select is_on_shift, is_available from driver_profiles where user_id = ${e.id}`);
    assert.deepEqual(p, { is_on_shift: true, is_available: false });
    assert.equal(await t.count(t.sql`select count(*)::int as n from loop_vehicles where driver_id = ${e.id}`), 0);
    assert.equal(await t.count(t.sql`select count(*)::int as n from etrike_duty_sessions where driver_id = ${e.id} and ended_at is null`), 0);
    assert.equal(await store.getFull(e.id), false);
    const [audit] = await t.rows<{ metadata: Record<string, unknown> }>(t.sql`
      select metadata from audit_logs where target_user_id = ${e.id} and action = 'driver.service_class_changed'`);
    assert.equal(audit!.metadata.unassignedRouteId, routeId);
    assert.equal("endedShift" in audit!.metadata, false);
  } finally {
    await t.cleanup();
  }
});

test("deleting a passenger ends the wait as account_deleted and keeps the row", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, stopId } = await t.createRoute();
    const passenger = await t.createUser("passenger");
    const [wait] = await t.rows<{ id: number }>(t.sql`
      insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, expires_at)
      values (${routeId}, ${stopId}, ${passenger.id}, ${randomUUID()}, 'waiting', now() + interval '20 minutes')
      returning id`);
    const requestId = await t.deletionRequest(passenger.id);
    await withApi(async (api) => {
      // The wait is a kept record, so a retention reason is required.
      const bare = await api("PATCH", `/account-deletion/requests/${requestId}`, t.admin.token, {
        action: "complete",
        confirmDeletion: true,
      });
      assert.equal(bare.status, 400);
      const r = await api("PATCH", `/account-deletion/requests/${requestId}`, t.admin.token, {
        action: "complete",
        confirmDeletion: true,
        retentionReason: RETENTION.retentionReason,
        retentionUntil: RETENTION.retentionUntil(),
      });
      assert.equal(r.status, 200);
    });
    const [row] = await t.rows<{ status: string; ended_reason: string; ended: boolean }>(t.sql`
      select status, ended_reason, ended_at is not null as ended from etrike_waits where id = ${wait!.id}`);
    assert.deepEqual(row, { status: "cancelled", ended_reason: "account_deleted", ended: true });
  } finally {
    await t.cleanup();
  }
});

test("deleting an assigned, online e-trike driver unassigns and closes the session with its km", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId } = await t.createRoute();
    const d = await t.createDriver("etrike", routeId);
    await t.goOnline(d.id, { app: null });
    await t.rows(t.sql`update etrike_duty_sessions set started_at = now() - interval '10 minutes'
                       where driver_id = ${d.id} and ended_at is null`);
    await t.points(d.id);
    const store = (await live()).getEtrikeLiveStore();
    await store.setFull(d.id, true);
    const requestId = await t.deletionRequest(d.id);
    await withApi(async (api) => {
      // The duty session is a kept record, so a retention reason is required.
      const bare = await api("PATCH", `/account-deletion/requests/${requestId}`, t.admin.token, {
        action: "complete",
        confirmDeletion: true,
      });
      assert.equal(bare.status, 400);
      const r = await api("PATCH", `/account-deletion/requests/${requestId}`, t.admin.token, {
        action: "complete",
        confirmDeletion: true,
        retentionReason: RETENTION.retentionReason,
        retentionUntil: RETENTION.retentionUntil(),
      });
      assert.equal(r.status, 200);
    });
    assert.equal(await t.count(t.sql`select count(*)::int as n from loop_vehicles where driver_id = ${d.id}`), 0);
    const sessions = await t.rows<{ ended_at: Date | null; distance_km: string | null }>(t.sql`
      select ended_at, distance_km from etrike_duty_sessions where driver_id = ${d.id}`);
    assert.equal(sessions.length, 1);
    assert.ok(sessions[0]!.ended_at);
    const km = Number(sessions[0]!.distance_km);
    assert.ok(sessions[0]!.distance_km !== null && km > 1.0 && km < 1.2, `distance_km ${sessions[0]!.distance_km}`);
    assert.equal(await t.count(t.sql`select count(*)::int as n from driver_location_points where driver_id = ${d.id}`), 0);
    assert.equal(await store.getFull(d.id), false);
  } finally {
    await t.cleanup();
  }
});

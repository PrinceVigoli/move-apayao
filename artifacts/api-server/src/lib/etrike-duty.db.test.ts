import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * E-trike duty sessions (spec §5.7, contract §4) against a real Postgres with
 * the migrated schema (0031). Skipped unless TEST_DATABASE_URL points at a
 * disposable database. Route fixtures are plain SQL, so no Google call is
 * possible. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Metres per degree of latitude on the haversine sphere (trail-distance.ts). */
const M_PER_DEG_LAT = (6_371_000 * Math.PI) / 180;

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { goOnline, goOffline } = await import("./driver-availability");

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];

  const createRoute = async (isActive = true) => {
    const [row] = await sql<{ id: number }>`
      insert into loop_routes (name, service, is_active) values ('Duty test route', 'etrike', ${isActive}) returning id`;
    routeIds.push(row!.id);
    return row!.id;
  };

  const createDriver = async (serviceClass: "etrike" | "ctrike", routeId: number | null) => {
    const email = `duty-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const [user] = await sql<{ id: string }>`
      insert into users (email, role, full_name) values (${email}, 'driver', ${`Driver ${run}`}) returning id`;
    const id = user!.id;
    userIds.push(id);
    const vehicleType = serviceClass === "etrike" ? "e-trike" : "c-trike";
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${id}, ${vehicleType}, ${serviceClass}, 'approved', 'Luna', 'LIC', 'PLATE')`;
    if (routeId !== null) await sql`insert into loop_vehicles (route_id, driver_id) values (${routeId}, ${id})`;
    const token = await signAccessToken({ sub: id, email, role: "driver" });
    return { id, token };
  };

  const sessions = (driverId: string) =>
    sql<{ id: number; route_id: number; started_at: Date; ended_at: Date | null; distance_km: string | null }>`
      select id, route_id, started_at, ended_at, distance_km from etrike_duty_sessions
      where driver_id = ${driverId} order by id`;

  /** Moves the driver's open session's start 10 minutes back, so it covers points made now. */
  const backdateOpen = (driverId: string) =>
    sql`update etrike_duty_sessions set started_at = now() - interval '10 minutes'
        where driver_id = ${driverId} and ended_at is null`;

  /** A straight northward trail: `n` points, each `metersApart` from the last, the newest `endSecondsAgo` old. */
  const trail = (
    n: number,
    o: { metersApart: number; secondsApart: number; accuracyM: number; endSecondsAgo: number },
  ) => {
    const now = Date.now();
    return Array.from({ length: n }, (_, i) => ({
      lat: 18.2 + (i * o.metersApart) / M_PER_DEG_LAT,
      lon: 121.1,
      accuracyM: o.accuracyM,
      capturedAt: new Date(now - (o.endSecondsAgo + (n - 1 - i) * o.secondsApart) * 1000),
    }));
  };

  const points = async (driverId: string, n: number, o: Parameters<typeof trail>[1]) => {
    for (const p of trail(n, o)) {
      await sql`
        insert into driver_location_points (driver_id, captured_at, position, accuracy_m)
        values (${driverId}, ${p.capturedAt}, ST_SetSRID(ST_MakePoint(${p.lon}, ${p.lat}), 4326), ${p.accuracyM})`;
    }
  };

  const cleanup = async () => {
    if (userIds.length) {
      const ids = dsql.join(userIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from etrike_duty_sessions where driver_id in (${ids})`);
      await db.execute(dsql`delete from driver_location_points where driver_id in (${ids})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${ids})`);
      await db.execute(dsql`delete from trike_terminal_queue where driver_id in (${ids})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${ids})`);
      await db.execute(dsql`delete from users where id in (${ids})`);
    }
    if (routeIds.length) {
      const ids = dsql.join(routeIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from etrike_duty_sessions where route_id in (${ids})`);
      await db.execute(dsql`delete from loop_routes where id in (${ids})`);
    }
  };

  return { sql, createRoute, createDriver, sessions, backdateOpen, trail, points, goOnline, goOffline, cleanup };
}

async function withApi<T>(fn: (post: (path: string, token: string, body: unknown) => Promise<number>) => Promise<T>) {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const post = async (path: string, token: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await res.text();
    return res.status;
  };
  try {
    return await fn(post);
  } finally {
    server.close();
  }
}

const KM_TRAIL = { metersApart: 100, secondsApart: 20, accuracyM: 5, endSecondsAgo: 30 };

test("going online on an assigned route opens one session; offline closes and measures it", { skip }, async () => {
  const t = await setup();
  try {
    const routeId = await t.createRoute();
    const d = await t.createDriver("etrike", routeId);
    await t.goOnline(d.id, { app: null });
    await t.goOnline(d.id, { app: null });
    assert.equal((await t.sessions(d.id)).filter((s) => s.ended_at === null).length, 1);
    await t.backdateOpen(d.id);
    await t.points(d.id, 12, KM_TRAIL); // captured now-250 s … now-30 s
    await t.goOffline(d.id);
    const all = await t.sessions(d.id);
    assert.equal(all.length, 1);
    const [s] = all;
    assert.ok(s!.ended_at);
    assert.equal(s!.route_id, routeId);
    assert.ok(Number(s!.distance_km) > 1.0 && Number(s!.distance_km) < 1.2, `distance_km ${s!.distance_km}`);
  } finally {
    await t.cleanup();
  }
});

test("no GPS stores a null distance; unassigned, inactive-route and c-trike drivers get no session", { skip }, async () => {
  const t = await setup();
  try {
    const routeId = await t.createRoute();
    const d = await t.createDriver("etrike", routeId);
    await t.goOnline(d.id, { app: null });
    await t.backdateOpen(d.id);
    await t.goOffline(d.id);
    const [s] = await t.sessions(d.id);
    assert.ok(s!.ended_at);
    assert.equal(s!.distance_km, null);

    const inactiveRouteId = await t.createRoute(false);
    const unassigned = await t.createDriver("etrike", null);
    const onInactive = await t.createDriver("etrike", inactiveRouteId);
    const ctrike = await t.createDriver("ctrike", routeId);
    for (const driver of [unassigned, onInactive, ctrike]) {
      await t.goOnline(driver.id, { app: null });
      assert.equal((await t.sessions(driver.id)).length, 0);
      await t.goOffline(driver.id);
    }
  } finally {
    await t.cleanup();
  }
});

test("a late batch re-measures a closed session", { skip }, async () => {
  const t = await setup();
  try {
    const routeId = await t.createRoute();
    const d = await t.createDriver("etrike", routeId);
    await t.goOnline(d.id, { app: null });
    await t.backdateOpen(d.id);
    await t.goOffline(d.id);
    assert.equal((await t.sessions(d.id))[0]!.distance_km, null);

    const points = t.trail(12, KM_TRAIL).map((p, i) => ({
      lat: p.lat,
      lon: p.lon,
      accuracyM: p.accuracyM,
      capturedAt: p.capturedAt.toISOString(),
      devicePointId: `duty-${d.id}-${i}`,
    }));
    await withApi(async (post) => {
      assert.equal(await post("/drivers/locations/batch", d.token, { points }), 200);
    });

    let km: number | null = null;
    for (let waited = 0; waited <= 2000; waited += 100) {
      const value = (await t.sessions(d.id))[0]!.distance_km;
      km = value === null ? null : Number(value);
      if (km !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(km !== null && km > 1.0 && km < 1.2, `distance_km ${km}`);
  } finally {
    await t.cleanup();
  }
});

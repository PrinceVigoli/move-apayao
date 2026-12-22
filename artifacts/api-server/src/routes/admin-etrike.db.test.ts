import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, afterEach, before, beforeEach } from "node:test";

/**
 * Admin e-trike endpoints (contract §3) over HTTP, against a real Postgres
 * with the migrated schema (0031). Skipped unless TEST_DATABASE_URL points at
 * a disposable database. The Google keys are removed for the whole file (no
 * billed call; legs fall back to straight lines), and each test gets a fresh
 * in-memory live store. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const GOOGLE_KEYS = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY"] as const;
const savedKeys = new Map<string, string | undefined>();
before(() => {
  for (const key of GOOGLE_KEYS) {
    savedKeys.set(key, process.env[key]);
    delete process.env[key];
  }
});
after(() => {
  for (const key of GOOGLE_KEYS) {
    const value = savedKeys.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** The live-state module; its import pulls in @workspace/db, so DATABASE_URL is set first. */
async function live() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  return import("../lib/etrike-live");
}

beforeEach(async () => {
  if (skip) return;
  const { memoryEtrikeLiveStore, setEtrikeLiveStoreForTests } = await live();
  setEtrikeLiveStoreForTests(memoryEtrikeLiveStore());
});
afterEach(async () => {
  if (skip) return;
  (await live()).setEtrikeLiveStoreForTests(null);
});

/** Three stops in Luna, each pair (and last to first) well over 60 m apart (ruling R15). */
const three = [
  { name: "Market", lat: 18.3, lon: 121.37, isEnd: false },
  { name: "School", lat: 18.305, lon: 121.37, isEnd: false },
  { name: "Plaza", lat: 18.305, lon: 121.376, isEnd: true },
];

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../lib/tokens");

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];

  const createUser = async (role: "admin" | "municipal_admin" | "passenger" | "driver") => {
    const email = `etrike-admin-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const municipality = role === "municipal_admin" ? "Luna" : null;
    const [row] = await sql<{ id: string }>`
      insert into users (email, role, full_name, municipality)
      values (${email}, ${role}, ${`${role} ${run}`}, ${municipality}) returning id`;
    userIds.push(row!.id);
    const token = await signAccessToken({ sub: row!.id, email, role });
    return { id: row!.id, token };
  };

  /** An approved driver of the class with plate "ET-9". */
  const createDriver = async (serviceClass: "etrike" | "ctrike" = "etrike") => {
    const user = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, ${serviceClass === "etrike" ? "e-trike" : "c-trike"}, ${serviceClass}, 'approved', 'Luna', 'LIC', 'ET-9')`;
    return user;
  };

  const createLegacyRoute = async () => {
    const [row] = await sql<{ id: number }>`insert into loop_routes (name) values (${`Legacy ${run}`}) returning id`;
    routeIds.push(row!.id);
    return row!.id;
  };

  /** Remembers a route made over HTTP so cleanup removes it. */
  const track = (routeId: number) => routeIds.push(routeId);

  const cleanup = async () => {
    const list = <T>(values: T[]) => dsql.join(values.map((v) => dsql`${v}`), dsql`, `);
    if (userIds.length) {
      await db.execute(dsql`delete from audit_logs where actor_user_id in (${list(userIds)})`);
      await db.execute(dsql`delete from etrike_waits where passenger_id in (${list(userIds)})`);
      await db.execute(dsql`delete from etrike_duty_sessions where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${list(userIds)})`);
    }
    if (routeIds.length) {
      await db.execute(dsql`delete from etrike_waits where route_id in (${list(routeIds)})`);
      await db.execute(dsql`delete from loop_stops where route_id in (${list(routeIds)})`);
      await db.execute(dsql`delete from loop_routes where id in (${list(routeIds)})`);
    }
    if (userIds.length) await db.execute(dsql`delete from users where id in (${list(userIds)})`);
  };

  return { run, createUser, createDriver, createLegacyRoute, track, cleanup };
}

type Result = { status: number; json: any; headers: Headers };
type Call = (method: string, path: string, token?: string, body?: unknown) => Promise<Result>;

async function withApi<T>(fn: (api: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api: Call = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text; // e.g. the rate limiter's plain-text 429
    }
    return { status: res.status, json, headers: res.headers };
  };
  try {
    return await fn(api);
  } finally {
    server.close();
  }
}

test("municipal admins and passengers are refused", { skip }, async () => {
  const t = await setup();
  try {
    const municipal = await t.createUser("municipal_admin");
    const passenger = await t.createUser("passenger");
    const calls: [string, string, unknown?][] = [
      ["GET", "/admin/etrike/routes"],
      ["POST", "/admin/etrike/routes", { name: "x", fare: 20, stops: three }],
      ["PATCH", "/admin/etrike/routes/1", { fare: 25 }],
      ["PUT", "/admin/etrike/routes/1/stops", { expectedVersion: 1, stops: three }],
      ["POST", "/admin/etrike/routes/1/drivers", { driverId: randomUUID() }],
      ["DELETE", "/admin/etrike/routes/1/drivers/1"],
      ["GET", "/admin/etrike/routes/1/waits"],
    ];
    await withApi(async (api) => {
      for (const [method, path, body] of calls) {
        for (const tk of [municipal.token, passenger.token]) {
          const r = await api(method, path, tk, body);
          assert.equal(r.status, 403, `${method} ${path}`);
          assert.equal(r.headers.get("cache-control"), "no-store", `${method} ${path}`);
        }
        assert.equal((await api(method, path, undefined, body)).status, 401, `${method} ${path} signed out`);
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("create, edit, replace stops, assign, unassign over HTTP", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const etrikeDriver = await t.createDriver("etrike");
    const ctrikeDriver = await t.createDriver("ctrike");
    const legacyRouteId = await t.createLegacyRoute();
    const run = t.run;
    await withApi(async (api) => {
      const c = await api("POST", "/admin/etrike/routes", admin.token, { name: `R ${run}`, fare: 20, stops: three });
      assert.equal(c.status, 201);
      t.track(c.json.id);
      assert.equal(c.headers.get("cache-control"), "no-store");
      assert.equal(c.json.stopsVersion, 1);
      assert.equal(c.json.isActive, true);
      assert.deepEqual(c.json.stops.map((s: any) => s.name), ["Market", "School", "Plaza"]);
      assert.deepEqual(c.json.assignments, []);

      const one = await api("POST", "/admin/etrike/routes", admin.token, { name: "x", fare: 20, stops: [three[0]] });
      assert.equal(one.status, 400);
      assert.equal(typeof one.json.error, "string");

      const list = await api("GET", "/admin/etrike/routes", admin.token);
      assert.equal(list.status, 200);
      assert.equal(list.headers.get("cache-control"), "no-store");
      assert.deepEqual(list.json.routes.find((r: any) => r.id === c.json.id), c.json);
      assert.ok(!list.json.routes.some((r: any) => r.id === 1 || r.id === legacyRouteId), "never route 1 or a legacy route");

      const p = await api("PATCH", `/admin/etrike/routes/${c.json.id}`, admin.token, { fare: 25, description: "Riverside", municipality: "Luna" });
      assert.equal(p.status, 200);
      assert.equal(p.json.fare, 25);
      assert.equal(p.json.description, "Riverside");
      assert.equal(p.json.municipality, "Luna");
      const cleared = await api("PATCH", `/admin/etrike/routes/${c.json.id}`, admin.token, { municipality: null, description: null });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.json.municipality, null);
      assert.equal(cleared.json.description, null);
      assert.equal(cleared.json.fare, 25); // absent keys are left as they were
      const zero = await api("PATCH", `/admin/etrike/routes/${c.json.id}`, admin.token, { fare: 0 });
      assert.equal(zero.status, 400);
      assert.equal(typeof zero.json.error, "string");
      assert.equal((await api("PATCH", `/admin/etrike/routes/${legacyRouteId}`, admin.token, { fare: 25 })).status, 404);
      assert.equal((await api("PATCH", "/admin/etrike/routes/1", admin.token, { fare: 25 })).status, 404);
      assert.equal((await api("PATCH", "/admin/etrike/routes/abc", admin.token, { fare: 25 })).status, 400);

      const [market, school] = c.json.stops;
      const keepTwoAddOne = [
        { id: market.id, name: "Market", lat: 18.3, lon: 121.37, isEnd: false },
        { id: school.id, name: "School", lat: 18.305, lon: 121.37, isEnd: true },
        { name: "Church", lat: 18.3, lon: 121.376, isEnd: false },
      ];
      const s = await api("PUT", `/admin/etrike/routes/${c.json.id}/stops`, admin.token, { expectedVersion: 1, stops: keepTwoAddOne });
      assert.equal(s.status, 200);
      assert.equal(s.json.stopsVersion, 2);
      assert.deepEqual(s.json.stops.map((x: any) => x.name), ["Market", "School", "Church"]);
      assert.equal(s.json.stops[0].id, market.id);
      const stale = await api("PUT", `/admin/etrike/routes/${c.json.id}/stops`, admin.token, { expectedVersion: 1, stops: keepTwoAddOne });
      assert.equal(stale.status, 409);
      assert.equal(stale.json.code, "STOPS_VERSION_CONFLICT");
      assert.equal(stale.json.currentVersion, 2);
      assert.equal(typeof stale.json.error, "string");
      const close = [three[0], { name: "Too close", lat: 18.3002, lon: 121.37, isEnd: false }];
      const tooClose = await api("PUT", `/admin/etrike/routes/${c.json.id}/stops`, admin.token, { expectedVersion: 2, stops: close });
      assert.equal(tooClose.status, 400);
      assert.equal(tooClose.json.error, "Stop 2 is within 60 m of stop 1.");

      const a = await api("POST", `/admin/etrike/routes/${c.json.id}/drivers`, admin.token, { driverId: etrikeDriver.id });
      assert.equal(a.status, 201);
      assert.equal(a.json.assignments.length, 1);
      assert.equal(a.json.assignments[0].driverId, etrikeDriver.id);
      assert.equal(a.json.assignments[0].plateNumber, "ET-9");
      const again = await api("POST", `/admin/etrike/routes/${c.json.id}/drivers`, admin.token, { driverId: etrikeDriver.id });
      assert.equal(again.status, 409);
      assert.equal(again.json.code, "ALREADY_ASSIGNED");
      assert.equal(again.json.routeId, c.json.id);
      const ctrike = await api("POST", `/admin/etrike/routes/${c.json.id}/drivers`, admin.token, { driverId: ctrikeDriver.id });
      assert.equal(ctrike.status, 400);
      assert.equal(ctrike.json.code, "NOT_ETRIKE_DRIVER");
      assert.equal((await api("POST", `/admin/etrike/routes/${c.json.id}/drivers`, admin.token, {})).status, 400);

      const u = await api("DELETE", `/admin/etrike/routes/${c.json.id}/drivers/${a.json.assignments[0].vehicleId}`, admin.token);
      assert.equal(u.status, 200);
      assert.equal(u.headers.get("cache-control"), "no-store");
      assert.deepEqual(u.json.assignments, []);
      const gone = await api("DELETE", `/admin/etrike/routes/${c.json.id}/drivers/${a.json.assignments[0].vehicleId}`, admin.token);
      assert.equal(gone.status, 404);
    });
  } finally {
    await t.cleanup();
  }
});

test("wait stats for a Manila date", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const legacyRouteId = await t.createLegacyRoute();
    const { createEtrikeWait, cancelEtrikeWait } = await import("../lib/etrike-waits-db");
    const { manilaDate } = await import("../lib/manila-time");
    await withApi(async (api) => {
      const c = await api("POST", "/admin/etrike/routes", admin.token, { name: `W ${t.run}`, fare: 20, stops: three });
      assert.equal(c.status, 201);
      t.track(c.json.id);
      const routeId: number = c.json.id;
      const stopId: number = c.json.stops[0].id;

      // Two waits today at stop 1: the first cancelled, the second still waiting.
      const first = await createEtrikeWait(passenger.id, { routeId, stopId, clientRequestId: `first-${t.run}` });
      await cancelEtrikeWait(passenger.id, first.wait.id);
      await createEtrikeWait(passenger.id, { routeId, stopId, clientRequestId: `second-${t.run}` });

      const today = manilaDate();
      const r = await api("GET", `/admin/etrike/routes/${routeId}/waits`, admin.token);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(r.json.routeId, routeId);
      assert.equal(r.json.date, today);
      assert.deepEqual(r.json.stops[0], { stopId, name: "Market", waitingNow: 1, waits: 2, served: 0, expired: 0, cancelled: 1 });
      assert.equal(r.json.stops.length, 3);

      const explicit = await api("GET", `/admin/etrike/routes/${routeId}/waits?date=${today}`, admin.token);
      assert.deepEqual(explicit.json, r.json);

      const past = await api("GET", `/admin/etrike/routes/${routeId}/waits?date=2020-01-01`, admin.token);
      assert.equal(past.status, 200);
      assert.deepEqual(past.json.stops[0], { stopId, name: "Market", waitingNow: 1, waits: 0, served: 0, expired: 0, cancelled: 0 });

      const bad = await api("GET", `/admin/etrike/routes/${routeId}/waits?date=2026-13-01`, admin.token);
      assert.equal(bad.status, 400);
      assert.equal(bad.json.error, "Use a date like 2026-12-22.");

      for (const id of [legacyRouteId, 1]) {
        const missing = await api("GET", `/admin/etrike/routes/${id}/waits`, admin.token);
        assert.equal(missing.status, 404, `route ${id}`);
        assert.equal(missing.json.error, "Route not found");
      }
    });
  } finally {
    await t.cleanup();
  }
});

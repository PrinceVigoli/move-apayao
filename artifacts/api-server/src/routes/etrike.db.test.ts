import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, afterEach, before, beforeEach } from "node:test";

/**
 * Passenger and driver e-trike endpoints (contract §3) over HTTP, against a
 * real Postgres with the migrated schema (0031). Skipped unless
 * TEST_DATABASE_URL points at a disposable database. The Google keys are
 * removed for the whole file (routes are built with `createEtrikeRoute`, so
 * no billed call and a null polyline), and each test gets a fresh in-memory
 * live store. Every test removes the rows it created.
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

const EJEEP = { "x-move-app": "ejeep-driver" };
const TRIKE = { "x-move-app": "trike-driver" };

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../lib/tokens");
  const routes = await import("../lib/etrike-routes-db");
  const { CreateEtrikeRouteBody } = await import("../lib/etrike");

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];

  const createUser = async (role: "admin" | "passenger" | "driver") => {
    const email = `etrike-http-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const [row] = await sql<{ id: string }>`
      insert into users (email, role, full_name) values (${email}, ${role}, ${`${role} ${run}`}) returning id`;
    userIds.push(row!.id);
    const token = await signAccessToken({ sub: row!.id, email, role });
    return { id: row!.id, token };
  };

  /** An approved driver of the class with plate "ET-7". */
  const createDriver = async (serviceClass: "etrike" | "ctrike" = "etrike") => {
    const user = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, ${serviceClass === "etrike" ? "e-trike" : "c-trike"}, ${serviceClass}, 'approved', 'Luna', 'LIC', 'ET-7')`;
    return user;
  };

  /** Puts the driver on shift with a phone fix 5 s old. */
  const goLive = (driverId: string) =>
    sql`update driver_profiles set is_on_shift = true, current_lat = 18.3, current_lon = 121.37,
          last_location_at = now() - interval '5 seconds' where user_id = ${driverId}`;

  const admin = await createUser("admin");

  /** A new active e-trike route with the `three` stops. */
  const createRoute = async () => {
    const body = CreateEtrikeRouteBody.parse({ name: `Http ${run} ${randomUUID().slice(0, 4)}`, fare: 15, municipality: "Luna",
      stops: three });
    const route = await routes.createEtrikeRoute(admin.id, body);
    routeIds.push(route.id);
    return route;
  };

  const deactivate = (routeId: number) => routes.updateEtrikeRoute(admin.id, routeId, { isActive: false });

  const createInactiveRoute = async () => {
    const route = await createRoute();
    await deactivate(route.id);
    return route;
  };

  const createLegacyRoute = async () => {
    const [row] = await sql<{ id: number }>`insert into loop_routes (name) values (${`Legacy ${run}`}) returning id`;
    routeIds.push(row!.id);
    return row!.id;
  };

  const assign = (routeId: number, driverId: string) => routes.assignEtrikeDriver(admin.id, routeId, driverId);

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

  return { createUser, createDriver, goLive, createRoute, deactivate, createInactiveRoute, createLegacyRoute, assign, cleanup };
}

type Result = { status: number; json: any; headers: Headers };
type Call = (method: string, path: string, token?: string, opts?: { body?: unknown; headers?: Record<string, string> }) =>
  Promise<Result>;

async function withApi<T>(fn: (api: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api: Call = async (method, path, token, opts = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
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

const summaryOf = (route: { id: number; name: string }, liveVehicleCount = 0) =>
  ({ id: route.id, name: route.name, fare: 15, municipality: "Luna", stopCount: 3, liveVehicleCount });

test("passengers list only active e-trike routes", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger");
    const route = await t.createRoute();
    const inactive = await t.createInactiveRoute();
    const legacyRouteId = await t.createLegacyRoute();
    await withApi(async (api) => {
      const r = await api("GET", "/etrike/routes", passenger.token);
      assert.equal(r.status, 200);
      const mine = r.json.routes.find((x: any) => x.id === route.id);
      assert.deepEqual(mine, summaryOf(route));
      assert.ok(!r.json.routes.some((x: any) => x.id === inactive.id || x.id === legacyRouteId));
      assert.ok(!r.json.routes.some((x: any) => x.id === 1), "route 1 is the e-jeep's");
      assert.equal(r.headers.get("cache-control"), "no-store");

      assert.equal((await api("GET", "/etrike/routes")).status, 401);
    });
  } finally {
    await t.cleanup();
  }
});

test("route detail: stops with labels and counts, no vehicles, my wait", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger");
    const other = await t.createUser("passenger");
    const route = await t.createRoute();
    const second = await t.createRoute();
    const inactive = await t.createInactiveRoute();
    const legacyRouteId = await t.createLegacyRoute();
    await withApi(async (api) => {
      for (const id of [legacyRouteId, inactive.id, 1]) {
        const missing = await api("GET", `/etrike/routes/${id}`, passenger.token);
        assert.equal(missing.status, 404, `route ${id}`);
        assert.equal(missing.headers.get("cache-control"), "no-store");
      }
      assert.equal((await api("GET", "/etrike/routes/abc", passenger.token)).status, 400);

      const empty = await api("GET", `/etrike/routes/${route.id}`, passenger.token);
      assert.equal(empty.status, 200);
      assert.equal(empty.headers.get("cache-control"), "no-store");
      assert.deepEqual({ ...empty.json, stops: [] }, {
        ...summaryOf(route), description: null, polyline: null, stops: [], vehicles: [], myWait: null,
      });
      assert.deepEqual(empty.json.stops.map((s: any) => s.name), ["Market", "School", "Plaza"]);
      assert.deepEqual(empty.json.stops[0], {
        id: route.stops[0]!.id, name: "Market", sequence: 1, lat: 18.3, lon: 121.37, isEnd: false,
        directionLabel: "towards Plaza", waitingCount: 0, spotWaitingCount: 0,
      });

      const stopId = route.stops[1]!.id;
      const created = await api("POST", "/etrike/waits", passenger.token,
        { body: { routeId: route.id, stopId, clientRequestId: randomUUID() } });
      assert.equal(created.status, 201);

      const waited = await api("GET", `/etrike/routes/${route.id}`, passenger.token);
      assert.deepEqual(waited.json.stops.map((s: any) => s.waitingCount), [0, 1, 0]);
      assert.equal(waited.json.myWait.id, created.json.wait.id);
      assert.equal(waited.json.myWait.status, "waiting");

      // Someone else sees the count but not the wait; on another route the wait is not "mine".
      const seen = await api("GET", `/etrike/routes/${route.id}`, other.token);
      assert.deepEqual(seen.json.stops.map((s: any) => s.waitingCount), [0, 1, 0]);
      assert.equal(seen.json.myWait, null);
      assert.equal((await api("GET", `/etrike/routes/${second.id}`, passenger.token)).json.myWait, null);
    });
  } finally {
    await t.cleanup();
  }
});

test("route detail shows a live e-trike by plate, never its driver", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger");
    const route = await t.createRoute();
    const driver = await t.createDriver();
    const assigned = await t.assign(route.id, driver.id);
    await t.goLive(driver.id);
    await withApi(async (api) => {
      const r = await api("GET", `/etrike/routes/${route.id}`, passenger.token);
      assert.equal(r.status, 200);
      assert.equal(r.json.liveVehicleCount, 1);
      assert.deepEqual(r.json.vehicles, [{
        id: assigned.assignments[0]!.vehicleId, plateNumber: "ET-7", lat: 18.3, lon: 121.37, lastStopId: null, full: false, etas: [],
        etaToMySpotSeconds: null,
      }]);
      const listed = await api("GET", "/etrike/routes", passenger.token);
      assert.deepEqual(listed.json.routes.find((x: any) => x.id === route.id), summaryOf(route, 1));
    });
  } finally {
    await t.cleanup();
  }
});

test("waits over HTTP: 201, 200 replay, 409 ALREADY_WAITING with wait, cancel, current", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger");
    const stranger = await t.createUser("passenger");
    const route = await t.createRoute();
    const stopId = route.stops[2]!.id;
    await withApi(async (api) => {
      const none = await api("GET", "/etrike/waits/current", passenger.token);
      assert.equal(none.status, 200);
      assert.deepEqual(none.json, { wait: null });
      assert.equal(none.headers.get("cache-control"), "no-store");

      const bad = await api("POST", "/etrike/waits", passenger.token, { body: { routeId: route.id, stopId } });
      assert.equal(bad.status, 400);
      assert.equal(typeof bad.json.error, "string");

      const crid = randomUUID();
      const created = await api("POST", "/etrike/waits", passenger.token, { body: { routeId: route.id, stopId, clientRequestId: crid } });
      assert.equal(created.status, 201);
      assert.equal(created.headers.get("cache-control"), "no-store");
      assert.deepEqual(Object.keys(created.json), ["wait"]);
      const wait = created.json.wait;
      assert.equal(wait.routeId, route.id);
      assert.equal(wait.stopId, stopId);
      assert.equal(wait.status, "waiting");
      assert.equal(wait.endedAt, null);

      const replay = await api("POST", "/etrike/waits", passenger.token, { body: { routeId: route.id, stopId, clientRequestId: crid } });
      assert.equal(replay.status, 200);
      assert.deepEqual(replay.json, { wait });

      const second = await api("POST", "/etrike/waits", passenger.token,
        { body: { routeId: route.id, stopId: route.stops[0]!.id, clientRequestId: randomUUID() } });
      assert.equal(second.status, 409);
      assert.equal(second.json.code, "ALREADY_WAITING");
      assert.equal(second.json.error, "You are already waiting for an e-trike.");
      assert.equal(second.json.wait.id, wait.id);
      assert.equal(second.headers.get("cache-control"), "no-store");

      const missingStop = await api("POST", "/etrike/waits", stranger.token,
        { body: { routeId: route.id, stopId: 2147483000, clientRequestId: randomUUID() } });
      assert.equal(missingStop.status, 404);
      assert.deepEqual(missingStop.json, { error: "Stop not found", code: "STOP_NOT_FOUND" });

      const current = await api("GET", "/etrike/waits/current", passenger.token);
      assert.deepEqual(current.json, { wait });

      assert.equal((await api("POST", `/etrike/waits/${wait.id}/cancel`, stranger.token)).status, 404);
      const cancelled = await api("POST", `/etrike/waits/${wait.id}/cancel`, passenger.token);
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.headers.get("cache-control"), "no-store");
      assert.equal(cancelled.json.wait.id, wait.id);
      assert.equal(cancelled.json.wait.status, "cancelled");
      assert.equal(cancelled.json.wait.endedReason, "passenger_cancelled");
      const again = await api("POST", `/etrike/waits/${wait.id}/cancel`, passenger.token);
      assert.equal(again.status, 200);
      assert.deepEqual(again.json, cancelled.json);

      // Ended within the last 2 minutes: still the current wait, so the app can show how it ended.
      const ended = await api("GET", "/etrike/waits/current", passenger.token);
      assert.equal(ended.json.wait.id, wait.id);
      assert.equal(ended.json.wait.status, "cancelled");
    });
  } finally {
    await t.cleanup();
  }
});

test("driver route: header and class rules", { skip }, async () => {
  const t = await setup();
  try {
    const route = await t.createRoute();
    const inactive = await t.createRoute();
    const driver = await t.createDriver();
    const unassigned = await t.createDriver();
    const onInactive = await t.createDriver();
    const ctrike = await t.createDriver("ctrike");
    await t.assign(route.id, driver.id);
    await t.assign(inactive.id, onInactive.id);
    await t.deactivate(inactive.id);

    await withApi(async (api) => {
      const r = await api("GET", "/drivers/me/etrike-route", driver.token, { headers: EJEEP });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.deepEqual({ ...r.json.assignment, stops: r.json.assignment.stops.length }, {
        route: summaryOf(route), stops: 3, lastStopId: null, full: false, online: false, stopsVersion: 1, spotWaits: [],
      });
      assert.deepEqual(r.json.assignment.stops.map((s: any) => s.directionLabel), ["towards Plaza", "towards Plaza", "towards Plaza"]);
      // No header (an older build) is not refused.
      assert.equal((await api("GET", "/drivers/me/etrike-route", driver.token)).status, 200);

      const wrongApp = await api("GET", "/drivers/me/etrike-route", driver.token, { headers: TRIKE });
      assert.equal(wrongApp.status, 403);
      assert.equal(wrongApp.json.code, "WRONG_SERVICE_APP");

      for (const [method, path, body] of [["GET", "/drivers/me/etrike-route"], ["PUT", "/drivers/me/etrike-full", { full: true }]] as const) {
        const refused = await api(method, path, ctrike.token, { headers: EJEEP, body });
        assert.equal(refused.status, 403, `${method} ${path}`);
        assert.deepEqual(refused.json, { code: "NOT_ETRIKE_DRIVER", error: "This account is not an e-trike driver." });
      }

      assert.deepEqual((await api("GET", "/drivers/me/etrike-route", unassigned.token, { headers: EJEEP })).json, { assignment: null });
      assert.deepEqual((await api("GET", "/drivers/me/etrike-route", onInactive.token, { headers: EJEEP })).json, { assignment: null });

      const full = await api("PUT", "/drivers/me/etrike-full", driver.token, { headers: EJEEP, body: { full: true } });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get("cache-control"), "no-store");
      assert.deepEqual(full.json, { full: true });
      assert.equal((await api("GET", "/drivers/me/etrike-route", driver.token, { headers: EJEEP })).json.assignment.full, true);
      assert.equal((await api("PUT", "/drivers/me/etrike-full", driver.token, { headers: EJEEP, body: { full: "yes" } })).status, 400);
      assert.deepEqual((await api("PUT", "/drivers/me/etrike-full", driver.token, { headers: EJEEP, body: { full: false } })).json,
        { full: false });

      // Online is the shift flag; the last stop shows only for this route and stops version.
      await t.goLive(driver.id);
      const { getEtrikeLiveStore } = await live();
      const stopId = route.stops[1]!.id;
      await getEtrikeLiveStore().setProgress(driver.id, { routeId: route.id, stopsVersion: 1, lastStopId: stopId, lastStopAtMs: Date.now() });
      const onDuty = (await api("GET", "/drivers/me/etrike-route", driver.token, { headers: EJEEP })).json.assignment;
      assert.equal(onDuty.online, true);
      assert.equal(onDuty.lastStopId, stopId);
      assert.equal(onDuty.route.liveVehicleCount, 1);
      await getEtrikeLiveStore().setProgress(driver.id, { routeId: route.id, stopsVersion: 2, lastStopId: stopId, lastStopAtMs: Date.now() });
      assert.equal((await api("GET", "/drivers/me/etrike-route", driver.token, { headers: EJEEP })).json.assignment.lastStopId, null);
    });
  } finally {
    await t.cleanup();
  }
});

test("Full that cannot be saved answers 503", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { memoryEtrikeLiveStore, setEtrikeLiveStoreForTests } = await live();
    setEtrikeLiveStoreForTests({ ...memoryEtrikeLiveStore(), setFull: async () => { throw new Error("redis down"); } });
    await withApi(async (api) => {
      const r = await api("PUT", "/drivers/me/etrike-full", driver.token, { headers: EJEEP, body: { full: true } });
      assert.equal(r.status, 503);
      assert.deepEqual(r.json, { error: "Could not save. Try again." });
    });
  } finally {
    await t.cleanup();
  }
});

test("a passenger cannot call driver or admin e-trike endpoints", { skip }, async () => {
  // Admin routes are mounted in Task 12, which pins the passenger 403 there (preflight ruling).
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger");
    const driver = await t.createDriver();
    await withApi(async (api) => {
      assert.equal((await api("GET", "/drivers/me/etrike-route", passenger.token, { headers: EJEEP })).status, 403);
      assert.equal((await api("PUT", "/drivers/me/etrike-full", passenger.token, { headers: EJEEP, body: { full: true } })).status, 403);
      // And the passenger endpoints are for passengers only.
      assert.equal((await api("GET", "/etrike/routes", driver.token)).status, 403);
      assert.equal((await api("GET", "/etrike/waits/current", driver.token)).status, 403);
    });
  } finally {
    await t.cleanup();
  }
});

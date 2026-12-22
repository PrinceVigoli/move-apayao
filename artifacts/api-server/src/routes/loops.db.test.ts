import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

/**
 * The public service map and the legacy `/loops` endpoints (ruling R4) over
 * HTTP, against a real Postgres with the migrated schema. Skipped unless
 * TEST_DATABASE_URL points at a disposable database. Google keys are removed
 * for the file (routes are built with `createEtrikeRoute`, so no billed call);
 * the includeRoute test sets its own key and counts the calls. Every test
 * removes the rows it created.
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
  const routes = await import("../lib/etrike-routes-db");
  const { CreateEtrikeRouteBody } = await import("../lib/etrike");

  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];
  const serviceIds: number[] = [];

  const createUser = async (role: "admin" | "passenger" | "driver") => {
    const email = `loops-http-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const [row] = await sql<{ id: string }>`
      insert into users (email, role, full_name) values (${email}, ${role}, ${`${role} ${run}`}) returning id`;
    userIds.push(row!.id);
    return { id: row!.id, token: await signAccessToken({ sub: row!.id, email, role }) };
  };

  const admin = await createUser("admin");

  const createRoute = async () => {
    const body = CreateEtrikeRouteBody.parse({ name: `Map ${run} ${randomUUID().slice(0, 4)}`, fare: 15, municipality: "Luna", stops: three });
    const route = await routes.createEtrikeRoute(admin.id, body);
    routeIds.push(route.id);
    return route;
  };

  /** A legacy route (service null) with 2 stops and no stored polyline. */
  const createLegacyRoute = async () => {
    const [row] = await sql<{ id: number }>`insert into loop_routes (name) values (${`Legacy ${run}`}) returning id`;
    routeIds.push(row!.id);
    await sql`insert into loop_stops (route_id, name, sequence, lat, lon) values
      (${row!.id}, 'A', 1, 18.3, 121.37), (${row!.id}, 'B', 2, 18.31, 121.38)`;
    return row!.id;
  };

  /** A loop_vehicles row on a legacy route for a fresh approved driver. */
  const createLegacyVehicle = async (routeId: number) => {
    const driver = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${driver.id}, 'e-jeep', 'ejeep', 'approved', 'Luna', 'LIC', 'EJ-7')`;
    const [v] = await sql<{ id: number }>`
      insert into loop_vehicles (route_id, driver_id, status) values (${routeId}, ${driver.id}, 'idle') returning id`;
    return v!.id;
  };

  const createEjeepService = async (vehicleId: number) => {
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const [s] = await sql<{ id: number }>`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`loops-${run}`}, 'E-jeep test', ${vehicleId}, 'Unit 1', ${stops}::jsonb, ${stops}::jsonb) returning id`;
    serviceIds.push(s!.id);
  };

  const cleanup = async () => {
    const list = <T>(values: T[]) => dsql.join(values.map((v) => dsql`${v}`), dsql`, `);
    if (serviceIds.length) await db.execute(dsql`delete from fixed_loop_services where id in (${list(serviceIds)})`);
    if (userIds.length) {
      await db.execute(dsql`delete from audit_logs where actor_user_id in (${list(userIds)})`);
      await db.execute(dsql`delete from etrike_duty_sessions where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${list(userIds)})`);
    }
    if (routeIds.length) {
      await db.execute(dsql`delete from loop_stops where route_id in (${list(routeIds)})`);
      await db.execute(dsql`delete from loop_routes where id in (${list(routeIds)})`);
    }
    if (userIds.length) await db.execute(dsql`delete from users where id in (${list(userIds)})`);
  };

  /** An approved driver of the class, with no route. */
  const createDriver = async (serviceClass: "etrike" | "ejeep") => {
    const driver = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${driver.id}, ${serviceClass === "etrike" ? "e-trike" : "e-jeep"}, ${serviceClass}, 'approved', 'Luna', 'LIC', 'ET-7')`;
    return driver;
  };

  /** Assigns an e-trike driver through the e-trike admin path; returns the loop_vehicles id. */
  const assignEtrike = async (routeId: number, driverId: string) => {
    const route = await routes.assignEtrikeDriver(admin.id, routeId, driverId);
    return route.assignments.find((a) => a.driverId === driverId)!.vehicleId;
  };

  return { createUser, admin, createRoute, createLegacyRoute, createLegacyVehicle, createEjeepService, createDriver, assignEtrike, deactivate: (id: number) => routes.updateEtrikeRoute(admin.id, id, { isActive: false }), sql, cleanup };
}

type Result = { status: number; json: any; headers: Headers };
async function withApi<T>(fn: (api: (method: string, path: string, token?: string, body?: unknown) => Promise<Result>) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api = async (method: string, path: string, token?: string, body?: unknown): Promise<Result> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  };
  try {
    return await fn(api);
  } finally {
    server.close();
  }
}

test("public service map has e-trike routes and no live positions", { skip }, async () => {
  const t = await setup();
  try {
    const route = await t.createRoute();
    const inactive = await t.createRoute();
    await t.deactivate(inactive.id);
    await withApi(async (api) => {
      const r = await api("GET", "/public/service-map");
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "public, max-age=60");
      assert.ok(!JSON.stringify(r.json).includes("plate"));
      const mine = r.json.etrikeRoutes.find((x: any) => x.id === route.id);
      assert.deepEqual(Object.keys(mine), ["id", "name", "polyline", "stops"]);
      assert.deepEqual(mine.stops.map((s: any) => s.name), ["Market", "School", "Plaza"]);
      assert.deepEqual(Object.keys(mine.stops[0]), ["name", "lat", "lon"]);
      assert.ok(!r.json.etrikeRoutes.some((x: any) => x.id === inactive.id));
      assert.ok(!r.json.etrikeRoutes.some((x: any) => x.id === 1), "route 1 is the e-jeep's");
    });
  } finally {
    await t.cleanup();
  }
});

test("legacy loops hide e-trike routes and stop being public for positions", { skip }, async () => {
  const t = await setup();
  try {
    const route = await t.createRoute();
    const legacyId = await t.createLegacyRoute();
    const passenger = await t.createUser("passenger");
    await withApi(async (api) => {
      const list = await api("GET", "/loops");
      assert.equal(list.status, 200);
      assert.ok(!list.json.routes.some((x: any) => x.id === route.id));
      assert.ok(list.json.routes.some((x: any) => x.id === legacyId));
      assert.equal((await api("GET", `/loops/${route.id}`)).status, 404);
      assert.equal((await api("GET", `/loops/${route.id}/vehicles`, passenger.token)).status, 404);
      assert.equal((await api("GET", `/admin/loops/${route.id}/vehicles`, t.admin.token)).status, 404);
      assert.equal((await api("GET", `/loops/${legacyId}`)).status, 200);
      assert.equal((await api("GET", `/loops/${legacyId}/vehicles`)).status, 401);
      assert.equal((await api("GET", `/loops/${legacyId}/vehicles`, passenger.token)).status, 200);
    });
  } finally {
    await t.cleanup();
  }
});

test("legacy loop writes never touch an e-trike route (installed e-jeep driver v8, old admin pages)", { skip }, async () => {
  const t = await setup();
  try {
    const route = await t.createRoute();
    const etrike = await t.createDriver("etrike");
    const vehicleId = await t.assignEtrike(route.id, etrike.id);
    const free = await t.createDriver("ejeep");
    await withApi(async (api) => {
      // Assigning through the legacy admin page.
      const assign = await api("POST", `/admin/loops/${route.id}/vehicles`, t.admin.token, { driverId: free.id });
      assert.equal(assign.status, 404);
      // Removing the e-trike's assignment through the legacy admin page.
      const remove = await api("DELETE", `/admin/loops/${route.id}/vehicles/${vehicleId}`, t.admin.token);
      assert.equal(remove.status, 404);
      // A loop location report from an installed driver app.
      const report = await api("PUT", `/loops/${route.id}/vehicles/location`, etrike.token, { vehicleId, lat: 18.3, lon: 121.37 });
      assert.equal(report.status, 404);
    });
    const vehicles = await t.sql<{ driver_id: string; status: string; current_lat: number | null }>`
      select driver_id, status, current_lat from loop_vehicles where route_id = ${route.id}`;
    assert.deepEqual(vehicles.map((v) => v.driver_id), [etrike.id]);
    assert.equal(vehicles[0]!.current_lat, null);
  } finally {
    await t.cleanup();
  }
});

test("includeRoute without an admin never calls Google", { skip }, async () => {
  const t = await setup();
  const realFetch = globalThis.fetch;
  let googleCalls = 0;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("routes.googleapis.com")) {
      googleCalls += 1;
      return Promise.resolve(new Response("{}", { status: 500 }));
    }
    return realFetch(input, init);
  }) as typeof fetch;
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "test";
  try {
    const legacyId = await t.createLegacyRoute();
    const passenger = await t.createUser("passenger");
    await withApi(async (api) => {
      assert.equal((await api("GET", `/loops/${legacyId}?includeRoute=true`)).status, 200);
      assert.equal((await api("GET", `/loops/${legacyId}?includeRoute=true`, passenger.token)).status, 200);
      assert.equal(googleCalls, 0);
      assert.equal((await api("GET", `/loops/${legacyId}?includeRoute=true`, t.admin.token)).status, 200);
      assert.ok(googleCalls > 0, "a provincial admin still hydrates the road route");
    });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    await t.cleanup();
  }
});

test("unassigning the e-jeep's vehicle is 409 EJEEP_VEHICLE, not 500", { skip }, async () => {
  const t = await setup();
  try {
    const legacyId = await t.createLegacyRoute();
    const vehicleId = await t.createLegacyVehicle(legacyId);
    await t.createEjeepService(vehicleId);
    await withApi(async (api) => {
      const r = await api("DELETE", `/admin/loops/${legacyId}/vehicles/${vehicleId}`, t.admin.token);
      assert.equal(r.status, 409);
      assert.deepEqual(r.json, { code: "EJEEP_VEHICLE", error: "This vehicle runs the e-jeep and can't be removed here." });
    });
    const rows = await t.sql<{ n: number }>`select count(*)::int as n from loop_vehicles where id = ${vehicleId}`;
    assert.equal(rows[0]!.n, 1);
  } finally {
    await t.cleanup();
  }
});

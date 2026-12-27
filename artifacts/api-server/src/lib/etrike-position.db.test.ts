import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { afterEach, beforeEach } from "node:test";

/**
 * E-trike live state (spec §5.4-§5.5, rulings R2/R3/R13): reached stops and
 * served waits from the phone, batch and tracker paths, and the live vehicles
 * a route shows, against a real Postgres with the migrated schema (0031).
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Each test
 * gets a fresh in-memory live store. The route is the out-and-back
 * A-B-C-D-C'-B' of etrike.test.ts, inserted with SQL (no Google call). Every
 * test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Metres per degree of latitude on the haversine sphere (trail-distance.ts). */
const M_PER_DEG_LAT = (6_371_000 * Math.PI) / 180;

// Twins C/C' and B/B' are 32 m apart (0.0003° of longitude at 18° N).
const A = { lat: 18.0, lon: 121.0 };
const B = { lat: 18.01, lon: 121.0 };
const C = { lat: 18.02, lon: 121.0 };
const D = { lat: 18.03, lon: 121.0 };
const C2 = { lat: 18.02, lon: 121.0003 };
const B2 = { lat: 18.01, lon: 121.0003 };
const STOPS = [
  { name: "A", ...A, isEnd: true, leg: 120 },
  { name: "B", ...B, isEnd: false, leg: 120 },
  { name: "C", ...C, isEnd: false, leg: 180 },
  { name: "D", ...D, isEnd: true, leg: 180 },
  { name: "C'", ...C2, isEnd: false, leg: 120 },
  { name: "B'", ...B2, isEnd: false, leg: 120 },
];

/** `p` moved `m` metres east. */
const east = (p: { lat: number; lon: number }, m: number) =>
  ({ lat: p.lat, lon: p.lon + m / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180)) });

/** The live-state module; its import pulls in @workspace/db, so DATABASE_URL is set first. */
async function live() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  return import("./etrike-live");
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

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { createEtrikeWait } = await import("./etrike-waits-db");
  const { loadRouteStops } = await import("./etrike-routes-db");
  const { noteEtrikePosition } = await import("./etrike-position");
  const { getEtrikeLiveStore, loadLiveEtrikeVehicles } = await live();

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const fleetVehicleIds: string[] = [];

  const createUser = async (role: "passenger" | "driver") => {
    const email = `position-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const [row] = await sql<{ id: string }>`insert into users (email, role) values (${email}, ${role}) returning id`;
    userIds.push(row!.id);
    return { id: row!.id, email };
  };

  const [route] = await sql<{ id: number }>`
    insert into loop_routes (name, service, stops_version) values (${`Position test ${run}`}, 'etrike', 1) returning id`;
  const routeId = route!.id;
  const ids: number[] = [];
  for (const [i, s] of STOPS.entries()) {
    const [row] = await sql<{ id: number }>`
      insert into loop_stops (route_id, name, sequence, lat, lon, is_end, leg_seconds_to_next, leg_meters_to_next)
      values (${routeId}, ${s.name}, ${i + 1}, ${s.lat}, ${s.lon}, ${s.isEnd}, ${s.leg}, ${s.leg * 5}) returning id`;
    ids.push(row!.id);
  }
  const [idA, idB, idC, , idC2] = ids;

  /** An approved e-trike driver ("ET-1"), on shift, assigned to the route unless `assigned` is false. */
  const createDriver = async (o: { onShift?: boolean; assigned?: boolean } = {}) => {
    const { id, email } = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number,
                                   plate_number, is_on_shift)
      values (${id}, 'e-trike', 'etrike', 'approved', 'Luna', 'LIC', 'ET-1', ${o.onShift ?? true})`;
    let vehicleId: number | null = null;
    if (o.assigned !== false) {
      const [row] = await sql<{ id: number }>`insert into loop_vehicles (route_id, driver_id) values (${routeId}, ${id}) returning id`;
      vehicleId = row!.id;
    }
    const token = await signAccessToken({ sub: id, email, role: "driver" });
    return { id, token, vehicleId };
  };

  const d = await createDriver();
  const p1 = await createUser("passenger");
  const p2 = await createUser("passenger");

  /** A new wait of the passenger at the stop; returns its id. */
  const wait = async (p: { id: string }, stopId: number) =>
    (await createEtrikeWait(p.id, { routeId, stopId, clientRequestId: randomUUID() })).wait.id;

  const waitRow = async (id: number) => {
    const [row] = await sql<{ status: string; served_by_driver_id: string | null }>`
      select status, served_by_driver_id from etrike_waits where id = ${id}`;
    return row!;
  };

  /** A tracker on a new fleet vehicle assigned to the driver. */
  const createTracker = async (driverId: string) => {
    const [vehicle] = await sql<{ id: string }>`
      insert into fleet_vehicles (plate_number, vehicle_type, capacity)
      values (${`POS-${randomUUID().slice(0, 8)}`.toUpperCase()}, 'e-trike', 4) returning id`;
    fleetVehicleIds.push(vehicle!.id);
    const externalId = `pos-${randomUUID()}`;
    const [device] = await sql<{ id: string }>`
      insert into gps_devices (external_id, vehicle_id, protocol, token_hash)
      values (${externalId}, ${vehicle!.id}, 'https_json_v1', 'unused') returning id`;
    await sql`insert into vehicle_driver_assignments (vehicle_id, driver_id) values (${vehicle!.id}, ${driverId})`;
    return { id: device!.id, externalId, vehicleId: vehicle!.id };
  };

  const cleanup = async () => {
    const list = <T>(values: T[]) => dsql.join(values.map((v) => dsql`${v}`), dsql`, `);
    await db.execute(dsql`delete from etrike_waits where route_id = ${routeId}`);
    if (fleetVehicleIds.length) await db.execute(dsql`delete from fleet_vehicles where id in (${list(fleetVehicleIds)})`);
    if (userIds.length) {
      await db.execute(dsql`delete from driver_location_points where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from etrike_duty_sessions where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${list(userIds)})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${list(userIds)})`);
    }
    await db.execute(dsql`delete from loop_stops where route_id = ${routeId}`);
    await db.execute(dsql`delete from loop_routes where id = ${routeId}`);
    if (userIds.length) await db.execute(dsql`delete from users where id in (${list(userIds)})`);
  };

  return {
    sql, routeId, idA: idA!, idB: idB!, idC: idC!, idC2: idC2!, d, p1, p2, createDriver, createTracker, wait, waitRow,
    noteEtrikePosition, getEtrikeLiveStore, loadLiveEtrikeVehicles, loadRouteStops: () => loadRouteStops(db, routeId), cleanup,
  };
}

type Api = (method: string, path: string, token: string, body: unknown) => Promise<{ status: number; json: unknown }>;

/** Runs `fn` against the app on port 0 (no `x-move-app` header). */
async function withApi<T>(fn: (api: Api) => Promise<T>) {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api: Api = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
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

test("reaching a stop serves its waits; a Full e-trike serves none", { skip }, async () => {
  const t = await setup();
  try {
    const { d, noteEtrikePosition } = t;
    await noteEtrikePosition(d.id, A, new Date());                       // fresh start at A
    const w = await t.wait(t.p1, t.idB);
    assert.deepEqual(await noteEtrikePosition(d.id, B, new Date()), { reachedStopId: t.idB, served: 1 });
    assert.equal((await t.waitRow(w)).served_by_driver_id, d.id);
    await t.getEtrikeLiveStore().setFull(d.id, true);
    const w2 = await t.wait(t.p2, t.idC);
    assert.equal((await noteEtrikePosition(d.id, C, new Date())).served, 0);
    assert.equal((await t.waitRow(w2)).status, "waiting");
    // Two people get off there and the driver turns Full off: the ones who wait get on.
    await t.getEtrikeLiveStore().setFull(d.id, false);
    assert.deepEqual(await noteEtrikePosition(d.id, east(C, -20), new Date()), { reachedStopId: null, served: 1 });
    assert.deepEqual(await t.waitRow(w2), { status: "served", served_by_driver_id: d.id });
    // Only at that moment: somebody who starts to wait while the e-trike stands there may be too late for it.
    const w3 = await t.wait(t.p1, t.idC);
    assert.equal((await noteEtrikePosition(d.id, C, new Date())).served, 0);
    assert.equal((await t.waitRow(w3)).status, "waiting");
  } finally {
    await t.cleanup();
  }
});

test("Full turned off after the e-trike left the stop: the people there still wait", { skip }, async () => {
  const t = await setup();
  try {
    const { d, noteEtrikePosition } = t;
    await t.getEtrikeLiveStore().setProgress(d.id, { routeId: t.routeId, stopsVersion: 1, lastStopId: t.idB, lastStopAtMs: Date.now() - 1000 });
    await t.getEtrikeLiveStore().setFull(d.id, true);
    const w = await t.wait(t.p1, t.idC);
    assert.equal((await noteEtrikePosition(d.id, C, new Date())).reachedStopId, t.idC);
    await t.getEtrikeLiveStore().setFull(d.id, false);
    assert.deepEqual(await noteEtrikePosition(d.id, east(C, -61), new Date()), { reachedStopId: null, served: 0 });
    assert.deepEqual(await noteEtrikePosition(d.id, C, new Date()), { reachedStopId: null, served: 0 }, "back at the stop, but nobody knows whether they got on");
    assert.equal((await t.waitRow(w)).status, "waiting");
  } finally {
    await t.cleanup();
  }
});

test("twin-stop waits stay waiting while the e-trike dwells", { skip }, async () => {
  const t = await setup();
  try {
    const { d, noteEtrikePosition } = t;
    await t.getEtrikeLiveStore().setProgress(d.id, { routeId: t.routeId, stopsVersion: 1, lastStopId: t.idC, lastStopAtMs: Date.now() });
    const w = await t.wait(t.p1, t.idC2);
    for (const m of [10, 25]) {                                            // towards C', 25 m from C is 7 m from C'
      assert.deepEqual(await noteEtrikePosition(d.id, east(C, m), new Date()), { reachedStopId: null, served: 0 });
    }
    assert.equal((await t.waitRow(w)).status, "waiting");
    assert.equal((await t.getEtrikeLiveStore().getProgress(d.id))?.lastStopId, t.idC);
  } finally {
    await t.cleanup();
  }
});

test("old batch points never serve waits", { skip }, async () => {
  const t = await setup();
  try {
    const { d } = t;
    await t.noteEtrikePosition(d.id, A, new Date());
    const w = await t.wait(t.p1, t.idB);
    const capturedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    await withApi(async (api) => {
      const r = await api("POST", "/drivers/locations/batch", d.token, {
        points: [{ ...B, accuracyM: 5, capturedAt, devicePointId: `old-${randomUUID()}` }],
      });
      assert.equal(r.status, 200);
    });
    assert.equal((await t.waitRow(w)).status, "waiting");
    assert.equal((await t.getEtrikeLiveStore().getProgress(d.id))?.lastStopId, t.idA);
  } finally {
    await t.cleanup();
  }
});

test("a PUT ping with capturedAt 5 minutes ago serves nothing", { skip }, async () => {
  const t = await setup();
  try {
    const { d } = t;
    await t.noteEtrikePosition(d.id, A, new Date());
    const w = await t.wait(t.p1, t.idB);
    await withApi(async (api) => {
      const r = await api("PUT", "/drivers/location", d.token, { ...B, capturedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
      assert.equal(r.status, 200);
    });
    assert.equal((await t.waitRow(w)).status, "waiting");
    assert.equal((await t.getEtrikeLiveStore().getProgress(d.id))?.lastStopId, t.idA);
  } finally {
    await t.cleanup();
  }
});

test("fresh PUT and batch fixes run the same detection", { skip }, async () => {
  const t = await setup();
  try {
    const { d } = t;
    await t.noteEtrikePosition(d.id, A, new Date(Date.now() - 1_000));
    const wB = await t.wait(t.p1, t.idB);
    const wC = await t.wait(t.p2, t.idC);
    await withApi(async (api) => {
      assert.equal((await api("PUT", "/drivers/location", d.token, { ...B, accuracyM: 5 })).status, 200);
      assert.equal((await t.waitRow(wB)).status, "served");
      const r = await api("POST", "/drivers/locations/batch", d.token, {
        points: [{ ...C, accuracyM: 5, capturedAt: new Date(Date.now() + 1_000).toISOString(), devicePointId: `new-${randomUUID()}` }],
      });
      assert.equal(r.status, 200);
    });
    assert.equal((await t.waitRow(wC)).served_by_driver_id, d.id);
    assert.equal((await t.getEtrikeLiveStore().getProgress(d.id))?.lastStopId, t.idC);
  } finally {
    await t.cleanup();
  }
});

test("mocked, inaccurate and out-of-order fixes reach nothing", { skip }, async () => {
  const t = await setup();
  try {
    const { d, noteEtrikePosition } = t;
    // With nothing stored yet, only the age rule can refuse this fix at A.
    assert.deepEqual(await noteEtrikePosition(d.id, A, new Date(Date.now() - 2 * 60_000)), { reachedStopId: null, served: 0 });
    assert.equal(await t.getEtrikeLiveStore().getProgress(d.id), null);
    await noteEtrikePosition(d.id, A, new Date());
    for (const fix of [{ ...B, isMocked: true }, { ...B, accuracyM: 80 }])
      assert.deepEqual(await noteEtrikePosition(d.id, fix, new Date()), { reachedStopId: null, served: 0 });
    assert.deepEqual(await noteEtrikePosition(d.id, B, new Date(Date.now() - 30_000)), { reachedStopId: null, served: 0 }); // A was stamped later
    assert.equal((await t.getEtrikeLiveStore().getProgress(d.id))?.lastStopId, t.idA);
    assert.equal((await noteEtrikePosition(d.id, { ...B, accuracyM: 50 }, new Date())).reachedStopId, t.idB); // 50 m is still trusted
  } finally {
    await t.cleanup();
  }
});

test("an offline or unassigned driver changes nothing", { skip }, async () => {
  const t = await setup();
  try {
    const offline = await t.createDriver({ onShift: false });
    const unassigned = await t.createDriver({ assigned: false });
    const w = await t.wait(t.p1, t.idB);
    for (const driver of [offline, unassigned]) {
      assert.deepEqual(await t.noteEtrikePosition(driver.id, B, new Date()), { reachedStopId: null, served: 0 });
      assert.equal(await t.getEtrikeLiveStore().getProgress(driver.id), null);
    }
    await t.sql`update loop_routes set is_active = false where id = ${t.routeId}`;
    assert.deepEqual(await t.noteEtrikePosition(t.d.id, B, new Date()), { reachedStopId: null, served: 0 });
    assert.equal(await t.getEtrikeLiveStore().getProgress(t.d.id), null);
    assert.equal((await t.waitRow(w)).status, "waiting");
  } finally {
    await t.cleanup();
  }
});

test("a tracker fix runs the same detection", { skip }, async () => {
  const t = await setup();
  try {
    const { ingestDevicePoint } = await import("./iot-ingest");
    const device = await t.createTracker(t.d.id);
    // Stop A is reached before the backfilled point, so only the backfill gate can keep that point from serving B.
    await t.noteEtrikePosition(t.d.id, A, new Date(Date.now() - 100_000));
    const w = await t.wait(t.p1, t.idB);
    // 90 s old: a buffered backfill for the tracker (over 60 s), yet young enough for the 2-minute live-position rule.
    const old = new Date(Date.now() - 90_000);
    await ingestDevicePoint(device, { eventId: randomUUID(), capturedAt: old, lat: B.lat, lon: B.lon }, new Date()); // buffered backfill
    assert.equal((await t.waitRow(w)).status, "waiting");
    const now = new Date();
    await ingestDevicePoint(device, { eventId: randomUUID(), capturedAt: now, lat: B.lat, lon: B.lon }, now);
    assert.equal((await t.waitRow(w)).served_by_driver_id, t.d.id);
  } finally {
    await t.cleanup();
  }
});

test("live vehicles expose loop_vehicles.id and plate, ETAs only after a first stop", { skip }, async () => {
  const t = await setup();
  try {
    const { d } = t;
    await t.sql`update driver_profiles set current_lat = ${A.lat}, current_lon = ${A.lon}, last_location_at = now()
                where user_id = ${d.id}`;
    const stops = await t.loadRouteStops();
    const route = { id: t.routeId, stopsVersion: 1 };
    const [fresh] = await t.loadLiveEtrikeVehicles(route, stops);
    assert.deepEqual(fresh, { id: d.vehicleId, plateNumber: "ET-1", lat: A.lat, lon: A.lon, lastStopId: null, full: false, etas: [], etaToMySpotSeconds: null });

    await t.noteEtrikePosition(d.id, A, new Date());
    await t.getEtrikeLiveStore().setFull(d.id, true);
    const [moving] = await t.loadLiveEtrikeVehicles(route, stops);
    assert.equal(moving!.lastStopId, t.idA);
    assert.equal(moving!.full, true);
    assert.equal(moving!.etas.length, 6);

    await t.sql`update loop_routes set stops_version = 2 where id = ${t.routeId}`;
    const [bumped] = await t.loadLiveEtrikeVehicles({ id: t.routeId, stopsVersion: 2 }, stops);
    assert.equal(bumped!.lastStopId, null);
    assert.deepEqual(bumped!.etas, []);
  } finally {
    await t.cleanup();
  }
});

test("ending a shift and unassigning clear the live state", { skip }, async () => {
  const t = await setup();
  try {
    const { d } = t;
    const store = t.getEtrikeLiveStore();
    const { afterDriverShiftEnded } = await import("./driver-availability");
    const { unassignEtrikeDriver } = await import("./etrike-routes-db");
    await t.noteEtrikePosition(d.id, A, new Date());
    await store.setFull(d.id, true);
    await afterDriverShiftEnded(d.id, { closedQueueDriverId: null });
    assert.equal(await store.getProgress(d.id), null);
    assert.equal(await store.getFull(d.id), false);

    await t.noteEtrikePosition(d.id, A, new Date());
    await store.setFull(d.id, true);
    await unassignEtrikeDriver(d.id, t.routeId, d.vehicleId!);
    assert.equal(await store.getProgress(d.id), null);
    assert.equal(await store.getFull(d.id), false);
  } finally {
    await t.sql`delete from audit_logs where actor_user_id = ${t.d.id}`;
    await t.cleanup();
  }
});

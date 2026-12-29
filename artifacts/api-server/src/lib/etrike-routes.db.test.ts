import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import type { EtrikeError } from "./etrike-waits-db";

/**
 * E-trike routes, versioned stop lists and driver assignments (spec §5,
 * contract §3) against a real Postgres with the migrated schema (0031).
 * Skipped unless TEST_DATABASE_URL points at a disposable database. The
 * Google keys are removed for the whole file, so `computeDrivingLegs` always
 * takes the straight-line fallback: no billed call, and a null polyline.
 * Every test removes the rows it created.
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

/** Three stops in Luna, each pair (and last to first) well over 60 m apart (ruling R15). */
const three = [
  { name: "Market", lat: 18.3, lon: 121.37, isEnd: false },
  { name: "School", lat: 18.305, lon: 121.37, isEnd: false },
  { name: "Plaza", lat: 18.305, lon: 121.376, isEnd: true },
];
const bridge = { name: "Bridge", lat: 18.31, lon: 121.365, isEnd: true };

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const routes = await import("./etrike-routes-db");
  const { createEtrikeWait } = await import("./etrike-waits-db");
  const { CreateEtrikeRouteBody, ReplaceEtrikeStopsBody, fallbackLeg } = await import("./etrike");

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };
  /** The `n` of a `select count(*)::int as n` statement. */
  const count = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const [row] = await sql<{ n: number }>(strings, ...values);
    return row!.n;
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];
  const serviceIds: number[] = [];

  const createUser = async (role: "admin" | "passenger" | "driver") => {
    const [row] = await sql<{ id: string }>`
      insert into users (email, role, full_name)
      values (${`routes-${run}-${randomUUID().slice(0, 8)}@example.test`}, ${role}, ${`${role} ${run}`}) returning id`;
    userIds.push(row!.id);
    return { id: row!.id };
  };

  const createDriver = async (o: { serviceClass?: "etrike" | "ctrike"; approvalStatus?: string; isActive?: boolean } = {}) => {
    const { id } = await createUser("driver");
    const serviceClass = o.serviceClass ?? "etrike";
    if (o.isActive === false) await sql`update users set is_active = false where id = ${id}`;
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${id}, ${serviceClass === "etrike" ? "e-trike" : "c-trike"}, ${serviceClass}, ${o.approvalStatus ?? "approved"},
              'Luna', 'LIC', 'ABC 123')`;
    return { id };
  };

  /** Sets the driver's shift flag and gives them a phone fix `ageSeconds` old. */
  const goLive = (driverId: string, o: { onShift?: boolean; ageSeconds?: number } = {}) =>
    sql`update driver_profiles set is_on_shift = ${o.onShift ?? true}, current_lat = 18.3, current_lon = 121.37,
          last_location_at = now() - make_interval(secs => ${o.ageSeconds ?? 5}) where user_id = ${driverId}`;

  /** Tracks a route made in a test for cleanup. */
  const track = <T extends { id: number }>(route: T) => {
    routeIds.push(route.id);
    return route;
  };

  /** A new active e-trike route "R <run> <n>" with the `three` stops, made by a new admin. */
  const createRoute = async () => {
    const admin = await createUser("admin");
    const body = CreateEtrikeRouteBody.parse({ name: `R ${run} ${randomUUID().slice(0, 4)}`, fare: 15, municipality: "Luna",
      stops: three });
    return track(await routes.createEtrikeRoute(admin.id, body));
  };

  const createLegacyRoute = async () => {
    const [row] = await sql<{ id: number }>`insert into loop_routes (name) values (${`Legacy ${run}`}) returning id`;
    return track(row!).id;
  };

  const audits = (actorId: string, action: string) =>
    sql<{ target_user_id: string | null; metadata: Record<string, unknown> }>`
      select target_user_id, metadata from audit_logs where actor_user_id = ${actorId} and action = ${action} order by id`;

  const openSessions = (driverId: string) =>
    count`select count(*)::int as n from etrike_duty_sessions where driver_id = ${driverId} and ended_at is null`;

  const cleanup = async () => {
    const list = <T>(values: T[]) => dsql.join(values.map((v) => dsql`${v}`), dsql`, `);
    if (serviceIds.length) await db.execute(dsql`delete from fixed_loop_services where id in (${list(serviceIds)})`);
    if (userIds.length) {
      await db.execute(dsql`delete from audit_logs where actor_user_id in (${list(userIds)})`);
      await db.execute(dsql`delete from etrike_waits where passenger_id in (${list(userIds)})`);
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

  return {
    db, sql, count, run, serviceIds, createUser, createDriver, goLive, track, createRoute, createLegacyRoute, audits,
    openSessions, cleanup, createEtrikeWait, ReplaceEtrikeStopsBody, fallbackLeg, ...routes,
  };
}

/** An `assert.rejects` check for an EtrikeError with this status and code. */
const etrikeError = (status: number, code?: string, check: (e: EtrikeError) => boolean = () => true) =>
  (e: EtrikeError) => e.name === "EtrikeError" && e.status === status && e.code === code && check(e);

test("create stores the stops in order with legs on every stop, last to first included", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = t.track(await t.createEtrikeRoute(admin.id, { name: `R ${t.run}`, fare: 15, municipality: "Luna", stops: three }));
    assert.equal(r.stopsVersion, 1);
    assert.deepEqual(r.stops.map((s) => s.name), ["Market", "School", "Plaza"]);
    assert.deepEqual(r.stops.map((s) => s.sequence), [1, 2, 3]);
    assert.equal(await t.count`select count(*)::int as n from loop_stops where route_id = ${r.id} and leg_seconds_to_next is null`, 0);
    assert.equal(r.polyline, null); // keys deleted in before()

    assert.deepEqual({ ...r, id: 0, stops: [] }, {
      id: 0, name: `R ${t.run}`, fare: 15, municipality: "Luna", stopCount: 3, liveVehicleCount: 0, description: null,
      isActive: true, stopsVersion: 1, polyline: null, stops: [], assignments: [],
    });
    assert.deepEqual(r.stops.map((s) => s.directionLabel), ["towards Plaza", "towards Plaza", "towards Plaza"]);
    assert.deepEqual(r.stops.map((s) => s.waitingCount), [0, 0, 0]);

    // Leg i is on stop i; the last stop's leg goes back to the first.
    const legs = [t.fallbackLeg(three[0]!, three[1]!), t.fallbackLeg(three[1]!, three[2]!), t.fallbackLeg(three[2]!, three[0]!)];
    const stored = await t.sql<{ s: number; m: number }>`
      select leg_seconds_to_next as s, leg_meters_to_next as m from loop_stops where route_id = ${r.id} order by sequence`;
    assert.deepEqual(stored, legs.map((l) => ({ s: l.seconds, m: l.meters })));
    const [row] = await t.sql`
      select service, base_fare, stops_version, distance_source, distance_km, route_duration_seconds from loop_routes where id = ${r.id}`;
    assert.deepEqual(row, {
      service: "etrike", base_fare: 15, stops_version: 1, distance_source: "haversine_fallback",
      distance_km: legs.reduce((m, l) => m + l.meters, 0) / 1000, route_duration_seconds: legs.reduce((s, l) => s + l.seconds, 0),
    });

    const [audit] = await t.audits(admin.id, "etrike.route_created");
    assert.equal(audit?.metadata.routeId, r.id);
    assert.deepEqual(await t.adminEtrikeRoute(r.id), r);
  } finally {
    await t.cleanup();
  }
});

test("with Google down the line comes from our own road service, else there is none", { skip }, async () => {
  const { encodePolyline } = await import("./road-match");
  const { decodeLine } = await import("./road-line");
  const asked: string[] = [];
  let answer: object = {};
  const osrm = createServer((req, res) => {
    asked.push(new URL(req.url!, "http://osrm").pathname.split("/").at(-1)!);
    res.writeHead("routes" in answer ? 200 : 400, { "content-type": "application/json" });
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => osrm.listen(0, "127.0.0.1", resolve));
  const savedUrl = process.env.OSRM_URL;
  process.env.OSRM_URL = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}`;
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const stored = async (id: number) => (await t.sql`select distance_source, distance_km, route_duration_seconds, route_polyline from loop_routes where id = ${id}`)[0]!;
    const legsOf = (id: number) => t.sql`select leg_seconds_to_next as s, leg_meters_to_next as m from loop_stops where route_id = ${id} and is_active order by sequence`;
    answer = { code: "NoRoute" };
    const r = t.track(await t.createEtrikeRoute(admin.id, { name: `O ${t.run}`, fare: 15, stops: three }));
    assert.deepEqual([r.polyline, (await stored(r.id)).distance_source], [null, "haversine_fallback"]);
    // Every stop in order and back to the first.
    assert.deepEqual(asked, ["121.370000,18.300000;121.370000,18.305000;121.376000,18.305000;121.370000,18.300000"]);

    const road: [number, number][] = [[18.3, 121.37], [18.302, 121.3705], [18.305, 121.37], [18.305, 121.376], [18.3, 121.37]];
    answer = { code: "Ok", routes: [{ geometry: encodePolyline(road, 6), legs: [{ distance: 600.4, duration: 70.6 }, { distance: 700, duration: 80 }, { distance: 900, duration: 110 }] }] };
    const saved = await t.replaceEtrikeStops(admin.id, r.id, { expectedVersion: 1, stops: three.map((s, i) => ({ ...s, id: r.stops[i]!.id })) });
    assert.deepEqual(decodeLine(saved.polyline!)!.points.map((p) => [p.lat, p.lon]), road);
    assert.deepEqual(await stored(r.id), { distance_source: "osrm", distance_km: 2.2, route_duration_seconds: 261, route_polyline: saved.polyline });
    assert.deepEqual(await legsOf(r.id), [{ s: 71, m: 600 }, { s: 80, m: 700 }, { s: 110, m: 900 }]);
  } finally {
    if (savedUrl === undefined) delete process.env.OSRM_URL;
    else process.env.OSRM_URL = savedUrl;
    await t.cleanup();
    osrm.closeAllConnections();
    await new Promise((resolve) => osrm.close(resolve));
  }
});

test("replace keeps ids, retires the rest, cancels their waits, bumps the version", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const r = await t.createRoute();
    const other = await t.createRoute();
    const [s1, s2, s3] = r.stops.map((s) => s.id);
    const { wait } = await t.createEtrikeWait(passenger.id, { routeId: r.id, stopId: s3!, clientRequestId: `wait-${t.run}` });

    const body = t.ReplaceEtrikeStopsBody.parse({
      expectedVersion: 1,
      stops: [{ id: s1, ...three[0] }, { id: s2, ...three[1], name: "School gate" }, bridge],
    });
    const replaced = await t.replaceEtrikeStops(admin.id, r.id, body);
    assert.equal(replaced.stopsVersion, 2);
    assert.equal(replaced.stopCount, 3);
    assert.deepEqual(replaced.stops.map((s) => s.name), ["Market", "School gate", "Bridge"]);
    assert.deepEqual(replaced.stops.map((s) => s.sequence), [1, 2, 3]);
    assert.deepEqual(replaced.stops.slice(0, 2).map((s) => s.id), [s1, s2]);
    const added = replaced.stops[2]!.id;
    assert.ok(![s1, s2, s3].includes(added));
    assert.deepEqual(replaced.stops.map((s) => s.directionLabel), ["towards Bridge", "towards Bridge", "towards Bridge"]);

    const [retired] = await t.sql<{ is_active: boolean }>`select is_active from loop_stops where id = ${s3}`;
    assert.equal(retired!.is_active, false);
    const [w] = await t.sql`select status, ended_reason from etrike_waits where id = ${wait.id}`;
    assert.deepEqual(w, { status: "cancelled", ended_reason: "stop_retired" });
    const legs = await t.sql<{ m: number }>`
      select leg_meters_to_next as m from loop_stops where route_id = ${r.id} and is_active order by sequence`;
    assert.deepEqual(legs.map((l) => l.m), [
      t.fallbackLeg(three[0]!, three[1]!).meters, t.fallbackLeg(three[1]!, bridge).meters, t.fallbackLeg(bridge, three[0]!).meters,
    ]);
    const [audit] = await t.audits(admin.id, "etrike.stops_replaced");
    assert.deepEqual(audit?.metadata, { routeId: r.id, name: r.name, version: 2, kept: [s1, s2], added: [added], retired: [s3] });

    // Replaying the old version is refused with the current one.
    await assert.rejects(
      t.replaceEtrikeStops(admin.id, r.id, body),
      etrikeError(409, "STOPS_VERSION_CONFLICT", (e) => e.extra?.currentVersion === 2
        && e.message === "Another admin changed these stops. Reload to see the latest."),
    );
    // Another route's stop, or this route's retired stop, is not on this route.
    for (const id of [other.stops[0]!.id, s3!]) {
      const foreign = t.ReplaceEtrikeStopsBody.parse({ expectedVersion: 2, stops: [{ id, ...three[0] }, bridge] });
      await assert.rejects(
        t.replaceEtrikeStops(admin.id, r.id, foreign),
        etrikeError(400, undefined, (e) => e.message === `Stop ${id} is not on this route.`),
      );
    }
    assert.equal((await t.adminEtrikeRoute(r.id)).stopsVersion, 2);
    assert.deepEqual((await t.adminEtrikeRoute(other.id)).stops.map((s) => s.name), ["Market", "School", "Plaza"]);

    // Reordering kept stops moves them through the active (route, sequence) index without a clash.
    const reordered = await t.replaceEtrikeStops(admin.id, r.id, t.ReplaceEtrikeStopsBody.parse({
      expectedVersion: 2,
      stops: [{ id: added, ...bridge }, { id: s1, ...three[0] }, { id: s2, ...three[1], name: "School gate" }],
    }));
    assert.equal(reordered.stopsVersion, 3);
    assert.deepEqual(reordered.stops.map((s) => [s.id, s.sequence]), [[added, 1], [s1, 2], [s2, 3]]);
    await assert.rejects(t.replaceEtrikeStops(admin.id, await t.createLegacyRoute(), body), etrikeError(404));
  } finally {
    await t.cleanup();
  }
});

test("assignment rules", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = await t.createRoute();
    const r2 = await t.createRoute();
    const legacy = await t.createLegacyRoute();
    const d = await t.createDriver();

    const a = await t.assignEtrikeDriver(admin.id, r.id, d.id);
    assert.equal(a.assignments.length, 1);
    const [vehicle] = await t.sql<{ id: number; status: string }>`select id, status from loop_vehicles where driver_id = ${d.id}`;
    assert.deepEqual(a.assignments[0], { vehicleId: vehicle!.id, driverId: d.id, driverName: `driver ${t.run}`, plateNumber: "ABC 123" });
    assert.equal(vehicle!.status, "idle");
    const [audit] = await t.audits(admin.id, "etrike.driver_assigned");
    assert.equal(audit?.target_user_id, d.id);
    assert.deepEqual(audit?.metadata, { routeId: r.id, vehicleId: vehicle!.id });
    assert.deepEqual(await t.loadDriverEtrikeAssignment(d.id), {
      vehicleId: vehicle!.id, routeId: r.id, stopsVersion: 1, routePolyline: null, routeActive: true, onShift: false, serviceClass: "etrike",
    });

    const refused = [
      await t.createDriver({ serviceClass: "ctrike" }),
      await t.createDriver({ approvalStatus: "pending" }),
      await t.createDriver({ isActive: false }),
      await t.createUser("passenger"),
      { id: randomUUID() },
      { id: "not-a-uuid" },
    ];
    for (const who of refused) {
      await assert.rejects(
        t.assignEtrikeDriver(admin.id, r.id, who.id),
        etrikeError(400, "NOT_ETRIKE_DRIVER", (e) => e.message === "Only approved, active e-trike drivers can be assigned."),
      );
    }
    // The same driver on this or another route: one route at a time.
    for (const routeId of [r.id, r2.id]) {
      await assert.rejects(t.assignEtrikeDriver(admin.id, routeId, d.id),
        etrikeError(409, "ALREADY_ASSIGNED", (e) => e.extra?.routeId === r.id));
    }
    // A legacy route (route 1's kind: service null) and a missing route are not found.
    const d2 = await t.createDriver();
    await assert.rejects(t.assignEtrikeDriver(admin.id, legacy, d2.id), etrikeError(404));
    await assert.rejects(t.assignEtrikeDriver(admin.id, 2_000_000_000, d2.id), etrikeError(404));
    assert.equal(await t.count`select count(*)::int as n from loop_vehicles where driver_id = ${d2.id}`, 0);
    await assert.rejects(t.adminEtrikeRoute(legacy), etrikeError(404));
    assert.equal(await t.loadEtrikeRouteRow(legacy, { activeOnly: false }), null);

    // A vehicle row is unassigned only from its own e-trike route; a legacy row is never an e-trike assignment.
    await assert.rejects(t.unassignEtrikeDriver(admin.id, r2.id, vehicle!.id), etrikeError(404));
    const [legacyRow] = await t.sql<{ id: number }>`
      insert into loop_vehicles (route_id, driver_id) values (${legacy}, ${d2.id}) returning id`;
    await assert.rejects(t.unassignEtrikeDriver(admin.id, legacy, legacyRow!.id), etrikeError(404));
    assert.equal(await t.loadDriverEtrikeAssignment(d2.id), null);
    assert.equal(await t.db.transaction((trx) => t.removeEtrikeAssignment(trx, d2.id)), null);
    assert.equal(await t.count`select count(*)::int as n from loop_vehicles where id = ${legacyRow!.id}`, 1);

    // removeEtrikeAssignment deletes the e-trike row and names its route.
    assert.equal(await t.db.transaction((trx) => t.removeEtrikeAssignment(trx, d.id)), r.id);
    assert.equal(await t.loadDriverEtrikeAssignment(d.id), null);
    assert.deepEqual((await t.adminEtrikeRoute(r.id)).assignments, []);
  } finally {
    await t.cleanup();
  }
});

test("assigning an online driver opens a duty session; unassigning closes it", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = await t.createRoute();
    const d = await t.createDriver();
    await t.goLive(d.id);

    const a = await t.assignEtrikeDriver(admin.id, r.id, d.id);
    const [open] = await t.sql<{ route_id: number }>`
      select route_id from etrike_duty_sessions where driver_id = ${d.id} and ended_at is null`;
    assert.equal(open?.route_id, r.id);
    assert.equal(await t.openSessions(d.id), 1);

    const u = await t.unassignEtrikeDriver(admin.id, r.id, a.assignments[0]!.vehicleId);
    assert.deepEqual(u.assignments, []);
    assert.equal(await t.openSessions(d.id), 0);
    assert.equal(await t.count`select count(*)::int as n from etrike_duty_sessions where driver_id = ${d.id} and ended_at is not null`, 1);
    assert.equal(await t.count`select count(*)::int as n from loop_vehicles where driver_id = ${d.id}`, 0);
    const [audit] = await t.audits(admin.id, "etrike.driver_unassigned");
    assert.equal(audit?.target_user_id, d.id);
    assert.deepEqual(audit?.metadata, { routeId: r.id, vehicleId: a.assignments[0]!.vehicleId });
    await assert.rejects(t.unassignEtrikeDriver(admin.id, r.id, a.assignments[0]!.vehicleId), etrikeError(404));
  } finally {
    await t.cleanup();
  }
});

test("deactivating a route ends its waits and closes duty sessions", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const r = await t.createRoute();
    const d = await t.createDriver();
    await t.goLive(d.id);
    await t.assignEtrikeDriver(admin.id, r.id, d.id);
    const { wait } = await t.createEtrikeWait(passenger.id, { routeId: r.id, stopId: r.stops[0]!.id, clientRequestId: `wait-${t.run}` });
    assert.ok((await t.listEtrikeRouteSummaries()).some((s) => s.id === r.id));
    assert.equal(await t.openSessions(d.id), 1);

    const off = await t.updateEtrikeRoute(admin.id, r.id, { isActive: false });
    assert.equal(off.isActive, false);
    const [w] = await t.sql`select status, ended_reason from etrike_waits where id = ${wait.id}`;
    assert.deepEqual(w, { status: "cancelled", ended_reason: "route_inactive" });
    assert.equal(await t.openSessions(d.id), 0);
    assert.equal(await t.count`select count(*)::int as n from etrike_duty_sessions where driver_id = ${d.id} and ended_at is not null`, 1);
    assert.ok(!(await t.listEtrikeRouteSummaries()).some((s) => s.id === r.id));
    assert.equal(await t.loadEtrikeRouteRow(r.id, { activeOnly: true }), null);
    assert.equal((await t.loadEtrikeRouteRow(r.id, { activeOnly: false }))?.id, r.id);
    assert.ok((await t.listAdminEtrikeRoutes()).some((x) => x.id === r.id && !x.isActive));
    assert.equal((await t.loadDriverEtrikeAssignment(d.id))?.routeActive, false);

    // Reactivating opens a session again for the driver still on shift.
    await t.updateEtrikeRoute(admin.id, r.id, { isActive: true });
    assert.equal(await t.openSessions(d.id), 1);
    const audits = await t.audits(admin.id, "etrike.route_updated");
    const change = { routeId: r.id, name: r.name, changed: ["isActive"] };
    assert.deepEqual(audits.map((a) => a.metadata), [change, change]);
  } finally {
    await t.cleanup();
  }
});

test("update writes only the keys present; null clears description and municipality", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = await t.createRoute();
    const edited = await t.updateEtrikeRoute(admin.id, r.id, { fare: 25.5, description: "Riverside" });
    assert.equal(edited.fare, 25.5);
    assert.equal(edited.description, "Riverside");
    assert.equal(edited.municipality, "Luna");
    assert.equal(edited.name, r.name);
    const [row] = await t.sql`select base_fare from loop_routes where id = ${r.id}`;
    assert.deepEqual(row, { base_fare: 25.5 });

    const cleared = await t.updateEtrikeRoute(admin.id, r.id, { description: null, municipality: null, name: `${r.name} 2` });
    assert.equal(cleared.description, null);
    assert.equal(cleared.municipality, null);
    assert.equal(cleared.name, `${r.name} 2`);
    assert.equal(cleared.fare, 25.5);
    assert.equal(cleared.isActive, true);
    assert.equal(cleared.stopsVersion, 1);
    const audits = await t.audits(admin.id, "etrike.route_updated");
    // A new name: the row carries the one that everybody knew until then.
    assert.deepEqual(audits.map((a) => a.metadata), [
      { routeId: r.id, name: r.name, changed: ["description", "fare"] },
      { routeId: r.id, name: r.name, changed: ["description", "municipality", "name"] },
    ]);
    await assert.rejects(t.updateEtrikeRoute(admin.id, await t.createLegacyRoute(), { fare: 20 }), etrikeError(404));
  } finally {
    await t.cleanup();
  }
});

test("a vehicle is live only for an on-shift e-trike driver with a fix under 3 minutes", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = await t.createRoute();
    const r2 = await t.createRoute();
    const live = await t.createDriver();
    const stale = await t.createDriver();
    const offShift = await t.createDriver();
    for (const d of [live, stale, offShift]) await t.assignEtrikeDriver(admin.id, r.id, d.id);
    await t.goLive(live.id, { ageSeconds: 30 });
    await t.goLive(stale.id, { ageSeconds: 200 });
    await t.goLive(offShift.id, { onShift: false, ageSeconds: 5 });

    assert.deepEqual(await t.liveVehicleCounts([r.id, r2.id]), new Map([[r.id, 1]]));
    const drivers = await t.loadLiveEtrikeDrivers([r.id]);
    assert.deepEqual(drivers.map((v) => v.driverId), [live.id]);
    assert.equal(drivers[0]!.plateNumber, "ABC 123");
    assert.equal(drivers[0]!.routeId, r.id);
    assert.deepEqual([drivers[0]!.lat, drivers[0]!.lon], [18.3, 121.37]);
    assert.equal((await t.listEtrikeRouteSummaries()).find((s) => s.id === r.id)?.liveVehicleCount, 1);
    assert.equal((await t.adminEtrikeRoute(r.id)).liveVehicleCount, 1);

    // A driver reclassed away from e-trike is never live, even while still assigned.
    await t.sql`update driver_profiles set service_class = 'ctrike' where user_id = ${live.id}`;
    assert.deepEqual(await t.liveVehicleCounts([r.id]), new Map());
    assert.deepEqual(await t.liveVehicleCounts([]), new Map());
  } finally {
    await t.cleanup();
  }
});

test("unassign refuses a vehicle row the e-jeep service uses", { skip }, async () => {
  const t = await setup();
  try {
    const admin = await t.createUser("admin");
    const r = await t.createRoute();
    const d = await t.createDriver();
    const a = await t.assignEtrikeDriver(admin.id, r.id, d.id);
    const vehicleId = a.assignments[0]!.vehicleId;
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const [service] = await t.sql<{ id: number }>`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`routes-${t.run}`}, 'E-jeep test', ${vehicleId}, 'Unit 1', ${stops}::jsonb, ${stops}::jsonb) returning id`;
    t.serviceIds.push(service!.id);

    assert.equal(await t.isEjeepVehicle(t.db, vehicleId), true);
    await assert.rejects(
      t.unassignEtrikeDriver(admin.id, r.id, vehicleId),
      etrikeError(409, "EJEEP_VEHICLE", (e) => e.message === t.EJEEP_VEHICLE_BODY.error),
    );
    assert.deepEqual(t.EJEEP_VEHICLE_BODY, { code: "EJEEP_VEHICLE", error: "This vehicle runs the e-jeep and can't be removed here." });
    assert.equal(await t.count`select count(*)::int as n from loop_vehicles where id = ${vehicleId}`, 1);
    assert.equal((await t.adminEtrikeRoute(r.id)).assignments.length, 1);
  } finally {
    await t.cleanup();
  }
});

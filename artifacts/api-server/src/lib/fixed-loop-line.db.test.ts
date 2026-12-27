import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { ALL_STOPS, polylineOf, savedLoop, type Place, type StopKey } from "./fixtures/saved-loop";
import { decodePolyline, encodePolyline } from "./road-match";

/**
 * The e-jeep road line against a real Postgres with the migrated schema.
 * Skipped unless TEST_DATABASE_URL points at a disposable database. The search
 * for the saved loop reads every route, so each test has its own place on the
 * map and removes its rows. The library tests use their own service key; the
 * HTTP tests make the pilot service only when the database has none.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const httpSkip = skip || (process.env.REDIS_URL ? false : "REDIS_URL is not set");

type Lines = { outbound: any; return: any };
type SavedRoute = { polyline: string; source?: string | null; service?: string | null };

async function setup(origin: Place, options: { pinned?: readonly StopKey[]; key?: string } = {}) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const loop = savedLoop(origin);
  const stops = loop.stops(options.pinned);
  const run = randomUUID().slice(0, 8);
  const key = options.key ?? `line-${run}`;
  const userIds: string[] = [];
  const routeIds: number[] = [];

  const createUser = async (role: string, municipality: string | null = null) => {
    const email = `line-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality, full_name) values (${email}, ${role}, ${municipality}, ${`User ${run}`}) returning id`);
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };
  const createRoute = async (route: Partial<SavedRoute> = {}) => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into loop_routes (name, route_polyline, distance_source, service)
      values (${`line ${run}`}, ${route.polyline ?? null}, ${route.source ?? null}, ${route.service ?? null}) returning id`);
    routeIds.push(row!.id);
    return row!.id;
  };

  const driver = await createUser("driver");
  await db.execute(sql`
    insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number)
    values (${driver.id}, 'e-jeepney', 'ejeep', 'approved', 'LIC', 'PLATE')`);
  // The service's own route has no line, as the pilot's.
  const ownRoute = await createRoute();
  const { rows: [vehicle] } = await db.execute<{ id: number }>(
    sql`insert into loop_vehicles (route_id, driver_id, status) values (${ownRoute}, ${driver.id}, 'off_duty') returning id`);
  const { rows: [service] } = await db.execute<{ id: number }>(sql`
    insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops, enabled)
    values (${key}, ${`Line ${run}`}, ${vehicle!.id}, 'EJ-1', ${JSON.stringify(stops.outboundStops)}::jsonb, ${JSON.stringify(stops.returnStops)}::jsonb, true)
    returning id`);
  const serviceId = service!.id;
  const admin = await createUser("admin");

  const lines = async (): Promise<Lines> => {
    const { rows: [row] } = await db.execute<Lines>(
      sql`select outbound_line as outbound, return_line as return from fixed_loop_services where id = ${serviceId}`);
    return row!;
  };
  const audits = async () => {
    const { rows } = await db.execute<{ action: string; actor_user_id: string; metadata: any }>(sql`
      select action, actor_user_id, metadata from audit_logs
      where action like 'fixed_loop.road_line%' and metadata->>'serviceId' = ${String(serviceId)} order by id`);
    return rows;
  };
  const setStops = (next: ReturnType<typeof loop.stops>) => db.execute(sql`
    update fixed_loop_services set outbound_stops = ${JSON.stringify(next.outboundStops)}::jsonb, return_stops = ${JSON.stringify(next.returnStops)}::jsonb
    where id = ${serviceId}`);

  const cleanup = async () => {
    const list = (values: Array<string | number>) => sql.join(values.map((v) => sql`${v}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${list(userIds)})`);
    await db.execute(sql`delete from fixed_loop_runs where service_id = ${serviceId}`);
    await db.execute(sql`delete from fixed_loop_services where id = ${serviceId}`);
    await db.execute(sql`delete from loop_vehicles where id = ${vehicle!.id}`);
    await db.execute(sql`delete from loop_routes where id in (${list(routeIds)})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${list(userIds)})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${list(userIds)})`);
    await db.execute(sql`delete from users where id in (${list(userIds)})`);
  };
  return { db, sql, loop, stops, key, serviceId, vehicleId: vehicle!.id, admin, createUser, createRoute, lines, audits, setStops, cleanup };
}

const refused = async (promise: Promise<unknown>, code: string) => {
  const { FixedLoopError } = await import("./fixed-loop");
  await assert.rejects(promise, (error: unknown) => error instanceof FixedLoopError && error.status === 409 && error.code === code);
};

test("the saved loop is found by its shape, whatever its id, and copied for both directions", { skip }, async () => {
  const t = await setup({ lat: 17.6, lon: 120.7 });
  try {
    const { copySavedLoop } = await import("./fixed-loop-line-db");
    await refused(copySavedLoop(t.admin.id, t.key), "SAVED_LOOP_NOT_FOUND");

    // None of these is the saved loop: a straight-line drawing, an e-trike route, half the road, another town's loop.
    await t.createRoute({ polyline: t.loop.polyline, source: "haversine_fallback" });
    await t.createRoute({ polyline: t.loop.polyline, source: "google_routes", service: "etrike" });
    await t.createRoute({ polyline: polylineOf(t.loop.road.slice(0, 6)) });
    await t.createRoute({ polyline: savedLoop(t.loop.at(3000, 0)).polyline });
    await t.createRoute({ polyline: "_p~iF~ps|" });
    await refused(copySavedLoop(t.admin.id, t.key), "SAVED_LOOP_NOT_FOUND");
    assert.deepEqual(await t.lines(), { outbound: null, return: null });
    assert.equal((await t.audits()).length, 0);

    // Old rows have no distance_source.
    const saved = await t.createRoute({ polyline: t.loop.polyline });
    const { service, changed } = await copySavedLoop(t.admin.id, t.key);
    assert.equal(changed, true);
    assert.deepEqual([service.roadLines.outbound.status, service.roadLines.return.status], ["needs_check", "needs_check"]);
    assert.deepEqual(service.roadLines.outbound.missingStops, ["Pudtol Public Market", "Dagupan Gym", "Luna NHS"]);
    const lines = await t.lines();
    for (const line of [lines.outbound, lines.return]) {
      assert.deepEqual([line.source, line.sourceRouteId, line.confirmedAt], ["saved_loop", saved, null]);
    }
    assert.equal(service.roadLines.outbound.polyline, lines.outbound.polyline);
    const [audit, ...more] = await t.audits();
    assert.equal(more.length, 0);
    assert.deepEqual([audit!.action, audit!.actor_user_id], ["fixed_loop.road_line_built", t.admin.id]);
    assert.deepEqual(audit!.metadata, {
      serviceId: t.serviceId, source: "saved_loop", routeId: saved,
      lengthM: { outbound: lines.outbound.lengthM, return: lines.return.lengthM },
    });
  } finally {
    await t.cleanup();
  }
});

test("two loops that fit are unclear, unless one is the service's own", { skip }, async () => {
  const t = await setup({ lat: 17.6, lon: 120.9 });
  try {
    const { copySavedLoop } = await import("./fixed-loop-line-db");
    await t.createRoute({ polyline: t.loop.polyline, source: "google_routes" });
    const own = await t.createRoute({ polyline: polylineOf([...t.loop.road].reverse()), source: "google_routes" });
    await refused(copySavedLoop(t.admin.id, t.key), "SAVED_LOOP_UNCLEAR");
    assert.deepEqual(await t.lines(), { outbound: null, return: null });
    await t.db.execute(t.sql`update loop_vehicles set route_id = ${own} where id = ${t.vehicleId}`);
    const { service } = await copySavedLoop(t.admin.id, t.key);
    const { outbound } = await t.lines();
    assert.equal(outbound.sourceRouteId, own);
    assert.equal(service.roadLines.outbound.status, "needs_check", "saved the other way round, and turned");
  } finally {
    await t.cleanup();
  }
});

test("a loop that does not match the stops is unclear", { skip }, async () => {
  // Only the Capitol has a pin: nothing says where to cut.
  const t = await setup({ lat: 17.6, lon: 121.1 }, { pinned: ["capitol"] });
  try {
    const { copySavedLoop } = await import("./fixed-loop-line-db");
    await t.createRoute({ polyline: t.loop.polyline });
    await refused(copySavedLoop(t.admin.id, t.key), "SAVED_LOOP_UNCLEAR");
    assert.deepEqual(await t.lines(), { outbound: null, return: null });
  } finally {
    await t.cleanup();
  }
});

test("confirming, using the loop again and setting the missing pins all keep the confirmation", { skip }, async () => {
  const t = await setup({ lat: 17.6, lon: 121.3 });
  try {
    const { confirmRoadLine, copySavedLoop } = await import("./fixed-loop-line-db");
    const { adminStopsResponse, updateServiceStops } = await import("./fixed-loop-stops-db");
    const { lineForRun } = await import("./road-line");
    const { fixedLoopServicesTable } = await import("@workspace/db");
    const { eq } = await import("drizzle-orm");
    const roadOf = async (direction: string, stops = t.stops.outboundStops) => {
      const [service] = await t.db.select().from(fixedLoopServicesTable).where(eq(fixedLoopServicesTable.id, t.serviceId));
      return lineForRun(service!, { direction, stops });
    };
    await refused(confirmRoadLine(t.admin.id, "outbound", "2026-12-24T00:00:00.000Z", t.key), "LINE_CHANGED");
    await t.createRoute({ polyline: t.loop.polyline });
    await copySavedLoop(t.admin.id, t.key);
    const built = await t.lines();
    assert.equal(await roadOf("to_asc"), null, "nobody picks a spot on a line that was not checked");

    await refused(confirmRoadLine(t.admin.id, "outbound", "2026-12-24T00:00:00.000Z", t.key), "LINE_CHANGED");
    const { service, changed } = await confirmRoadLine(t.admin.id, "outbound", built.outbound.builtAt, t.key);
    assert.equal(changed, true);
    assert.deepEqual([service.roadLines.outbound.status, service.roadLines.return.status], ["confirmed", "needs_check"], "one direction each");
    const confirmed = await t.lines();
    assert.deepEqual({ ...confirmed.outbound, confirmedAt: null }, built.outbound);
    assert.deepEqual(confirmed.return, built.return);
    assert.equal((await roadOf("to_asc"))?.stopPinned.filter(Boolean).length, 2);
    assert.equal(await roadOf("to_pudtol", t.stops.returnStops), null);

    // A second "Yes", and the same loop again, change nothing.
    assert.equal((await confirmRoadLine(t.admin.id, "outbound", built.outbound.builtAt, t.key)).changed, false);
    assert.equal((await copySavedLoop(t.admin.id, t.key)).changed, false);
    assert.deepEqual(await t.lines(), confirmed);
    assert.deepEqual((await t.audits()).map((a) => a.action), ["fixed_loop.road_line_built", "fixed_loop.road_line_confirmed"]);
    assert.deepEqual((await t.audits())[1]!.metadata, { serviceId: t.serviceId, direction: "outbound", lengthM: built.outbound.lengthM });

    // The 4 missing pins arrive: same line, better measures, and no call to the outside.
    const before = await roadOf("to_asc");
    const realFetch = globalThis.fetch;
    const osrmUrl = process.env.OSRM_URL;
    const calls: string[] = [];
    process.env.OSRM_URL = "http://osrm.test:5000";
    globalThis.fetch = (async (input: any) => { calls.push(String(input)); throw new Error("no outside call when stops are saved"); }) as typeof fetch;
    try {
      const all = t.loop.stops(ALL_STOPS);
      const { service: { version } } = await adminStopsResponse(t.key);
      const saved = await updateServiceStops(t.admin.id, { expectedVersion: version, ...all }, t.key);
      assert.deepEqual([saved.service.roadLines.outbound.status, saved.service.roadLines.outbound.missingStops], ["confirmed", []]);
      assert.equal(saved.service.roadLines.outbound.stopsReady, true);
      assert.deepEqual(await t.lines(), confirmed);
      const after = await roadOf("to_asc", all.outboundStops);
      assert.equal(after!.polyline, before!.polyline);
      assert.deepEqual(after!.stopPinned, [true, true, true, true, true]);
      assert.notEqual(after!.stopMeasuresM[1], before!.stopMeasuresM[1], "Dagupan Gym is at its pin now, not at a guess");
      // The loop once more, now that the market has a pin to start from: the same road.
      const again = await copySavedLoop(t.admin.id, t.key);
      assert.deepEqual([again.changed, again.service.roadLines.outbound.status], [false, "confirmed"]);

      // A pin on the wrong place takes the line away until it is corrected; nothing is lost.
      const wrong = t.loop.stops(ALL_STOPS);
      Object.assign(wrong.outboundStops[2]!, t.loop.at(1000, 7000));
      const moved = await updateServiceStops(t.admin.id, { expectedVersion: again.service.version, ...wrong }, t.key);
      assert.equal(moved.service.roadLines.outbound.status, "does_not_fit");
      assert.equal(moved.service.roadLines.outbound.farStops[0]?.name, "Luna NHS");
      assert.equal(await roadOf("to_asc", wrong.outboundStops), null);
      await refused(confirmRoadLine(t.admin.id, "outbound", built.outbound.builtAt, t.key), "LINE_CHANGED");
      const back = await updateServiceStops(t.admin.id, { expectedVersion: moved.service.version, ...all }, t.key);
      assert.equal(back.service.roadLines.outbound.status, "confirmed");
      assert.deepEqual(calls, []);
    } finally {
      globalThis.fetch = realFetch;
      if (osrmUrl === undefined) delete process.env.OSRM_URL;
      else process.env.OSRM_URL = osrmUrl;
    }
  } finally {
    await t.cleanup();
  }
});

test("a loop whose road changed needs a new check, only for the direction that changed", { skip }, async () => {
  const t = await setup({ lat: 17.8, lon: 120.7 });
  try {
    const { confirmRoadLine, copySavedLoop } = await import("./fixed-loop-line-db");
    const route = await t.createRoute({ polyline: t.loop.polyline });
    await copySavedLoop(t.admin.id, t.key);
    const built = await t.lines();
    await confirmRoadLine(t.admin.id, "outbound", built.outbound.builtAt, t.key);
    await confirmRoadLine(t.admin.id, "return", built.return.builtAt, t.key);
    // The highway moves; Payanan Road stays.
    const road = t.loop.road.map((p, i) => (i === 6 ? t.loop.at(4000, 1200) : p));
    await t.db.execute(t.sql`update loop_routes set route_polyline = ${polylineOf(road)} where id = ${route}`);
    const { service } = await copySavedLoop(t.admin.id, t.key);
    assert.deepEqual([service.roadLines.outbound.status, service.roadLines.return.status], ["confirmed", "needs_check"]);
    // A "Yes" for the line that was on screen before is refused.
    await refused(confirmRoadLine(t.admin.id, "return", built.return.builtAt, t.key), "LINE_CHANGED");
  } finally {
    await t.cleanup();
  }
});

test("two admins at once: one line, one confirmation, one audit row each", { skip }, async () => {
  const t = await setup({ lat: 17.8, lon: 120.9 });
  try {
    const { confirmRoadLine, copySavedLoop } = await import("./fixed-loop-line-db");
    await t.createRoute({ polyline: t.loop.polyline });
    const builds = await Promise.all(Array.from({ length: 4 }, () => copySavedLoop(t.admin.id, t.key)));
    assert.equal(builds.filter((b) => b.changed).length, 1);
    const { outbound } = await t.lines();
    const yes = await Promise.all(Array.from({ length: 4 }, () => confirmRoadLine(t.admin.id, "outbound", outbound.builtAt, t.key)));
    assert.equal(yes.filter((c) => c.changed).length, 1);
    assert.equal(new Set(yes.map((c) => c.service.roadLines.outbound.confirmedAt)).size, 1);
    assert.equal((await t.audits()).length, 2);
  } finally {
    await t.cleanup();
  }
});

/** Answers like OSRM, with a road straight from stop to stop, and remembers the stops it was asked about. */
function fakeOsrm(options: { failOn?: number; onCall?: (n: number) => Promise<void> } = {}) {
  const asked: [number, number][][] = [];
  const fetchImpl = (async (input: any) => {
    const coords = new URL(String(input)).pathname.split("/").at(-1)!.split(";").map((c) => c.split(",").map(Number) as [number, number]);
    const n = asked.push(coords.map(([lon, lat]) => [lat, lon]));
    await options.onCall?.(n);
    if (n === options.failOn) return Response.json({ code: "NoRoute" }, { status: 400 });
    return Response.json({
      code: "Ok",
      routes: [{ geometry: encodePolyline(coords.map(([lon, lat]) => [lat, lon])), legs: coords.slice(1).map(() => ({ distance: 1000, duration: 90 })) }],
    });
  }) as unknown as typeof fetch;
  return { asked, options: { osrmUrl: "http://osrm.test:5000", fetchImpl } };
}

const isUnavailable = async (promise: Promise<unknown>) => {
  const { FixedLoopError } = await import("./fixed-loop");
  await assert.rejects(promise, (error: unknown) => error instanceof FixedLoopError && error.status === 503 && error.code === "ROAD_SERVICE_UNAVAILABLE");
};

test("rebuild: stops without a pin are refused before any call; with the road service down nothing changes", { skip }, async () => {
  const t = await setup({ lat: 17.8, lon: 121.3 });
  try {
    const { confirmRoadLine, copySavedLoop, rebuildRoadLines } = await import("./fixed-loop-line-db");
    const osrm = fakeOsrm();
    await refused(rebuildRoadLines(t.admin.id, t.key, osrm.options), "STOPS_NEED_PINS");
    assert.deepEqual(osrm.asked, []);

    await t.setStops(t.loop.stops(ALL_STOPS));
    await t.createRoute({ polyline: t.loop.polyline });
    await copySavedLoop(t.admin.id, t.key);
    await confirmRoadLine(t.admin.id, "outbound", (await t.lines()).outbound.builtAt, t.key);
    const before = await t.lines();
    await isUnavailable(rebuildRoadLines(t.admin.id, t.key, { osrmUrl: "" }));
    // One direction is not enough: neither is saved.
    for (const failOn of [1, 2]) await isUnavailable(rebuildRoadLines(t.admin.id, t.key, fakeOsrm({ failOn }).options));
    assert.deepEqual(await t.lines(), before);
    assert.equal((await t.audits()).length, 2);
  } finally {
    await t.cleanup();
  }
});

test("rebuild: the call is outside any lock; the new line is precision 5 and must be checked again", { skip }, async () => {
  const t = await setup({ lat: 18.0, lon: 120.7 }, { pinned: ALL_STOPS });
  try {
    const { confirmRoadLine, rebuildRoadLines } = await import("./fixed-loop-line-db");
    const osrm = fakeOsrm({
      // Fails at once if the request itself holds the service row while it waits for the road service.
      onCall: async () => {
        await t.db.transaction(async (tx) => { await tx.execute(t.sql`select id from fixed_loop_services where id = ${t.serviceId} for share nowait`); });
      },
    });
    const { service, changed } = await rebuildRoadLines(t.admin.id, t.key, osrm.options);
    assert.equal(changed, true);
    assert.deepEqual([service.roadLines.outbound.status, service.roadLines.return.status], ["needs_check", "needs_check"]);
    assert.deepEqual(osrm.asked.map((stops) => stops.length).sort(), [4, 5], "one request for each direction");
    const lines = await t.lines();
    for (const line of [lines.outbound, lines.return]) assert.deepEqual([line.source, line.sourceRouteId, line.confirmedAt], ["osrm", null, null]);
    const [lat, lon] = decodePolyline(lines.outbound.polyline, 5)[0]!;
    assert.ok(Math.abs(lat - t.loop.pins.pudtol_market.lat) < 1e-5 && Math.abs(lon - t.loop.pins.pudtol_market.lon) < 1e-5);
    assert.deepEqual((await t.audits()).map((a) => a.metadata), [{
      serviceId: t.serviceId, source: "osrm", routeId: null, lengthM: { outbound: lines.outbound.lengthM, return: lines.return.lengthM },
    }]);
    // Even the same road again needs a new "Yes": the card says so before it builds.
    await confirmRoadLine(t.admin.id, "outbound", lines.outbound.builtAt, t.key);
    const again = await rebuildRoadLines(t.admin.id, t.key, osrm.options);
    assert.equal(again.service.roadLines.outbound.status, "needs_check");
    await refused(confirmRoadLine(t.admin.id, "outbound", lines.outbound.builtAt, t.key), "LINE_CHANGED");
  } finally {
    await t.cleanup();
  }
});

test("rebuild: only a direction with all its pins is made; the other keeps its line and its Yes", { skip }, async () => {
  const t = await setup({ lat: 18.0, lon: 120.9 }, { pinned: ["pudtol_market", "dagupan_gym", "luna_nhs", "capitol", "asc"] });
  try {
    const { confirmRoadLine, copySavedLoop, rebuildRoadLines } = await import("./fixed-loop-line-db");
    await t.createRoute({ polyline: t.loop.polyline });
    await copySavedLoop(t.admin.id, t.key);
    await confirmRoadLine(t.admin.id, "return", (await t.lines()).return.builtAt, t.key);
    const before = await t.lines();
    const { service } = await rebuildRoadLines(t.admin.id, t.key, fakeOsrm().options);
    const after = await t.lines();
    assert.equal(after.outbound.source, "osrm");
    assert.deepEqual(after.return, before.return);
    assert.equal(service.roadLines.return.status, "confirmed");
    assert.deepEqual(Object.keys((await t.audits()).at(-1)!.metadata.lengthM), ["outbound"]);
  } finally {
    await t.cleanup();
  }
});

test("rebuild: stops saved while the road service works give a line of the new stops, or none", { skip }, async () => {
  const t = await setup({ lat: 18.0, lon: 121.1 }, { pinned: ALL_STOPS });
  try {
    const { rebuildRoadLines } = await import("./fixed-loop-line-db");
    const moved = t.loop.stops(ALL_STOPS);
    Object.assign(moved.outboundStops[2]!, t.loop.at(900, 4900));
    const osrm = fakeOsrm({ onCall: async (n) => { if (n === 1) await t.setStops(moved); } });
    await rebuildRoadLines(t.admin.id, t.key, osrm.options);
    assert.equal(osrm.asked.length, 4, "both directions asked once more");
    const place = decodePolyline((await t.lines()).outbound.polyline, 5)[2]!;
    assert.ok(Math.abs(place[0] - moved.outboundStops[2]!.lat!) < 1e-5, "the line of the saved stops");

    // Another name is the same place.
    const renamed = t.loop.stops(ALL_STOPS);
    renamed.outboundStops[2]! = { ...moved.outboundStops[2]!, name: "Luna National High School" };
    const rename = fakeOsrm({ onCall: async (n) => { if (n === 1) await t.setStops(renamed); } });
    await rebuildRoadLines(t.admin.id, t.key, rename.options);
    assert.equal(rename.asked.length, 2);

    // Stops that keep changing: nothing is saved.
    const before = await t.lines();
    const restless = fakeOsrm({
      onCall: async (n) => {
        const next = t.loop.stops(ALL_STOPS);
        Object.assign(next.outboundStops[2]!, t.loop.at(900 + n, 4900));
        await t.setStops(next);
      },
    });
    await isUnavailable(rebuildRoadLines(t.admin.id, t.key, restless.options));
    assert.deepEqual(await t.lines(), before);
    // A pin taken off meanwhile: that direction cannot be made any more.
    const none = fakeOsrm({ onCall: async (n) => { if (n === 1) await t.setStops(t.loop.stops()); } });
    await refused(rebuildRoadLines(t.admin.id, t.key, none.options), "STOPS_NEED_PINS");
    assert.deepEqual(await t.lines(), before);
  } finally {
    await t.cleanup();
  }
});

type Call = (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any; cache: string | null }>;
async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, cache: res.headers.get("cache-control") };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

/** The pilot service is one row for the whole database: skip when it is already there. */
async function withPilot(ctx: { skip: (why: string) => void }, origin: Place, pinned: readonly StopKey[] | undefined,
  fn: (t: Awaited<ReturnType<typeof setup>>, call: Call, published: string[]) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { FIXED_LOOP_KEY } = await import("./fixed-loop-schedule");
  const { withPilotServiceLock } = await import("./fixtures/pilot-service-lock");
  await withPilotServiceLock(async () => {
    const { rows } = await db.execute(sql`select id from fixed_loop_services where key = ${FIXED_LOOP_KEY}`);
    if (rows.length) return ctx.skip("this database already has the pilot service");
    const t = await setup(origin, { pinned, key: FIXED_LOOP_KEY });
    // What open apps would hear: "channel message".
    const { getRedisPub } = await import("./redis");
    const pub = getRedisPub();
    const publish = pub.publish;
    const published: string[] = [];
    pub.publish = (async (channel: string, message: string) => published.push(`${channel} ${message}`)) as typeof publish;
    try {
      await withApi((call) => fn(t, call, published));
    } finally {
      pub.publish = publish;
      await t.cleanup();
    }
  });
}

test("HTTP: only province admins; the codes and the answer of from-saved-loop and confirm", { skip: httpSkip }, async (ctx) => {
  await withPilot(ctx, { lat: 17.8, lon: 121.1 }, undefined, async (t, call, published) => {
    const line = "/admin/fixed-loop/service/road-line";
    const others = [await t.createUser("municipal_admin", "Luna"), await t.createUser("driver"), await t.createUser("passenger")];
    for (const user of others) {
      for (const action of ["from-saved-loop", "confirm", "rebuild"]) assert.equal((await call("POST", `${line}/${action}`, user.token, {})).status, 403);
    }
    const none = await call("GET", "/admin/fixed-loop/service", t.admin.token);
    assert.deepEqual([none.json.service.roadLines.outbound.status, none.json.service.roadLines.return.status], ["none", "none"]);

    const missing = await call("POST", `${line}/from-saved-loop`, t.admin.token, {});
    assert.deepEqual([missing.status, missing.json.code], [409, "SAVED_LOOP_NOT_FOUND"]);
    await t.createRoute({ polyline: t.loop.polyline, source: "google_routes" });
    const built = await call("POST", `${line}/from-saved-loop`, t.admin.token);
    assert.deepEqual([built.status, built.cache], [200, "no-store"], "a body is not needed");
    assert.deepEqual(Object.keys(built.json), ["service"]);
    const { outbound } = built.json.service.roadLines;
    assert.equal(outbound.status, "needs_check");

    for (const body of [{}, { direction: "to_asc", builtAt: outbound.builtAt }, { direction: "outbound" }, { direction: "outbound", builtAt: "" }]) {
      assert.equal((await call("POST", `${line}/confirm`, t.admin.token, body)).status, 400);
    }
    const stale = await call("POST", `${line}/confirm`, t.admin.token, { direction: "outbound", builtAt: "2020-01-01T00:00:00.000Z" });
    assert.deepEqual([stale.status, stale.json.code], [409, "LINE_CHANGED"]);
    const yes = await call("POST", `${line}/confirm`, t.admin.token, { direction: "outbound", builtAt: outbound.builtAt });
    assert.deepEqual([yes.status, yes.json.service.roadLines.outbound.status], [200, "confirmed"]);
    // Again: the same answers, and nothing for the apps to fetch.
    assert.deepEqual((await call("POST", `${line}/confirm`, t.admin.token, { direction: "outbound", builtAt: outbound.builtAt })).json, yes.json);
    assert.deepEqual((await call("POST", `${line}/from-saved-loop`, t.admin.token, {})).json, yes.json);
    const change = `fixedloop:updates:${t.serviceId} {"runId":0}`;
    assert.deepEqual(published, [change, change], "one for the build and one for the Yes");
    const got = await call("GET", "/admin/fixed-loop/service", t.admin.token);
    assert.deepEqual(got.json.service, yes.json.service);
    // The passengers' service answer has no line: they get it from /map/routes.
    const passenger = await call("GET", "/fixed-loop/service", others[2]!.token);
    assert.doesNotMatch(JSON.stringify(passenger.json), /polyline|roadLines|outboundLine/);
  });
});

test("HTTP: rebuild answers 409, 503 and 200 with its codes", { skip: httpSkip }, async (ctx) => {
  await withPilot(ctx, { lat: 18.0, lon: 121.3 }, undefined, async (t, call, published) => {
    const path = "/admin/fixed-loop/service/road-line/rebuild";
    const pins = await call("POST", path, t.admin.token, {});
    assert.deepEqual([pins.status, pins.json.code], [409, "STOPS_NEED_PINS"]);
    await t.setStops(t.loop.stops(ALL_STOPS));

    const realFetch = globalThis.fetch;
    const osrmUrl = process.env.OSRM_URL;
    process.env.OSRM_URL = "http://osrm.test:5000";
    let osrm = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    globalThis.fetch = ((input: any, init?: any) => (String(input).startsWith("http://osrm.test") ? osrm(input, init) : realFetch(input, init))) as typeof fetch;
    try {
      const down = await call("POST", path, t.admin.token, {});
      assert.deepEqual([down.status, down.json], [503, {
        error: "The road service did not answer. Nothing was changed. Try again in a minute.", code: "ROAD_SERVICE_UNAVAILABLE",
      }]);
      assert.deepEqual(published, []);
      osrm = fakeOsrm().options.fetchImpl;
      const built = await call("POST", path, t.admin.token);
      assert.equal(built.status, 200);
      assert.deepEqual([built.json.service.roadLines.outbound.status, built.json.service.roadLines.outbound.source], ["needs_check", "osrm"]);
      assert.deepEqual(published, [`fixedloop:updates:${t.serviceId} {"runId":0}`]);
    } finally {
      globalThis.fetch = realFetch;
      if (osrmUrl === undefined) delete process.env.OSRM_URL;
      else process.env.OSRM_URL = osrmUrl;
    }
  });
});

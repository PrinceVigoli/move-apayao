import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Admin e-jeep stops editor against a real Postgres with the migrated schema.
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Every test
 * removes the rows it created. The library tests use their own service key,
 * so they never touch a real "pudtol-luna" service; the HTTP test creates the
 * pilot service only when the database has none, and removes it afterwards.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

type Stop = { key: string; name: string; lat?: number; lon?: number };
const A: Stop = { key: "market", name: "Market" };
const B: Stop = { key: "gym", name: "Gym" };
const C: Stop = { key: "college", name: "College", lat: 18.3321469, lon: 121.3779476 };
const OUTBOUND = [A, B, C];
const RETURN = [C, B, A];

async function setup(serviceKey?: string) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const key = serviceKey ?? `stops-${run}`;
  const ids = { users: [] as string[], route: 0, vehicle: 0, service: 0, runs: [] as number[], reservations: [] as number[] };

  const createUser = async (role: string, municipality: string | null = null) => {
    const email = `stops-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality, full_name) values (${email}, ${role}, ${municipality}, ${`User ${run}`}) returning id`,
    );
    ids.users.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };

  const driver = await createUser("driver");
  await db.execute(sql`
    insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number)
    values (${driver.id}, 'e-jeepney', 'ejeep', 'approved', 'LIC', 'PLATE')`);
  const { rows: [route] } = await db.execute<{ id: number }>(sql`insert into loop_routes (name) values (${`stops ${run}`}) returning id`);
  ids.route = route!.id;
  const { rows: [vehicle] } = await db.execute<{ id: number }>(
    sql`insert into loop_vehicles (route_id, driver_id, status) values (${ids.route}, ${driver.id}, 'off_duty') returning id`);
  ids.vehicle = vehicle!.id;
  const { rows: [service] } = await db.execute<{ id: number }>(sql`
    insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops, enabled)
    values (${key}, ${`Stops ${run}`}, ${ids.vehicle}, 'EJ-1', ${JSON.stringify(OUTBOUND)}::jsonb, ${JSON.stringify(RETURN)}::jsonb, true)
    returning id`);
  ids.service = service!.id;

  /** A departure `minutes` from now (negative: in the past), copying the current stops. */
  const createRun = async (direction: "to_asc" | "to_pudtol", minutes: number, status = "scheduled", currentStopIndex = 0) => {
    const stops = JSON.stringify(direction === "to_asc" ? OUTBOUND : RETURN);
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops, status, current_stop_index)
      values (${ids.service}, ${ids.vehicle}, 'EJ-1', ((now() + make_interval(mins => ${minutes})) at time zone 'Asia/Manila')::date, ${direction},
              now() + make_interval(mins => ${minutes}), now() + make_interval(mins => ${minutes + 30}), ${stops}::jsonb, ${status}, ${currentStopIndex})
      returning id`);
    ids.runs.push(row!.id);
    return row!.id;
  };

  const reserve = async (runId: number, passengerId: string, status = "confirmed") => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
      values (${runId}, ${passengerId}, ${passengerId}, ${randomUUID()}, 0, 2, ${status}) returning id`);
    ids.reservations.push(row!.id);
    return row!.id;
  };

  const runStops = async (runId: number) => {
    const { rows: [row] } = await db.execute<{ stops: Stop[]; distance_km: number | null; distance_source: string | null }>(
      sql`select stops, distance_km, distance_source from fixed_loop_runs where id = ${runId}`);
    return row!;
  };
  const serviceStops = async () => {
    const { rows: [row] } = await db.execute<{ outbound_stops: Stop[]; return_stops: Stop[] }>(
      sql`select outbound_stops, return_stops from fixed_loop_services where id = ${ids.service}`);
    return row!;
  };
  const audits = async () => {
    const { rows } = await db.execute<{ actor_user_id: string; metadata: any }>(
      sql`select actor_user_id, metadata from audit_logs where action = 'fixed_loop.stops_updated' and metadata->>'serviceId' = ${String(ids.service)} order by id`);
    return rows;
  };

  const cleanup = async () => {
    const list = (values: Array<string | number>) => sql.join(values.map((v) => sql`${v}`), sql`, `);
    await db.execute(sql`delete from audit_logs where action = 'fixed_loop.stops_updated' and metadata->>'serviceId' = ${String(ids.service)}`);
    if (ids.reservations.length) await db.execute(sql`delete from fixed_loop_reservations where id in (${list(ids.reservations)})`);
    // ensureRuns may have created runs this test did not record.
    await db.execute(sql`delete from fixed_loop_runs where service_id = ${ids.service}`);
    await db.execute(sql`delete from fixed_loop_services where id = ${ids.service}`);
    await db.execute(sql`delete from loop_vehicles where id = ${ids.vehicle}`);
    await db.execute(sql`delete from loop_routes where id = ${ids.route}`);
    const users = list(ids.users);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${users}) or target_user_id in (${users})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${users})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${users})`);
    await db.execute(sql`delete from users where id in (${users})`);
  };

  return { db, sql, key, ids, createUser, createRun, reserve, runStops, serviceStops, audits, cleanup };
}

const NEW_OUTBOUND = [A, { name: "Town Hall", lat: 18.3, lon: 121.35 }, B, C];
const NEW_RETURN = [C, { name: "Town Hall", lat: 18.3, lon: 121.35 }, A];

test("a save switches only future scheduled departures with no reservations and writes an audit entry", { skip }, async () => {
  const t = await setup();
  try {
    const { adminStopsResponse, updateServiceStops } = await import("./fixed-loop-stops-db");
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const free = await t.createRun("to_asc", 120);
    const freeReturn = await t.createRun("to_pudtol", 150);
    const booked = await t.createRun("to_asc", 180);
    await t.reserve(booked, passenger.id);
    const cancelledOnly = await t.createRun("to_pudtol", 210);
    await t.reserve(cancelledOnly, passenger.id, "cancelled");
    const onRoute = await t.createRun("to_pudtol", -20, "on_route", 1);
    const completed = await t.createRun("to_asc", -300, "completed", 2);

    const before = await adminStopsResponse(t.key);
    assert.deepEqual(before.service.outboundStops, OUTBOUND);
    assert.deepEqual(before.upcomingDepartures, {
      willUpdate: 2, willKeep: 3, withReservations: 2,
      byDirection: {
        outboundStops: { willUpdate: 1, willKeep: 1, withReservations: 1 },
        returnStops: { willUpdate: 1, willKeep: 2, withReservations: 1 },
      },
    });

    const result = await updateServiceStops(admin.id, { expectedVersion: before.service.version, outboundStops: NEW_OUTBOUND, returnStops: NEW_RETURN }, t.key);
    assert.equal(result.changed, true);
    assert.equal(result.departuresUpdated, 2);
    assert.equal(result.departuresKept, 3);
    assert.deepEqual(new Set(result.updatedRunIds), new Set([free, freeReturn]));
    const townHall = { key: "town_hall", name: "Town Hall", lat: 18.3, lon: 121.35 };
    const savedOutbound = [A, townHall, B, C];
    const savedReturn = [C, townHall, A];
    assert.deepEqual(result.service.outboundStops, savedOutbound);
    assert.notEqual(result.service.version, before.service.version);

    assert.deepEqual(await t.serviceStops(), { outbound_stops: savedOutbound, return_stops: savedReturn });
    assert.deepEqual((await t.runStops(free)).stops, savedOutbound);
    assert.deepEqual((await t.runStops(freeReturn)).stops, savedReturn);
    // A reservation of any status, or a run under way or finished, keeps its stops.
    assert.deepEqual((await t.runStops(booked)).stops, OUTBOUND);
    assert.deepEqual((await t.runStops(cancelledOnly)).stops, RETURN);
    assert.deepEqual((await t.runStops(onRoute)).stops, RETURN);
    assert.deepEqual((await t.runStops(completed)).stops, OUTBOUND);
    assert.equal((await t.runStops(free)).distance_km, null);

    const [audit, ...more] = await t.audits();
    assert.equal(more.length, 0);
    assert.equal(audit!.actor_user_id, admin.id);
    assert.deepEqual(audit!.metadata.before, { outboundStops: OUTBOUND, returnStops: RETURN });
    assert.deepEqual(audit!.metadata.after, { outboundStops: savedOutbound, returnStops: savedReturn });
    assert.equal(audit!.metadata.departuresUpdated, 2);
    assert.equal(audit!.metadata.departuresKept, 3);

    // Days created after the save copy the new stops, even from a stale service object.
    const { ensureRuns } = await import("./fixed-loop");
    const { addDays, manilaDate } = await import("./manila-time");
    const { fixedLoopServicesTable, fixedLoopRunsTable } = await import("@workspace/db");
    const { and, eq } = await import("drizzle-orm");
    const date = addDays(manilaDate(), 3);
    const stale = { id: t.ids.service, key: t.key, name: "x", vehicleId: t.ids.vehicle, unitLabel: "EJ-1", outboundStops: OUTBOUND, returnStops: RETURN, outboundLine: null, returnLine: null, enabled: true } satisfies typeof fixedLoopServicesTable.$inferSelect;
    await ensureRuns(stale, date);
    const created = await t.db.select().from(fixedLoopRunsTable).where(and(eq(fixedLoopRunsTable.serviceId, t.ids.service), eq(fixedLoopRunsTable.serviceDate, date)));
    assert.equal(created.length, 16);
    for (const run of created) assert.deepEqual(run.stops, run.direction === "to_asc" ? savedOutbound : savedReturn);

    // Saving the same stops again changes nothing and writes no audit entry.
    const again = await updateServiceStops(admin.id, { expectedVersion: result.service.version, outboundStops: savedOutbound, returnStops: savedReturn }, t.key);
    assert.deepEqual([again.changed, again.departuresUpdated], [false, 0]);
    assert.equal((await t.audits()).length, 1);
  } finally {
    await t.cleanup();
  }
});

test("a stale version is refused with 409 and nothing changes", { skip }, async () => {
  const t = await setup();
  try {
    const { adminStopsResponse, updateServiceStops } = await import("./fixed-loop-stops-db");
    const { FixedLoopError } = await import("./fixed-loop");
    const admin = await t.createUser("admin");
    const other = await t.createUser("admin");
    const free = await t.createRun("to_asc", 120);
    const { service } = await adminStopsResponse(t.key);
    // Another admin saves first.
    await updateServiceStops(other.id, { expectedVersion: service.version, outboundStops: [A, C], returnStops: RETURN }, t.key);
    await assert.rejects(
      updateServiceStops(admin.id, { expectedVersion: service.version, outboundStops: NEW_OUTBOUND, returnStops: NEW_RETURN }, t.key),
      (error: unknown) => error instanceof FixedLoopError && error.status === 409 && error.code === "STOPS_VERSION_CONFLICT",
    );
    assert.deepEqual((await t.serviceStops()).outbound_stops, [A, C]);
    assert.deepEqual((await t.runStops(free)).stops, [A, C]);
    assert.equal((await t.audits()).length, 1);
    // Invalid stops are a 400 and change nothing.
    const current = (await adminStopsResponse(t.key)).service.version;
    await assert.rejects(
      updateServiceStops(admin.id, { expectedVersion: current, outboundStops: [A, { name: "Sea", lat: 19.5, lon: 121.4 }], returnStops: RETURN }, t.key),
      (error: unknown) => error instanceof FixedLoopError && error.status === 400 && /outside the Apayao service area/.test(error.message),
    );
    assert.equal((await t.audits()).length, 1);
  } finally {
    await t.cleanup();
  }
});

test("an edit to one direction leaves the other direction's departures alone; keys still on departures are not reused", { skip }, async () => {
  const t = await setup();
  try {
    const { adminStopsResponse, updateServiceStops } = await import("./fixed-loop-stops-db");
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const outbound = await t.createRun("to_asc", 120);
    const freeReturn = await t.createRun("to_pudtol", 150);
    const bookedReturn = await t.createRun("to_pudtol", 180);
    await t.reserve(bookedReturn, passenger.id);
    const { service } = await adminStopsResponse(t.key);

    // Only the outbound list changes: no return departure is rewritten or counted as kept.
    const first = await updateServiceStops(admin.id, { expectedVersion: service.version, outboundStops: [A, C], returnStops: RETURN }, t.key);
    assert.deepEqual([first.departuresUpdated, first.departuresKept], [1, 0]);
    assert.deepEqual(first.updatedRunIds, [outbound]);
    assert.deepEqual((await t.runStops(freeReturn)).stops, RETURN);

    // Now the return list drops the gym: the booked return departure keeps it.
    const second = await updateServiceStops(admin.id, { expectedVersion: first.service.version, outboundStops: [A, C], returnStops: [C, A] }, t.key);
    assert.deepEqual([second.departuresUpdated, second.departuresKept], [1, 1]);
    assert.deepEqual((await t.runStops(bookedReturn)).stops, RETURN);

    // A new "Gym" is a new place: "gym" still names the old one on that departure.
    const third = await updateServiceStops(admin.id, { expectedVersion: second.service.version, outboundStops: [A, { name: "Gym" }, C], returnStops: [C, A] }, t.key);
    assert.equal(third.service.outboundStops[1]!.key, "gym_2");
  } finally {
    await t.cleanup();
  }
});

test("a booking holding a departure while stops are saved keeps that departure's old stops", { skip }, async () => {
  const t = await setup();
  try {
    const { adminStopsResponse, updateServiceStops } = await import("./fixed-loop-stops-db");
    const { lockRun } = await import("./fixed-loop");
    const { fixedLoopReservationsTable } = await import("@workspace/db");
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    const racing = await t.createRun("to_asc", 120);
    const quiet = await t.createRun("to_asc", 150);
    const { service } = await adminStopsResponse(t.key);

    let save: Promise<unknown> | undefined;
    await t.db.transaction(async (tx) => {
      // As POST /fixed-loop/reservations does: lock the run, then insert.
      await lockRun(tx, racing);
      const [row] = await tx.insert(fixedLoopReservationsTable).values({
        runId: racing, passengerId: passenger.id, bookedById: passenger.id, requestId: randomUUID(), pickupIndex: 0, dropoffIndex: 2,
      }).returning({ id: fixedLoopReservationsTable.id });
      t.ids.reservations.push(row!.id);
      save = updateServiceStops(admin.id, { expectedVersion: service.version, outboundStops: NEW_OUTBOUND, returnStops: NEW_RETURN }, t.key);
      // Give the save time to reach the run lock and wait on it.
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const result = await save! as { departuresUpdated: number; departuresKept: number };
    assert.deepEqual([result.departuresUpdated, result.departuresKept], [1, 1]);
    assert.deepEqual((await t.runStops(racing)).stops, OUTBOUND, "the booked departure keeps the stops its ticket indexes");
    assert.equal((await t.runStops(quiet)).stops.length, 4);
  } finally {
    await t.cleanup();
  }
});

type Call = (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any }>;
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
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

test("HTTP: only provincial admins reach the stops editor; errors are 400 and 409", { skip }, async (ctx) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { FIXED_LOOP_KEY } = await import("./fixed-loop-schedule");
  const { withPilotServiceLock } = await import("./fixtures/pilot-service-lock");
  // etrike-integration.db.test.ts creates and removes the same pilot service: the two take turns.
  await withPilotServiceLock(async () => {
    const { rows: [existing] } = await db.execute<{ id: number }>(sql`select id from fixed_loop_services where key = ${FIXED_LOOP_KEY}`);
    if (existing) {
      ctx.skip("this database already has the pilot service; the HTTP test only runs where it can create and remove it");
      return;
    }
    const t = await setup(FIXED_LOOP_KEY);
    try {
      const admin = await t.createUser("admin");
      const superadmin = await t.createUser("superadmin");
      const municipal = await t.createUser("municipal_admin", "Luna");
      const driver = await t.createUser("driver");
      const passenger = await t.createUser("passenger");
      const free = await t.createRun("to_pudtol", 120);
      await withApi(async (call) => {
        for (const user of [municipal, driver, passenger]) {
          assert.equal((await call("GET", "/admin/fixed-loop/service", user.token)).status, 403);
          assert.equal((await call("PUT", "/admin/fixed-loop/service/stops", user.token, {})).status, 403);
        }
        const got = await call("GET", "/admin/fixed-loop/service", admin.token);
        assert.equal(got.status, 200);
        assert.deepEqual(got.json.service.returnStops, RETURN);
        assert.equal(got.json.upcomingDepartures.willUpdate, 1);
        assert.deepEqual(got.json.limits, { minStops: 2, maxStops: 30, maxNameLength: 120 });
        const version = got.json.service.version as string;

        const bad = await call("PUT", "/admin/fixed-loop/service/stops", admin.token, { expectedVersion: version, outboundStops: [A], returnStops: RETURN });
        assert.deepEqual([bad.status, bad.json.error], [400, "The outbound direction needs at least 2 stops."]);
        const mismatch = await call("PUT", "/admin/fixed-loop/service/stops", admin.token, { expectedVersion: version, outboundStops: [A, B, { ...C, name: "ASC" }], returnStops: RETURN });
        assert.equal(mismatch.status, 400);
        assert.match(mismatch.json.error, /same place, so they need the same name/);

        const saved = await call("PUT", "/admin/fixed-loop/service/stops", superadmin.token, { expectedVersion: version, outboundStops: OUTBOUND, returnStops: [C, A] });
        assert.equal(saved.status, 200);
        assert.deepEqual([saved.json.changed, saved.json.departuresUpdated, saved.json.departuresKept], [true, 1, 0]);
        assert.deepEqual(saved.json.service.returnStops, [C, A]);
        assert.equal(saved.json.updatedRunIds, undefined);
        assert.deepEqual((await t.runStops(free)).stops, [C, A]);

        // A booking made from the old stops (College -> Gym, indexes 0 and 1) is refused: index 1 is now Market.
        const outdated = await call("POST", "/fixed-loop/reservations", passenger.token, {
          runId: free, pickupIndex: 0, dropoffIndex: 1, pickupKey: C.key, dropoffKey: B.key, seats: [1], standing: [], requestId: `stale-${randomUUID()}`,
        });
        assert.deepEqual([outdated.status, outdated.json.code], [409, "STOPS_CHANGED"]);

        const stale = await call("PUT", "/admin/fixed-loop/service/stops", admin.token, { expectedVersion: version, outboundStops: OUTBOUND, returnStops: RETURN });
        assert.equal(stale.status, 409);
        assert.equal(stale.json.code, "STOPS_VERSION_CONFLICT");

        // The passenger apps read the new stops from the public endpoint.
        const published = await call("GET", "/fixed-loop/service", passenger.token);
        assert.deepEqual(published.json.service?.returnStops, [C, A]);
      });
    } finally {
      await t.cleanup();
    }
  });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 18 (Task 46) earnings and work summary against a real Postgres with
 * the migrated schema (0021). Skipped unless TEST_DATABASE_URL points at a
 * disposable database. Every test removes the rows it created.
 *
 * Seeded in October 2026 (a past custom period), so the server's "today"
 * never matters.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const WEEK = "period=custom&from=2026-10-05&to=2026-10-11";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const ids = {
    users: [] as string[],
    trips: [] as number[],
    walkUps: [] as number[],
    policies: [] as number[],
    runs: [] as number[],
    reservations: [] as number[],
    services: [] as number[],
    vehicles: [] as number[],
    routes: [] as number[],
  };

  const createUser = async (role: string, municipality: string | null = null, extra: { name?: string; phone?: string } = {}) => {
    const email = `earn-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(sql`
      insert into users (email, role, municipality, full_name, phone)
      values (${email}, ${role}, ${municipality}, ${extra.name ?? null}, ${extra.phone ?? null}) returning id`);
    ids.users.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token, email };
  };

  const createDriver = async (municipality: string, serviceClass = "ctrike", vehicleType = "c-trike") => {
    const user = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, ${vehicleType}, ${serviceClass}, 'approved', ${municipality}, 'LIC', 'PLATE')`);
    return user;
  };

  /** An inactive policy, so the real active one is never touched. */
  const createPolicy = async (p: { base: number; perKm: number; min: number; extra: number }) => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into fare_policies (name, base_fare, per_km_fare, minimum_fare, extra_passenger_fare, is_active)
      values (${`earn ${run}`}, ${p.base}, ${p.perKm}, ${p.min}, ${p.extra}, false) returning id`);
    ids.policies.push(row!.id);
    return row!.id;
  };

  const createTrip = async (t: {
    driverId: string;
    passengerId: string;
    status: "completed" | "cancelled";
    at: string;
    fare: number;
    policyId: number | null;
    distanceKm: number;
    passengers: number;
    travelledKm?: number | null;
    travelledSource?: string | null;
    pickupLegKm?: number | null;
  }) => {
    const completed = t.status === "completed";
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                         dropoff_address, passenger_count, status, fare_amount, fare_policy_id, distance_km,
                         travelled_km, travelled_km_source, pickup_leg_km, pickup_leg_source, vehicle_class, completed_at, cancelled_at,
                         cancelled_by_role, cancel_stage)
      values (${t.passengerId}, ${t.driverId}, 18.0, 121.0, 'Luna Public Market', 18.01, 121.01, 'Apayao State College',
              ${t.passengers}, ${t.status}, ${t.fare}, ${t.policyId}, ${t.distanceKm},
              ${t.travelledKm ?? null}, ${t.travelledSource ?? null}, ${t.pickupLegKm ?? null},
              ${t.pickupLegKm == null ? null : "osrm"}, 'ctrike',
              ${completed ? t.at : null}, ${completed ? null : t.at},
              ${completed ? null : "passenger"}, ${completed ? null : "arrived"})
      returning id`);
    ids.trips.push(row!.id);
    return row!.id;
  };

  const createWalkUp = async (driverId: string, endedAt: string, fare: number, distanceM: number | null, source: string | null, passengers = 1) => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at,
                                 fare, distance_m, distance_source)
      values (${driverId}, 'ctrike', ${passengers}, ${randomUUID()}, 'completed',
              ${new Date(Date.parse(endedAt) - 900_000).toISOString()}, ${endedAt}, ${fare}, ${distanceM}, ${source})
      returning id`);
    ids.walkUps.push(row!.id);
    return row!.id;
  };

  const cleanup = async () => {
    const list = (values: Array<string | number>) => sql.join(values.map((v) => sql`${v}`), sql`, `);
    if (ids.reservations.length) {
      await db.execute(sql`delete from fixed_loop_places where reservation_id in (${list(ids.reservations)})`);
      await db.execute(sql`delete from fixed_loop_reservations where id in (${list(ids.reservations)})`);
    }
    if (ids.runs.length) await db.execute(sql`delete from fixed_loop_runs where id in (${list(ids.runs)})`);
    if (ids.services.length) await db.execute(sql`delete from fixed_loop_services where id in (${list(ids.services)})`);
    if (ids.vehicles.length) await db.execute(sql`delete from loop_vehicles where id in (${list(ids.vehicles)})`);
    if (ids.routes.length) await db.execute(sql`delete from loop_routes where id in (${list(ids.routes)})`);
    if (ids.trips.length) await db.execute(sql`delete from trips where id in (${list(ids.trips)})`);
    if (ids.walkUps.length) await db.execute(sql`delete from walk_up_trips where id in (${list(ids.walkUps)})`);
    if (ids.policies.length) await db.execute(sql`delete from fare_policies where id in (${list(ids.policies)})`);
    if (ids.users.length) {
      const users = list(ids.users);
      await db.execute(sql`delete from audit_logs where actor_user_id in (${users}) or target_user_id in (${users})`);
      await db.execute(sql`delete from refresh_tokens where user_id in (${users})`);
      await db.execute(sql`delete from driver_profiles where user_id in (${users})`);
      await db.execute(sql`delete from users where id in (${users})`);
    }
  };

  return { db, sql, run, ids, createUser, createDriver, createPolicy, createTrip, createWalkUp, cleanup };
}

type Call = (path: string, token: string, app?: string) => Promise<{ status: number; json: any; text: string }>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (path, token, moveApp) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (moveApp) headers["x-move-app"] = moveApp;
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { headers });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, text };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

/** A trike driver in Luna with a week of mixed work. */
async function seedTrikeWeek(t: Awaited<ReturnType<typeof setup>>) {
  const driver = await t.createDriver("Luna");
  const other = await t.createDriver("Luna");
  const passenger = await t.createUser("passenger", null, { name: "Secret Passenger", phone: "+639170000046" });
  const policy = await t.createPolicy({ base: 40, perKm: 12, min: 50, extra: 10 });
  const base = { driverId: driver.id, passengerId: passenger.id, policyId: policy };
  const trips = {
    // 40 + 3.27 x 12 = 79.24 -> 79
    a: await t.createTrip({ ...base, status: "completed", at: "2026-10-05T02:00:00Z", fare: 79, distanceKm: 3.27, passengers: 1, travelledKm: 3.5, travelledSource: "osrm_match" }),
    // 23:59:59 Manila on Oct 6; 40 + 12 + 2 x 10 = 72
    b: await t.createTrip({ ...base, status: "completed", at: "2026-10-06T15:59:59Z", fare: 72, distanceKm: 1, passengers: 3, travelledKm: 0, travelledSource: "no_gps" }),
    // Null fare_policy_id: priced by the default (I1 ruling), 40 + 2.3 x 8 = 58.4 -> 58.
    c: await t.createTrip({ ...base, policyId: null, status: "completed", at: "2026-10-07T03:00:00Z", fare: 58, distanceKm: 2.3, passengers: 1 }),
  };
  // Excluded: a cancelled trip (no cancellation fee exists), a trip on Oct 12
  // Manila (16:00Z on Oct 11), and another driver's trip.
  await t.createTrip({ ...base, status: "cancelled", at: "2026-10-08T01:00:00Z", fare: 100, distanceKm: 5, passengers: 1 });
  await t.createTrip({ ...base, status: "completed", at: "2026-10-11T16:00:00Z", fare: 90, distanceKm: 4, passengers: 1 });
  await t.createTrip({ ...base, driverId: other.id, status: "completed", at: "2026-10-06T02:00:00Z", fare: 88, distanceKm: 4, passengers: 1 });
  const walkUp = await t.createWalkUp(driver.id, "2026-10-08T03:00:00Z", 35.5, 1800, "gps", 2);
  return { driver, passenger, trips, walkUp };
}

test("a trike driver's earnings: totals, breakdown, walk-ups, measured km; cancelled and other trips excluded", { skip }, async () => {
  const t = await setup();
  try {
    const { driver, trips, walkUp } = await seedTrikeWeek(t);
    await withApi(async (call) => {
      const res = await call(`/drivers/me/earnings?${WEEK}`, driver.token, "trike-driver");
      assert.equal(res.status, 200, res.text);
      const e = res.json;
      assert.deepEqual(e.period, { from: "2026-10-05", to: "2026-10-11" });
      assert.deepEqual(e.totals, {
        trips: 4,
        walkUps: 1,
        fare: 244.5,
        base: 120,
        distance: 69.64,
        pickupDistance: 0,
        extraPassengers: 20,
        rounding: -0.64,
        minimumTopUp: 0,
        unexplained: 0,
        walkUpFare: 35.5,
        km: 5.3,
        unmeasuredTrips: 2,
        passengers: 7,
        onlineMinutes: null,
      });
      assert.deepEqual(
        e.trips.map((r: any) => [r.source, r.id]),
        [["walk_up", walkUp], ["app", trips.c], ["app", trips.b], ["app", trips.a]],
      );
      assert.deepEqual(
        e.byDay,
        [
          { date: "2026-10-08", trips: 1, fare: 35.5, km: 1.8 },
          { date: "2026-10-07", trips: 1, fare: 58, km: 0 },
          { date: "2026-10-06", trips: 1, fare: 72, km: 0 },
          { date: "2026-10-05", trips: 1, fare: 79, km: 3.5 },
        ],
      );
      const a = e.trips.find((r: any) => r.id === trips.a && r.source === "app");
      assert.deepEqual(a.breakdown, { base: 40, distance: 39.24, pickupDistance: 0, extraPassengers: 0, rounding: -0.24, minimumTopUp: 0, unexplained: 0, total: 79 });
      assert.equal(a.routeKm, 3.27);
      assert.equal(a.km, 3.5);
      assert.equal(a.pickupLabel, "Luna Public Market");
      const b = e.trips.find((r: any) => r.id === trips.b && r.source === "app");
      assert.equal(b.km, null, "no_gps is not measured");
      assert.equal(b.breakdown.extraPassengers, 20);
      // A null-policy trip is broken down with the legacy default: no "Other".
      const c = e.trips.find((r: any) => r.id === trips.c && r.source === "app");
      assert.deepEqual(c.breakdown, { base: 40, distance: 18.4, pickupDistance: 0, extraPassengers: 0, rounding: -0.4, minimumTopUp: 0, unexplained: 0, total: 58 });
      const w = e.trips.find((r: any) => r.source === "walk_up");
      assert.equal(w.breakdown, null);
      assert.equal(w.fareLabel, "Walk-up fare (entered by you)");

      // No passenger identity anywhere in the response.
      assert.doesNotMatch(res.text, /Secret Passenger|\+639170000046|passengerId|passenger_id|passwordHash|@example\.test/);

      // Paging: totals stay whole-period.
      const page = await call(`/drivers/me/earnings?${WEEK}&limit=2`, driver.token, "trike-driver");
      assert.equal(page.json.trips.length, 2);
      assert.equal(page.json.nextOffset, 2);
      assert.equal(page.json.tripsTotal, 4);
      assert.equal(page.json.totals.fare, 244.5);
      const next = await call(`/drivers/me/earnings?${WEEK}&limit=2&offset=2`, driver.token, "trike-driver");
      assert.deepEqual(next.json.trips.map((r: any) => r.id), [trips.b, trips.a]);
      assert.equal(next.json.nextOffset, null);

      // No header (an older build) passes; the E-Jeep app is the wrong app.
      assert.equal((await call(`/drivers/me/earnings?${WEEK}`, driver.token)).status, 200);
      const wrong = await call(`/drivers/me/earnings?${WEEK}`, driver.token, "ejeep-driver");
      assert.equal(wrong.status, 403);
      assert.equal(wrong.json.code, "WRONG_SERVICE_APP");

      // Bad periods are 400, never clamped.
      assert.equal((await call(`/drivers/me/earnings?period=custom&from=2026-06-01&to=2026-10-11`, driver.token)).status, 400);
      assert.equal((await call(`/drivers/me/earnings?period=year`, driver.token)).status, 400);
      assert.equal((await call(`/drivers/me/earnings?${WEEK}&limit=201`, driver.token)).status, 400);
    });
  } finally {
    await t.cleanup();
  }
});

test("a trip priced with the driver's road to the pickup: earnings show it, nothing in Other, and the rating item has the fare", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver("Luna");
    const passenger = await t.createUser("passenger");
    const base = { driverId: driver.id, passengerId: passenger.id, policyId: null, status: "completed" as const, passengers: 1 };
    // 40 + (1.5 + 2) x 8 = 68
    const withLeg = await t.createTrip({ ...base, at: "2026-10-05T02:00:00Z", fare: 68, distanceKm: 2, pickupLegKm: 1.5 });
    const before = await t.createTrip({ ...base, at: "2026-10-06T02:00:00Z", fare: 64, distanceKm: 3 });
    await withApi(async (call) => {
      const { json: e, status, text } = await call(`/drivers/me/earnings?${WEEK}`, driver.token, "trike-driver");
      assert.equal(status, 200, text);
      const row = (id: number) => e.trips.find((r: any) => r.id === id);
      assert.equal(row(withLeg).pickupKm, 1.5);
      assert.equal(row(withLeg).routeKm, 2);
      assert.equal(row(withLeg).breakdown.distance, 28);
      assert.equal(row(withLeg).breakdown.pickupDistance, 12);
      assert.equal(row(withLeg).breakdown.unexplained, 0);
      assert.equal(row(before).pickupKm, null);
      assert.equal(row(before).breakdown.distance, 24);
      assert.equal(row(before).breakdown.pickupDistance, 0);
      assert.equal(e.totals.pickupDistance, 12);
      assert.equal(e.totals.distance, 52);
      assert.equal(e.totals.unexplained, 0);

      // The rating prompt shows what was paid.
      const recent = await t.createTrip({ ...base, at: new Date(Date.now() - 3_600_000).toISOString(), fare: 68, distanceKm: 2, pickupLegKm: 1.5 });
      const rating = await call("/passenger/pending-rating", passenger.token);
      assert.equal(rating.status, 200, rating.text);
      assert.equal(rating.json.item.id, recent);
      assert.equal(rating.json.item.fareAmount, 68);
    });
  } finally {
    await t.cleanup();
  }
});

test("admin earnings and work summary are scoped: another town's municipal admin gets 404", { skip }, async () => {
  const t = await setup();
  try {
    const { driver } = await seedTrikeWeek(t);
    const luna = await t.createUser("municipal_admin", "Luna");
    const pudtol = await t.createUser("municipal_admin", "Pudtol");
    const province = await t.createUser("admin");
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      const own = await call(`/drivers/me/earnings?${WEEK}`, driver.token);
      assert.ok(
        own.json.trips.some((r: any) => r.pickupLabel === "Luna Public Market" && r.dropoffLabel === "Apayao State College"),
        "the driver sees where the passenger got in and off",
      );
      const asProvince = await call(`/admin/drivers/${driver.id}/earnings?${WEEK}`, province.token);
      assert.equal(asProvince.status, 200);
      assert.deepEqual(asProvince.json, own.json, "the province gets the same response");
      const asLuna = await call(`/admin/drivers/${driver.id}/earnings?${WEEK}`, luna.token);
      assert.equal(asLuna.status, 200, asLuna.text);
      assert.deepEqual(asLuna.json, { ...own.json, trips: own.json.trips.map((r: any) => ({ ...r, pickupLabel: null, dropoffLabel: null })) });
      assert.doesNotMatch(asLuna.text, /Luna Public Market|Apayao State College/, "a town never reads where a passenger got in or off");

      for (const path of [`/admin/drivers/${driver.id}/earnings?${WEEK}`, `/admin/drivers/${driver.id}/work-summary?${WEEK}`]) {
        const out = await call(path, pudtol.token);
        assert.equal(out.status, 404, path);
        assert.doesNotMatch(out.text, /totals|runs/);
        assert.equal((await call(path, passenger.token)).status, 403, path);
        assert.equal((await call(path, driver.token)).status, 403, path);
      }
      // A user with no driver profile is 404 too; a bad id is 400.
      assert.equal((await call(`/admin/drivers/${passenger.id}/earnings?${WEEK}`, province.token)).status, 404);
      assert.equal((await call(`/admin/drivers/not-a-uuid/earnings?${WEEK}`, province.token)).status, 400);
      assert.equal((await call(`/admin/drivers/${driver.id}/work-summary?${WEEK}`, luna.token)).status, 200);
    });
    const { rows: audits } = await t.db.execute<{ action: string; actor_user_id: string; metadata: any }>(
      t.sql`select action, actor_user_id, metadata from audit_logs where target_user_id = ${driver.id} order by id`,
    );
    assert.deepEqual(
      audits.map((a) => [a.action, a.actor_user_id, a.metadata]),
      [
        ["admin.viewed_driver_earnings", luna.id, { municipality: "Luna", view: "earnings", from: "2026-10-05", to: "2026-10-11" }],
        ["admin.viewed_driver_earnings", luna.id, { municipality: "Luna", view: "work_summary", from: "2026-10-05", to: "2026-10-11" }],
      ],
      "only the municipal admin's opens are audited",
    );
  } finally {
    await t.cleanup();
  }
});

test("an e-jeep driver's work summary: runs, measured km, passengers as places, active minutes", { skip }, async () => {
  const t = await setup();
  const { db, sql, ids, run } = t;
  try {
    const driver = await t.createDriver("Pudtol", "ejeep", "e-jeepney");
    const rider = await t.createUser("passenger");
    const { rows: [route] } = await db.execute<{ id: number }>(sql`insert into loop_routes (name) values (${`earn ${run}`}) returning id`);
    ids.routes.push(route!.id);
    const { rows: [vehicle] } = await db.execute<{ id: number }>(
      sql`insert into loop_vehicles (route_id, driver_id, status) values (${route!.id}, ${driver.id}, 'off_duty') returning id`,
    );
    ids.vehicles.push(vehicle!.id);
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }, { key: "c", name: "C" }]);
    const { rows: [service] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`earn-${run}`}, ${`Earn ${run}`}, ${vehicle!.id}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    ids.services.push(service!.id);
    const jeepRun = async (status: string, departure: string, startedAt: string | null, endedAt: string | null, km: number | null, source: string | null) => {
      const { rows: [row] } = await db.execute<{ id: number }>(sql`
        insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at,
                                     stops, status, started_at, ended_at, driver_id, distance_km, distance_source)
        values (${service!.id}, ${vehicle!.id}, 'EJ-1', ${departure.slice(0, 10)}, 'to_asc', ${departure},
                ${new Date(Date.parse(departure) + 3_600_000).toISOString()}, ${stops}::jsonb, ${status}, ${startedAt}, ${endedAt},
                ${driver.id}, ${km}, ${source})
        returning id`);
      ids.runs.push(row!.id);
      return row!.id;
    };
    const reservation = async (runId: number, status: string, source: "app" | "walk_in", places: Array<[string, number]>) => {
      const { rows: [row] } = await db.execute<{ id: number }>(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, source, status)
        values (${runId}, ${source === "app" ? rider.id : null}, ${source === "app" ? rider.id : driver.id}, ${randomUUID()}, 0, 2, ${source}, ${status})
        returning id`);
      ids.reservations.push(row!.id);
      // One place row per segment (0 and 1), as allocate() writes them.
      for (const [type, n] of places) {
        for (const segment of [0, 1]) {
          await db.execute(sql`
            insert into fixed_loop_places (reservation_id, run_id, place_type, place_number, segment, released_at)
            values (${row!.id}, ${runId}, ${type}, ${n}, ${segment}, now())`);
        }
      }
    };
    const r1 = await jeepRun("completed", "2026-10-06T00:00:00Z", "2026-10-06T00:00:00Z", "2026-10-06T01:30:00Z", 32.4, "osrm_match");
    const r2 = await jeepRun("completed", "2026-10-07T00:00:00Z", "2026-10-07T00:05:00Z", "2026-10-07T01:05:00Z", 0, "no_gps");
    const cancelled = await jeepRun("cancelled", "2026-10-08T00:00:00Z", null, "2026-10-08T00:10:00Z", null, null);
    await reservation(r1, "completed", "app", [["seated", 1], ["seated", 2], ["seated", 3]]);
    await reservation(r1, "completed", "walk_in", [["standing", 1]]);
    await reservation(r1, "no_show", "app", [["seated", 4]]);
    await reservation(r2, "cancelled", "app", [["seated", 1]]);
    await reservation(cancelled, "cancelled", "walk_in", [["standing", 2]]);

    await withApi(async (call) => {
      const res = await call(`/drivers/me/work-summary?${WEEK}`, driver.token, "ejeep-driver");
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.json, {
        period: { from: "2026-10-05", to: "2026-10-11" },
        runs: 2,
        km: 32.4,
        unmeasuredRuns: 1,
        passengers: 4,
        activeMinutes: 150,
        byDay: [
          { date: "2026-10-07", runs: 1, km: 0, passengers: 0, activeMinutes: 60 },
          { date: "2026-10-06", runs: 1, km: 32.4, passengers: 4, activeMinutes: 90 },
        ],
      });
      const wrong = await call(`/drivers/me/work-summary?${WEEK}`, driver.token, "trike-driver");
      assert.equal(wrong.status, 403);
      assert.equal(wrong.json.code, "WRONG_SERVICE_APP");
    });
  } finally {
    await t.cleanup();
  }
});

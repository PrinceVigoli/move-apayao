import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * The driver trip history loader (Part 19) against a real Postgres with
 * PostGIS and the migrated schema. Skipped unless TEST_DATABASE_URL points at
 * a disposable database. Uses August 2033 so other fixtures don't fall in the
 * period, and cleans up every row it creates.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("trip export loader: trike rows and totals, no passenger data, scope, e-jeep runs", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { manilaDateRange } = await import("./manila-time");
  const { loadTripExport, DriverNotFound } = await import("./trip-export-db");

  const run = randomUUID().slice(0, 8);
  const range = manilaDateRange("2033-08-01", "2033-08-02");
  const generatedAt = new Date("2033-08-03T00:00:00Z");
  const cleanup: (() => Promise<unknown>)[] = [];
  const exec = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;

  try {
    const user = async (role: string, fullName: string | null, phone: string | null = null) => {
      const [u] = await exec<{ id: string }>(sql`
        insert into users (email, role, full_name, phone)
        values (${`export-${run}-${role}-${Math.random().toString(36).slice(2, 8)}@example.test`}, ${role}, ${fullName}, ${phone})
        returning id`);
      cleanup.push(() => db.execute(sql`delete from users where id = ${u!.id}`));
      return u!.id;
    };
    const passenger = await user("passenger", `Maria Santos ${run}`, "+639170000001");
    const trikeDriver = await user("driver", "Juan Dela Cruz");
    const otherDriver = await user("driver", "Pedro Reyes");
    const jeepDriver = await user("driver", "Carla Diaz");

    for (const [id, cls, plate, type, town] of [
      [trikeDriver, "etrike", `ET-${run}`, "e-trike", "Luna"],
      [otherDriver, "etrike", `OT-${run}`, "e-trike", "Pudtol"],
      [jeepDriver, "ejeep", `EJ-${run}`, "e-jeepney", "Luna"],
    ] as const) {
      await db.execute(sql`
        insert into driver_profiles (user_id, vehicle_type, capacity, service_class, plate_number, municipality)
        values (${id}, ${type}, 4, ${cls}, ${plate}, ${town})`);
      cleanup.unshift(() => db.execute(sql`delete from driver_profiles where user_id = ${id}`));
    }

    const typedPickup = `Purok 3 house of Maria ${run}`;
    const typedDropoff = `Block 7 Lot 2 Centro ${run}`;
    const [done] = await exec<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                         dropoff_address, requested_class, vehicle_class, distance_km, travelled_km, travelled_km_source,
                         passenger_count, fare_amount, accepted_at, completed_at, created_at)
      values (${passenger}, ${trikeDriver}, 'completed', 18.3012345, 121.3712345, ${typedPickup}, 18.2456789, 121.4123456,
              ${typedDropoff}, 'any', 'etrike', 3, 3.2, 'osrm_match', 2, 74, '2033-08-01T01:05:00Z', '2033-08-01T01:30:00Z',
              '2033-08-01T01:00:00Z')
      returning id`);
    const [cancelled] = await exec<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                         dropoff_address, requested_class, vehicle_class, fare_amount, accepted_at, cancelled_at,
                         cancelled_by_role, cancel_stage, cancel_reason_code, created_at)
      values (${passenger}, ${trikeDriver}, 'cancelled', 18.3, 121.37, ${typedPickup}, 18.24, 121.41, ${typedDropoff},
              'etrike', 'etrike', 55, '2033-08-01T03:01:00Z', '2033-08-01T03:05:00Z', 'driver', 'arrived',
              'passenger_no_show', '2033-08-01T03:00:00Z')
      returning id`);
    await db.execute(sql`
      insert into trip_ratings (trip_id, rater_id, ratee_id, rating) values (${done!.id}, ${passenger}, ${trikeDriver}, 4)`);
    cleanup.unshift(() => db.execute(sql`delete from trips where id in (${done!.id}, ${cancelled!.id})`));
    cleanup.unshift(() => db.execute(sql`delete from trip_ratings where trip_id = ${done!.id}`));
    await db.execute(sql`
      insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at,
                                 distance_m, distance_source, fare, start_position, end_position)
      values (${trikeDriver}, 'etrike', 1, ${`export-${run}`}, 'completed', '2033-08-01T05:00:00Z', '2033-08-01T05:20:00Z',
              1500, 'gps', 40, ST_SetSRID(ST_MakePoint(121.37, 18.3), 4326), ST_SetSRID(ST_MakePoint(121.4, 18.2), 4326))`);
    cleanup.unshift(() => db.execute(sql`delete from walk_up_trips where client_request_id = ${`export-${run}`}`));

    // --- trike: the completed trip and the walk-up; the cancelled trip is out
    const trike = await loadTripExport(trikeDriver, range, generatedAt);
    assert.equal(trike.kind, "trike");
    assert.deepEqual(trike.driver, { name: "Juan Dela Cruz", plate: `ET-${run}` });
    assert.equal(trike.rows.length, 2);
    const app = trike.rows.find((r) => r.source === "App trip")!;
    assert.equal(app.id, done!.id);
    assert.equal(app.fare, 74);
    assert.equal(app.km, 3.2);
    // The passenger gave 4 stars: that is for the office (below), not for the driver's own file.
    assert.equal(app.rating, null);
    assert.ok(!trike.columns.some((c) => c.key === "rating"));
    assert.equal(app.pickup, "18.3, 121.37");
    assert.equal(app.dropoff, "18.25, 121.41");
    assert.equal(trike.totals.count, 2);
    assert.equal(trike.totals.fare, 114);
    assert.equal(trike.totals.km, 4.7);
    assert.equal(trike.totals.passengers, 3);

    // --- a fare that covers the driver's road to the pickup: 40 + (1.5 + 2) x 8 + 10 = 78, nothing in Other
    await db.execute(sql`
      update trips set distance_km = 2, pickup_leg_km = 1.5, pickup_leg_source = 'osrm', fare_amount = 78 where id = ${done!.id}`);
    const legged = (await loadTripExport(trikeDriver, range, generatedAt)).rows.find((r) => r.source === "App trip")!;
    assert.equal(legged.fare, 78);
    assert.equal(legged.distance, 28);
    assert.equal(legged.other, 0);

    // --- nothing identifying the passenger is anywhere in the document
    const text = JSON.stringify(trike);
    for (const secret of [passenger, passenger.slice(0, 8), `Maria Santos ${run}`, "+639170000001", typedPickup, typedDropoff]) {
      assert.ok(!text.includes(secret), secret);
    }

    // --- an empty period still loads
    const empty = await loadTripExport(trikeDriver, manilaDateRange("2033-09-01", "2033-09-02"), generatedAt);
    assert.equal(empty.empty, true);

    // --- scope: a municipal admin gets only their own town's drivers
    const luna = { kind: "municipality", municipality: "Luna" } as const;
    const office = await loadTripExport(trikeDriver, range, generatedAt, luna);
    assert.equal(office.rows.length, 2);
    assert.equal(office.columns.at(-1)?.header, "Rating");
    assert.equal(office.rows.find((r) => r.source === "App trip")!.rating, 4);
    await assert.rejects(() => loadTripExport(otherDriver, range, generatedAt, luna), DriverNotFound);
    assert.equal((await loadTripExport(otherDriver, range, generatedAt, { kind: "province" })).driver.name, "Pedro Reyes");
    await assert.rejects(() => loadTripExport(passenger, range, generatedAt), DriverNotFound);

    // --- e-jeep: one completed run, places counted once per reservation
    const [route] = await exec<{ id: number }>(sql`insert into loop_routes (name) values (${`Route ${run}`}) returning id`);
    const [vehicle] = await exec<{ id: number }>(sql`insert into loop_vehicles (route_id, driver_id) values (${route!.id}, ${jeepDriver}) returning id`);
    const stops = JSON.stringify([{ key: "a", name: "Pudtol Plaza" }, { key: "b", name: "Midway" }, { key: "c", name: "ASC Gate" }]);
    const [service] = await exec<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`svc-${run}`}, ${`Loop ${run}`}, ${vehicle!.id}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    const [loopRun] = await exec<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops,
                                   status, started_at, ended_at, driver_id, distance_km, distance_source)
      values (${service!.id}, ${vehicle!.id}, 'EJ-1', '2033-08-01', 'to_asc', '2033-07-31T22:00:00Z', '2033-07-31T22:30:00Z',
              ${stops}::jsonb, 'completed', '2033-07-31T22:01:00Z', '2033-07-31T22:35:00Z', ${jeepDriver}, 20.5, 'gps')
      returning id`);
    const [reservation] = await exec<{ id: number }>(sql`
      insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
      values (${loopRun!.id}, ${passenger}, ${passenger}, ${randomUUID()}, 0, 2, 'completed') returning id`);
    for (const placeNumber of [1, 2]) {
      for (const segment of [0, 1]) {
        await db.execute(sql`
          insert into fixed_loop_places (reservation_id, run_id, place_type, place_number, segment, released_at)
          values (${reservation!.id}, ${loopRun!.id}, 'seated', ${placeNumber}, ${segment}, now())`);
      }
    }
    cleanup.unshift(async () => {
      await db.execute(sql`delete from fixed_loop_places where run_id = ${loopRun!.id}`);
      await db.execute(sql`delete from fixed_loop_reservations where id = ${reservation!.id}`);
      await db.execute(sql`delete from fixed_loop_runs where id = ${loopRun!.id}`);
      await db.execute(sql`delete from fixed_loop_services where id = ${service!.id}`);
      await db.execute(sql`delete from loop_vehicles where id = ${vehicle!.id}`);
      await db.execute(sql`delete from loop_routes where id = ${route!.id}`);
    });
    const ejeep = await loadTripExport(jeepDriver, range, generatedAt);
    assert.equal(ejeep.kind, "ejeep");
    assert.equal(ejeep.rows.length, 1);
    assert.equal(ejeep.rows[0]!.loop, `Loop ${run} (To ASC)`);
    assert.deepEqual(ejeep.totals, { count: 1, km: 20.5, passengers: 2, fare: null });
    assert.ok(!JSON.stringify(ejeep).includes(passenger));
  } finally {
    for (const undo of cleanup) await undo().catch(() => undefined);
  }
});

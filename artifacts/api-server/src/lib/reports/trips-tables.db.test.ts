import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * "Busiest hours" and "No driver found" of the trips report against a real
 * Postgres with PostGIS and the migrated schema. Skipped unless
 * TEST_DATABASE_URL points at a disposable database. The sweeper itself ends
 * the requests; they are then moved to November 2036, so no other fixture is
 * in the period. Every row created is removed.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const PROVINCE = { kind: "province" } as const;
const LUNA = { kind: "municipality", municipality: "Luna" } as const;
const FEW_NOTE = "“few” means one or two passengers.";

test("trips report: the busiest hours, and the places where no driver was found", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { manilaDateRange } = await import("../manila-time");
  const { expireUnmatchedTrips } = await import("../trip-sweeper");
  const { REPORTS } = await import("./index");

  const run = randomUUID().slice(0, 8);
  const cleanup: (() => Promise<unknown>)[] = [];
  const exec = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;

  try {
    const user = async (role: string) => {
      const [u] = await exec<{ id: string }>(sql`
        insert into users (email, role, full_name)
        values (${`tables-${run}-${randomUUID().slice(0, 8)}@example.test`}, ${role}, ${`Tables ${role}`}) returning id`);
      cleanup.push(() => db.execute(sql`delete from users where id = ${u!.id}`));
      return u!.id;
    };
    const ana = await user("passenger");
    const ben = await user("passenger");
    const cora = await user("passenger");
    const driver = await user("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, capacity, service_class, plate_number, approval_status, municipality)
      values (${driver}, 'c-trike', 4, 'ctrike', ${`TB-${run}`}, 'approved', 'Luna')`);
    cleanup.unshift(() => db.execute(sql`delete from driver_profiles where user_id = ${driver}`));
    const [terminal] = await exec<{ id: number }>(sql`
      insert into trike_terminals (name, position) values (${`Market ${run}`}, ST_SetSRID(ST_MakePoint(121.2, 18.4), 4326)) returning id`);
    cleanup.unshift(() => db.execute(sql`delete from trike_terminals where id = ${terminal!.id}`));

    const passengers = sql`(${ana}, ${ben}, ${cora})`;
    cleanup.unshift(async () => {
      await db.execute(sql`delete from trip_offer_attempts where driver_id = ${driver}`);
      await db.execute(sql`delete from trips where passenger_id in ${passengers}`);
      await db.execute(sql`delete from walk_up_trips where driver_id = ${driver}`);
    });

    type Place = "terminal" | "point";
    const pickupAt = (place: Place) => sql`18.4, 121.2, 18.3, 121.3, ${place === "terminal" ? terminal!.id : null}`;

    /** A request that waited too long; the sweeper ends it. Then it moves to `at`. */
    const noDriver = async (passenger: string, place: Place, at: string, offerRanOut = false) => {
      const [trip] = await exec<{ id: number }>(sql`
        insert into trips (passenger_id, status, requested_class, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, terminal_id, created_at)
        values (${passenger}, 'requested', 'ctrike', ${pickupAt(place)}, now() - interval '6 minutes') returning id`);
      if (offerRanOut) {
        await db.execute(sql`
          insert into trip_offer_attempts (trip_id, driver_id, mode, outcome) values (${trip!.id}, ${driver}, 'nearest', 'expired')`);
      }
      assert.deepEqual(await expireUnmatchedTrips([trip!.id]), [trip!.id]);
      await db.execute(sql`update trips set created_at = ${at} where id = ${trip!.id}`);
    };
    // Four requests of three passengers at the terminal, five of two passengers at a point with no terminal.
    await noDriver(ana, "terminal", "2036-11-03T07:00:00+08:00");
    await noDriver(ana, "terminal", "2036-11-04T07:59:59+08:00");
    await noDriver(ben, "terminal", "2036-11-04T07:30:00+08:00", true);
    await noDriver(cora, "terminal", "2036-11-05T07:15:00+08:00");
    // As the first server version left such a request: the reason as text, no code.
    await db.execute(sql`update trips set cancel_reason = 'no_driver_available', cancel_reason_code = null where passenger_id = ${cora}`);
    await noDriver(ana, "point", "2036-11-04T00:00:00+08:00");
    await noDriver(ana, "point", "2036-11-05T00:30:00+08:00");
    await noDriver(ana, "point", "2036-11-03T17:00:00+08:00");
    await noDriver(ben, "point", "2036-11-03T17:20:00+08:00");
    await noDriver(ben, "point", "2036-11-05T17:40:00+08:00");

    // Not in "No driver found": a ride, a passenger's cancel and a driver's cancel at the same terminal.
    await db.execute(sql`
      insert into trips (passenger_id, driver_id, status, requested_class, vehicle_class, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon,
                         terminal_id, accepted_at, completed_at, created_at)
      values (${ana}, ${driver}, 'completed', 'ctrike', 'ctrike', ${pickupAt("terminal")},
              '2036-11-03T17:32:00+08:00', '2036-11-03T17:50:00+08:00', '2036-11-03T17:30:00+08:00')`);
    await db.execute(sql`
      insert into trips (passenger_id, status, requested_class, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, terminal_id,
                         cancelled_by_role, cancel_stage, cancel_reason_code, cancelled_at, created_at)
      values (${ben}, 'cancelled', 'ctrike', ${pickupAt("terminal")}, 'passenger', 'requested', 'changed_mind',
              '2036-11-04T00:12:00+08:00', '2036-11-04T00:10:00+08:00')`);
    await db.execute(sql`
      insert into trips (passenger_id, driver_id, status, requested_class, vehicle_class, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon,
                         terminal_id, cancelled_by_role, cancel_stage, cancel_reason_code, accepted_at, cancelled_at, created_at)
      values (${cora}, ${driver}, 'cancelled', 'ctrike', 'ctrike', ${pickupAt("terminal")}, 'driver', 'arrived', 'passenger_no_show',
              '2036-11-05T06:01:00+08:00', '2036-11-05T06:15:00+08:00', '2036-11-05T06:00:00+08:00')`);
    await db.execute(sql`
      insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at, fare)
      values (${driver}, 'ctrike', 1, ${`tables-${run}`}, 'completed', '2036-11-03T06:59:59+08:00', '2036-11-03T07:20:00+08:00', 40)`);

    const load = (scope: typeof PROVINCE | typeof LUNA) =>
      REPORTS.trips.load(manilaDateRange("2036-11-03", "2036-11-05"), new Date("2036-11-06T00:00:00Z"), scope);
    const table = (doc: Awaited<ReturnType<typeof load>>, title: string) => doc.tops.find((t) => t.title === title)?.rows;

    const province = await load(PROVINCE);
    assert.deepEqual(table(province, "Busiest hours"), [
      { hour: "7 AM – 8 AM", trips: 4, completed: 0 },
      { hour: "5 PM – 6 PM", trips: 4, completed: 1 },
      { hour: "12 AM – 1 AM", trips: 3, completed: 0 },
      { hour: "6 AM – 7 AM", trips: 2, completed: 1 },
    ]);
    assert.deepEqual(table(province, "Busiest days"), [
      { date: "2036-11-03", trips: 5, completed: 2 },
      { date: "2036-11-04", trips: 4, completed: 0 },
      { date: "2036-11-05", trips: 4, completed: 0 },
    ]);
    assert.deepEqual(table(province, "No driver found"), [
      { pickup: `Market ${run}`, requests: 4, passengers: 3 },
      { pickup: "18.4, 121.2", requests: "few", passengers: "few" },
    ]);
    assert.ok(province.notes.includes(FEW_NOTE));

    // --- a town: its drivers' rides only, and nothing about requests that found no driver
    const luna = await load(LUNA);
    assert.deepEqual(table(luna, "Busiest hours"), [
      { hour: "6 AM – 7 AM", trips: 2, completed: 1 },
      { hour: "5 PM – 6 PM", trips: 1, completed: 1 },
    ]);
    assert.equal(table(luna, "No driver found"), undefined);
    assert.ok(!luna.notes.includes(FEW_NOTE));
  } finally {
    for (const step of cleanup) await step().catch(() => undefined);
  }
});

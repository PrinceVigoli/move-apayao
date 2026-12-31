import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * The four Part 9 report loaders against a real Postgres with PostGIS and the
 * migrated schema. Skipped unless TEST_DATABASE_URL points at a disposable
 * database. Uses July 2032 so other fixtures don't fall in the period, and
 * cleans up every row it creates.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const PROVINCE = { kind: "province" } as const;

test("report loaders: KPIs match the rows, km are measured, passengers are masked", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { manilaDateRange } = await import("../manila-time");
  const { loadTripsReport, tripsDocument } = await import("./trips");
  const { loadDriversReport, driversDocument } = await import("./drivers");
  const { loadEjeepRunsReport, ejeepRunsDocument } = await import("./ejeep-runs");
  const { loadSafetyReport, safetyDocument } = await import("./safety");

  const run = randomUUID().slice(0, 8);
  const range = manilaDateRange("2032-07-01", "2032-07-02");
  const cleanup: (() => Promise<unknown>)[] = [];
  const exec = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;

  try {
    const user = async (role: string, fullName: string | null, phone: string | null = null) => {
      const [u] = await exec<{ id: string }>(sql`
        insert into users (email, role, full_name, phone)
        values (${`report-${run}-${role}-${Math.random().toString(36).slice(2, 8)}@example.test`}, ${role}, ${fullName}, ${phone})
        returning id`);
      cleanup.push(() => db.execute(sql`delete from users where id = ${u!.id}`));
      return u!.id;
    };
    const passenger = await user("passenger", "Maria Santos", `+63917${run.replace(/\D/g, "0").slice(0, 7).padEnd(7, "0")}`);
    const trikeDriver = await user("driver", "Juan Dela Cruz");
    const jeepDriver = await user("driver", "Carla Diaz");
    const admin = await user("admin", "Office Admin");

    for (const [id, cls, plate, type] of [
      [trikeDriver, "etrike", `ET-${run}`, "e-trike"],
      [jeepDriver, "ejeep", `EJ-${run}`, "e-jeepney"],
    ] as const) {
      await db.execute(sql`
        insert into driver_profiles (user_id, vehicle_type, capacity, service_class, plate_number)
        values (${id}, ${type}, 4, ${cls}, ${plate})`);
      cleanup.unshift(() => db.execute(sql`delete from driver_profiles where user_id = ${id}`));
    }

    // Trike trips: a completed one (route 9.9 km, measured 4.25 km) and a passenger cancel.
    // Passenger-typed address text (Part 9: never exported).
    const typedPickup = `Purok 3 house of Maria ${run}`;
    const typedDropoff = `Block 7 Lot 2 Centro ${run}`;
    const [terminal] = await exec<{ id: number }>(sql`
      insert into trike_terminals (name, position) values (${`Luna Terminal ${run}`}, ST_SetSRID(ST_MakePoint(121.37, 18.3), 4326))
      returning id`);
    cleanup.push(() => db.execute(sql`delete from trike_terminals where id = ${terminal!.id}`));
    const [done] = await exec<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                         dropoff_address, requested_class, vehicle_class, distance_km, travelled_km, travelled_km_source,
                         fare_amount, accepted_at, completed_at, created_at)
      values (${passenger}, ${trikeDriver}, 'completed', 18.3012345, 121.3712345, ${typedPickup}, 18.2456789, 121.4123456,
              ${typedDropoff}, 'any', 'etrike', 9.9, 4.25, 'osrm_match', 60, '2032-07-01T01:05:00Z', '2032-07-01T01:30:00Z',
              '2032-07-01T01:00:00Z')
      returning id`);
    const [cancelled] = await exec<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                         dropoff_address, terminal_id, requested_class, vehicle_class, fare_amount, accepted_at, cancelled_at,
                         cancelled_by_role, cancel_stage, cancel_reason_code, created_at)
      values (${passenger}, ${trikeDriver}, 'cancelled', 18.3, 121.37, ${typedPickup}, 18.24, 121.41, ${typedDropoff},
              ${terminal!.id}, 'etrike', 'etrike', 55, '2032-07-01T03:01:00Z', '2032-07-01T03:05:00Z', 'driver', 'arrived',
              'passenger_no_show', '2032-07-01T03:00:00Z')
      returning id`);
    await db.execute(sql`
      insert into trip_ratings (trip_id, rater_id, ratee_id, rating, comment, created_at)
      values (${done!.id}, ${passenger}, ${trikeDriver}, 2, 'Took a long way', '2032-07-01T01:40:00Z')`);
    cleanup.unshift(() => db.execute(sql`delete from trips where id in (${done!.id}, ${cancelled!.id})`));
    cleanup.unshift(() => db.execute(sql`delete from trip_ratings where trip_id = ${done!.id}`));

    await db.execute(sql`
      insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at,
                                 distance_m, distance_source, fare, start_position, end_position)
      values (${trikeDriver}, 'etrike', 2, ${`report-${run}`}, 'completed', '2032-07-01T05:00:00Z', '2032-07-01T05:20:00Z',
              1500, 'gps', 40, ST_SetSRID(ST_MakePoint(121.37, 18.3), 4326), ST_SetSRID(ST_MakePoint(121.4, 18.2), 4326))`);
    cleanup.unshift(() => db.execute(sql`delete from walk_up_trips where client_request_id = ${`report-${run}`}`));

    // One e-jeep run with a 2-seat reservation over 2 segments and a no-show.
    const [route] = await exec<{ id: number }>(sql`insert into loop_routes (name) values (${`Route ${run}`}) returning id`);
    const [vehicle] = await exec<{ id: number }>(sql`
      insert into loop_vehicles (route_id, driver_id) values (${route!.id}, ${jeepDriver}) returning id`);
    const stops = JSON.stringify([{ key: "a", name: "Pudtol Plaza" }, { key: "b", name: "Midway" }, { key: "c", name: "ASC Gate" }]);
    const [service] = await exec<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`svc-${run}`}, ${`Loop ${run}`}, ${vehicle!.id}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    const [loopRun] = await exec<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops,
                                   status, started_at, ended_at, driver_id, distance_km, distance_source)
      values (${service!.id}, ${vehicle!.id}, 'EJ-1', '2032-07-01', 'to_asc', '2032-06-30T22:00:00Z', '2032-06-30T22:30:00Z',
              ${stops}::jsonb, 'completed', '2032-06-30T22:01:00Z', '2032-06-30T22:35:00Z', ${jeepDriver}, 20.5, 'gps')
      returning id`);
    const reserve = async (status: string, places: number[]) => {
      const [r] = await exec<{ id: number }>(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
        values (${loopRun!.id}, ${passenger}, ${passenger}, ${randomUUID()}, 0, 2, ${status}) returning id`);
      for (const placeNumber of places) {
        for (const segment of [0, 1]) {
          await db.execute(sql`
            insert into fixed_loop_places (reservation_id, run_id, place_type, place_number, segment, released_at)
            values (${r!.id}, ${loopRun!.id}, 'seated', ${placeNumber}, ${segment}, now())`);
        }
      }
      return r!.id;
    };
    const rode = await reserve("completed", [1, 2]);
    const missed = await reserve("no_show", [3]);
    cleanup.unshift(async () => {
      await db.execute(sql`delete from fixed_loop_places where run_id = ${loopRun!.id}`);
      await db.execute(sql`delete from fixed_loop_reservations where id in (${rode}, ${missed})`);
      await db.execute(sql`delete from fixed_loop_runs where id = ${loopRun!.id}`);
      await db.execute(sql`delete from fixed_loop_services where id = ${service!.id}`);
      await db.execute(sql`delete from loop_vehicles where id = ${vehicle!.id}`);
      await db.execute(sql`delete from loop_routes where id = ${route!.id}`);
    });

    // Safety: an incident by the passenger and a tracker alert.
    const [incident] = await exec<{ id: number }>(sql`
      insert into incident_reports (reporter_id, trip_id, type, severity, lat, lon, description, created_at)
      values (${passenger}, ${done!.id}, 'safety_report', 'high', 18.1234567, 121.7654321, 'Reckless driving', '2032-07-01T02:00:00Z')
      returning id`);
    cleanup.unshift(() => db.execute(sql`delete from incident_reports where id = ${incident!.id}`));
    const [fleet] = await exec<{ id: string }>(sql`
      insert into fleet_vehicles (plate_number, vehicle_type) values (${`TRK-${run}`}, 'e-trike') returning id`);
    const [device] = await exec<{ id: string }>(sql`
      insert into gps_devices (external_id, vehicle_id, token_hash) values (${`imei-${run}`}, ${fleet!.id}, ${`hash-${run}`}) returning id`);
    await db.execute(sql`
      insert into tracker_alerts (device_id, vehicle_id, kind, started_at, ended_at, acknowledged_by, acknowledged_at)
      values (${device!.id}, ${fleet!.id}, 'silent', '2032-07-01T00:00:00Z', '2032-07-01T01:30:00Z', ${admin}, '2032-07-01T00:10:00Z')`);
    cleanup.unshift(() => db.execute(sql`delete from fleet_vehicles where id = ${fleet!.id}`));

    // --- trips
    const trips = await loadTripsReport(range, PROVINCE);
    const mine = trips.rows.filter((r) => [`T-${done!.id}`, `T-${cancelled!.id}`, `EJ-${rode}`, `EJ-${missed}`].includes(r.reference));
    assert.equal(mine.length, 4);
    const completedRow = mine.find((r) => r.reference === `T-${done!.id}`)!;
    assert.equal(completedRow.km, 4.25, "travelled_km, not the 9.9 km route (C8)");
    assert.equal(completedRow.farePhp, 60);
    assert.equal(completedRow.rating, 2);
    // No terminal: the points to 2 decimals, never the typed address.
    assert.equal(completedRow.pickup, "18.3, 121.37");
    assert.equal(completedRow.dropoff, "18.25, 121.41");
    assert.equal(completedRow.plate, `ET-${run}`);
    const cancelledRow = mine.find((r) => r.reference === `T-${cancelled!.id}`)!;
    // A terminal pickup shows the terminal; the drop-off still only the point.
    assert.equal(cancelledRow.pickup, `Luna Terminal ${run}`);
    assert.equal(cancelledRow.dropoff, "18.24, 121.41");
    assert.equal(cancelledRow.farePhp, null);
    assert.equal(cancelledRow.cancelReason, "passenger_no_show");
    assert.equal(mine.find((r) => r.reference === `EJ-${rode}`)!.pickup, "Pudtol Plaza");
    assert.equal(mine.find((r) => r.reference === `EJ-${rode}`)!.dropoff, "ASC Gate");
    assert.equal(trips.summary.all.total, trips.totalRows);
    assert.equal(trips.summary.byService.ejeep.noShow, 1);
    assert.ok(trips.rows.some((r) => r.service === "walk_up" && r.km === 1.5 && r.farePhp === 40));

    // --- drivers
    const drivers = await loadDriversReport(range, PROVINCE);
    const juan = drivers.drivers.find((d) => d.name === "Juan Dela Cruz" && d.km === 5.75)!;
    assert.ok(juan, "4.25 km trip + 1.5 km walk-up");
    assert.equal(juan.tripsCompleted, 1);
    assert.equal(juan.walkUpsCompleted, 1);
    assert.equal(juan.passengerNoShows, 1);
    assert.equal(juan.driverCancellations, 0);
    assert.equal(juan.fares, 100);
    const carla = drivers.drivers.find((d) => d.name === "Carla Diaz" && d.runsCompleted === 1)!;
    assert.equal(carla.km, 20.5);

    // --- e-jeep runs: places counted once per reservation (C10)
    const runs = await loadEjeepRunsReport(range, PROVINCE);
    const runRow = runs.runs.find((r) => r.id === loopRun!.id)!;
    assert.equal(runRow.boarded, 2);
    assert.equal(runRow.noShows, 1);
    assert.equal(runRow.reserved, 3);
    assert.equal(runRow.km, 20.5);

    // --- safety
    const safety = await loadSafetyReport(range, new Date("2032-07-03T00:00:00Z"), PROVINCE);
    const incidentRow = safety.incidents.rows.find((r) => r.id === incident!.id)!;
    assert.equal(incidentRow.reporter, passenger.slice(0, 8));
    assert.equal(incidentRow.position, "18.123, 121.765");
    assert.ok(safety.ratings.rows.some((r) => r.reference === `T-${done!.id}` && r.rater === passenger.slice(0, 8)));
    const alert = safety.alerts.rows.find((a) => a.plate === `TRK-${run}`)!;
    assert.equal(alert.durationMinutes, 90);
    assert.equal(alert.acknowledgedBy, "Office Admin");

    // --- no passenger contact data, full id or typed address anywhere in
    // any document (sheets, Summary KPIs and top-N tables alike).
    // Trip rows carry passengerKey (the full id, for counting unique passengers
    // only); no sheet has a column for it, so the renderers never write it.
    const [phoneRow] = await exec<{ phone: string; email: string }>(sql`select phone, email from users where id = ${passenger}`);
    const documents = [tripsDocument(trips, PROVINCE), driversDocument(drivers), ejeepRunsDocument(runs), safetyDocument(safety)];
    for (const doc of documents) {
      for (const sheet of doc.sheets) assert.ok(sheet.columns.every((c) => c.key !== "passengerKey"), sheet.name);
    }
    const docs = JSON.stringify(documents, (key, value) => (key === "passengerKey" ? undefined : value));
    assert.equal(docs.includes(passenger), false);
    assert.equal(docs.includes(phoneRow!.phone), false);
    assert.equal(docs.includes(phoneRow!.email), false);
    assert.equal(docs.includes("Maria Santos"), false);
    assert.equal(docs.includes(typedPickup), false, "pickup address text exported");
    assert.equal(docs.includes(typedDropoff), false, "drop-off address text exported");
    assert.equal(docs.includes("Purok 3"), false);
    assert.equal(docs.includes("Block 7"), false);
  } finally {
    for (const step of cleanup) await step().catch(() => undefined);
  }
});

type AddRun = (departure: Date, booking: { status: string; lostAt?: Date }, fields?: {
  status?: string; started?: Date | null; ended?: Date | null; by?: string | null; reason?: string | null;
}) => Promise<{ id: number; reservation: number }>;

/** A made-up e-jeep; `run` adds a trip of `day` with one booked place. October 2032, so nothing else falls in the period. */
async function withEjeepRuns(day: string, fn: (run: AddRun) => Promise<void>): Promise<void> {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const mark = randomUUID().slice(0, 8);
  const insert = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: number }>(query)).rows[0]!.id;
  const stops = JSON.stringify([{ key: "a", name: "Pudtol Plaza" }, { key: "b", name: "ASC Gate" }]);

  const user = async (role: string) => (await db.execute<{ id: string }>(sql`
    insert into users (email, role, full_name) values (${`ejeep-file-${mark}-${role}@example.test`}, ${role}, 'Maria Santos') returning id`)).rows[0]!.id;
  const passenger = await user("passenger");
  const driver = await user("driver");
  const route = await insert(sql`insert into loop_routes (name) values (${`Route ${mark}`}) returning id`);
  const vehicle = await insert(sql`insert into loop_vehicles (route_id, driver_id) values (${route}, ${driver}) returning id`);
  const service = await insert(sql`
    insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
    values (${`svc-${mark}`}, ${`Loop ${mark}`}, ${vehicle}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
  const run: AddRun = async (departure, booking, { status = "scheduled", started = null, ended = null, by = null, reason = null } = {}) => {
    const id = await insert(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops,
                                   status, started_at, ended_at, cancelled_by, cancel_reason_code)
      values (${service}, ${vehicle}, 'EJ-1', ${day}, 'to_asc', ${departure.toISOString()}, ${new Date(departure.getTime() + 30 * 60_000).toISOString()},
              ${stops}::jsonb, ${status}, ${started?.toISOString() ?? null}, ${ended?.toISOString() ?? null}, ${by}, ${reason}) returning id`);
    const reservation = await insert(sql`
      insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status, run_cancelled_at)
      values (${id}, ${passenger}, ${passenger}, ${randomUUID()}, 0, 1, ${booking.status}, ${booking.lostAt?.toISOString() ?? null}) returning id`);
    await db.execute(sql`
      insert into fixed_loop_places (reservation_id, run_id, place_type, place_number, segment) values (${reservation}, ${id}, 'seated', 1, 0)`);
    return { id, reservation };
  };

  try {
    await fn(run);
  } finally {
    const runs = sql`(select id from fixed_loop_runs where service_id = ${service})`;
    await db.execute(sql`delete from fixed_loop_places where run_id in ${runs}`);
    await db.execute(sql`delete from fixed_loop_reservations where run_id in ${runs}`);
    await db.execute(sql`delete from fixed_loop_runs where service_id = ${service}`);
    await db.execute(sql`delete from fixed_loop_services where id = ${service}`);
    await db.execute(sql`delete from loop_vehicles where id = ${vehicle}`);
    await db.execute(sql`delete from loop_routes where id = ${route}`);
    await db.execute(sql`delete from users where id in (${passenger}, ${driver})`);
  }
}

const manilaClock = (day: string) => (time: string) => new Date(`${day}T${time}:00+08:00`);

test("e-jeep runs: planned runs that can still leave are not in the file; one that did not leave is", { skip }, async () => {
  const day = "2032-10-05";
  await withEjeepRuns(day, async (run) => {
    const { db } = await import("@workspace/db");
    const { LATE_DEPARTURE_MS } = await import("../fixed-loop");
    const { manilaDayRange } = await import("../manila-time");
    const { loadEjeepRunsReport } = await import("./ejeep-runs");
    const clock = manilaClock(day);
    const now = clock("10:00");
    const late = (ms: number) => new Date(now.getTime() - LATE_DEPARTURE_MS - ms);
    const booked = { status: "confirmed" };
    const lost = { status: "cancelled" };

    const brokeDown = await run(clock("06:00"), { status: "completed" }, { status: "completed", started: clock("06:02"), ended: clock("06:20"), by: "office", reason: "broken" });
    const cancelled = await run(clock("06:30"), lost, { status: "cancelled", ended: clock("05:10"), by: "office", reason: "weather" });
    const didNotLeave = await run(late(1), booked);
    const canStillLeave = await run(late(0), booked);
    const planned = await run(clock("16:00"), booked);
    const cancelledAhead = await run(clock("16:30"), lost, { status: "cancelled", ended: clock("09:00"), by: "switch", reason: "no_driver" });

    const report = await loadEjeepRunsReport(manilaDayRange(day), PROVINCE, db, now);
    assert.deepEqual(report.runs.map((r) => [r.id, r.statusLabel, r.cancelledBy, r.reason, r.endedAt?.toISOString() ?? null]), [
      [brokeDown.id, "ended on the way", "the office", "e-jeep broken", clock("06:20").toISOString()],
      [cancelled.id, "cancelled", "the office", "bad weather", null],
      [didNotLeave.id, "did not leave", null, null, null],
      [cancelledAhead.id, "cancelled", "the e-jeep was switched off", "no driver", null],
    ]);
    // The next day nobody has started the other two either.
    const nextDay = await loadEjeepRunsReport(manilaDayRange(day), PROVINCE, db, new Date(now.getTime() + 24 * 60 * 60_000));
    assert.deepEqual(nextDay.runs.filter((r) => r.statusLabel === "did not leave").map((r) => r.id), [didNotLeave.id, canStillLeave.id, planned.id]);
  });
});

test("trips: who took an e-jeep ride away comes from the booking, not from what the trip says now", { skip }, async () => {
  const day = "2032-10-06";
  await withEjeepRuns(day, async (run) => {
    const { manilaDayRange } = await import("../manila-time");
    const { loadTripsReport } = await import("./trips");
    const clock = manilaClock(day);
    const lost = { status: "cancelled", lostAt: clock("05:00") };
    const own = { status: "cancelled" };

    const broughtBack = await run(clock("06:00"), lost, { status: "completed", started: clock("06:01"), ended: clock("06:30") });
    const endedOnTheWay = await run(clock("06:30"), lost, { status: "completed", started: clock("06:31"), ended: clock("06:40"), by: "driver" });
    const cancelledBefore = await run(clock("07:00"), own, { status: "cancelled", ended: clock("05:00"), by: "office", reason: "holiday" });
    const olderServer = await run(clock("07:30"), own, { status: "cancelled", ended: clock("05:00") });

    const { rows } = await loadTripsReport(manilaDayRange(day), PROVINCE);
    assert.deepEqual(rows.map((r) => [r.reference, r.cancelledBy, r.cancelReason]), [
      [`EJ-${broughtBack.reservation}`, "operator", "run_cancelled"],
      [`EJ-${endedOnTheWay.reservation}`, "operator", "run_cancelled"],
      [`EJ-${cancelledBefore.reservation}`, "passenger", null],
      [`EJ-${olderServer.reservation}`, "operator", "run_cancelled"],
    ]);
  });
});

/**
 * Wellness statistics (spec 2026-12-18-wellness-statistics-design), through
 * the real app: a seeded month row of a finished month reaches the Excel
 * file for a superadmin and an admin with wellness access; a municipal admin
 * and an admin without the grant get 403 and no audit row. The month is two
 * months back, so it has ended and the nightly step's own tests (which work
 * on the last 27 days) never write it.
 */
test("GET /admin/reports/wellness-stats: the figures of a finished month for wellness viewers; 403 for anyone else", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  // wellness-stats.db.test.ts empties the statistics tables: never alongside it.
  const { withWellnessStatsLock } = await import("../fixtures/wellness-stats-lock");
  await withWellnessStatsLock(wellnessStatsReportTest);
});

async function wellnessStatsReportTest(): Promise<void> {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { addDays, manilaDate, manilaMonthRange } = await import("../manila-time");
  const { STATS_HIST_BUCKETS } = await import("../wellness-stats");
  const { signAccessToken } = await import("../tokens");
  const ExcelJS = (await import("exceljs")).default;
  const { default: app } = await import("../../app");

  const run = randomUUID().slice(0, 8);
  const thisMonth = manilaMonthRange(manilaDate());
  const month = manilaMonthRange(addDays(manilaMonthRange(addDays(thisMonth.startDate, -1)).startDate, -1));
  const monthKey = month.startDate.slice(0, 7);
  const histogram = Array.from({ length: STATS_HIST_BUCKETS }, (_, i) => (i === 4 || i === 5 ? 5 : 0));
  const ids: string[] = [];
  const account = async (role: string, municipality: string | null, canViewWellness: boolean) => {
    const email = `wellness-report-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [u] } = await db.execute<{ id: string }>(sql`
      insert into users (email, role, full_name, municipality, can_view_wellness)
      values (${email}, ${role}, ${`Staff ${run}`}, ${municipality}, ${canViewWellness}) returning id`);
    ids.push(u!.id);
    return { id: u!.id, token: await signAccessToken({ sub: u!.id, email, role }) };
  };

  const server = app.listen(0);
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once("listening", () => resolve())));
  const { port } = server.address() as AddressInfo;
  try {
    await db.execute(sql`
      insert into wellness_stats_monthly (month, dimension, cell, kept_days, window_count, covered_seconds, sum_avg, sum_avg_sq, high_count, histogram)
      values (${monthKey}, 'time_of_day', 'morning', 4, 10, 10800, 800, 64250, 2, ${`{${histogram.join(",")}}`}::int[])
      on conflict (month, dimension, cell) do update set
        kept_days = excluded.kept_days, window_count = excluded.window_count, covered_seconds = excluded.covered_seconds,
        sum_avg = excluded.sum_avg, sum_avg_sq = excluded.sum_avg_sq, high_count = excluded.high_count, histogram = excluded.histogram`);

    const superadmin = await account("superadmin", null, false);
    const granted = await account("admin", null, true);
    const admin = await account("admin", null, false);
    const luna = await account("municipal_admin", "Luna", true);
    const get = (token: string, format: "xlsx" | "pdf") =>
      fetch(`http://127.0.0.1:${port}/api/admin/reports/wellness-stats?from=${month.startDate}&to=${month.endDate}&format=${format}`, {
        headers: { authorization: `Bearer ${token}` },
      });

    for (const viewer of [superadmin, granted]) {
      const res = await get(viewer.token, "xlsx");
      assert.equal(res.status, 200);
      assert.equal(
        res.headers.get("content-disposition"),
        `attachment; filename="move-apayao-wellness-stats_${month.startDate}_to_${month.endDate}.xlsx"`,
      );
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
      const bands = wb.getWorksheet("By time of day")!;
      assert.deepEqual((bands.getRow(2).values as unknown[]).slice(1), [
        monthKey,
        "Morning (05:00–10:00)",
        4,
        3,
        80,
        72,
        88,
        0.2,
        "Enough drivers",
      ]);
      assert.equal(bands.getRow(3).getCell(9).value, "Too few drivers");
      assert.equal(wb.getWorksheet("By hour of working day")!.rowCount, 7);
    }
    const pdf = await get(superadmin.token, "pdf");
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString("latin1"), "%PDF");

    for (const refused of [admin, luna]) {
      const res = await get(refused.token, "xlsx");
      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), { error: "WELLNESS_ACCESS_REQUIRED" });
    }

    const { rows: audits } = await db.execute<{ actor_user_id: string; metadata: Record<string, unknown> }>(sql`
      select actor_user_id, metadata from audit_logs
      where actor_user_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) and action = 'report.downloaded' order by id`);
    assert.deepEqual(
      audits.map((a) => [a.actor_user_id, a.metadata.report, a.metadata.municipality]),
      [
        [superadmin.id, "wellness-stats", null],
        [granted.id, "wellness-stats", null],
        [superadmin.id, "wellness-stats", null],
      ],
    );
  } finally {
    server.close();
    await db.execute(sql`delete from wellness_stats_monthly where month = ${monthKey}`).catch(() => undefined);
    if (ids.length) {
      const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from audit_logs where actor_user_id in (${list})`).catch(() => undefined);
      await db.execute(sql`delete from refresh_tokens where user_id in (${list})`).catch(() => undefined);
      await db.execute(sql`delete from users where id in (${list})`).catch(() => undefined);
    }
  }
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 14 (Task 35): municipality-scoped reports against a real Postgres
 * with PostGIS and the migrated schema (0036). Skipped unless
 * TEST_DATABASE_URL points at a disposable database.
 *
 * Three trike-and-jeep drivers, in Luna, in Pudtol and with no municipality,
 * each with a trip, a walk-up, an e-jeep run with a rated reservation, a
 * passenger's report on their trip, a report and an SOS of their own, app
 * feedback and a tracker alert on their assigned fleet vehicle. Luna's
 * municipal admin must see only Luna's rows in every
 * report; the province sees all three. August 2033, so no other fixture is
 * in the period. Every row created is removed.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const LUNA = { kind: "municipality", municipality: "Luna" } as const;
const PROVINCE = { kind: "province" } as const;

test("every report of a municipal admin holds only their town's drivers' rows", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { manilaDateRange } = await import("../manila-time");
  const { loadTripsReport } = await import("./trips");
  const { loadDriversReport } = await import("./drivers");
  const { loadEjeepRunsReport } = await import("./ejeep-runs");
  const { loadSafetyReport } = await import("./safety");
  const { loadSustainabilityReport } = await import("./sustainability");
  const { REPORTS } = await import("./index");
  const { driverRatingSummary } = await import("../driver-ratings");

  const run = randomUUID().slice(0, 8);
  const range = manilaDateRange("2033-08-01", "2033-08-02");
  const reportNow = new Date("2033-08-03T00:00:00Z");
  const cleanup: (() => Promise<unknown>)[] = [];
  const exec = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;

  try {
    const user = async (role: string, fullName: string) => {
      const [u] = await exec<{ id: string }>(sql`
        insert into users (email, role, full_name)
        values (${`scope-${run}-${randomUUID().slice(0, 8)}@example.test`}, ${role}, ${fullName}) returning id`);
      cleanup.push(() => db.execute(sql`delete from users where id = ${u!.id}`));
      return u!.id;
    };
    const passenger = await user("passenger", "Rider Passenger");

    // One loop service shared by the three drivers' runs.
    const stops = JSON.stringify([{ key: "a", name: "Plaza" }, { key: "b", name: "Gate" }]);
    const [route] = await exec<{ id: number }>(sql`insert into loop_routes (name) values (${`Scope ${run}`}) returning id`);
    // loop_vehicles needs a driver; a profile-less account, so it is in no town.
    const loopOwner = await user("driver", `Loop owner ${run}`);
    const [loopVehicle] = await exec<{ id: number }>(sql`
      insert into loop_vehicles (route_id, driver_id) values (${route!.id}, ${loopOwner}) returning id`);
    const [service] = await exec<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`scope-${run}`}, ${`Scope loop ${run}`}, ${loopVehicle!.id}, 'EJ-S', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    cleanup.unshift(async () => {
      await db.execute(sql`delete from fixed_loop_services where id = ${service!.id}`);
      await db.execute(sql`delete from loop_vehicles where id = ${loopVehicle!.id}`);
      await db.execute(sql`delete from loop_routes where id = ${route!.id}`);
    });

    /** A driver in `town` with one of everything a report can show, all in the period. */
    const fixture = async (town: string | null, n: number) => {
      const label = `${town ?? "NoTown"} ${run}`;
      const driver = await user("driver", `Driver ${label}`);
      const plate = `PL-${n}-${run}`;
      await db.execute(sql`
        insert into driver_profiles (user_id, vehicle_type, capacity, service_class, plate_number, approval_status, municipality)
        values (${driver}, 'e-trike', 4, 'etrike', ${plate}, 'approved', ${town})`);
      cleanup.unshift(() => db.execute(sql`delete from driver_profiles where user_id = ${driver}`));

      const [trip] = await exec<{ id: number }>(sql`
        insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, requested_class,
                           vehicle_class, travelled_km, travelled_km_source, fare_amount, accepted_at, completed_at, created_at)
        values (${passenger}, ${driver}, 'completed', 18.3, 121.37, 18.25, 121.41, 'etrike', 'etrike', ${n}, 'gps', 50,
                '2033-08-01T01:05:00Z', '2033-08-01T01:30:00Z', '2033-08-01T01:00:00Z')
        returning id`);
      await db.execute(sql`
        insert into trip_ratings (trip_id, rater_id, ratee_id, rating, comment, created_at)
        values (${trip!.id}, ${passenger}, ${driver}, 1, ${`Comment ${label}`}, '2033-08-01T01:40:00Z')`);
      const [incident] = await exec<{ id: number }>(sql`
        insert into incident_reports (reporter_id, trip_id, type, severity, lat, lon, description, created_at)
        values (${passenger}, ${trip!.id}, 'safety_report', 'high', 18.3, 121.37, ${`Incident ${label}`}, '2033-08-01T02:00:00Z')
        returning id`);
      await db.execute(sql`
        insert into incident_reports (reporter_id, type, severity, lat, lon, description, created_at)
        values (${driver}, 'flood', 'low', 18.3, 121.37, ${`Flood ${label}`}, '2033-08-01T02:05:00Z')`);
      const [sos] = await exec<{ id: number }>(sql`
        insert into incident_reports (reporter_id, trip_id, type, severity, lat, lon, status, resolved_at, closing_result, closing_note, created_at)
        values (${driver}, ${trip!.id}, 'sos', 'critical', 18.3, 121.37, 'resolved', '2033-08-01T02:20:00Z', 'false_alarm',
                ${`Note ${label}`}, '2033-08-01T02:10:00Z')
        returning id`);
      cleanup.unshift(async () => {
        await db.execute(sql`delete from incident_reports where trip_id = ${trip!.id} or reporter_id = ${driver}`);
        await db.execute(sql`delete from trip_ratings where trip_id = ${trip!.id}`);
        await db.execute(sql`delete from trips where id = ${trip!.id}`);
      });

      const walkUpRequest = `scope-${run}-${n}`;
      const [walkUp] = await exec<{ id: number }>(sql`
        insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at,
                                   distance_m, distance_source, fare, start_position, end_position)
        values (${driver}, 'etrike', 1, ${walkUpRequest}, 'completed', '2033-08-01T05:00:00Z', '2033-08-01T05:20:00Z',
                1000, 'gps', 30, ST_SetSRID(ST_MakePoint(121.37, 18.3), 4326), ST_SetSRID(ST_MakePoint(121.4, 18.2), 4326))
        returning id`);
      cleanup.unshift(() => db.execute(sql`delete from walk_up_trips where id = ${walkUp!.id}`));

      const [loopRun] = await exec<{ id: number }>(sql`
        insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops,
                                     status, started_at, ended_at, driver_id, distance_km, distance_source)
        values (${service!.id}, ${loopVehicle!.id}, 'EJ-S', '2033-08-01', 'to_asc', ${`2033-07-31T2${n}:00:00Z`},
                ${`2033-07-31T2${n}:30:00Z`}, ${stops}::jsonb, 'completed', ${`2033-07-31T2${n}:01:00Z`},
                ${`2033-07-31T2${n}:35:00Z`}, ${driver}, ${10 * n}, 'gps')
        returning id`);
      const [reservation] = await exec<{ id: number }>(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
        values (${loopRun!.id}, ${passenger}, ${passenger}, ${randomUUID()}, 0, 1, 'completed') returning id`);
      await db.execute(sql`
        insert into fixed_loop_reservation_ratings (reservation_id, passenger_id, driver_id, rating, comment, created_at)
        values (${reservation!.id}, ${passenger}, ${driver}, 2, ${`Jeep ${label}`}, '2033-08-01T03:00:00Z')`);
      cleanup.unshift(async () => {
        await db.execute(sql`delete from fixed_loop_reservation_ratings where reservation_id = ${reservation!.id}`);
        await db.execute(sql`delete from fixed_loop_reservations where id = ${reservation!.id}`);
        await db.execute(sql`delete from fixed_loop_runs where id = ${loopRun!.id}`);
      });

      const [feedback] = await exec<{ id: number }>(sql`
        insert into app_feedback (reporter_id, category, message, created_at)
        values (${driver}, 'bug', ${`Feedback from ${label}`}, '2033-08-01T04:00:00Z') returning id`);
      cleanup.unshift(() => db.execute(sql`delete from app_feedback where id = ${feedback!.id}`));

      // A fleet vehicle assigned to the driver through the period, with an outage.
      const fleetPlate = `FL-${n}-${run}`;
      const [fleet] = await exec<{ id: string }>(sql`
        insert into fleet_vehicles (plate_number, vehicle_type) values (${fleetPlate}, 'e-trike') returning id`);
      await db.execute(sql`
        insert into vehicle_driver_assignments (vehicle_id, driver_id, assigned_at)
        values (${fleet!.id}, ${driver}, '2033-07-01T00:00:00Z')`);
      const [device] = await exec<{ id: string }>(sql`
        insert into gps_devices (external_id, vehicle_id, token_hash) values (${`imei-${n}-${run}`}, ${fleet!.id}, ${`h-${n}-${run}`})
        returning id`);
      await db.execute(sql`
        insert into tracker_alerts (device_id, vehicle_id, kind, started_at, ended_at)
        values (${device!.id}, ${fleet!.id}, 'silent', '2033-08-01T06:00:00Z', '2033-08-01T07:00:00Z')`);
      // Cascades to the assignment, the device and the alert.
      cleanup.unshift(() => db.execute(sql`delete from fleet_vehicles where id = ${fleet!.id}`));

      return { driver, name: `Driver ${label}`, plate, fleetPlate, trip: trip!.id, walkUp: walkUp!.id, run: loopRun!.id, reservation: reservation!.id, incident: incident!.id, sos: sos!.id, feedback: feedback!.id, label };
    };

    const luna = await fixture("Luna", 1);
    const pudtol = await fixture("Pudtol", 2);
    const none = await fixture(null, 3);
    const others = [pudtol, none];

    // A passenger's incident with no trip.
    const [loose] = await exec<{ id: number }>(sql`
      insert into incident_reports (reporter_id, type, severity, lat, lon, description, created_at)
      values (${passenger}, 'safety_report', 'low', 18.3, 121.37, ${`Loose ${run}`}, '2033-08-01T02:30:00Z') returning id`);
    cleanup.unshift(() => db.execute(sql`delete from incident_reports where id = ${loose!.id}`));

    // --- trips
    const refs = (f: typeof luna) => [`T-${f.trip}`, `W-${f.walkUp}`, `EJ-${f.reservation}`];
    const lunaTrips = await loadTripsReport(range, LUNA);
    const lunaRefs = new Set(lunaTrips.rows.map((r) => r.reference));
    for (const ref of refs(luna)) assert.ok(lunaRefs.has(ref), `Luna's ${ref}`);
    for (const f of others) for (const ref of refs(f)) assert.ok(!lunaRefs.has(ref), `not ${f.label} ${ref}`);
    assert.equal(lunaTrips.summary.all.total, lunaTrips.totalRows);
    const provinceRefs = new Set((await loadTripsReport(range, PROVINCE)).rows.map((r) => r.reference));
    for (const f of [luna, ...others]) for (const ref of refs(f)) assert.ok(provinceRefs.has(ref), `province ${ref}`);

    // --- drivers and vehicles
    const lunaDrivers = await loadDriversReport(range, LUNA);
    const names = lunaDrivers.drivers.map((d) => d.name);
    assert.ok(names.includes(luna.name));
    for (const f of others) assert.ok(!names.includes(f.name), f.label);
    const plates = lunaDrivers.vehicles.map((v) => v.plate);
    assert.ok(plates.includes(luna.plate.toUpperCase()) && plates.includes(luna.fleetPlate.toUpperCase()));
    for (const f of others) {
      assert.ok(!plates.includes(f.plate.toUpperCase()) && !plates.includes(f.fleetPlate.toUpperCase()), f.label);
    }
    const lunaRow = lunaDrivers.drivers.find((d) => d.name === luna.name)!;
    assert.equal(lunaRow.km, 1 + 1 + 10, "trip 1 km + walk-up 1 km + run 10 km");
    assert.equal(lunaRow.ratingCount, 2);

    // --- the ratings on a driver's own page: c-trike (1) and e-jeep (2) together
    assert.deepEqual(await driverRatingSummary(luna.driver), { count: 2, average: 1.5 });

    // --- e-jeep runs
    const runIds = (await loadEjeepRunsReport(range, LUNA)).runs.map((r) => r.id);
    assert.ok(runIds.includes(luna.run));
    for (const f of others) assert.ok(!runIds.includes(f.run), f.label);

    // --- safety
    const safety = await loadSafetyReport(range, reportNow, LUNA);
    assert.deepEqual(
      safety.incidents.rows.map((r) => [r.id, r.howItEnded, r.officeNote]),
      [[luna.sos, "False alarm", `Note ${luna.label}`]],
      "the SOS of Luna's driver, and no other report about or by him",
    );
    assert.deepEqual([safety.summary.incidents.total, safety.summary.incidents.byType.map((t) => t.key)], [1, ["sos"]]);
    const comments = safety.ratings.rows.map((r) => r.comment);
    assert.ok(comments.includes(`Comment ${luna.label}`) && comments.includes(`Jeep ${luna.label}`));
    for (const f of others) assert.ok(!comments.includes(`Comment ${f.label}`) && !comments.includes(`Jeep ${f.label}`), f.label);
    const feedbackIds = safety.feedback.rows.map((r) => r.id);
    assert.ok(feedbackIds.includes(luna.feedback));
    for (const f of others) assert.ok(!feedbackIds.includes(f.feedback), f.label);
    const alertPlates = safety.alerts.rows.map((a) => a.plate);
    assert.ok(alertPlates.includes(luna.fleetPlate));
    for (const f of others) assert.ok(!alertPlates.includes(f.fleetPlate), f.label);
    const provinceSafety = await loadSafetyReport(range, reportNow, PROVINCE);
    const provinceIncidents = provinceSafety.incidents.rows.map((r) => r.id);
    for (const id of [loose!.id, ...[luna, ...others].flatMap((f) => [f.incident, f.sos])]) assert.ok(provinceIncidents.includes(id), `province ${id}`);
    assert.ok(provinceSafety.alerts.rows.some((a) => a.plate === pudtol.fleetPlate));

    // --- sustainability: only Luna's measured km (no other fixture is in August 2033)
    const lunaImpact = await loadSustainabilityReport(range, LUNA);
    assert.equal(lunaImpact.totals.total.km, 1 + 1 + 10);
    const provinceImpact = await loadSustainabilityReport(range, PROVINCE);
    assert.ok(provinceImpact.totals.total.km >= 12 + 23 + 34);

    // --- the documents name the town and never mention another town's driver
    for (const key of ["trips", "drivers", "ejeep-runs", "safety", "sustainability"] as const) {
      const doc = await REPORTS[key].load(range, reportNow, LUNA);
      assert.equal(doc.municipality, "Luna", key);
      const json = JSON.stringify(doc);
      for (const f of others) assert.equal(json.includes(f.label), false, `${key} mentions ${f.label}`);
    }
  } finally {
    for (const step of cleanup) await step().catch(() => undefined);
  }
});

test("GET /admin/reports/:report for a municipal admin: their town, whatever the query says; audited with the town", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../tokens");
  const ExcelJS = (await import("exceljs")).default;
  const { default: app } = await import("../../app");

  const run = randomUUID().slice(0, 8);
  const ids: string[] = [];
  const account = async (role: string, municipality: string | null) => {
    const email = `scope-http-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [u] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, full_name, municipality) values (${email}, ${role}, ${`Staff ${run}`}, ${municipality}) returning id`,
    );
    ids.push(u!.id);
    return { id: u!.id, token: await signAccessToken({ sub: u!.id, email, role }) };
  };

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    const luna = await account("municipal_admin", "Luna");
    const admin = await account("admin", null);
    const passenger = await account("passenger", null);
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const get = (token: string, query: string, report = "trips") =>
      fetch(`http://127.0.0.1:${port}/api/admin/reports/${report}?from=${today}&to=${today}&${query}`, {
        headers: { authorization: `Bearer ${token}` },
      });

    // A municipal admin asking for another town or the province still gets Luna.
    const res = await get(luna.token, "format=xlsx&municipality=Pudtol&scope=province");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-disposition"), `attachment; filename="move-apayao-trips_luna_${today}_to_${today}.xlsx"`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    const summary = wb.getWorksheet("Summary")!;
    assert.equal(summary.getCell("A2").value, "Municipality: Luna");

    // Every report is open to them, PDF too.
    for (const report of ["drivers", "ejeep-runs", "safety", "sustainability"]) {
      const pdf = await get(luna.token, "format=pdf", report);
      assert.equal(pdf.status, 200, report);
      assert.match(pdf.headers.get("content-disposition") ?? "", new RegExp(`move-apayao-${report}_luna_`), report);
      await pdf.arrayBuffer();
    }

    const { rows: audits } = await db.execute<{ metadata: Record<string, unknown> }>(
      sql`select metadata from audit_logs where actor_user_id = ${luna.id} and action = 'report.downloaded' order by id`,
    );
    assert.equal(audits.length, 5);
    for (const a of audits) assert.equal(a.metadata.municipality, "Luna");

    // The province: Part 9's filename and municipality null in the audit.
    const provincial = await get(admin.token, "format=pdf&municipality=Luna");
    assert.equal(provincial.status, 200);
    assert.equal(provincial.headers.get("content-disposition"), `attachment; filename="move-apayao-trips_${today}_to_${today}.pdf"`);
    await provincial.arrayBuffer();
    const { rows: [adminAudit] } = await db.execute<{ metadata: Record<string, unknown> }>(
      sql`select metadata from audit_logs where actor_user_id = ${admin.id} and action = 'report.downloaded'`,
    );
    assert.equal(adminAudit!.metadata.municipality, null);

    // Everyone else is refused.
    assert.equal((await get(passenger.token, "format=xlsx")).status, 403);
  } finally {
    server.close();
    if (ids.length) {
      const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from audit_logs where actor_user_id in (${list})`).catch(() => undefined);
      await db.execute(sql`delete from refresh_tokens where user_id in (${list})`).catch(() => undefined);
      await db.execute(sql`delete from users where id in (${list})`).catch(() => undefined);
    }
  }
});

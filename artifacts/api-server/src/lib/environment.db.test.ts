import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Factor sets and the km loader against a real Postgres with PostGIS and the
 * migrated schema. Skipped unless TEST_DATABASE_URL points at a disposable
 * database. Dates are in 2034 (2035-03-01 for the e-trike duty km), so no
 * other test file's data falls in the ranges. Cleans up every row it creates.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("createFactorSet audits, rejects a duplicate date and lists newest first", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { createFactorSet, listFactorSets } = await import("./environment-db");
  const { SEED_FACTORS } = await import("./environment");

  const run = randomUUID().slice(0, 8);
  const { rows: [admin] } = await db.execute<{ id: string }>(
    sql`insert into users (email, role, full_name) values (${`env-${run}@example.test`}, 'admin', 'Env Admin') returning id`,
  );
  const actor = { id: admin!.id, fullName: "Env Admin" };
  try {
    const today = "2034-01-15";
    // A correction flag on a future date is not a correction (review M2).
    const first = await createFactorSet(
      { effectiveFrom: "2034-02-01", sourceNote: "DOST memo A", correction: true, factors: SEED_FACTORS, today },
      actor,
    );
    assert.equal(first.status, "created");
    const second = await createFactorSet(
      { effectiveFrom: "2034-01-01", sourceNote: "Correction memo", correction: true, factors: SEED_FACTORS, today },
      actor,
    );
    assert.equal(second.status, "created");
    const duplicate = await createFactorSet(
      { effectiveFrom: "2034-02-01", sourceNote: "again", correction: false, factors: SEED_FACTORS, today },
      actor,
    );
    assert.equal(duplicate.status, "conflict");

    const { rows: audits } = await db.execute<{
      action: string;
      metadata: { effectiveFrom: string; correction: boolean; correctionRequested: boolean };
    }>(sql`select action, metadata from audit_logs where actor_user_id = ${admin!.id} order by id`);
    assert.deepEqual(
      audits.map((a) => [a.action, a.metadata.effectiveFrom, a.metadata.correction, a.metadata.correctionRequested]),
      [
        ["environment_factors.created", "2034-02-01", false, true],
        ["environment_factors.created", "2034-01-01", true, true],
      ],
    );

    const list = await listFactorSets(new Date("2034-01-20T00:00:00Z"));
    const mine = list.sets.filter((s) => s.createdBy === admin!.id);
    assert.deepEqual(mine.map((s) => s.effectiveFrom), ["2034-02-01", "2034-01-01"]);
    assert.equal(mine[0]!.createdByName, "Env Admin");
    assert.deepEqual(mine[0]!.factors, SEED_FACTORS);
    assert.equal(list.today, "2034-01-20");
    assert.equal(list.currentId, mine[1]!.id);
    // The migration's seed row is still there, oldest.
    assert.equal(list.sets.at(-1)!.effectiveFrom <= "2020-01-01", true);
  } finally {
    await db.execute(sql`delete from environmental_factor_sets where created_by = ${admin!.id}`);
    await db.execute(sql`delete from audit_logs where actor_user_id = ${admin!.id}`);
    await db.execute(sql`delete from users where id = ${admin!.id}`);
  }
});

test("migration 0027 upgrades the untouched 0016 seed row and never an edited or admin-entered set", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { readFileSync } = await import("node:fs");
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { SEED_FACTORS, SEED_SOURCE_NOTE, emptyFactors } = await import("./environment");

  const migration = readFileSync(new URL("../../../../lib/db/drizzle/0027_environmental_factor_defaults.sql", import.meta.url), "utf8");
  const apply = () => db.execute(sql.raw(migration));
  const oldSeed = { ...emptyFactors(), fuelEmissionKgPerLitre: { gasoline: 2.31, diesel: 2.68 } };
  const oldNote = "Seed defaults (0016)";
  const readSeed = async () => {
    const { rows } = await db.execute<{ factors: unknown; source_note: string }>(
      sql`select factors, source_note from environmental_factor_sets where effective_from = '2020-01-01' and created_by is null`,
    );
    return rows[0]!;
  };
  const setSeed = (factors: unknown, note: string) =>
    db.execute(sql`update environmental_factor_sets set factors = ${JSON.stringify(factors)}::jsonb, source_note = ${note}
                   where effective_from = '2020-01-01' and created_by is null`);

  const original = await readSeed();
  const run = randomUUID().slice(0, 8);
  const { rows: [admin] } = await db.execute<{ id: string }>(
    sql`insert into users (email, role, full_name) values (${`env27-${run}@example.test`}, 'admin', 'Env Admin') returning id`,
  );
  try {
    // 1. The untouched 0016 seed is upgraded, and running it again changes nothing.
    await setSeed(oldSeed, oldNote);
    await apply();
    const upgraded = await readSeed();
    assert.deepEqual(upgraded.factors, SEED_FACTORS);
    assert.equal(upgraded.source_note, SEED_SOURCE_NOTE);
    await apply();
    assert.deepEqual(await readSeed(), upgraded);

    // 2. A seed row someone edited in place (any factor differs) is left alone.
    const edited = { ...oldSeed, gridEmissionKgPerKwh: 0.5 };
    await setSeed(edited, "Edited note");
    await apply();
    const kept = await readSeed();
    assert.deepEqual(kept.factors, edited);
    assert.equal(kept.source_note, "Edited note");

    // 3. An admin-entered set is never touched, even one holding the old seed's factors.
    await db.execute(sql`insert into environmental_factor_sets (effective_from, source_note, created_by, factors)
                         values ('2034-05-01', 'DOST memo', ${admin!.id}, ${JSON.stringify(oldSeed)}::jsonb)`);
    await setSeed(oldSeed, oldNote);
    await apply();
    const { rows: [adminSet] } = await db.execute<{ factors: unknown; source_note: string }>(
      sql`select factors, source_note from environmental_factor_sets where created_by = ${admin!.id}`,
    );
    assert.deepEqual(adminSet!.factors, oldSeed);
    assert.equal(adminSet!.source_note, "DOST memo");
  } finally {
    await db.execute(sql`delete from environmental_factor_sets where created_by = ${admin!.id}`);
    await setSeed(original.factors, original.source_note);
    await db.execute(sql`delete from users where id = ${admin!.id}`);
  }
});

test("loadImpactDays: measured km per class and Manila day from trips, runs and walk-ups", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { loadImpactDays, loadImpactSummary } = await import("./environment-db");
  const { loadSustainabilityReport } = await import("./reports/sustainability");
  const { manilaDateRange } = await import("./manila-time");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const tripIds: number[] = [];
  const walkUpIds: number[] = [];
  let routeId: number | null = null;
  let vehicleId: number | null = null;
  let serviceId: number | null = null;
  const runIds: number[] = [];
  try {
    const createUser = async (role: string) => {
      const { rows: [user] } = await db.execute<{ id: string }>(
        sql`insert into users (email, role) values (${`envkm-${run}-${userIds.length}@example.test`}, ${role}) returning id`,
      );
      userIds.push(user!.id);
      return user!.id;
    };
    const passenger = await createUser("passenger");
    const driver = await createUser("driver");
    const jeepDriver = await createUser("driver");

    const trip = async (cls: string | null, status: string, completedAt: string | null, travelledKm: number | null, source: string | null) => {
      const { rows: [row] } = await db.execute<{ id: number }>(sql`
        insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, vehicle_class,
                           completed_at, distance_km, travelled_km, travelled_km_source,
                           cancelled_by_role, cancel_stage, cancel_reason_code)
        values (${passenger}, ${driver}, ${status}, 18.2, 121.1, 18.21, 121.1, ${cls}, ${completedAt},
                99, ${travelledKm}, ${source},
                ${status === "cancelled" ? "system" : null}, ${status === "cancelled" ? "requested" : null},
                ${status === "cancelled" ? "no_driver_found" : null})
        returning id`);
      tripIds.push(row!.id);
    };
    // Manila 2034-01-31 ends at 2034-01-31T16:00Z.
    await trip("ctrike", "completed", "2034-01-31T15:59:59Z", 5, "gps"); //          Jan 31, measured
    await trip("ctrike", "completed", "2034-01-31T16:00:00Z", 3, "osrm_partial"); // Feb 01, measured
    await trip("ctrike", "completed", "2034-01-31T16:10:00Z", 2, "gps_partial"); //  Feb 01, measured
    await trip("ctrike", "completed", "2034-01-31T16:20:00Z", null, "no_gps"); //   Feb 01, unmeasured
    await trip("ctrike", "completed", "2034-01-31T16:30:00Z", null, null); //       Feb 01, not measured yet
    await trip("etrike", "completed", "2034-02-02T01:00:00Z", 4, "osrm_match"); //  Feb 02
    await trip("etrike", "cancelled", null, null, null); //                         not completed
    await trip("etrike", "completed", "2034-02-28T16:00:00Z", 7, "gps"); //         Mar 01: out of range
    await trip(null, "completed", "2034-02-03T01:00:00Z", 6, "gps"); //             no class: noClassCount only

    const { rows: [route] } = await db.execute<{ id: number }>(sql`insert into loop_routes (name) values (${`env ${run}`}) returning id`);
    routeId = route!.id;
    const { rows: [vehicle] } = await db.execute<{ id: number }>(
      sql`insert into loop_vehicles (route_id, driver_id, status) values (${routeId}, ${jeepDriver}, 'off_duty') returning id`,
    );
    vehicleId = vehicle!.id;
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const { rows: [service] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`env-${run}`}, ${`Env ${run}`}, ${vehicleId}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    serviceId = service!.id;
    const jeepRun = async (status: string, departure: string, endedAt: string | null, km: number | null, source: string | null) => {
      const { rows: [row] } = await db.execute<{ id: number }>(sql`
        insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at,
                                     stops, status, ended_at, driver_id, distance_km, distance_source)
        values (${serviceId}, ${vehicleId}, 'EJ-1', ${departure.slice(0, 10)}, 'to_asc', ${departure},
                ${new Date(Date.parse(departure) + 3_600_000).toISOString()}, ${stops}::jsonb, ${status}, ${endedAt},
                ${jeepDriver}, ${km}, ${source})
        returning id`);
      runIds.push(row!.id);
    };
    await jeepRun("completed", "2034-01-31T14:00:00Z", "2034-01-31T15:00:00Z", 30, "osrm_match"); // Jan 31
    await jeepRun("completed", "2034-01-31T15:30:00Z", "2034-01-31T16:05:00Z", 20, "gps_partial"); // Feb 01
    await jeepRun("completed", "2034-02-01T03:00:00Z", "2034-02-01T04:00:00Z", null, "no_gps"); // Feb 01, unmeasured
    await jeepRun("cancelled", "2034-02-01T05:00:00Z", null, null, null); //                         not completed

    let seq = 0;
    const walkUp = async (cls: string, status: string, endedAt: string, distanceM: number | null, source: string | null) => {
      const { rows: [row] } = await db.execute<{ id: number }>(sql`
        insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id, status, started_at, ended_at,
                                   fare, distance_m, distance_source)
        values (${driver}, ${cls}, 1, ${`envkm-${run}-${seq++}`}, ${status}, ${"2034-01-31T00:00:00Z"}, ${endedAt},
                ${status === "completed" ? 40 : null}, ${distanceM}, ${source})
        returning id`);
      walkUpIds.push(row!.id);
    };
    await walkUp("etrike", "completed", "2034-02-02T02:00:00Z", 1500, "gps"); //     Feb 02, 1.5 km
    await walkUp("etrike", "completed", "2034-02-02T03:00:00Z", null, "no_gps"); //  Feb 02, unmeasured
    await walkUp("ctrike", "cancelled", "2034-02-02T03:00:00Z", null, null); //       not completed

    const range = manilaDateRange("2034-01-31", "2034-02-28");
    const days = await loadImpactDays(db, range);
    const find = (date: string, cls: string) => days.find((d) => d.date === date && d.serviceClass === cls);

    // Trips use travelled_km (C8), never the route distance_km of 99.
    assert.deepEqual(find("2034-01-31", "ctrike"), { date: "2034-01-31", serviceClass: "ctrike", km: 5, measuredCount: 1, unmeasuredCount: 0 });
    assert.deepEqual(find("2034-02-01", "ctrike"), { date: "2034-02-01", serviceClass: "ctrike", km: 5, measuredCount: 2, unmeasuredCount: 2 });
    assert.deepEqual(find("2034-01-31", "ejeep"), { date: "2034-01-31", serviceClass: "ejeep", km: 30, measuredCount: 1, unmeasuredCount: 0 });
    assert.deepEqual(find("2034-02-01", "ejeep"), { date: "2034-02-01", serviceClass: "ejeep", km: 20, measuredCount: 1, unmeasuredCount: 1 });
    // The trip and the walk-up on Feb 02 are separate rows for one class.
    const feb2 = days.filter((d) => d.date === "2034-02-02" && d.serviceClass === "etrike");
    assert.equal(feb2.reduce((a, d) => a + d.km, 0), 5.5);
    assert.equal(feb2.reduce((a, d) => a + d.unmeasuredCount, 0), 1);
    assert.equal(days.some((d) => d.date === "2034-03-01"), false);

    const summary = await loadImpactSummary(range);
    assert.equal(summary.estimated, true);
    assert.equal(summary.byClass.ctrike.km, 10);
    assert.equal(summary.byClass.ctrike.unmeasuredCount, 2);
    assert.equal(summary.byClass.ejeep.km, 50);
    assert.equal(summary.byClass.etrike.km, 5.5);
    assert.equal(summary.total.km, 65.5);
    assert.equal(summary.total.unmeasuredCount, 4);
    assert.equal(summary.noClassCount, 1);
    assert.ok(Array.isArray(summary.factorGaps));
    assert.ok(summary.factorSets.every((s) => typeof s.createdAt === "string" && Array.isArray(s.missing)));

    // Monthly bucketing follows the Manila date: 15:59:59Z on Jan 31 is January.
    const report = await loadSustainabilityReport(range, { kind: "province" });
    const month = (m: string, cls: string) => report.monthly.find((r) => r.month === m && r.serviceClass === cls)!;
    assert.equal(month("2034-01", "ctrike").km, 5);
    assert.equal(month("2034-02", "ctrike").km, 5);
    assert.equal(month("2034-01", "ejeep").km, 30);
    assert.equal(month("2034-02", "ejeep").km, 20);
  } finally {
    if (tripIds.length) await db.execute(sql`delete from trips where id in ${sql.raw(`(${tripIds.join(",")})`)}`);
    if (walkUpIds.length) await db.execute(sql`delete from walk_up_trips where id in ${sql.raw(`(${walkUpIds.join(",")})`)}`);
    if (runIds.length) await db.execute(sql`delete from fixed_loop_runs where id in ${sql.raw(`(${runIds.join(",")})`)}`);
    if (serviceId !== null) await db.execute(sql`delete from fixed_loop_services where id = ${serviceId}`);
    if (vehicleId !== null) await db.execute(sql`delete from loop_vehicles where id = ${vehicleId}`);
    if (routeId !== null) await db.execute(sql`delete from loop_routes where id = ${routeId}`);
    for (const id of userIds) await db.execute(sql`delete from users where id = ${id}`);
  }
});

test("e-trike duty sessions add GPS km to the impact days, the first-session date and /analytics/daily", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { loadImpactDays, loadEtrikeGpsKmFrom } = await import("./environment-db");
  const { manilaDateRange } = await import("./manila-time");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  let routeId: number | null = null;
  try {
    const createUser = async (role: string) => {
      const email = `etkm-${run}-${userIds.length}@example.test`;
      const { rows: [user] } = await db.execute<{ id: string }>(
        sql`insert into users (email, role) values (${email}, ${role}) returning id`,
      );
      userIds.push(user!.id);
      return { id: user!.id, email };
    };
    const driver = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${driver.id}, 'e-trike', 'etrike', 'approved', 'Luna', 'LIC', 'ET-1')`);
    const admin = await createUser("admin");

    const { rows: [route] } = await db.execute<{ id: number }>(sql`insert into loop_routes (name) values (${`etkm ${run}`}) returning id`);
    routeId = route!.id;
    // Manila 2035-03-01 (2035-02-28T16:00Z to 2035-03-01T16:00Z) is a date no other test file uses (ruling 76).
    await db.execute(sql`insert into etrike_duty_sessions (driver_id, route_id, started_at, ended_at, distance_km)
      values (${driver.id}, ${routeId}, '2035-03-01T02:00:00Z', '2035-03-01T05:00:00Z', 2.5)`);
    await db.execute(sql`insert into etrike_duty_sessions (driver_id, route_id, started_at, ended_at, distance_km)
      values (${driver.id}, ${routeId}, '2035-03-01T06:00:00Z', '2035-03-01T07:00:00Z', null)`);
    await db.execute(sql`insert into etrike_duty_sessions (driver_id, route_id, started_at) values (${driver.id}, ${routeId}, '2035-03-01T08:00:00Z')`);
    // The earliest session: 2000-01-01 in UTC, 2000-01-02 in Manila, before any other data and outside the range.
    await db.execute(sql`insert into etrike_duty_sessions (driver_id, route_id, started_at, ended_at, distance_km)
      values (${driver.id}, ${routeId}, '2000-01-01T20:00:00Z', '2000-01-01T21:00:00Z', 1)`);

    const range = manilaDateRange("2035-03-01", "2035-03-01");
    const days = await loadImpactDays(db, range);
    const etrike = days.filter((d) => d.serviceClass === "etrike");
    assert.deepEqual(etrike, [{ date: "2035-03-01", serviceClass: "etrike", km: 2.5, measuredCount: 1, unmeasuredCount: 1 }]);

    const scoped = await loadImpactDays(db, range, { kind: "municipality", municipality: "Pudtol" });
    assert.equal(scoped.some((d) => d.serviceClass === "etrike"), false);
    const own = await loadImpactDays(db, range, { kind: "municipality", municipality: "Luna" });
    assert.equal(own.find((d) => d.serviceClass === "etrike")?.km, 2.5);

    // The Manila date of the earliest started_at, not its UTC date.
    assert.equal(await loadEtrikeGpsKmFrom(db), "2000-01-02");

    const { default: app } = await import("../app");
    const server = app.listen(0);
    try {
      const { port } = server.address() as import("node:net").AddressInfo;
      const token = await signAccessToken({ sub: admin.id, email: admin.email, role: "admin" });
      const res = await fetch(`http://127.0.0.1:${port}/api/analytics/daily?startDate=2035-03-01&endDate=2035-03-01`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.dailyDistance[0].etrikeKm, 2.5);
      assert.equal(body.etrikeGpsKmFrom, "2000-01-02");
    } finally {
      server.close();
    }
  } finally {
    if (routeId !== null) await db.execute(sql`delete from etrike_duty_sessions where route_id = ${routeId}`);
    if (userIds.length) {
      await db.execute(sql`delete from driver_profiles where user_id in (${sql.join(userIds.map((u) => sql`${u}`), sql`, `)})`);
    }
    if (routeId !== null) await db.execute(sql`delete from loop_routes where id = ${routeId}`);
    for (const id of userIds) await db.execute(sql`delete from users where id = ${id}`);
  }
});

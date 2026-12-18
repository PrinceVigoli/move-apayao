import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Part 24 travelled distance against a real Postgres with the migrated schema
 * (0013). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * OSRM is a fake fetch answering with a committed fixture; no network. Every
 * test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const okFixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/osrm/match-ok.json", import.meta.url), "utf8")) as unknown;

const fakeOsrm = (body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const distance = await import("./trail-distance-db");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const createUser = async (role: string) => {
    const email = `distance-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role) values (${email}, ${role}) returning id`,
    );
    userIds.push(user!.id);
    return user!.id;
  };

  const T0 = new Date(Date.now() - 60 * 60_000);
  /** A completed trip whose driver sent the 14 fixture-shaped points, 15 s apart. */
  const completedTrip = async () => {
    const passengerId = await createUser("passenger");
    const driverId = await createUser("driver");
    const end = new Date(T0.getTime() + 13 * 15_000);
    const { rows: [trip] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status,
                         matched_at, accepted_at, started_at, completed_at)
      values (${passengerId}, ${driverId}, 18.2, 121.1, 18.2256, 121.1, 'completed',
              ${T0}, ${T0}, ${T0}, ${end})
      returning id`);
    for (let i = 0; i < 14; i++) {
      await db.execute(sql`
        insert into driver_location_points (driver_id, trip_id, captured_at, position, accuracy_m)
        values (${driverId}, ${trip!.id}, ${new Date(T0.getTime() + i * 15_000)},
                ST_SetSRID(ST_MakePoint(${121.1 + (i % 2) * 0.00004}, ${18.2 + i * 0.00197}), 4326), 8)`);
    }
    return { id: trip!.id, passengerId, driverId };
  };

  const tripRow = async (tripId: number) => {
    const { rows } = await db.execute<{
      travelled_km: number | null;
      travelled_km_source: string | null;
      travelled_polyline: string | null;
      travelled_km_computed_at: Date | null;
    }>(sql`select travelled_km, travelled_km_source, travelled_polyline, travelled_km_computed_at from trips where id = ${tripId}`);
    return rows[0]!;
  };

  const cleanup = async () => {
    if (userIds.length === 0) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from driver_location_points where driver_id in (${ids})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, distance, completedTrip, tripRow, cleanup };
}

test("completion stores the road-matched km, source and polyline; OSRM down falls back to GPS", { skip }, async () => {
  const h = await setup();
  try {
    const trip = await h.completedTrip();
    await h.distance.recordTripDistance(trip.id, { match: { osrmUrl: "http://osrm.test", fetch: fakeOsrm(okFixture()) } });
    let row = await h.tripRow(trip.id);
    assert.equal(row.travelled_km_source, "osrm_match");
    assert.ok(Math.abs(Number(row.travelled_km) - 2.9432) < 1e-9);
    assert.equal(row.travelled_polyline, "_{yua@_mj~eFolF_XolF~WolF_XolF~WolF_XolF~WolF_X");
    assert.ok(row.travelled_km_computed_at);

    // A later recompute without OSRM wins (it is newer) and clears the route.
    await h.distance.recordTripDistance(trip.id, { match: { osrmUrl: null } });
    row = await h.tripRow(trip.id);
    assert.equal(row.travelled_km_source, "gps");
    assert.ok(Math.abs(Number(row.travelled_km) - 2.847) < 0.002);
    assert.equal(row.travelled_polyline, null);
  } finally {
    await h.cleanup();
  }
});

test("an older computation never overwrites a newer one (rule 22)", { skip }, async () => {
  const h = await setup();
  try {
    const trip = await h.completedTrip();
    const newer = new Date();
    const older = new Date(newer.getTime() - 1000);
    assert.equal(
      await h.distance.writeTripDistance(trip.id, { distanceKm: 3, source: "osrm_match", matchedPolyline: "_ibE_ibE" }, newer),
      true,
    );
    assert.equal(
      await h.distance.writeTripDistance(trip.id, { distanceKm: 1, source: "gps", matchedPolyline: null }, older),
      false,
    );
    const row = await h.tripRow(trip.id);
    assert.equal(Number(row.travelled_km), 3);
    assert.equal(row.travelled_km_source, "osrm_match");
    assert.equal(row.travelled_polyline, "_ibE_ibE");
    assert.equal(new Date(row.travelled_km_computed_at!).getTime(), newer.getTime());
  } finally {
    await h.cleanup();
  }
});

test("the matched route is never written for a deleted passenger's trip, even by an in-flight computation", { skip }, async () => {
  const h = await setup();
  try {
    const trip = await h.completedTrip();
    const startedBeforeDeletion = new Date();
    await h.db.execute(h.sql`update users set deleted_at = now(), is_active = false where id = ${trip.passengerId}`);
    assert.equal(
      await h.distance.writeTripDistance(
        trip.id,
        { distanceKm: 2.9, source: "osrm_match", matchedPolyline: "_ibE_ibE" },
        startedBeforeDeletion,
      ),
      true,
    );
    const row = await h.tripRow(trip.id);
    assert.equal(Number(row.travelled_km), 2.9);
    assert.equal(row.travelled_polyline, null);
  } finally {
    await h.cleanup();
  }
});

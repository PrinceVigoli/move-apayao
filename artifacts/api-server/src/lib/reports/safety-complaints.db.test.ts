import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createTripKit, tripTestSkip as skip, type Account } from "../trip-test-kit";

/**
 * The words after a bad ride, from the app to the office: both rate routes
 * take them, and the safety report lists such a rating also with many stars
 * and no comment. The ratings are moved to October 2036, so no other fixture
 * is in the report. Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 17.65, lon: 121.4 };
const NEW_WORDS = ["Asked for more than the fare", "Not polite", "Left me at the wrong place"];
const RATED_AT = "2036-10-05T02:00:00Z";
const PROVINCE = { kind: "province" } as const;
const LUNA = { kind: "municipality", municipality: "Luna" } as const;

test("both rate routes take the new words, and the office sees every complaint", { skip }, async () => {
  const kit = await createTripKit(SPOT);
  const { db, sql, rows } = kit;
  const { manilaDateRange } = await import("../manila-time");
  const { loadSafetyReport } = await import("./safety");
  const run = randomUUID().slice(0, 8);
  const cleanup: (() => Promise<unknown>)[] = [];
  try {
    const driver = await kit.createDriver();
    const passenger = await kit.createUser("passenger");
    // The kit removes the rides, not their ratings.
    cleanup.push(() => db.execute(sql`delete from trip_ratings where rater_id in (${passenger.id}, ${driver.id})`));

    const completedRide = async () => {
      const { id } = await kit.createTrip("in_progress", driver, passenger);
      await db.execute(sql`update trips set status = 'completed', completed_at = now() where id = ${id}`);
      return id;
    };
    const rateRide = (id: number, who: Account, body: object) => kit.call("POST", `/trips/${id}/rate`, who.token, body);

    // One e-jeep departure of the same driver, with reservations that rode it.
    const stops = JSON.stringify([{ key: "a", name: "Plaza" }, { key: "b", name: "Gate" }]);
    const [route] = await rows<{ id: number }>(sql`insert into loop_routes (name) values (${`Words ${run}`}) returning id`);
    const [vehicle] = await rows<{ id: number }>(sql`
      insert into loop_vehicles (route_id, driver_id) values (${route!.id}, ${driver.id}) returning id`);
    const [service] = await rows<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`words-${run}`}, ${`Words loop ${run}`}, ${vehicle!.id}, 'EJ-W', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    const [departure] = await rows<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops,
                                   status, started_at, ended_at, driver_id)
      values (${service!.id}, ${vehicle!.id}, 'EJ-W', '2036-10-05', 'to_asc', '2036-10-05T00:00:00Z', '2036-10-05T00:30:00Z',
              ${stops}::jsonb, 'completed', '2036-10-05T00:01:00Z', '2036-10-05T00:35:00Z', ${driver.id})
      returning id`);
    cleanup.push(async () => {
      await db.execute(sql`delete from fixed_loop_reservation_ratings where passenger_id = ${passenger.id}`);
      await db.execute(sql`delete from fixed_loop_reservations where run_id = ${departure!.id}`);
      await db.execute(sql`delete from fixed_loop_runs where id = ${departure!.id}`);
      await db.execute(sql`delete from fixed_loop_services where id = ${service!.id}`);
      await db.execute(sql`delete from loop_vehicles where id = ${vehicle!.id}`);
      await db.execute(sql`delete from loop_routes where id = ${route!.id}`);
    });
    const reservation = async () => {
      const [row] = await rows<{ id: number }>(sql`
        insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
        values (${departure!.id}, ${passenger.id}, ${passenger.id}, ${randomUUID()}, 0, 1, 'completed') returning id`);
      return row!.id;
    };
    const rateEjeep = (id: number, body: object) => kit.call("POST", `/fixed-loop/reservations/${id}/rate`, passenger.token, body);

    // --- words nobody may send
    const ride = await completedRide();
    assert.equal((await rateRide(ride, passenger, { rating: 1, tags: ["Too slow"] })).status, 400, "an unknown word");
    assert.equal((await rateRide(ride, driver, { rating: 1, tags: ["Not polite"] })).status, 400, "a passenger's word from a driver");
    assert.equal((await rateEjeep(await reservation(), { rating: 1, tags: ["Too slow"] })).status, 400, "an unknown word");

    // --- c-trike rides
    const expected: string[] = [];
    const line = (reference: string, ratedBy: string, rating: number, tags: string[]) => [reference, ratedBy, rating, tags.join(", ")].join(" | ");
    for (const { who, listed, ...body } of [
      { who: "passenger", rating: 5, tags: NEW_WORDS, listed: true },
      { who: "passenger", rating: 4, tags: ["Easy pickup", "Unsafe driving"], listed: true },
      { who: "driver", rating: 5, tags: ["Unsafe behavior"], listed: true },
      { who: "passenger", rating: 2, tags: [], listed: true },
      { who: "passenger", rating: 5, tags: ["Polite"], comment: "Thank you", listed: true },
      { who: "passenger", rating: 3, tags: ["Safe driving", "Polite"], listed: false },
      { who: "passenger", rating: 5, tags: [], listed: false },
      { who: "driver", rating: 4, tags: ["Late pickup"], listed: false },
    ]) {
      const id = await completedRide();
      const res = await rateRide(id, who === "driver" ? driver : passenger, body);
      assert.equal(res.status, 201, JSON.stringify(body));
      assert.deepEqual(res.json.rating.tags, body.tags);
      if (listed) expected.push(line(`T-${id}`, who, body.rating, body.tags));
    }

    // --- e-jeep reservations
    for (const { listed, ...body } of [
      { rating: 5, tags: NEW_WORDS, listed: true },
      { rating: 4, tags: ["Clean vehicle"], listed: false },
    ]) {
      const id = await reservation();
      const res = await rateEjeep(id, body);
      assert.equal(res.status, 201, JSON.stringify(body));
      assert.deepEqual(res.json.rating.tags, body.tags);
      if (listed) expected.push(line(`EJ-${id}`, "passenger", body.rating, body.tags));
    }

    // --- the office's report
    await db.execute(sql`update trip_ratings set created_at = ${RATED_AT} where rater_id in (${passenger.id}, ${driver.id})`);
    await db.execute(sql`update fixed_loop_reservation_ratings set created_at = ${RATED_AT} where passenger_id = ${passenger.id}`);
    const load = (scope: typeof PROVINCE | typeof LUNA) =>
      loadSafetyReport(manilaDateRange("2036-10-01", "2036-10-31"), new Date("2036-11-01T00:00:00Z"), scope);
    const linesOf = (report: Awaited<ReturnType<typeof load>>) =>
      report.ratings.rows.map((r) => [r.reference, r.ratedBy, r.rating, r.tags].join(" | ")).sort();

    const province = await load(PROVINCE);
    assert.deepEqual(linesOf(province), [...expected].sort());
    assert.deepEqual(province.summary.ratings, { total: 6, lowRatings: 1, withComment: 1, trike: 5, ejeep: 1 });

    assert.deepEqual(linesOf(await load(LUNA)), [], "the driver is registered in no town");
    await db.execute(sql`update driver_profiles set municipality = 'Luna' where user_id = ${driver.id}`);
    assert.deepEqual(linesOf(await load(LUNA)), [...expected].sort());
  } finally {
    for (const step of cleanup) await step().catch(() => undefined);
    await kit.close();
  }
});

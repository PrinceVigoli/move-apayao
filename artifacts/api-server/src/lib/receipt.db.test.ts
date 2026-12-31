import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ejeepTestSkip, withEjeep, type Ejeep } from "./ejeep-test-kit";
import { ALL_STOPS } from "./fixtures/saved-loop";

/**
 * The receipt loaders (Part 20) against a real Postgres with PostGIS and the
 * migrated schema. Skipped unless TEST_DATABASE_URL points at a disposable
 * database. Cleans up every row it creates.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("trip receipt loader: owner and completed only, blank addresses after deletion still render", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { loadAccountEmail, loadTripReceipt } = await import("./receipt-db");

  const run = randomUUID().slice(0, 8);
  const cleanup: (() => Promise<unknown>)[] = [];
  const exec = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;

  try {
    const user = async (role: string, fullName: string, phone: string | null = null) => {
      const [u] = await exec<{ id: string }>(sql`
        insert into users (email, role, full_name, phone)
        values (${`receipt-${run}-${role}-${Math.random().toString(36).slice(2, 8)}@example.test`}, ${role}, ${fullName}, ${phone})
        returning id`);
      cleanup.unshift(() => db.execute(sql`delete from users where id = ${u!.id}`));
      return u!.id;
    };
    const passenger = await user("passenger", `Maria Santos ${run}`, "+639170000099");
    const other = await user("passenger", "Someone Else");
    const driver = await user("driver", "Juan Dela Cruz");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, capacity, service_class, plate_number)
      values (${driver}, 'e-trike', 4, 'etrike', ${`RC-${run}`})`);
    cleanup.unshift(() => db.execute(sql`delete from driver_profiles where user_id = ${driver}`));

    const trip = async (status: string, address: string | null) => {
      const [t] = await exec<{ id: number }>(sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon,
                           passenger_count, status, fare_amount, distance_km, vehicle_class, started_at, completed_at)
        values (${passenger}, ${driver}, 18.3012, 121.3712, ${address}, 18.2456, 121.4123,
                2, ${status}, 74, 3, 'etrike', '2033-08-01T00:05:00Z', '2033-08-01T00:25:00Z')
        returning id`);
      cleanup.unshift(() => db.execute(sql`delete from trips where id = ${t!.id}`));
      return t!.id;
    };
    const done = await trip("completed", "Rizal St, Luna");
    const blank = await trip("completed", null);
    const open = await trip("in_progress", "Rizal St, Luna");

    const ok = await loadTripReceipt(done, passenger);
    assert.ok(ok.ok);
    if (ok.ok) {
      assert.equal(ok.receipt.number, `MA-T-${String(done).padStart(6, "0")}`);
      assert.equal(ok.receipt.pickupLabel, "Rizal St, Luna");
      assert.equal(ok.receipt.pickupAtManila, "2033-08-01 08:05");
      assert.deepEqual(ok.receipt.driver, { name: "Juan C.", plate: `RC-${run}`, vehicleClass: "E-Trike" });
      assert.equal(ok.receipt.fare.total, 74);
      assert.ok(!JSON.stringify(ok.receipt).includes("+639170000099"));
    }

    // A ride priced with the driver's road to the pickup: 40 + (1.5 + 2) x 8 + 10 = 78.
    const legged = await trip("completed", "Rizal St, Luna");
    await db.execute(sql`
      update trips set distance_km = 2, pickup_leg_km = 1.5, pickup_leg_source = 'osrm', fare_amount = 78 where id = ${legged}`);
    const withLeg = await loadTripReceipt(legged, passenger);
    assert.ok(withLeg.ok);
    if (withLeg.ok) {
      assert.equal(withLeg.receipt.pickupKm, 1.5);
      assert.deepEqual(withLeg.receipt.fare.lines, [
        { label: "Base fare", amount: 40 },
        { label: "Driver to pickup", amount: 12 },
        { label: "Trip distance", amount: 16 },
        { label: "Extra passengers", amount: 10 },
      ]);
    }

    // Addresses blanked by account deletion: still a receipt, with the rounded point.
    const coarse = await loadTripReceipt(blank, passenger);
    assert.ok(coarse.ok);
    if (coarse.ok) assert.equal(coarse.receipt.pickupLabel, "18.3, 121.37");

    // A snapshot stored at completion wins over a later rename and plate change.
    const snap = await trip("completed", "Rizal St, Luna");
    await db.execute(sql`update trips set driver_name_snapshot = 'Pedro Reyes', plate_snapshot = 'OLD 111' where id = ${snap}`);
    await db.execute(sql`update users set full_name = 'Renamed Person' where id = ${driver}`);
    await db.execute(sql`update driver_profiles set plate_number = ${`NEW-${run}`} where user_id = ${driver}`);
    const kept = await loadTripReceipt(snap, passenger);
    assert.ok(kept.ok);
    if (kept.ok) assert.deepEqual(kept.receipt.driver, { name: "Pedro R.", plate: "OLD 111", vehicleClass: "E-Trike" });
    // A trip with no snapshot (completed before this existed) reads the current profile.
    const old = await loadTripReceipt(done, passenger);
    assert.ok(old.ok);
    if (old.ok) assert.deepEqual(old.receipt.driver, { name: "Renamed P.", plate: `NEW-${run}`, vehicleClass: "E-Trike" });

    assert.deepEqual(await loadTripReceipt(done, other), { ok: false, reason: "not_found" });
    assert.deepEqual(await loadTripReceipt(done, driver), { ok: false, reason: "not_found" });
    assert.deepEqual(await loadTripReceipt(open, passenger), { ok: false, reason: "not_completed" });
    assert.deepEqual(await loadTripReceipt(2_000_000_000, passenger), { ok: false, reason: "not_found" });
    assert.match((await loadAccountEmail(passenger)) ?? "", /@example\.test$/);
  } finally {
    for (const undo of cleanup) await undo().catch(() => undefined);
  }
});

// Release 2: a point on the road is named by the stops around it, also on the receipt and in the rating question.
test("e-jeep receipt and rating question: where the passenger really got on and off", { skip: ejeepTestSkip }, async (ctx) => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { loadReservationReceipt } = await import("./receipt-db");
  const tell = "Anywhere (passenger tells the driver)";
  for (const pinned of [ALL_STOPS, undefined]) {
    await withEjeep(ctx, { pinned }, async (t) => {
      /** A finished ride with this booking, as its receipt and as the title of the rating question. */
      const ride = async (pickup: object, dropoff: object) => {
        const user = await t.passenger();
        const booked = await t.book(user, await t.trip(), { pickup, dropoff });
        assert.equal(booked.status, 201, JSON.stringify(booked.json));
        const { id } = booked.json.reservation;
        await t.db.execute(t.sql`update fixed_loop_reservations set status = 'completed' where id = ${id}`);
        const receipt = await loadReservationReceipt(id, user.id);
        assert.ok(receipt.ok);
        const { json: { item } } = await t.call("GET", "/passenger/pending-rating", user);
        assert.deepEqual([item.kind, item.id], ["reservation", id]);
        return [receipt.receipt.boardingStop, receipt.receipt.dropoffStop, item.title];
      };
      const spot = (eastM: number, northM: number) => ({ kind: "spot", ...t.at(eastM, northM) });
      const stop = (index: number) => ({ kind: "stop", index });
      assert.deepEqual(await ride(stop(0), stop(2)), [
        "Pudtol Public Market", "Luna NHS", "E-jeep: Pudtol Public Market to Luna NHS",
      ]);
      assert.deepEqual(await ride(stop(1), { kind: "tell_driver" }), ["Dagupan Gym", tell, "E-jeep: got on at Dagupan Gym"]);
      // Without pins at the gym and the school nobody knows that the point is between them.
      const from = pinned ? "Between Dagupan Gym and Luna NHS" : "Before Apayao Provincial Capitol";
      assert.deepEqual(await ride(spot(500, 3500), spot(7700, 5100)), [
        from,
        "Between Apayao Provincial Capitol and Apayao State College",
        `E-jeep: ${from} to between Apayao Provincial Capitol and Apayao State College`,
      ]);
    });
  }
});

/** The buttons of the driver and of the office. */
async function buttons(t: Ejeep) {
  const admin = await t.createUser("admin");
  const press = async (user: typeof admin, path: string, body: object) => {
    const { status, json } = await t.call("POST", path, user, body);
    assert.ok([200, 201].includes(status), JSON.stringify(json));
  };
  return {
    /** A passenger who has booked to Luna NHS and gets on at the first stop. */
    getOn: async (run: number) => {
      const user = await t.passenger();
      const booked = await t.book(user, run, { dropoff: { kind: "stop", index: 2 } });
      assert.equal(booked.status, 201, JSON.stringify(booked.json));
      const { id } = booked.json.reservation;
      await press(t.driver, `/fixed-loop/reservations/${id}/check-in`, { action: "board" });
      return { user, id };
    },
    getOff: (run: number, reservationId: number) => press(t.driver, `/fixed-loop/runs/${run}/hops`, { tapId: randomUUID(), kind: "off", reservationId }),
    start: (run: number) => press(t.driver, `/fixed-loop/runs/${run}/control`, { action: "start" }),
    finish: (run: number) => press(t.driver, `/fixed-loop/runs/${run}/control`, { action: "finish", confirmAlighted: true }),
    cannotGoOn: (run: number) => press(admin, `/admin/fixed-loop/runs/${run}/end`, { how: "cannot_go_on", reason: "broken" }),
    cancel: (run: number) => press(admin, "/admin/fixed-loop/cancel", { runIds: [run], reason: "weather" }),
  };
}

test("no rating question when an e-jeep trip ends on the way: never about that trip, and for two hours about no other ride", { skip: ejeepTestSkip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { getOn, start, cannotGoOn } = await buttons(t);
    const run = await t.trip({ status: "boarding", departsInMin: -1 });
    const { user } = await getOn(run);
    const asked = async () => (await t.call("GET", "/passenger/pending-rating", user)).json.item;
    const endedAgo = (minutes: number) => t.db.execute(t.sql`update fixed_loop_runs set ended_at = ${new Date(Date.now() - minutes * 60_000).toISOString()} where id = ${run}`);
    // The trike that brought this passenger to the stop is not rated yet.
    const [trike] = await t.rows<{ id: number }>(t.sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, passenger_count, status, vehicle_class, completed_at)
      values (${user.id}, ${(await t.newDriver("ctrike")).id}, 18.3012, 121.3712, 18.2456, 121.4123, 1, 'completed', 'ctrike', now()) returning id`);
    try {
      await start(run);
      await cannotGoOn(run);
      assert.equal(await asked(), null, "at once");
      await endedAgo(119);
      assert.equal(await asked(), null, "119 minutes later");
      await endedAgo(121);
      const { kind, id } = await asked();
      assert.deepEqual([kind, id], ["trip", trike!.id]);
    } finally {
      await t.db.execute(t.sql`delete from trips where id = ${trike!.id}`);
    }
    assert.equal(await asked(), null, "the e-jeep trip itself");
  });
});

test("the receipt of an e-jeep trip that ended on the way says so only to who was still on board", { skip: ejeepTestSkip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { loadReservationReceipt } = await import("./receipt-db");
    const { getOn, getOff, start, finish, cannotGoOn, cancel } = await buttons(t);
    const stops = async ({ user, id }: Awaited<ReturnType<typeof getOn>>) => {
      const receipt = await loadReservationReceipt(id, user.id);
      assert.ok(receipt.ok);
      return [receipt.receipt.boardingStop, receipt.receipt.dropoffStop];
    };
    const run = await t.trip({ status: "boarding", departsInMin: -1 });
    const [anna, ben] = [await getOn(run), await getOn(run)];
    await start(run);
    await getOff(run, anna.id);
    await cannotGoOn(run);
    assert.deepEqual(await stops(anna), ["Pudtol Public Market", "Luna NHS"]);
    assert.deepEqual(await stops(ben), ["Pudtol Public Market", "Trip ended on the way"]);

    // This one never left, and Clara had got off again before the office cancelled it.
    const next = await t.trip({ status: "boarding", departsInMin: 5 });
    const clara = await getOn(next);
    await getOff(next, clara.id);
    await cancel(next);
    assert.deepEqual(await stops(clara), ["Pudtol Public Market", "Luna NHS"]);

    const arrived = await t.trip({ status: "boarding", departsInMin: -1 });
    const dan = await getOn(arrived);
    await start(arrived);
    await finish(arrived);
    assert.deepEqual(await stops(dan), ["Pudtol Public Market", "Luna NHS"]);
  });
});

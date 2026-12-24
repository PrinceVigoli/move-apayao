import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 23 cancellation against a real Postgres with the migrated schema
 * (0012). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const PICKUP = { lat: 18.2, lon: 121.1 };

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const sweeper = await import("./trip-sweeper");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  const createUser = async (role: string) => {
    const email = `cancel-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role) values (${email}, ${role}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  /** An on-shift driver whose phone position is `metersNorth` of the pickup, `ageSeconds` old. */
  const createDriver = async (metersNorth = 20, ageSeconds = 5) => {
    const driver = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available,
                                   current_lat, current_lon, last_location_at)
      values (${driver.id}, 'e-trike', 'ctrike', 'approved', true, false,
              ${PICKUP.lat + metersNorth / 111_195}, ${PICKUP.lon}, now() - make_interval(secs => ${ageSeconds}))`);
    return driver;
  };

  /** A trip in `status` for a fresh passenger; `arrivedSecondsAgo` sets arrived_at. */
  const trip = async (status: string, driverId: string | null, arrivedSecondsAgo = 0) => {
    const passenger = await createUser("passenger");
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status,
                         matched_at, offer_expires_at, accepted_at, arrived_at)
      values (${passenger.id}, ${driverId}, ${PICKUP.lat}, ${PICKUP.lon}, ${PICKUP.lat + 0.01}, ${PICKUP.lon}, ${status},
              case when ${driverId}::uuid is null then null else now() end,
              case when ${status} = 'matched' then now() + interval '30 seconds' else null end,
              case when ${status} in ('accepted', 'arrived') then now() else null end,
              case when ${status} = 'arrived' then now() - make_interval(secs => ${arrivedSecondsAgo}) else null end)
      returning id`);
    return { id: row!.id, passenger };
  };

  const tripRow = async (tripId: number) => {
    const { rows } = await db.execute<{
      status: string;
      cancelled_by_role: string | null;
      cancel_stage: string | null;
      cancel_reason_code: string | null;
    }>(sql`select status, cancelled_by_role, cancel_stage, cancel_reason_code from trips where id = ${tripId}`);
    return rows[0]!;
  };

  const profile = async (driverId: string) => {
    const { rows } = await db.execute<{ is_on_shift: boolean }>(
      sql`select is_on_shift from driver_profiles where user_id = ${driverId}`,
    );
    return rows[0]!;
  };

  const cleanup = async () => {
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    const tripIds = sql`select id from trips where passenger_id in (${ids}) or driver_id in (${ids})`;
    await db.execute(sql`delete from incident_reports where trip_id in (${tripIds}) or reporter_id in (${ids})`);
    await db.execute(sql`delete from trip_offer_attempts where trip_id in (${tripIds}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, sweeper, createUser, createDriver, trip, tripRow, profile, cleanup };
}

async function withApi<T>(
  fn: (call: (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any }>) => Promise<T>,
): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (method: string, path: string, token: string, body?: unknown) => {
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

const cid = () => `cancel-${randomUUID()}`;

test("passenger cancel records role and stage; a same-actor replay is 200; the driver sees no blame or details", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      const body = { reason: "driver_not_moving", details: "He has not moved at all", clientRequestId: cid() };
      const first = await call("POST", `/trips/${id}/cancel`, passenger.token, body);
      assert.equal(first.status, 200);
      assert.equal(first.json.trip.cancelDetails, "He has not moved at all", "the canceller sees their own details");
      const replay = await call("POST", `/trips/${id}/cancel`, passenger.token, body);
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);

      const seen = await call("GET", `/trips/${id}`, driver.token);
      assert.equal(seen.json.trip.cancelDetails, null);
      assert.equal(seen.json.trip.cancelReasonCode, null);
      assert.equal(seen.json.trip.cancelReasonLabel, "The passenger cancelled the trip");
      // The driver can't cancel what the passenger already cancelled.
      const late = await call("POST", `/trips/${id}/cancel`, driver.token, { reason: "other", details: "late tap", clientRequestId: cid() });
      assert.equal(late.status, 409);
    });
    assert.deepEqual(await t.tripRow(id), {
      status: "cancelled",
      cancelled_by_role: "passenger",
      cancel_stage: "accepted",
      cancel_reason_code: "driver_not_moving",
    });
  } finally {
    await t.cleanup();
  }
});

test("a reason outside the actor's set or stage is 400; a driver can't cancel an offer (409)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const offerDriver = await t.createDriver();
    const requested = await t.trip("requested", null);
    const offered = await t.trip("matched", offerDriver.id);
    const accepted = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      const wrongStage = await call("POST", `/trips/${requested.id}/cancel`, requested.passenger.token, {
        reason: "driver_not_moving",
        clientRequestId: cid(),
      });
      assert.equal(wrongStage.status, 400);
      const wrongActor = await call("POST", `/trips/${accepted.id}/cancel`, driver.token, {
        reason: "changed_mind",
        clientRequestId: cid(),
      });
      assert.equal(wrongActor.status, 400);
      const otherNoDetails = await call("POST", `/trips/${accepted.id}/cancel`, driver.token, {
        reason: "other",
        clientRequestId: cid(),
      });
      assert.equal(otherNoDetails.status, 400);
      const onOffer = await call("POST", `/trips/${offered.id}/cancel`, offerDriver.token, { reason: "vehicle_problem", clientRequestId: cid() });
      assert.equal(onOffer.status, 409);
      // An old build (no clientRequestId) still cancels with its old list.
      const legacy = await call("POST", `/trips/${requested.id}/cancel`, requested.passenger.token, { reason: "driver_emergency" });
      assert.equal(legacy.status, 200);
    });
    assert.equal((await t.tripRow(requested.id)).cancel_reason_code, "other");
    assert.equal((await t.tripRow(accepted.id)).status, "accepted");
  } finally {
    await t.cleanup();
  }
});

test("cancel racing accept: exactly one wins, the losing cancel gets 409 (rule 1)", { skip }, async () => {
  const t = await setup();
  try {
    await withApi(async (call) => {
      for (let round = 0; round < 6; round++) {
        const driver = await t.createDriver();
        const { id, passenger } = await t.trip("matched", driver.id);
        const [cancel, accept] = await Promise.all([
          call("POST", `/trips/${id}/cancel`, passenger.token, { reason: "waited_too_long_for_match", clientRequestId: cid() }),
          call("POST", `/trips/${id}/accept`, driver.token),
        ]);
        const row = await t.tripRow(id);
        if (row.status === "cancelled") {
          assert.equal(cancel.status, 200, `round ${round}`);
          assert.notEqual(accept.status, 200, `round ${round}`);
          assert.equal(row.cancel_stage, "matched");
        } else {
          assert.equal(row.status, "accepted", `round ${round}`);
          assert.equal(accept.status, 200, `round ${round}`);
          assert.equal(cancel.status, 409, `round ${round}: never a silent success`);
        }
      }
    });
  } finally {
    await t.cleanup();
  }
});

type Call = Parameters<Parameters<typeof withApi>[0]>[0];
type Offer = { status: string; driver: string | null };

/**
 * The passenger (or `by`) cancels while a first driver has the offer. The
 * cancel has read the trip and waits for that driver's lock; then the trip
 * changes to `offers[0]`, and so on, each time the cancel waits again.
 */
async function cancelWhileOffersChange(t: Awaited<ReturnType<typeof setup>>, call: Call, offers: Offer[], by?: { token: string }) {
  const { withDriverLock } = await import("./driver-lock");
  const first = (await t.createDriver()).id;
  const { id, passenger } = await t.trip("matched", first);
  const holders = [first, ...offers.slice(0, -1).map((offer) => offer.driver!)];
  let answer: Awaited<ReturnType<Call>> | undefined;
  let cancel: Promise<unknown> | undefined;
  const cancelWaitsFor = async (driverId: string) => {
    while (!answer) {
      const { rows } = await t.db.execute(t.sql`select 1 from pg_locks where locktype = 'advisory' and not granted
        and objid::bigint = hashtext(${`driver:${driverId}`})::bigint & 4294967295`);
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  // The last driver's lock is taken first, so all are held before the cancel starts.
  const change = (n: number): Promise<void> =>
    t.db.transaction(async (trx) => {
      await withDriverLock(trx, holders[n]!);
      if (n > 0) await change(n - 1);
      else {
        cancel = call("POST", `/trips/${id}/cancel`, (by ?? passenger).token, {
          reason: by ? "admin_other" : "changed_mind", details: "Asked by phone", clientRequestId: cid(),
        }).then((a) => (answer = a));
      }
      await cancelWaitsFor(holders[n]!);
      await trx.execute(t.sql`update trips set status = ${offers[n]!.status}, driver_id = ${offers[n]!.driver} where id = ${id}`);
    });
  await change(offers.length - 1);
  await cancel;
  return { answer: answer!, trip: await t.tripRow(id) };
}

test("a passenger's cancel goes through when only the offer changed meanwhile", { skip }, async () => {
  const t = await setup();
  try {
    await withApi(async (call) => {
      const next = (await t.createDriver()).id;
      const last = (await t.createDriver()).id;
      const cases: [string, Offer[]][] = [
        ["the offer ran out", [{ status: "requested", driver: null }]],
        ["the next driver was asked", [{ status: "matched", driver: next }]],
        ["it changed twice", [{ status: "matched", driver: last }, { status: "requested", driver: null }]],
      ];
      for (const [what, offers] of cases) {
        const { answer, trip } = await cancelWhileOffersChange(t, call, offers);
        assert.equal(answer.status, 200, `${what}: ${JSON.stringify(answer.json)}`);
        assert.deepEqual(trip, {
          status: "cancelled", cancelled_by_role: "passenger", cancel_stage: offers.at(-1)!.status, cancel_reason_code: "changed_mind",
        }, what);
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("a cancel is not tried again after an accept, nor a third time, nor for the office", { skip }, async () => {
  const t = await setup();
  try {
    await withApi(async (call) => {
      const drivers: string[] = [];
      while (drivers.length < 5) drivers.push((await t.createDriver()).id);
      const cases: [string, Offer[], { token: string }?][] = [
        ["the next driver accepted", [{ status: "matched", driver: drivers[0]! }, { status: "accepted", driver: drivers[0]! }]],
        ["a third change", drivers.slice(1, 4).map((driver) => ({ status: "matched", driver }))],
        ["the office", [{ status: "matched", driver: drivers[4]! }], await t.createUser("admin")],
      ];
      for (const [what, offers, by] of cases) {
        const { answer, trip } = await cancelWhileOffersChange(t, call, offers, by);
        assert.deepEqual([answer.status, answer.json.code], [409, "TRIP_CHANGED"], what);
        assert.equal(trip.status, offers.at(-1)!.status, `${what}: the ride goes on`);
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("vehicle_problem ends the driver's shift; unsafe_passenger files a high safety_report", { skip }, async () => {
  const t = await setup();
  try {
    const driverA = await t.createDriver();
    const driverB = await t.createDriver();
    const vehicle = await t.trip("accepted", driverA.id);
    const unsafe = await t.trip("arrived", driverB.id, 30);
    await withApi(async (call) => {
      const off = await call("POST", `/trips/${vehicle.id}/cancel`, driverA.token, { reason: "vehicle_problem", clientRequestId: cid() });
      assert.equal(off.status, 200);
      assert.equal(off.json.driverOffline, true);
      assert.equal(off.json.notice, "You're offline. Go online when you're ready.");
      const report = await call("POST", `/trips/${unsafe.id}/cancel`, driverB.token, { reason: "unsafe_passenger", clientRequestId: cid() });
      assert.equal(report.status, 200);
      assert.equal(report.json.driverOffline, false);
      const seen = await call("GET", `/trips/${unsafe.id}`, unsafe.passenger.token);
      assert.equal(seen.json.trip.cancelReasonCode, null);
      assert.equal(seen.json.trip.cancelReasonLabel, "Your driver cancelled the trip");
    });
    assert.equal((await t.profile(driverA.id)).is_on_shift, false);
    assert.equal((await t.profile(driverB.id)).is_on_shift, true);
    const { rows } = await t.db.execute<{ type: string; severity: string; reporter_id: string }>(
      t.sql`select type, severity, reporter_id from incident_reports where trip_id = ${unsafe.id}`,
    );
    assert.deepEqual(rows, [{ type: "safety_report", severity: "high", reporter_id: driverB.id }]);
  } finally {
    await t.cleanup();
  }
});

test("safety_concern files an incident only with a driver assigned; a retried safety cancel files no second one (m3, m5)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const early = await t.trip("requested", null);
    const assigned = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      // An old build (no clientRequestId) before accept: the reason is kept, no incident.
      const legacy = await call("POST", `/trips/${early.id}/cancel`, early.passenger.token, { reason: "safety_concern" });
      assert.equal(legacy.status, 200);
      const body = { reason: "safety_concern", clientRequestId: cid() };
      assert.equal((await call("POST", `/trips/${assigned.id}/cancel`, assigned.passenger.token, body)).status, 200);
      const retry = await call("POST", `/trips/${assigned.id}/cancel`, assigned.passenger.token, body);
      assert.equal(retry.status, 200);
      assert.equal(retry.json.idempotentReplay, true);
    });
    assert.equal((await t.tripRow(early.id)).cancel_reason_code, "safety_concern");
    const count = async (tripId: number) =>
      (await t.db.execute<{ n: number }>(t.sql`select count(*)::int as n from incident_reports where trip_id = ${tripId}`)).rows[0]!.n;
    assert.equal(await count(early.id), 0);
    assert.equal(await count(assigned.id), 1);
  } finally {
    await t.cleanup();
  }
});

test("passenger_no_show: 409 with the remaining wait before 5:00, 409 when far, 200 at the pickup after 5:00", { skip }, async () => {
  const t = await setup();
  try {
    const near = await t.createDriver(30);
    const far = await t.createDriver(400);
    const early = await t.trip("arrived", near.id, 4 * 60);
    await withApi(async (call) => {
      const wait = await call("POST", `/trips/${early.id}/cancel`, near.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(wait.status, 409);
      assert.equal(wait.json.code, "NO_SHOW_WAIT");
      assert.ok(wait.json.remainingSeconds > 0 && wait.json.remainingSeconds <= 60, String(wait.json.remainingSeconds));

      const away = await t.trip("arrived", far.id, 6 * 60);
      const tooFar = await call("POST", `/trips/${away.id}/cancel`, far.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(tooFar.status, 409);
      assert.equal(tooFar.json.code, "NO_SHOW_TOO_FAR");

      await t.db.execute(t.sql`update trips set arrived_at = now() - interval '6 minutes' where id = ${early.id}`);
      const ok = await call("POST", `/trips/${early.id}/cancel`, near.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(ok.status, 200);
      const seen = await call("GET", `/trips/${early.id}`, early.passenger.token);
      assert.equal(seen.json.trip.cancelReasonLabel, "Your driver waited 5 minutes at the pickup and cancelled the trip.");
    });
    assert.equal((await t.tripRow(early.id)).cancelled_by_role, "driver");
  } finally {
    await t.cleanup();
  }
});

test("passenger_no_show is refused (409 NO_SHOW_LOCATION_MOCKED) and audited when the phone sent a fake-GPS fix", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver(20);
    const waiting = await t.trip("arrived", driver.id, 6 * 60);
    // A mocked fix 30 s ago, at the pickup: the live position looks perfect.
    await t.db.execute(t.sql`
      insert into driver_location_points (driver_id, captured_at, position, is_mocked)
      values (${driver.id}, now() - interval '30 seconds',
              ST_SetSRID(ST_MakePoint(${PICKUP.lon}, ${PICKUP.lat}), 4326), true)`);
    await withApi(async (call) => {
      const refused = await call("POST", `/trips/${waiting.id}/cancel`, driver.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(refused.status, 409);
      assert.equal(refused.json.code, "NO_SHOW_LOCATION_MOCKED");
    });
    assert.equal((await t.tripRow(waiting.id)).status, "arrived");
    const { rows } = await t.db.execute<{ action: string; metadata: { tripId: number } }>(
      t.sql`select action, metadata from audit_logs where actor_user_id = ${driver.id}`,
    );
    assert.deepEqual(rows, [{ action: "trip.no_show_refused_mock_location", metadata: { tripId: waiting.id } }]);

    // A phone clock set back: the mocked fix claims 10 minutes old but just arrived. Still refused.
    await t.db.execute(t.sql`update driver_location_points set captured_at = now() - interval '10 minutes' where driver_id = ${driver.id}`);
    await withApi(async (call) => {
      const skewed = await call("POST", `/trips/${waiting.id}/cancel`, driver.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(skewed.status, 409);
      assert.equal(skewed.json.code, "NO_SHOW_LOCATION_MOCKED");
    });

    // A mocked fix captured and received before the freshness window no longer blocks.
    await t.db.execute(t.sql`
      update driver_location_points set captured_at = now() - interval '3 minutes', received_at = now() - interval '3 minutes'
      where driver_id = ${driver.id}`);
    await withApi(async (call) => {
      const ok = await call("POST", `/trips/${waiting.id}/cancel`, driver.token, { reason: "passenger_no_show", clientRequestId: cid() });
      assert.equal(ok.status, 200);
    });
  } finally {
    await t.cleanup();
  }
});

test("the sweeper cancels as system: no_driver_found, or offer_timeouts_exhausted after offers", { skip }, async () => {
  const t = await setup();
  try {
    const never = await t.trip("requested", null);
    const offered = await t.trip("requested", null);
    const driver = await t.createDriver();
    await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode, outcome) values (${offered.id}, ${driver.id}, 'nearest', 'expired')`);
    // Declined offers alone don't make it "timeouts exhausted" (review m7).
    const declined = await t.trip("requested", null);
    await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode, outcome) values (${declined.id}, ${driver.id}, 'nearest', 'declined')`);
    // Three offers ran out: the count must be keyed on this trip's id, not on
    // the offer rows' own ids (the Task 57 subquery bound "id" to the wrong table).
    const exhausted = await t.trip("requested", null);
    for (let i = 0; i < 3; i++) {
      const other = await t.createDriver();
      await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode, outcome) values (${exhausted.id}, ${other.id}, 'nearest', 'expired')`);
    }
    await t.db.execute(
      t.sql`update trips set created_at = now() - interval '6 minutes' where id in (${never.id}, ${offered.id}, ${declined.id}, ${exhausted.id})`,
    );
    const fresh = await t.trip("requested", null);
    const expired = await t.sweeper.expireUnmatchedTrips([never.id, offered.id, declined.id, exhausted.id, fresh.id]);
    assert.deepEqual(expired.sort(), [never.id, offered.id, declined.id, exhausted.id].sort());
    assert.equal((await t.tripRow(exhausted.id)).cancel_reason_code, "offer_timeouts_exhausted");
    assert.equal((await t.tripRow(declined.id)).cancel_reason_code, "no_driver_found");
    assert.deepEqual(await t.tripRow(never.id), {
      status: "cancelled",
      cancelled_by_role: "system",
      cancel_stage: "requested",
      cancel_reason_code: "no_driver_found",
    });
    assert.equal((await t.tripRow(offered.id)).cancel_reason_code, "offer_timeouts_exhausted");
    assert.equal((await t.tripRow(fresh.id)).status, "requested");
  } finally {
    await t.cleanup();
  }
});

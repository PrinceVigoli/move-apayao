import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Dispatch and walk-up races (A1, A2, A3, A5, C11) against a real Postgres
 * with PostGIS and the migrated schema. Skipped unless TEST_DATABASE_URL
 * points at a disposable database. Redis is not needed: these tests drive
 * the match commit and the release path directly (the Redis claim in front
 * of them is a fast-path filter, not the authority).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const SPOT = { lat: 18.2, lon: 121.1 };

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  // Names this file's own connections, so a lock check can leave out the test files running next to it.
  process.env.PGAPPNAME = `dispatch-test-${process.pid}`;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const dispatch = await import("./dispatch");
  const walkUps = await import("./walk-up-db");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const terminalIds: number[] = [];

  const createUser = async (role: string) => {
    const email = `dispatch-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role) values (${email}, ${role}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const createDriver = async (serviceClass: "ctrike" | "etrike" = "ctrike") => {
    const driver = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available,
                                   current_lat, current_lon, last_location_at)
      values (${driver.id}, 'e-trike', ${serviceClass}, 'approved', true, true,
              ${SPOT.lat}, ${SPOT.lon}, now())`);
    await db.execute(sql`
      insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${driver.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    return driver;
  };

  const terminal = async () => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into trike_terminals (name, position)
      values (${`Dispatch terminal ${run}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326))
      returning id`);
    terminalIds.push(row!.id);
    return row!.id;
  };

  const queue = async (terminalId: number, driverId: string, serviceClass = "ctrike") => {
    await db.execute(sql`
      insert into trike_terminal_queue (terminal_id, driver_id, service_class)
      values (${terminalId}, ${driverId}, ${serviceClass})`);
  };

  /** A requested trip for a fresh passenger (one active trip per passenger). */
  const requestedTrip = async (terminalId: number | null = null) => {
    const passenger = await createUser("passenger");
    const { rows: [trip] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, terminal_id)
      values (${passenger.id}, ${SPOT.lat}, ${SPOT.lon}, ${SPOT.lat + 0.01}, ${SPOT.lon}, 'requested', ${terminalId})
      returning id`);
    return trip!.id;
  };

  const tripRow = async (tripId: number) => {
    const { rows } = await db.execute<{ status: string; driver_id: string | null }>(
      sql`select status, driver_id from trips where id = ${tripId}`,
    );
    return rows[0]!;
  };

  const expireOffer = async (tripId: number) => {
    await db.execute(sql`update trips set offer_expires_at = now() - interval '1 second' where id = ${tripId}`);
  };

  const queueEntry = async (driverId: string) => {
    const { rows } = await db.execute<{ left_at: Date | null; leave_reason: string | null; consecutive_expired_offers: number }>(
      sql`select left_at, leave_reason, consecutive_expired_offers from trike_terminal_queue
          where driver_id = ${driverId} order by id desc limit 1`,
    );
    return rows[0] ?? null;
  };

  const cleanup = async () => {
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from trip_offer_attempts where driver_id in (${ids})
                         or trip_id in (select id from trips where passenger_id in (${ids}) or driver_id in (${ids}))`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from walk_up_trips where driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    if (terminalIds.length > 0) {
      const tids = sql.join(terminalIds.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from trike_terminal_queue where terminal_id in (${tids})`);
      await db.execute(sql`delete from trike_terminals where id in (${tids})`);
    }
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from subscriptions where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return {
    db,
    sql,
    dispatch,
    walkUps,
    createUser,
    createDriver,
    terminal,
    queue,
    requestedTrip,
    tripRow,
    expireOffer,
    queueEntry,
    cleanup,
  };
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
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-move-app": "trike-driver",
      },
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

const terminalTarget = (driverId: string) => ({
  driverId,
  ttlMs: 30_000,
  mode: "terminal" as const,
  serviceClass: "ctrike",
});

test("no new offer once a trip's 5-minute search window is over (the sweeper cancels it)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const [late, inTime] = [await t.requestedTrip(), await t.requestedTrip()];
    await t.db.execute(t.sql`update trips set created_at = now() - interval '5 minutes 1 second' where id = ${late}`);
    await t.db.execute(t.sql`update trips set created_at = now() - interval '4 minutes 50 seconds' where id = ${inTime}`);
    const nearest = { ...terminalTarget(driver.id), mode: "nearest" as const, ttlMs: 30_000 };
    assert.equal((await t.dispatch.commitOffer(late, nearest, null, null)).kind, "trip_changed");
    assert.deepEqual(await t.tripRow(late), { status: "requested", driver_id: null });
    // Just inside the window the offer still gets its full TTL.
    const offered = await t.dispatch.commitOffer(inTime, nearest, null, null);
    assert.equal(offered.kind, "matched");
    if (offered.kind === "matched") {
      assert.equal(offered.trip.offerExpiresAt!.getTime() - offered.trip.matchedAt!.getTime(), 30_000);
    }
  } finally {
    await t.cleanup();
  }
});

test("two concurrent matches for one driver → exactly one trip in matched, other requested (A1)", { skip }, async () => {
  const t = await setup();
  try {
    for (let round = 0; round < 5; round++) {
      const driver = await t.createDriver();
      const [tripA, tripB] = [await t.requestedTrip(), await t.requestedTrip()];
      const results = await Promise.all([
        t.dispatch.commitOffer(tripA, { ...terminalTarget(driver.id), mode: "nearest" }, null, null),
        t.dispatch.commitOffer(tripB, { ...terminalTarget(driver.id), mode: "nearest" }, null, null),
      ]);
      assert.deepEqual(results.map((r) => r.kind).sort(), ["driver_busy", "matched"], `round ${round}`);
      const rows = [await t.tripRow(tripA), await t.tripRow(tripB)];
      assert.deepEqual(rows.map((r) => r.status).sort(), ["matched", "requested"]);
      assert.equal(rows.filter((r) => r.driver_id === driver.id).length, 1);
    }
  } finally {
    await t.cleanup();
  }
});

test("concurrent match and walk-up start never both active (A5)", { skip }, async () => {
  const t = await setup();
  try {
    for (let round = 0; round < 8; round++) {
      const driver = await t.createDriver();
      const tripId = await t.requestedTrip();
      const [offer, walkUp] = await Promise.all([
        t.dispatch.commitOffer(tripId, terminalTarget(driver.id), null, null),
        t.walkUps.startWalkUp(driver.id, { passengerCount: 2, clientRequestId: `walkup-${randomUUID()}` }),
      ]);
      if (walkUp.kind === "started") await walkUp.after();
      const trip = await t.tripRow(tripId);
      const open = await t.walkUps.loadOpenWalkUp(driver.id);
      const tripActive = trip.driver_id === driver.id && trip.status !== "requested";
      assert.ok(!(tripActive && open), `round ${round}: trip ${trip.status} and an open walk-up (${offer.kind})`);
      // Whichever came first, the walk-up starts: a waiting offer is released (A5).
      assert.equal(walkUp.kind, "started", `round ${round}`);
      assert.equal(trip.status, "requested");
    }
  } finally {
    await t.cleanup();
  }
});

test("walk-up start refuses a driver who accepted a ride (409)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const tripId = await t.requestedTrip();
    assert.equal((await t.dispatch.commitOffer(tripId, terminalTarget(driver.id), null, null)).kind, "matched");
    await t.db.execute(t.sql`update trips set status = 'accepted', accepted_at = now() where id = ${tripId}`);
    await withApi(async (call) => {
      const res = await call("POST", "/drivers/walk-up-trips", driver.token, {
        passengerCount: 1,
        clientRequestId: "walkup-accepted-1",
      });
      assert.equal(res.status, 409);
    });
    assert.equal(await t.walkUps.loadOpenWalkUp(driver.id), null);
  } finally {
    await t.cleanup();
  }
});

test("walk-up: retried start replays, complete twice returns the same row, queue closes with walk_up", { skip }, async () => {
  const t = await setup();
  try {
    const terminalId = await t.terminal();
    const driver = await t.createDriver();
    await t.queue(terminalId, driver.id);
    await withApi(async (call) => {
      const body = { passengerCount: 3, clientRequestId: `walkup-${randomUUID()}` };
      const [a, b] = await Promise.all([
        call("POST", "/drivers/walk-up-trips", driver.token, body),
        call("POST", "/drivers/walk-up-trips", driver.token, body),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 201]);
      assert.equal(a.json.walkUp.id, b.json.walkUp.id);
      assert.equal(a.json.walkUp.terminalId, terminalId);
      assert.equal((await t.queueEntry(driver.id))!.leave_reason, "walk_up");

      const second = await call("POST", "/drivers/walk-up-trips", driver.token, {
        passengerCount: 1,
        clientRequestId: `walkup-${randomUUID()}`,
      });
      assert.equal(second.status, 409, "a second open walk-up is refused");

      const id = a.json.walkUp.id;
      const [c1, c2] = await Promise.all([
        call("POST", `/drivers/walk-up-trips/${id}/complete`, driver.token, { fare: 45 }),
        call("POST", `/drivers/walk-up-trips/${id}/complete`, driver.token, { fare: 45 }),
      ]);
      assert.deepEqual([c1.status, c2.status], [200, 200]);
      assert.deepEqual(c1.json.walkUp.id, c2.json.walkUp.id);
      assert.equal(c1.json.walkUp.status, "completed");
      assert.equal(c1.json.walkUp.fare, 45);
      assert.equal(c1.json.walkUp.distanceSource, "no_gps");

      const cancel = await call("POST", `/drivers/walk-up-trips/${id}/cancel`, driver.token);
      assert.equal(cancel.status, 409, "a completed walk-up cannot be cancelled");
      const current = await call("GET", "/drivers/walk-up-trips/current", driver.token);
      assert.equal(current.json.walkUp, null);
    });
  } finally {
    await t.cleanup();
  }
});

test("walk-up: a replayed complete waits for the GPS distance the winner is still recording", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const started = await t.walkUps.startWalkUp(driver.id, {
      passengerCount: 2,
      clientRequestId: `walkup-${randomUUID()}`,
    });
    assert.equal(started.kind, "started");
    if (started.kind !== "started") return;
    await started.after();
    const id = started.walkUp.id;

    // Hold the trail table so the winner stalls after its commit, before it
    // writes distance_source: the window a concurrent retry used to read.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = t.db.transaction(async (trx) => {
      await trx.execute(t.sql`lock table driver_location_points in access exclusive mode`);
      locked();
      await released;
    });
    await isLocked;

    // Only this file's connections: other test files use the same table and wait behind the holder too.
    const lockWaiters = async () => {
      const { rows } = await t.db.execute<{ n: number }>(t.sql`
        select count(*)::int as n from pg_locks l join pg_stat_activity a using (pid)
        where l.relation = 'driver_location_points'::regclass and not l.granted
          and a.application_name = ${process.env.PGAPPNAME!}`);
      return rows[0]!.n;
    };
    const until = async (check: () => Promise<boolean>, what: string) => {
      for (let i = 0; i < 200; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`timed out waiting for ${what}`);
    };

    await withApi(async (call) => {
      try {
        const winner = call("POST", `/drivers/walk-up-trips/${id}/complete`, driver.token, { fare: 30 });
        await until(async () => (await lockWaiters()) >= 1, "the winner to stall on the trail");
        const { rows } = await t.db.execute<{ status: string; distance_source: string | null }>(
          t.sql`select status, distance_source from walk_up_trips where id = ${id}`,
        );
        assert.equal(rows[0]!.status, "completed", "the winner committed");
        assert.equal(rows[0]!.distance_source, null, "the winner has not recorded the distance yet");

        let retrySettled = false;
        const retry = call("POST", `/drivers/walk-up-trips/${id}/complete`, driver.token, { fare: 30 }).finally(() => {
          retrySettled = true;
        });
        // Either the retry answers at once (the bug) or it waits behind the trail too.
        await until(async () => retrySettled || (await lockWaiters()) >= 2, "the retry to answer or wait");
        release();
        await holder;

        const [w, r] = await Promise.all([winner, retry]);
        assert.deepEqual([w.status, r.status], [200, 200]);
        assert.equal(r.json.idempotentReplay, true);
        assert.equal(r.json.walkUp.id, w.json.walkUp.id);
        assert.equal(w.json.walkUp.distanceSource, "no_gps");
        assert.equal(r.json.walkUp.distanceSource, "no_gps", "the replay returns the row with its distance");
      } finally {
        release();
        await holder.catch(() => undefined);
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("decline releases a terminal offer, keeps the place, and never re-offers that driver (A2, A3, C11)", { skip }, async () => {
  const t = await setup();
  try {
    const terminalId = await t.terminal();
    const driver = await t.createDriver();
    await t.queue(terminalId, driver.id);
    const tripId = await t.requestedTrip(terminalId);
    assert.equal((await t.dispatch.commitOffer(tripId, terminalTarget(driver.id), null, null)).kind, "matched");

    await withApi(async (call) => {
      const res = await call("POST", `/trips/${tripId}/decline`, driver.token, { reason: "too_far" });
      assert.equal(res.status, 200);
    });
    assert.equal((await t.tripRow(tripId)).status, "requested");
    const entry = await t.queueEntry(driver.id);
    assert.equal(entry!.left_at, null, "a decline keeps the place");
    const { rows } = await t.db.execute<{ outcome: string }>(
      t.sql`select outcome from trip_offer_attempts where trip_id = ${tripId} and driver_id = ${driver.id}`,
    );
    assert.equal(rows[0]!.outcome, "declined");

    // The attempt row makes a second offer to the same driver impossible.
    const again = await t.dispatch.commitOffer(tripId, terminalTarget(driver.id), null, null);
    assert.equal(again.kind, "driver_busy");
    assert.equal((await t.tripRow(tripId)).status, "requested");
  } finally {
    await t.cleanup();
  }
});

test("three consecutive expired offers remove the driver with offer_timeout (C11)", { skip }, async () => {
  const t = await setup();
  try {
    const terminalId = await t.terminal();
    const driver = await t.createDriver();
    await t.queue(terminalId, driver.id);
    for (let i = 1; i <= 3; i++) {
      const tripId = await t.requestedTrip(terminalId);
      assert.equal((await t.dispatch.commitOffer(tripId, terminalTarget(driver.id), null, null)).kind, "matched");
      // Not yet expired: the release refuses (a racing accept would win).
      assert.equal(await t.db.transaction((trx) => t.dispatch.rematchTrip(trx, tripId, driver.id, "expired")), null);
      await t.expireOffer(tripId);
      const rematch = await t.db.transaction((trx) => t.dispatch.rematchTrip(trx, tripId, driver.id, "expired"));
      assert.ok(rematch);
      await rematch.after();
      const entry = await t.queueEntry(driver.id);
      if (i < 3) {
        assert.equal(entry!.left_at, null, `still queued after ${i} expiries`);
        assert.equal(entry!.consecutive_expired_offers, i);
      } else {
        assert.equal(entry!.leave_reason, "offer_timeout");
      }
    }
  } finally {
    await t.cleanup();
  }
});

test("accepting a terminal offer closes the queue entry with accepted; a nearest offer with trip", { skip }, async () => {
  const t = await setup();
  try {
    const terminalId = await t.terminal();
    const [viaQueue, viaNearest] = [await t.createDriver(), await t.createDriver()];
    await t.queue(terminalId, viaQueue.id);
    await t.queue(terminalId, viaNearest.id);
    const tripA = await t.requestedTrip(terminalId);
    const tripB = await t.requestedTrip(null);
    await t.dispatch.commitOffer(tripA, terminalTarget(viaQueue.id), null, null);
    await t.dispatch.commitOffer(tripB, { ...terminalTarget(viaNearest.id), mode: "nearest", ttlMs: 30_000 }, null, null);
    await withApi(async (call) => {
      assert.equal((await call("POST", `/trips/${tripA}/accept`, viaQueue.token)).status, 200);
      assert.equal((await call("POST", `/trips/${tripB}/accept`, viaNearest.token)).status, 200);
    });
    assert.equal((await t.queueEntry(viaQueue.id))!.leave_reason, "accepted");
    assert.equal((await t.queueEntry(viaNearest.id))!.leave_reason, "trip");
  } finally {
    await t.cleanup();
  }
});

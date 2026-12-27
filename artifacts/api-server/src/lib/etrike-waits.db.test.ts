import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { EtrikeError } from "./etrike-waits-db";
import { byPhone, pause, watchPushes } from "./push-test-kit";

/**
 * E-trike waits (spec §5.5, contract §2-§3) against a real Postgres with the
 * migrated schema (0031). Skipped unless TEST_DATABASE_URL points at a
 * disposable database. Route fixtures are plain SQL, so no Google call is
 * possible. Every test uses its own passengers and removes the rows it made.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const waits = await import("./etrike-waits-db");

  /** Runs a tagged SQL statement and returns its rows. */
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const { rows } = await db.execute(dsql(strings, ...values));
    return rows as T[];
  };

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const routeIds: number[] = [];
  const serviceIds: number[] = [];

  const createUser = async (role: "passenger" | "driver") => {
    const [row] = await sql<{ id: string }>`
      insert into users (email, role) values (${`wait-${run}-${randomUUID().slice(0, 8)}@example.test`}, ${role}) returning id`;
    userIds.push(row!.id);
    return { id: row!.id };
  };

  const createRoute = async (o: { service?: "etrike" | null; isActive?: boolean } = {}) => {
    const [row] = await sql<{ id: number }>`
      insert into loop_routes (name, service, is_active)
      values (${`Wait test ${run}`}, ${o.service === undefined ? "etrike" : o.service}, ${o.isActive ?? true}) returning id`;
    routeIds.push(row!.id);
    return row!.id;
  };

  const createStop = async (routeId: number, sequence: number, isActive = true) => {
    const [row] = await sql<{ id: number }>`
      insert into loop_stops (route_id, name, sequence, lat, lon, is_active)
      values (${routeId}, ${`Stop ${sequence}`}, ${sequence}, ${18.2 + sequence * 0.001}, 121.1, ${isActive}) returning id`;
    return row!.id;
  };

  /** An active e-trike route with stops 1 and 2 active and stop 3 retired. */
  const createRouteWithStops = async () => {
    const routeId = await createRoute();
    return { routeId, s1: await createStop(routeId, 1), s2: await createStop(routeId, 2), s3: await createStop(routeId, 3, false) };
  };

  const waitRow = async (id: number) => {
    const [row] = await sql<{ status: string; ended_reason: string | null; ended_at: Date | null; served_by_driver_id: string | null;
      at_expiry: boolean }>`
      select status, ended_reason, ended_at, served_by_driver_id, ended_at = expires_at as at_expiry from etrike_waits where id = ${id}`;
    return row!;
  };

  /** Moves every waiting row of the passenger 1 second past its expiry, without sweeping it. */
  const backdate = (passengerId: string) =>
    sql`update etrike_waits set expires_at = now() - interval '1 second' where passenger_id = ${passengerId} and status = 'waiting'`;

  const cleanup = async () => {
    if (routeIds.length) {
      const ids = dsql.join(routeIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from etrike_waits where route_id in (${ids})`);
    }
    if (serviceIds.length) {
      const ids = dsql.join(serviceIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from fixed_loop_reservations where run_id in (select id from fixed_loop_runs where service_id in (${ids}))`);
      await db.execute(dsql`delete from fixed_loop_runs where service_id in (${ids})`);
      await db.execute(dsql`delete from fixed_loop_services where id in (${ids})`);
    }
    if (userIds.length) {
      const ids = dsql.join(userIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from trips where passenger_id in (${ids})`);
      await db.execute(dsql`delete from loop_vehicles where driver_id in (${ids})`);
    }
    if (routeIds.length) {
      const ids = dsql.join(routeIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from loop_stops where route_id in (${ids})`);
      await db.execute(dsql`delete from loop_routes where id in (${ids})`);
    }
    if (userIds.length) {
      const ids = dsql.join(userIds.map((id) => dsql`${id}`), dsql`, `);
      await db.execute(dsql`delete from users where id in (${ids})`);
    }
  };

  return { db, sql, run, serviceIds, createUser, createRoute, createStop, createRouteWithStops, waitRow, backdate, cleanup, ...waits };
}

test("create, replay, conflict, cancel and current", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1, s2 } = await t.createRouteWithStops();
    const p = await t.createUser("passenger");
    const other = await t.createUser("passenger");
    assert.equal(await t.currentEtrikeWait(p.id), null);

    const a = await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0001" });
    assert.equal(a.created, true);
    assert.equal(a.wait.status, "waiting");
    assert.equal(a.wait.routeId, routeId);
    assert.equal(a.wait.stopId, s1);
    assert.equal(a.wait.endedAt, null);
    assert.equal(a.wait.endedReason, null);
    assert.equal(Date.parse(a.wait.expiresAt) - Date.parse(a.wait.createdAt), 20 * 60 * 1000);
    assert.deepEqual(await t.currentEtrikeWait(p.id), a.wait);

    const replay = await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0001" });
    assert.equal(replay.created, false);
    assert.deepEqual(replay.wait, a.wait);
    await assert.rejects(
      t.createEtrikeWait(p.id, { routeId, stopId: s2, clientRequestId: "wait-0002" }),
      (e: EtrikeError) => e.status === 409 && e.code === "ALREADY_WAITING" && e.message === "You are already waiting for an e-trike."
        && (e.extra!.wait as { id: number }).id === a.wait.id,
    );

    await assert.rejects(t.cancelEtrikeWait(other.id, a.wait.id), (e: EtrikeError) => e.status === 404);
    await assert.rejects(t.cancelEtrikeWait(p.id, 2_000_000_000), (e: EtrikeError) => e.status === 404);
    const c = await t.cancelEtrikeWait(p.id, a.wait.id);
    assert.equal(c.status, "cancelled");
    assert.equal(c.endedReason, "passenger_cancelled");
    assert.ok(c.endedAt);
    assert.deepEqual(await t.cancelEtrikeWait(p.id, a.wait.id), c);
    assert.deepEqual(await t.currentEtrikeWait(p.id), c); // ended under 2 minutes ago

    // A replay after the wait ended still returns that wait, whatever its status.
    const ended = await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0001" });
    assert.equal(ended.created, false);
    assert.deepEqual(ended.wait, c);

    // Older than 2 minutes: nothing current.
    await t.sql`update etrike_waits set ended_at = now() - interval '121 seconds' where id = ${a.wait.id}`;
    assert.equal(await t.currentEtrikeWait(p.id), null);
  } finally {
    await t.cleanup();
  }
});

test("racing waits: one 201, one ALREADY_WAITING", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1 } = await t.createRouteWithStops();
    const p = await t.createUser("passenger");
    const r = await Promise.allSettled([1, 2, 3, 4].map((i) =>
      t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: `race-000${i}` })));
    const fulfilled = r.filter((x): x is PromiseFulfilledResult<Awaited<ReturnType<typeof t.createEtrikeWait>>> => x.status === "fulfilled");
    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0]!.value.created, true);
    const rejected = r.filter((x): x is PromiseRejectedResult => x.status === "rejected");
    assert.ok(rejected.every((x) => x.reason.status === 409 && x.reason.code === "ALREADY_WAITING"
      && x.reason.extra.wait.id === fulfilled[0]!.value.wait.id), String(rejected.map((x) => x.reason)));

    // The same clientRequestId racing itself: one insert, the rest replay it.
    const q = await t.createUser("passenger");
    const same = await Promise.all([1, 2, 3].map(() => t.createEtrikeWait(q.id, { routeId, stopId: s1, clientRequestId: "same-0001" })));
    assert.equal(same.filter((x) => x.created).length, 1);
    assert.ok(same.every((x) => x.wait.id === same[0]!.wait.id));
  } finally {
    await t.cleanup();
  }
});

test("a retry replays the wait its first request committed between the retry's two checks", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1 } = await t.createRouteWithStops();
    const p = await t.createUser("passenger");
    const { sql: dsql } = await import("drizzle-orm");
    let retry: ReturnType<typeof t.createEtrikeWait> | undefined;
    let firstId = 0;
    // The retry runs its clientRequestId check, then blocks on its active-trip query (trips is locked)
    // before it looks for a live wait. The first request commits in that window. The lock is held
    // for milliseconds, only until the retry is seen waiting.
    await t.db.transaction(async (trx) => {
      await trx.execute(dsql`lock table trips in access exclusive mode`);
      retry = t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "late-0001" });
      retry.catch(() => undefined);
      let blocked = false;
      for (let i = 0; i < 400 && !blocked; i++) {
        const [w] = await t.sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and query like 'select "id" from "trips"%'`;
        blocked = w!.n > 0;
        if (!blocked) await new Promise((r) => setTimeout(r, 5));
      }
      assert.ok(blocked, "the retry reached its active-trip query");
      const [row] = await t.sql<{ id: number }>`
        insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, expires_at)
        values (${routeId}, ${s1}, ${p.id}, 'late-0001', 'waiting', now() + interval '20 minutes') returning id`;
      firstId = row!.id;
    });
    const replay = await retry!;
    assert.equal(replay.created, false);
    assert.equal(replay.wait.id, firstId);
    assert.equal(replay.wait.status, "waiting");
  } finally {
    await t.cleanup();
  }
});

test("an expired-but-unswept wait never blocks or counts", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1 } = await t.createRouteWithStops();
    const p = await t.createUser("passenger");
    const first = await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0001" });
    assert.deepEqual((await t.waitingCountsByStop([routeId])).get(s1), { all: 1, atSpots: 0 });
    await t.backdate(p.id);

    assert.equal((await t.waitingCountsByStop([routeId])).get(s1), undefined);
    assert.equal((await t.etrikeWaitStats(routeId, "2033-08-01")).stops.find((s) => s.stopId === s1)!.waitingNow, 0);
    const second = await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0003" });
    assert.equal(second.created, true);
    const [old] = await t.sql`
      select id, status, ended_reason, ended_at = expires_at as at_expiry from etrike_waits
      where passenger_id = ${p.id} and status <> 'waiting'`;
    assert.deepEqual(old, { id: first.wait.id, status: "expired", ended_reason: "expired", at_expiry: true });

    // currentEtrikeWait and cancel also expire a stale row first instead of returning or cancelling it.
    await t.backdate(p.id);
    assert.equal((await t.currentEtrikeWait(p.id))?.status, "expired");
    const cancelled = await t.cancelEtrikeWait(p.id, second.wait.id);
    assert.equal(cancelled.status, "expired");
    assert.equal(cancelled.endedReason, "expired");
  } finally {
    await t.cleanup();
  }
});

test("active trip, inactive route and retired stop are refused", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1, s3 } = await t.createRouteWithStops();

    // A c-trike trip in PASSENGER_ACTIVE blocks; a finished one does not.
    const busy = await t.createUser("passenger");
    await t.sql`
      insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status)
      values (${busy.id}, 18.2, 121.1, 18.21, 121.1, 'completed')`;
    await t.sql`
      insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status)
      values (${busy.id}, 18.2, 121.1, 18.21, 121.1, 'accepted')`;
    await assert.rejects(
      t.createEtrikeWait(busy.id, { routeId, stopId: s1, clientRequestId: "wait-0001" }),
      (e: EtrikeError) => e.status === 409 && e.code === "ACTIVE_TRIP"
        && e.message === "Finish or cancel your c-trike ride before waiting for an e-trike.",
    );

    const p = await t.createUser("passenger");
    const inactive = await t.createRoute({ isActive: false });
    const inactiveStop = await t.createStop(inactive, 1);
    await assert.rejects(t.createEtrikeWait(p.id, { routeId: inactive, stopId: inactiveStop, clientRequestId: "wait-0001" }),
      (e: EtrikeError) => e.status === 404 && e.message === "Route not found");
    const legacy = await t.createRoute({ service: null });
    const legacyStop = await t.createStop(legacy, 1);
    await assert.rejects(t.createEtrikeWait(p.id, { routeId: legacy, stopId: legacyStop, clientRequestId: "wait-0002" }),
      (e: EtrikeError) => e.status === 404 && e.message === "Route not found");
    await assert.rejects(t.createEtrikeWait(p.id, { routeId, stopId: s3, clientRequestId: "wait-0003" }),
      (e: EtrikeError) => e.status === 404 && e.code === "STOP_NOT_FOUND" && e.message === "Stop not found");
    // A stop of another route is not a stop of this one.
    await assert.rejects(t.createEtrikeWait(p.id, { routeId, stopId: inactiveStop, clientRequestId: "wait-0004" }),
      (e: EtrikeError) => e.status === 404 && e.code === "STOP_NOT_FOUND");
    assert.equal((await t.sql`select 1 from etrike_waits where passenger_id = ${p.id}`).length, 0);

    // A confirmed e-jeep reservation alone does not block a wait.
    const driver = await t.createUser("driver");
    const [vehicle] = await t.sql<{ id: number }>`
      insert into loop_vehicles (route_id, driver_id, status) values (${legacy}, ${driver.id}, 'off_duty') returning id`;
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const [service] = await t.sql<{ id: number }>`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`wait-${t.run}`}, ${`Wait ${t.run}`}, ${vehicle!.id}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`;
    t.serviceIds.push(service!.id);
    const [jeepRun] = await t.sql<{ id: number }>`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops)
      values (${service!.id}, ${vehicle!.id}, 'EJ-1', '2033-08-01', 'to_asc', '2033-08-01T00:00:00Z', '2033-08-01T01:00:00Z',
              ${stops}::jsonb) returning id`;
    const rider = await t.createUser("passenger");
    await t.sql`
      insert into fixed_loop_reservations (run_id, passenger_id, booked_by_id, request_id, pickup_index, dropoff_index, status)
      values (${jeepRun!.id}, ${rider.id}, ${rider.id}, ${`wait-${t.run}`}, 0, 1, 'confirmed')`;
    assert.equal((await t.createEtrikeWait(rider.id, { routeId, stopId: s1, clientRequestId: "wait-0005" })).created, true);
  } finally {
    await t.cleanup();
  }
});

test("serving, ending and the sweeper", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1, s2 } = await t.createRouteWithStops();
    const driver = await t.createUser("driver");
    const wait = async (stopId: number) => {
      const p = await t.createUser("passenger");
      return { passengerId: p.id, ...(await t.createEtrikeWait(p.id, { routeId, stopId, clientRequestId: "wait-0001" })).wait };
    };

    // Serving marks only live waiting rows at that stop.
    const a = await wait(s1);
    const b = await wait(s1);
    const stale = await wait(s1);
    await t.backdate(stale.passengerId);
    const atS2 = await wait(s2);
    const cancelled = await wait(s1);
    await t.cancelEtrikeWait(cancelled.passengerId, cancelled.id);
    assert.equal(await t.serveWaitsAtStop(s1, driver.id), 2);
    for (const w of [a, b]) {
      const row = await t.waitRow(w.id);
      assert.equal(row.status, "served");
      assert.equal(row.ended_reason, "served");
      assert.ok(row.ended_at);
      assert.equal(row.served_by_driver_id, driver.id);
    }
    assert.equal((await t.waitRow(stale.id)).status, "waiting");
    assert.equal((await t.waitRow(atS2.id)).status, "waiting");
    assert.equal((await t.waitRow(cancelled.id)).ended_reason, "passenger_cancelled");
    assert.equal(await t.serveWaitsAtStop(s1, driver.id), 0);
    assert.equal((await t.currentEtrikeWait(a.passengerId))?.status, "served");

    // Ending by stop, by route and by passenger.
    assert.equal(await t.db.transaction((trx) => t.endWaits(trx, { stopIds: [] }, "stop_retired")), 0);
    assert.equal(await t.db.transaction((trx) => t.endWaits(trx, { stopIds: [s2] }, "stop_retired")), 1);
    assert.deepEqual(
      { ...(await t.waitRow(atS2.id)), ended_at: undefined },
      { status: "cancelled", ended_reason: "stop_retired", ended_at: undefined, served_by_driver_id: null, at_expiry: false },
    );
    const c = await wait(s2);
    const d = await wait(s1);
    assert.equal(await t.db.transaction((trx) => t.endWaits(trx, { passengerId: c.passengerId }, "account_deleted")), 1);
    assert.equal((await t.waitRow(c.id)).ended_reason, "account_deleted");
    assert.equal((await t.waitRow(d.id)).status, "waiting");
    assert.equal(await t.db.transaction((trx) => t.endWaits(trx, { routeId }, "route_inactive")), 1);
    assert.equal((await t.waitRow(d.id)).ended_reason, "route_inactive");
    assert.equal((await t.waitRow(stale.id)).status, "waiting"); // stale rows are left to expiry

    // The sweeper expires stale rows at their expiry time and counts them.
    const stale2 = await wait(s2);
    await t.backdate(stale2.passengerId);
    assert.equal(await t.expireEtrikeWaits({ passengerId: stale2.passengerId }), 1);
    assert.ok((await t.expireEtrikeWaits()) >= 1);
    for (const w of [stale, stale2]) {
      const row = await t.waitRow(w.id);
      assert.deepEqual([row.status, row.ended_reason, row.at_expiry], ["expired", "expired", true]);
    }
    assert.equal(await t.expireEtrikeWaits({ passengerId: stale.passengerId }), 0);
  } finally {
    await t.cleanup();
  }
});

test("a wait that an e-trike or the time ends is told once, on the phone; every other end is silent", { skip }, async () => {
  const t = await setup();
  const phones = await watchPushes();
  try {
    const { routeId, s1, s2 } = await t.createRouteWithStops();
    const driver = await t.createUser("driver");
    const wait = async (stopId: number, clientRequestId = "wait-0001") => {
      const p = await t.createUser("passenger");
      const to = await phones.phoneOf(p.id);
      return { passengerId: p.id, to, id: (await t.createEtrikeWait(p.id, { routeId, stopId, clientRequestId })).wait.id };
    };
    /** Everything Expo gets: no name, and nothing about the place. A phone without signal gets it for ten minutes, or an hour. */
    const push = ({ to, id }: { to: string; id: number }, status: string, title: string, body: string) =>
      ({ to, sound: "default", priority: "high", title, body, data: { type: "etrike_wait", routeId, waitId: id, status }, ttl: status === "served" ? 600 : 3600 });
    const next = "Not on board? Open the app to wait for the next one.";

    // At a stop.
    const [a, b, atS2] = [await wait(s1), await wait(s1), await wait(s2)];
    const both = await Promise.all([t.serveWaitsAtStop(s1, driver.id), t.serveWaitsAtStop(s1, driver.id)]);
    assert.equal(both[0] + both[1], 2, "two positions at once end each wait once");
    assert.deepEqual(await phones.next(2), [a, b].sort(byPhone).map((w) => push(w, "served", "An e-trike reached your stop", next)));
    // At a spot before stop 2.
    const spot = { lat: 18.2015, lon: 121.1 };
    await t.sql`update etrike_waits set spot_lat = ${spot.lat}, spot_lon = ${spot.lon} where id = ${atS2.id}`;
    assert.equal(await t.serveSpotsNear([s2], spot, driver.id), 1);
    assert.deepEqual(await phones.next(1), [push(atS2, "served", "An e-trike reached your spot", next)]);
    assert.equal(await t.serveWaitsAtStop(s1, driver.id) + await t.serveSpotsNear([s2], spot, driver.id), 0);

    // After 20 minutes, with the app closed; two servers sweep at once.
    const [c, d] = [await wait(s1), await wait(s2)];
    for (const w of [c, d]) await t.backdate(w.passengerId);
    const swept = await Promise.all([t.expireEtrikeWaits(), t.expireEtrikeWaits()]);
    assert.ok(swept[0] + swept[1] >= 2);
    assert.deepEqual(await phones.next(2), [c, d].sort(byPhone)
      .map((w) => push(w, "expired", "Your wait ended after 20 minutes", "Still waiting? Open the app to wait again.")));
    await t.expireEtrikeWaits();
    // The server was down: a wait that ended two hours ago is closed without a word.
    const old = await wait(s1);
    await t.sql`update etrike_waits set created_at = now() - interval '140 minutes', expires_at = now() - interval '2 hours' where id = ${old.id}`;
    assert.equal(await t.expireEtrikeWaits({ passengerId: old.passengerId }), 1);
    assert.equal((await t.waitRow(old.id)).status, "expired");
    assert.deepEqual(await phones.next(0), []);
    // It was down for 50 minutes: a phone without signal gets this only until the hour after the end is over.
    const late = await wait(s1);
    // Half a minute off the whole one: the clocks of the database and of this process differ a little.
    await t.sql`update etrike_waits set created_at = now() - interval '70 minutes 30 seconds', expires_at = now() - interval '50 minutes 30 seconds' where id = ${late.id}`;
    assert.equal(await t.expireEtrikeWaits({ passengerId: late.passengerId }), 1);
    assert.deepEqual(await phones.next(1), [{ ...push(late, "expired", "Your wait ended after 20 minutes", "Still waiting? Open the app to wait again."), ttl: 600 }]);

    // The app asks before the timer: Home and My rides show only a wait that goes on, so this end is told too, once.
    const [asks, cancels, waitsAgain] = [await wait(s1), await wait(s1), await wait(s1)];
    for (const w of [asks, cancels, waitsAgain]) await t.backdate(w.passengerId);
    assert.equal((await t.currentEtrikeWait(asks.passengerId))?.status, "expired");
    assert.deepEqual(await phones.next(1), [push(asks, "expired", "Your wait ended after 20 minutes", "Still waiting? Open the app to wait again.")]);
    assert.equal((await t.currentEtrikeWait(asks.passengerId))?.status, "expired");
    // Who cancels, or waits again, is looking at the page: no word.
    assert.equal((await t.cancelEtrikeWait(cancels.passengerId, cancels.id)).status, "expired");
    assert.equal((await t.createEtrikeWait(waitsAgain.passengerId, { routeId, stopId: s1, clientRequestId: "wait-0002" })).created, true);
    assert.equal((await t.waitRow(waitsAgain.id)).status, "expired");
    const gone = await wait(s2);
    assert.equal((await t.cancelEtrikeWait(gone.passengerId, gone.id)).status, "cancelled");
    assert.equal(await t.db.transaction((trx) => t.endWaits(trx, { routeId }, "route_inactive")), 1);
    assert.deepEqual(await phones.next(0), []);
  } finally {
    phones.stop();
    await t.cleanup();
  }
});

test("a push that hangs or fails holds up neither the driver's position nor the timer", { skip }, async (ctx) => {
  const t = await setup();
  const phones = await watchPushes({ silent: true });
  try {
    const { routeId, s1 } = await t.createRouteWithStops();
    const driver = await t.createUser("driver");
    const wait = async () => {
      const p = await t.createUser("passenger");
      await phones.phoneOf(p.id);
      await t.createEtrikeWait(p.id, { routeId, stopId: s1, clientRequestId: "wait-0001" });
      return p.id;
    };
    const atOnce = <T>(work: Promise<T>) => Promise.race([work, pause(5_000).then(() => "waited for Expo")]);
    await wait();
    assert.equal(await atOnce(t.serveWaitsAtStop(s1, driver.id)), 1);
    const late = await wait();
    await t.backdate(late);
    assert.equal(await atOnce(t.expireEtrikeWaits({ passengerId: late })), 1);
    assert.equal((await phones.next(2)).length, 2);

    // The phones cannot be read: a line in the log, no more.
    await wait();
    ctx.mock.method(t.db, "select", () => { throw new Error("no database"); });
    assert.equal(await t.serveWaitsAtStop(s1, driver.id), 1);
    await pause(50);
    ctx.mock.restoreAll();
    assert.deepEqual(await phones.next(0), []);
  } finally {
    ctx.mock.restoreAll();
    phones.stop();
    await t.cleanup();
  }
});

test("stats bucket by Manila day", { skip }, async () => {
  const t = await setup();
  try {
    const { routeId, s1, s2, s3 } = await t.createRouteWithStops();
    const s4 = await t.createStop(routeId, 4, false); // retired, no waits: left out
    const p = await t.createUser("passenger");
    const insert = (stopId: number, createdAt: string, status: string, endedReason: string) => t.sql`
      insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, created_at, expires_at, ended_at, ended_reason)
      values (${routeId}, ${stopId}, ${p.id}, ${randomUUID()}, ${status}, ${createdAt}::timestamptz,
              ${createdAt}::timestamptz + interval '20 minutes', ${createdAt}::timestamptz + interval '5 minutes', ${endedReason})`;
    await insert(s1, "2033-07-31T15:59:59Z", "served", "served"); // 2033-07-31 in Manila
    await insert(s1, "2033-07-31T16:00:00Z", "served", "served"); // first instant of 2033-08-01
    await insert(s1, "2033-08-01T15:59:00Z", "expired", "expired");
    await insert(s2, "2033-08-01T10:00:00Z", "cancelled", "passenger_cancelled");
    await insert(s3, "2033-08-01T11:00:00Z", "cancelled", "stop_retired");
    await insert(s1, "2033-08-01T16:00:00Z", "served", "served"); // 2033-08-02
    const live = await t.createUser("passenger");
    await t.createEtrikeWait(live.id, { routeId, stopId: s2, clientRequestId: "wait-0001" });

    const day = await t.etrikeWaitStats(routeId, "2033-08-01");
    assert.deepEqual(day, {
      routeId,
      date: "2033-08-01",
      stops: [
        { stopId: s1, name: "Stop 1", waitingNow: 0, waits: 2, served: 1, expired: 1, cancelled: 0 },
        { stopId: s2, name: "Stop 2", waitingNow: 1, waits: 1, served: 0, expired: 0, cancelled: 1 },
        { stopId: s3, name: "Stop 3", waitingNow: 0, waits: 1, served: 0, expired: 0, cancelled: 1 },
      ],
    });
    const next = await t.etrikeWaitStats(routeId, "2033-08-02");
    assert.deepEqual(next.stops.map((s) => [s.stopId, s.waits, s.served]), [[s1, 1, 1], [s2, 0, 0]]);
    assert.ok(!next.stops.some((s) => s.stopId === s4));
  } finally {
    await t.cleanup();
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 15 pre-shift checks against a real Postgres with the migrated schema
 * (0019). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const ITEMS = ["rested", "well", "no_alcohol", "licence", "brakes_lights", "tyres", "battery", "no_warnings"];
const allYes = () => Object.fromEntries(ITEMS.map((id) => [id, true]));

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  const createUser = async (role: string, municipality: string | null = null) => {
    const email = `shift-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality, full_name) values (${email}, ${role}, ${municipality}, ${`Driver ${run}`}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const createDriver = async (municipality: string | null = "Luna") => {
    const user = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, 'c-trike', 'ctrike', 'approved', ${municipality}, 'LIC', 'PLATE')`);
    return user;
  };

  const profile = async (userId: string) => {
    const { rows: [row] } = await db.execute<{
      is_on_shift: boolean;
      is_available: boolean;
      shift_check_date: string | null;
    }>(
      sql`select is_on_shift, is_available, shift_check_date::text as shift_check_date from driver_profiles where user_id = ${userId}`,
    );
    return row!;
  };

  /** The dispatch-side rule (C2 / M3) for one driver, evaluated by the DB. */
  const checkValid = async (userId: string) => {
    const { shiftCheckStillValid } = await import("./driver-eligibility");
    const { driverProfilesTable } = await import("@workspace/db");
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select({ valid: shiftCheckStillValid })
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, userId));
    return row!.valid;
  };

  const today = async () => {
    const { rows: [row] } = await db.execute<{ d: string }>(sql`select ((now() at time zone 'Asia/Manila')::date)::text as d`);
    return row!.d;
  };

  const checkCount = async (userId: string) => {
    const { rows: [row] } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from driver_shift_checks where driver_id = ${userId}`,
    );
    return row!.n;
  };

  const cleanup = async () => {
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from driver_shift_checks where driver_id in (${ids})`);
    await db.execute(sql`delete from walk_up_trips where driver_id in (${ids})`);
    await db.execute(sql`delete from trip_offer_attempts where driver_id in (${ids})
      or trip_id in (select id from trips where passenger_id in (${ids}))`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, run, createUser, createDriver, profile, checkValid, today, checkCount, cleanup };
}

type Call = (
  method: string,
  path: string,
  token: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<{ status: number; json: any }>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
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

const TRIKE = { "x-move-app": "trike-driver" };

test("go-online from a new app is refused without today's pass and allowed with one", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      // New app, no check: 409, and the shift is not started.
      const blocked = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE);
      assert.equal(blocked.status, 409);
      assert.deepEqual(blocked.json, {
        error: "Complete today's pre-shift check before going online.",
        code: "SHIFT_CHECK_REQUIRED",
      });
      assert.equal((await t.profile(driver.id)).is_on_shift, false);

      // A failed check doesn't unlock going online.
      const failed = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), battery: false },
        note: "Battery low, charging",
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.equal(failed.status, 201);
      assert.equal(failed.json.check.passed, false);
      assert.deepEqual(failed.json.check.failedItems, ["battery"]);
      assert.equal(failed.json.check.app, "trike-driver");
      assert.equal(
        (await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status,
        409,
      );

      // Going offline is never blocked.
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: false }, TRIKE)).status, 200);

      // Retake and pass: go-online works and records today's check date (C2).
      const passed = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: allYes(),
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.equal(passed.status, 201);
      assert.equal(passed.json.check.passed, true);
      const online = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE);
      assert.equal(online.status, 200);
      const after = await t.profile(driver.id);
      assert.equal(after.is_on_shift, true);
      const { rows: [today] } = await t.db.execute<{ d: string }>(
        t.sql`select ((now() at time zone 'Asia/Manila')::date)::text as d`,
      );
      assert.equal(after.shift_check_date, today!.d);

      // M3: a later failed retake revokes today's pass. The driver is idle,
      // so the shift ends; GET shows the failure and go-online is 409 again.
      await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), brakes_lights: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.equal((await t.profile(driver.id)).is_on_shift, false);
      const status = await call("GET", "/drivers/me/shift-check", driver.token);
      assert.equal(status.status, 200);
      assert.equal(status.json.items.length, 8);
      assert.equal(status.json.today.passed, false);
      assert.deepEqual(status.json.today.failedItems, ["brakes_lights"]);
      assert.equal(
        (await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status,
        409,
      );
      assert.equal(await t.checkCount(driver.id), 3, "every attempt is kept");
    });
  } finally {
    await t.cleanup();
  }
});

test("an old build (no X-Move-App) goes online as before and its shift is never cut off", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const res = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true });
      assert.equal(res.status, 200);
      const after = await t.profile(driver.id);
      assert.equal(after.is_on_shift, true);
      assert.equal(after.shift_check_date, null);
    });
  } finally {
    await t.cleanup();
  }
});

test("C2: a shift whose check date is not today is filtered out of dispatch", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const valid = () => t.checkValid(driver.id);
    const setDate = (expr: "today" | "yesterday") =>
      t.db.execute(t.sql`update driver_profiles set shift_check_date = (now() at time zone 'Asia/Manila')::date
        - ${expr === "today" ? 0 : 1}::int where user_id = ${driver.id}`);
    const addCheck = (passed: boolean) =>
      t.db.execute(t.sql`insert into driver_shift_checks (driver_id, manila_date, answers, passed, failed_items, client_request_id)
        values (${driver.id}, (now() at time zone 'Asia/Manila')::date, '{}'::jsonb, ${passed},
                ${passed ? t.sql`'{}'::text[]` : t.sql`array['tyres']`}, ${`req-${randomUUID()}`})`);

    assert.equal(await valid(), true, "null (old app) is valid");
    await setDate("today");
    assert.equal(await valid(), false, "today's date without a pass is not valid");
    await addCheck(true);
    assert.equal(await valid(), true, "today with a pass is valid");
    await addCheck(false);
    assert.equal(await valid(), false, "M3: a later failed attempt revokes it");
    await addCheck(true);
    assert.equal(await valid(), true, "a passing retake restores it");
    await setDate("yesterday");
    assert.equal(await valid(), false, "yesterday's check gets no new offers");
  } finally {
    await t.cleanup();
  }
});

test("I1: a refused new-app go-online ends an unchecked old-app shift", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      // Online on the old build: date null, dispatchable.
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true })).status, 200);
      assert.equal((await t.profile(driver.id)).shift_check_date, null);
      assert.equal(await t.checkValid(driver.id), true);

      // The new app restores the shift without a check: 409, and the shift ends.
      const refused = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE);
      assert.equal(refused.status, 409);
      assert.equal(refused.json.code, "SHIFT_CHECK_REQUIRED");
      const after = await t.profile(driver.id);
      assert.equal(after.is_on_shift, false);
      assert.equal(after.is_available, false);
    });
  } finally {
    await t.cleanup();
  }
});

test("I1 / M3 with active work: the trip is untouched and the driver is held off new dispatch", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true })).status, 200);
      const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, accepted_at)
        values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'accepted', now(), now()) returning id`);

      // I1: refused new-app go-online while busy → held, not ended.
      const refused = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE);
      assert.equal(refused.status, 409);
      let p = await t.profile(driver.id);
      assert.equal(p.is_on_shift, true, "the shift stays while the work finishes");
      assert.equal(p.is_available, false);
      assert.equal(p.shift_check_date, await t.today());
      assert.equal(await t.checkValid(driver.id), false, "no new offers, even after the trip ends");

      // A pass clears the hold; then M3: a failed retake while busy holds again.
      await call("POST", "/drivers/me/shift-check", driver.token, { answers: allYes(), clientRequestId: `req-${randomUUID()}` }, TRIKE);
      assert.equal(await t.checkValid(driver.id), true);
      await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), well: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      p = await t.profile(driver.id);
      assert.equal(p.is_on_shift, true);
      assert.equal(p.is_available, false);
      assert.equal(await t.checkValid(driver.id), false);

      const { rows: [still] } = await t.db.execute<{ status: string }>(t.sql`select status from trips where id = ${trip!.id}`);
      assert.equal(still!.status, "accepted", "rule 13: the active trip is never changed");
    });
  } finally {
    await t.cleanup();
  }
});

test("round 2 A: a failed check releases a pending offer, and accept needs a valid check", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    const offer = async () => {
      const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, offer_expires_at)
        values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'matched', now(), now() + interval '1 minute') returning id`);
      await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode) values (${trip!.id}, ${driver.id}, 'nearest')`);
      return trip!.id;
    };
    const tripState = async (id: number) => {
      const { rows: [row] } = await t.db.execute<{ status: string; driver_id: string | null; outcome: string | null }>(t.sql`
        select tr.status, tr.driver_id, a.outcome from trips tr
        left join trip_offer_attempts a on a.trip_id = tr.id and a.driver_id = ${driver.id} where tr.id = ${id}`);
      return row!;
    };

    await withApi(async (call) => {
      // On shift from the old build with a pending offer; a failed check lands.
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true })).status, 200);
      const first = await offer();
      await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), tyres: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      const released = await tripState(first);
      assert.notEqual(released.driver_id, driver.id, "the offer is released");
      assert.equal(released.outcome, "shift_check");
      assert.equal((await t.profile(driver.id)).is_on_shift, false, "a pending offer is not work in hand: the shift ends");
      assert.equal((await call("POST", `/trips/${first}/accept`, driver.token, {}, TRIKE)).status, 400);
      await t.db.execute(t.sql`delete from trip_offer_attempts where trip_id = ${first}`);
      await t.db.execute(t.sql`delete from trips where id = ${first}`);

      // Second guard: an offer that reaches a held shift can't be accepted.
      await t.db.execute(t.sql`update driver_profiles set is_on_shift = true,
        shift_check_date = (now() at time zone 'Asia/Manila')::date where user_id = ${driver.id}`);
      const second = await offer();
      const refused = await call("POST", `/trips/${second}/accept`, driver.token, {}, TRIKE);
      assert.equal(refused.status, 409);
      assert.equal(refused.json.code, "SHIFT_CHECK_REQUIRED");
      assert.equal((await tripState(second)).status, "matched", "a refused accept changes nothing");
      await call("POST", "/drivers/me/shift-check", driver.token, { answers: allYes(), clientRequestId: `req-${randomUUID()}` }, TRIKE);
      assert.equal((await call("POST", `/trips/${second}/accept`, driver.token, {}, TRIKE)).status, 200);
    });
  } finally {
    await t.cleanup();
  }
});

test("round 2 B: commitOffer refuses a driver whose shift is held for the check", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true,
      shift_check_date = (now() at time zone 'Asia/Manila')::date where user_id = ${driver.id}`);
    const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
      insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status)
      values (${passenger.id}, 18.2, 121.1, 18.21, 121.1, 'requested') returning id`);
    const { commitOffer } = await import("./dispatch");
    const target = { driverId: driver.id, mode: "nearest" as const, ttlMs: 30_000, serviceClass: "ctrike" };
    assert.equal((await commitOffer(trip!.id, target, null)).kind, "driver_busy");
    await t.db.execute(t.sql`update driver_profiles set shift_check_date = null where user_id = ${driver.id}`);
    assert.equal((await commitOffer(trip!.id, target, null)).kind, "matched", "an old-build shift still gets offers");
  } finally {
    await t.cleanup();
  }
});

test("round 2 C: a held driver can't start a walk-up", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true,
      shift_check_date = (now() at time zone 'Asia/Manila')::date where user_id = ${driver.id}`);
    await withApi(async (call) => {
      const body = () => ({ passengerCount: 1, clientRequestId: `walk-${randomUUID()}` });
      const refused = await call("POST", "/drivers/walk-up-trips", driver.token, body(), TRIKE);
      assert.equal(refused.status, 409);
      assert.equal(refused.json.code, "SHIFT_CHECK_REQUIRED");
      await call("POST", "/drivers/me/shift-check", driver.token, { answers: allYes(), clientRequestId: `req-${randomUUID()}` }, TRIKE);
      assert.equal((await call("POST", "/drivers/walk-up-trips", driver.token, body(), TRIKE)).status, 201);
    });
  } finally {
    await t.cleanup();
  }
});

test("queue join with a stale check date is 409 SHIFT_CHECK_REQUIRED (C2)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true,
      shift_check_date = (now() at time zone 'Asia/Manila')::date - 1 where user_id = ${driver.id}`);
    await withApi(async (call) => {
      // The check comes before the terminal lookup, so no terminal (PostGIS) is needed.
      const res = await call("POST", "/terminals/999999999/queue/join", driver.token, {}, TRIKE);
      assert.equal(res.status, 409);
      assert.equal(res.json.code, "SHIFT_CHECK_REQUIRED");
    });
  } finally {
    await t.cleanup();
  }
});

test("C19: e-jeep boarding needs today's pass from a new app; admins and old builds are not blocked", { skip }, async () => {
  const t = await setup();
  const ids: { route?: number; vehicle?: number; service?: number; run?: number } = {};
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    await t.db.execute(t.sql`update driver_profiles set service_class = 'ejeep', vehicle_type = 'e-jeepney' where user_id = ${driver.id}`);
    const { rows: [route] } = await t.db.execute<{ id: number }>(t.sql`insert into loop_routes (name) values (${`shift ${t.run}`}) returning id`);
    ids.route = route!.id;
    const { rows: [vehicle] } = await t.db.execute<{ id: number }>(
      t.sql`insert into loop_vehicles (route_id, driver_id, status) values (${ids.route}, ${driver.id}, 'off_duty') returning id`,
    );
    ids.vehicle = vehicle!.id;
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const { rows: [service] } = await t.db.execute<{ id: number }>(t.sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops, enabled)
      values (${`shift-${t.run}`}, ${`Shift ${t.run}`}, ${ids.vehicle}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb, true) returning id`);
    ids.service = service!.id;
    const { rows: [run] } = await t.db.execute<{ id: number }>(t.sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops, status)
      values (${ids.service}, ${ids.vehicle}, 'EJ-1', (now() at time zone 'Asia/Manila')::date, 'to_asc',
              now() + interval '10 minutes', now() + interval '1 hour', ${stops}::jsonb, 'scheduled')
      returning id`);
    ids.run = run!.id;
    const EJEEP = { "x-move-app": "ejeep-driver" };
    const boarding = { action: "boarding" };

    await withApi(async (call) => {
      const blocked = await call("POST", `/fixed-loop/runs/${ids.run}/control`, driver.token, boarding, EJEEP);
      assert.equal(blocked.status, 409);
      assert.deepEqual(blocked.json, {
        error: "Complete today's pre-shift check before going online.",
        code: "SHIFT_CHECK_REQUIRED",
      });
      // The old build and an admin with the header are never blocked.
      assert.equal((await call("POST", `/fixed-loop/runs/${ids.run}/control`, driver.token, boarding)).status, 200);
      assert.equal((await call("POST", `/fixed-loop/runs/${ids.run}/control`, admin.token, boarding, EJEEP)).status, 200);
      // With today's pass the new app may open boarding.
      await call("POST", "/drivers/me/shift-check", driver.token, { answers: allYes(), clientRequestId: `req-${randomUUID()}` }, EJEEP);
      assert.equal((await call("POST", `/fixed-loop/runs/${ids.run}/control`, driver.token, boarding, EJEEP)).status, 200);
    });
  } finally {
    if (ids.run) {
      await t.db.execute(t.sql`delete from audit_logs where metadata->>'runId' = ${String(ids.run)}`);
      await t.db.execute(t.sql`delete from fixed_loop_runs where id = ${ids.run}`);
    }
    if (ids.service) await t.db.execute(t.sql`delete from fixed_loop_services where id = ${ids.service}`);
    if (ids.vehicle) await t.db.execute(t.sql`delete from loop_vehicles where id = ${ids.vehicle}`);
    if (ids.route) await t.db.execute(t.sql`delete from loop_routes where id = ${ids.route}`);
    await t.cleanup();
  }
});

test("a double tap or retry stores one attempt (C18), and bad answers are 400", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const body = { answers: allYes(), clientRequestId: `req-${randomUUID()}` };
      // Two at once (double tap) and one later (retry).
      const [a, b] = await Promise.all([
        call("POST", "/drivers/me/shift-check", driver.token, body, TRIKE),
        call("POST", "/drivers/me/shift-check", driver.token, body, TRIKE),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 201]);
      const retry = await call("POST", "/drivers/me/shift-check", driver.token, body, TRIKE);
      assert.equal(retry.status, 200);
      assert.equal(retry.json.idempotentReplay, true);
      assert.equal(retry.json.check.id, a.json.check.id);
      assert.equal(b.json.check.id, a.json.check.id);
      assert.equal(await t.checkCount(driver.id), 1);

      const { licence: _omit, ...missing } = allYes();
      const noItem = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: missing,
        clientRequestId: `req-${randomUUID()}`,
      });
      assert.equal(noItem.status, 400);
      assert.deepEqual(noItem.json.missingItems, ["licence"]);
      const extra = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), seatbelt: true },
        clientRequestId: `req-${randomUUID()}`,
      });
      assert.equal(extra.status, 400);
      assert.deepEqual(extra.json.unknownItems, ["seatbelt"]);
      const longNote = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: allYes(),
        note: "x".repeat(301),
        clientRequestId: `req-${randomUUID()}`,
      });
      assert.equal(longNote.status, 400);
      assert.equal(await t.checkCount(driver.id), 1, "rejected submits store nothing");
    });
  } finally {
    await t.cleanup();
  }
});

test("GET /admin/shift-checks is scoped to a municipal admin's town and never leaks secrets", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createUser("municipal_admin", "Luna");
    const province = await t.createUser("admin");
    const lunaDriver = await t.createDriver("Luna");
    const pudtolDriver = await t.createDriver("Pudtol");
    const noTown = await t.createDriver(null);
    const created = new Set([lunaDriver.id, pudtolDriver.id, noTown.id]);

    await withApi(async (call) => {
      await call("POST", "/drivers/me/shift-check", lunaDriver.token, {
        answers: { ...allYes(), rested: false },
        note: "Tired today",
        clientRequestId: `req-${randomUUID()}`,
      });
      await call("POST", "/drivers/me/shift-check", lunaDriver.token, {
        answers: allYes(),
        clientRequestId: `req-${randomUUID()}`,
      });
      await call("POST", "/drivers/me/shift-check", pudtolDriver.token, {
        answers: allYes(),
        clientRequestId: `req-${randomUUID()}`,
      });

      const mine = await call("GET", "/admin/shift-checks", luna.token);
      assert.equal(mine.status, 200);
      const seen = mine.json.drivers.filter((d: any) => created.has(d.driverId));
      assert.deepEqual(seen.map((d: any) => d.driverId), [lunaDriver.id]);
      assert.ok(mine.json.drivers.every((d: any) => d.municipality === "Luna"));
      const row = seen[0];
      assert.equal(row.status, "failed_then_passed");
      assert.deepEqual(row.failedItems, ["rested"]);
      assert.equal(row.note, "Tired today");
      assert.equal(row.attempts.length, 2);
      const keys = JSON.stringify(mine.json);
      for (const secret of ["passwordHash", "password_hash", "email", "phone", "licenseNumber"]) {
        assert.ok(!keys.includes(secret), `no ${secret} in the response`);
      }

      const all = await call("GET", "/admin/shift-checks", province.token);
      const byId = new Map(all.json.drivers.filter((d: any) => created.has(d.driverId)).map((d: any) => [d.driverId, d]));
      assert.equal(byId.size, 3);
      assert.equal((byId.get(pudtolDriver.id) as any).status, "passed");
      assert.equal((byId.get(noTown.id) as any).status, "not_done");

      // Another day has no attempts; a bad date is 400; drivers can't read it.
      const other = await call("GET", "/admin/shift-checks?date=2001-01-01", province.token);
      assert.equal(other.status, 200);
      assert.equal((other.json.drivers.find((d: any) => d.driverId === lunaDriver.id) as any).status, "not_done");
      assert.equal((await call("GET", "/admin/shift-checks?date=2026-02-30", province.token)).status, 400);
      assert.equal((await call("GET", "/admin/shift-checks", lunaDriver.token)).status, 403);

      // The municipal view is audited.
      const { rows } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from audit_logs where actor_user_id = ${luna.id} and action = 'municipal_admin.viewed_drivers' and metadata->>'list' = 'shift_checks'`,
      );
      assert.equal(rows[0]!.n, 1);
    });
  } finally {
    await t.cleanup();
  }
});

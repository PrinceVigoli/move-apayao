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

  return { db, sql, run, createUser, createDriver, profile, today, checkCount, cleanup };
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

// Owner decision 2026-12-23: drivers never need the pre-shift check. The
// server stores any check an installed app still sends, but going online,
// dispatch offers, accept, walk-ups, the terminal queue and e-jeep run
// control never depend on it, and a failed check changes nothing.

type Setup = Awaited<ReturnType<typeof setup>>;

/** A failed attempt today, stored straight in the table. */
const addFailedCheck = (t: Setup, driverId: string) =>
  t.db.execute(t.sql`insert into driver_shift_checks (driver_id, manila_date, answers, passed, failed_items, client_request_id)
    values (${driverId}, (now() at time zone 'Asia/Manila')::date, '{}'::jsonb, false, array['tyres'], ${`req-${randomUUID()}`})`);

/** The shift_check_date an older server stamped: today or yesterday (Manila). */
const stampCheckDate = (t: Setup, driverId: string, day: "today" | "yesterday") =>
  t.db.execute(t.sql`update driver_profiles set shift_check_date = (now() at time zone 'Asia/Manila')::date
    - ${day === "today" ? 0 : 1}::int where user_id = ${driverId}`);

test("a new app goes online with no check today, and with a failed one; no check date is recorded", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const online = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE);
      assert.equal(online.status, 200, JSON.stringify(online.json));
      let p = await t.profile(driver.id);
      assert.equal(p.is_on_shift, true);
      assert.equal(p.shift_check_date, null, "no check date is recorded");
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: false }, TRIKE)).status, 200);

      // A failed check today doesn't block going online either.
      const failed = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), battery: false },
        note: "Battery low, charging",
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.equal(failed.status, 201);
      assert.equal(failed.json.check.passed, false);
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status, 200);
      assert.equal((await t.profile(driver.id)).is_on_shift, true);

      // A date stamped by an older server is cleared by the next go-online.
      await stampCheckDate(t, driver.id, "yesterday");
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status, 200);
      p = await t.profile(driver.id);
      assert.equal(p.is_on_shift, true);
      assert.equal(p.shift_check_date, null);
      assert.equal(await t.checkCount(driver.id), 1, "the submitted attempt is kept");
    });
  } finally {
    await t.cleanup();
  }
});

test("an old build (no X-Move-App) goes online as before, and a new app keeps that shift", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const res = await call("PUT", "/drivers/availability", driver.token, { isAvailable: true });
      assert.equal(res.status, 200);
      const after = await t.profile(driver.id);
      assert.equal(after.is_on_shift, true);
      assert.equal(after.shift_check_date, null);
      // The new app restoring that shift without a check keeps it.
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status, 200);
      assert.equal((await t.profile(driver.id)).is_on_shift, true);
    });
  } finally {
    await t.cleanup();
  }
});

test("dispatch: a driver with no check, a failed check or an old check date stays eligible and gets the offer", { skip }, async () => {
  const t = await setup();
  let driverId: string | undefined;
  try {
    const driver = await t.createDriver();
    driverId = driver.id;
    const passenger = await t.createUser("passenger");
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true, is_available = true,
      current_lat = 18.2, current_lon = 121.1, last_location_at = now() where user_id = ${driver.id}`);
    await t.db.execute(t.sql`insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${driver.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    const { getEligibleDriverProfiles } = await import("./driver-eligibility");
    const eligible = async () => (await getEligibleDriverProfiles([driver.id])).map((p) => p.userId);

    assert.deepEqual(await eligible(), [driver.id], "no check at all");
    await stampCheckDate(t, driver.id, "today");
    assert.deepEqual(await eligible(), [driver.id], "today's date without a pass");
    await addFailedCheck(t, driver.id);
    assert.deepEqual(await eligible(), [driver.id], "a failed check today");
    await stampCheckDate(t, driver.id, "yesterday");
    assert.deepEqual(await eligible(), [driver.id], "online since yesterday");

    const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
      insert into trips (passenger_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status)
      values (${passenger.id}, 18.2, 121.1, 18.21, 121.1, 'requested') returning id`);
    const { commitOffer } = await import("./dispatch");
    const target = { driverId: driver.id, mode: "nearest" as const, ttlMs: 30_000, serviceClass: "ctrike" };
    assert.equal((await commitOffer(trip!.id, target, null, null)).kind, "matched");
  } finally {
    if (driverId) await t.db.execute(t.sql`delete from subscriptions where user_id = ${driverId}`);
    await t.cleanup();
  }
});

test("a failed check submission withdraws no offer, keeps the shift, and the offer can be accepted", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true }, TRIKE)).status, 200);
      const before = await t.profile(driver.id);
      const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, offer_expires_at)
        values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'matched', now(), now() + interval '1 minute') returning id`);
      await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode) values (${trip!.id}, ${driver.id}, 'nearest')`);

      const failed = await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), tyres: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.equal(failed.status, 201, "the attempt is still stored");
      assert.equal(failed.json.check.passed, false);

      const { rows: [state] } = await t.db.execute<{ status: string; driver_id: string | null; outcome: string | null }>(t.sql`
        select tr.status, tr.driver_id, a.outcome from trips tr
        left join trip_offer_attempts a on a.trip_id = tr.id and a.driver_id = ${driver.id} where tr.id = ${trip!.id}`);
      assert.deepEqual({ ...state }, { status: "matched", driver_id: driver.id, outcome: null }, "the offer is not withdrawn");
      const after = await t.profile(driver.id);
      assert.equal(after.is_on_shift, true, "not taken offline");
      assert.equal(after.is_available, before.is_available);
      assert.equal(after.shift_check_date, null);

      const accepted = await call("POST", `/trips/${trip!.id}/accept`, driver.token, {}, TRIKE);
      assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    });
  } finally {
    await t.cleanup();
  }
});

test("accept works for a shift stamped with an old check date and a failed check today", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true where user_id = ${driver.id}`);
    await stampCheckDate(t, driver.id, "yesterday");
    await addFailedCheck(t, driver.id);
    const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, offer_expires_at)
      values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'matched', now(), now() + interval '1 minute') returning id`);
    await t.db.execute(t.sql`insert into trip_offer_attempts (trip_id, driver_id, mode) values (${trip!.id}, ${driver.id}, 'nearest')`);
    await withApi(async (call) => {
      const accepted = await call("POST", `/trips/${trip!.id}/accept`, driver.token, {}, TRIKE);
      assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    });
  } finally {
    await t.cleanup();
  }
});

test("a failed check while busy changes nothing: the trip and the shift stay", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      assert.equal((await call("PUT", "/drivers/availability", driver.token, { isAvailable: true })).status, 200);
      const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, accepted_at)
        values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'accepted', now(), now()) returning id`);
      const before = await t.profile(driver.id);
      await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), well: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      assert.deepEqual({ ...(await t.profile(driver.id)) }, { ...before });
      const { rows: [still] } = await t.db.execute<{ status: string }>(t.sql`select status from trips where id = ${trip!.id}`);
      assert.equal(still!.status, "accepted");
    });
  } finally {
    await t.cleanup();
  }
});

test("a walk-up starts with a failed check and an old check date", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true where user_id = ${driver.id}`);
    await stampCheckDate(t, driver.id, "yesterday");
    await addFailedCheck(t, driver.id);
    await withApi(async (call) => {
      const res = await call("POST", "/drivers/walk-up-trips", driver.token, { passengerCount: 1, clientRequestId: `walk-${randomUUID()}` }, TRIKE);
      assert.equal(res.status, 201, JSON.stringify(res.json));
    });
  } finally {
    await t.cleanup();
  }
});

test("terminal queue: joining is never refused for the check, and the sweeper keeps the place", { skip }, async () => {
  const t = await setup();
  let terminalId: number | undefined;
  try {
    const driver = await t.createDriver();
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true,
      current_lat = 18.2, current_lon = 121.1, last_location_at = now() where user_id = ${driver.id}`);
    await stampCheckDate(t, driver.id, "yesterday");
    await addFailedCheck(t, driver.id);
    await withApi(async (call) => {
      // No such terminal: the reply is about the terminal, not a check.
      const res = await call("POST", "/terminals/999999999/queue/join", driver.token, {}, TRIKE);
      assert.notEqual(res.json?.code, "SHIFT_CHECK_REQUIRED");
      assert.equal(res.status, 404);
    });

    const { rows: [terminal] } = await t.db.execute<{ id: number }>(t.sql`
      insert into trike_terminals (name, position)
      values (${`Shift terminal ${t.run}`}, ST_SetSRID(ST_MakePoint(121.1, 18.2), 4326)) returning id`);
    terminalId = terminal!.id;
    await t.db.execute(t.sql`insert into trike_terminal_queue (terminal_id, driver_id, service_class)
      values (${terminalId}, ${driver.id}, 'ctrike')`);
    const { sweepTerminalQueues } = await import("./terminal-queue-db");
    await sweepTerminalQueues();
    const { rows: [entry] } = await t.db.execute<{ left_at: string | null; leave_reason: string | null }>(t.sql`
      select left_at::text as left_at, leave_reason from trike_terminal_queue where driver_id = ${driver.id}`);
    assert.deepEqual({ ...entry }, { left_at: null, leave_reason: null }, "the place is kept");
  } finally {
    await t.cleanup();
    if (terminalId) await t.db.execute(t.sql`delete from trike_terminals where id = ${terminalId}`);
  }
});

test("e-jeep boarding from a new app needs no check", { skip }, async () => {
  const t = await setup();
  const ids: { route?: number; vehicle?: number; service?: number; run?: number } = {};
  try {
    const driver = await t.createDriver();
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
    await addFailedCheck(t, driver.id);
    const EJEEP = { "x-move-app": "ejeep-driver" };

    await withApi(async (call) => {
      const res = await call("POST", `/fixed-loop/runs/${ids.run}/control`, driver.token, { action: "boarding" }, EJEEP);
      assert.equal(res.status, 200, JSON.stringify(res.json));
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

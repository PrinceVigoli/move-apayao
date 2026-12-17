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
      values (${user.id}, 'e-trike', 'etrike', 'approved', ${municipality}, 'LIC', 'PLATE')`);
    return user;
  };

  const profile = async (userId: string) => {
    const { rows: [row] } = await db.execute<{ is_on_shift: boolean; shift_check_date: string | null }>(
      sql`select is_on_shift, shift_check_date::text as shift_check_date from driver_profiles where user_id = ${userId}`,
    );
    return row!;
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
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, run, createUser, createDriver, profile, checkCount, cleanup };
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

      // GET shows the pass for today even after a later failed retake.
      await call("POST", "/drivers/me/shift-check", driver.token, {
        answers: { ...allYes(), tyres: false },
        clientRequestId: `req-${randomUUID()}`,
      }, TRIKE);
      const status = await call("GET", "/drivers/me/shift-check", driver.token);
      assert.equal(status.status, 200);
      assert.equal(status.json.items.length, 8);
      assert.equal(status.json.today.passed, true);
      assert.deepEqual(status.json.today.failedItems, []);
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
    const { shiftCheckStillValid } = await import("./driver-eligibility");
    const { driverProfilesTable } = await import("@workspace/db");
    const { and, eq } = await import("drizzle-orm");
    const valid = async () =>
      (await t.db
        .select({ id: driverProfilesTable.userId })
        .from(driverProfilesTable)
        .where(and(eq(driverProfilesTable.userId, driver.id), shiftCheckStillValid))).length === 1;

    assert.equal(await valid(), true, "null (old app) is valid");
    await t.db.execute(t.sql`update driver_profiles set shift_check_date = (now() at time zone 'Asia/Manila')::date where user_id = ${driver.id}`);
    assert.equal(await valid(), true, "today is valid");
    await t.db.execute(t.sql`update driver_profiles set shift_check_date = (now() at time zone 'Asia/Manila')::date - 1 where user_id = ${driver.id}`);
    assert.equal(await valid(), false, "yesterday's check gets no new offers");
  } finally {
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

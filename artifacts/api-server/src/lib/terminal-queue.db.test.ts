import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Terminal queue races (A4) against a real Postgres with PostGIS and the
 * migrated schema. Skipped unless TEST_DATABASE_URL points at a disposable
 * database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const TERMINAL = { lat: 18.2, lon: 121.1 };

async function setup(driverCount: number) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const queueDb = await import("./terminal-queue-db");
  const availability = await import("./driver-availability");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const createUser = async (role: string) => {
    const email = `queue-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role) values (${email}, ${role}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const admin = await createUser("admin");
  const drivers = [];
  for (let i = 0; i < driverCount; i++) {
    const driver = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift,
                                   current_lat, current_lon, last_location_at)
      values (${driver.id}, 'e-trike', ${i % 2 === 0 ? "etrike" : "ctrike"}, 'approved', true,
              ${TERMINAL.lat}, ${TERMINAL.lon}, now())`);
    await db.execute(sql`
      insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${driver.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    drivers.push(driver);
  }

  const newTerminal = async () => {
    const { rows: [terminal] } = await db.execute<{ id: number }>(sql`
      insert into trike_terminals (name, position)
      values (${`Test terminal ${run}`}, ST_SetSRID(ST_MakePoint(${TERMINAL.lon}, ${TERMINAL.lat}), 4326))
      returning id`);
    return terminal!.id;
  };
  const terminalIds: number[] = [];
  const terminal = async () => {
    const id = await newTerminal();
    terminalIds.push(id);
    return id;
  };

  const openEntries = async (terminalId: number) => {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from trike_terminal_queue where terminal_id = ${terminalId} and left_at is null`,
    );
    return rows[0]!.n;
  };
  const leaveReason = async (driverId: string) => {
    const { rows } = await db.execute<{ leave_reason: string | null }>(
      sql`select leave_reason from trike_terminal_queue where driver_id = ${driverId} order by id desc limit 1`,
    );
    return rows[0]?.leave_reason ?? null;
  };

  const closedRows = async (driverId: string) => {
    const { rows } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from trike_terminal_queue where driver_id = ${driverId} and left_at is not null`,
    );
    return rows[0]!.n;
  };

  const cleanup = async () => {
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from account_deletion_requests where user_id in (${ids})`);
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
    queueDb,
    availability,
    admin,
    drivers,
    createUser,
    terminal,
    openEntries,
    leaveReason,
    closedRows,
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

test("join racing terminal close leaves no open entry at a closed terminal", { skip }, async () => {
  const t = await setup(6);
  try {
    await withApi(async (call) => {
      for (let round = 0; round < 5; round++) {
        const terminalId = await t.terminal();
        const joins = t.drivers.map((d) => call("POST", `/terminals/${terminalId}/queue/join`, d.token));
        const close = call("PATCH", `/admin/terminals/${terminalId}`, t.admin.token, { status: "closed" });
        const results = await Promise.all([...joins, close]);
        assert.equal(results.at(-1)!.status, 200, "close succeeds");
        for (const r of results.slice(0, -1)) assert.ok([201, 409].includes(r.status), `join status ${r.status}`);
        assert.equal(await t.openEntries(terminalId), 0, `round ${round}: open entries at a closed terminal`);
        // Free the drivers for the next round.
        await t.db.execute(t.sql`update trike_terminal_queue set left_at = now(), leave_reason = 'left'
                                  where left_at is null and terminal_id = ${terminalId}`);
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("two joins by one driver: one wins, the other gets 409, one open entry", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    await withApi(async (call) => {
      const [a, b] = await Promise.all([
        call("POST", `/terminals/${terminalId}/queue/join`, driver.token),
        call("POST", `/terminals/${terminalId}/queue/join`, driver.token),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [201, 409]);
      assert.equal(await t.openEntries(terminalId), 1);
      const mine = await call("GET", "/drivers/me/queue", driver.token);
      assert.equal(mine.json.queue.place, 1);
      assert.equal(mine.json.queue.waitingCount, 1);
    });
  } finally {
    await t.cleanup();
  }
});

test("leave is idempotent and going offline closes the entry with offline", { skip }, async () => {
  const t = await setup(2);
  try {
    const terminalId = await t.terminal();
    const [a, b] = t.drivers;
    await withApi(async (call) => {
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, a!.token)).status, 201);
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, b!.token)).status, 201);

      const first = await call("POST", "/terminals/queue/leave", a!.token);
      const replay = await call("POST", "/terminals/queue/leave", a!.token);
      assert.deepEqual([first.status, first.json.left], [200, true]);
      assert.deepEqual([replay.status, replay.json.left], [200, false]);
      assert.equal(await t.leaveReason(a!.id), "left");

      assert.equal((await call("PUT", "/drivers/availability", b!.token, { isAvailable: false })).status, 200);
      assert.equal(await t.leaveReason(b!.id), "offline");
      assert.equal(await t.openEntries(terminalId), 0);
    });
  } finally {
    await t.cleanup();
  }
});

test("join outside the radius or with a stale location is refused with 400", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    await withApi(async (call) => {
      await t.db.execute(t.sql`update driver_profiles set current_lat = ${TERMINAL.lat + 0.01} where user_id = ${driver.id}`);
      const far = await call("POST", `/terminals/${terminalId}/queue/join`, driver.token);
      assert.deepEqual([far.status, far.json.error], [400, "Move inside the terminal area to join the queue."]);

      await t.db.execute(t.sql`update driver_profiles set current_lat = ${TERMINAL.lat},
                               last_location_at = now() - interval '150 seconds' where user_id = ${driver.id}`);
      const stale = await call("POST", `/terminals/${terminalId}/queue/join`, driver.token);
      assert.equal(stale.status, 400);
      assert.equal(await t.openEntries(terminalId), 0);
    });
  } finally {
    await t.cleanup();
  }
});

test("the sweeper closes an entry whose location went stale, and only once", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    await withApi(async (call) => {
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, driver.token)).status, 201);
    });
    await t.db.execute(t.sql`update driver_profiles set last_location_at = now() - interval '4 minutes'
                             where user_id = ${driver.id}`);
    await Promise.all([t.queueDb.sweepTerminalQueues(), t.queueDb.sweepTerminalQueues()]);
    // Scoped to this test's rows: a shared database may hold other entries.
    assert.equal(await t.leaveReason(driver.id), "location_stale");
    assert.equal(await t.closedRows(driver.id), 1, "closed exactly once");
    assert.equal(await t.openEntries(terminalId), 0);
  } finally {
    await t.cleanup();
  }
});

test("an admin reclass closes the queue entry with reclassed", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    await withApi(async (call) => {
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, driver.token)).status, 201);
      const { rows: [p] } = await t.db.execute<{ service_class: string }>(
        t.sql`select service_class from driver_profiles where user_id = ${driver.id}`,
      );
      const to = p!.service_class === "etrike" ? "ctrike" : "etrike";
      const res = await call("PATCH", `/admin/drivers/${driver.id}/service-class`, t.admin.token, { serviceClass: to });
      assert.equal(res.status, 200);
      assert.equal(await t.leaveReason(driver.id), "reclassed");
      assert.equal(await t.openEntries(terminalId), 0);

      // Same class again: nothing to close, still 200.
      const again = await call("PATCH", `/admin/drivers/${driver.id}/service-class`, t.admin.token, { serviceClass: to });
      assert.equal(again.status, 200);
      assert.equal(await t.closedRows(driver.id), 1);
    });
  } finally {
    await t.cleanup();
  }
});

test("accepting a trip closes the queue entry in the same transaction (A4 b)", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, driver.token)).status, 201);
      const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trips (passenger_id, driver_id, status, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon,
                           matched_at, offer_expires_at)
        values (${passenger.id}, ${driver.id}, 'matched', ${TERMINAL.lat}, ${TERMINAL.lon},
                ${TERMINAL.lat + 0.01}, ${TERMINAL.lon}, now(), now() + interval '30 seconds')
        returning id`);
      const res = await call("POST", `/trips/${trip!.id}/accept`, driver.token);
      assert.equal(res.status, 200);
      assert.equal(await t.leaveReason(driver.id), "trip");
      assert.equal(await t.openEntries(terminalId), 0);
    });
  } finally {
    await t.cleanup();
  }
});

test("closing a terminal closes every entry with terminal_closed", { skip }, async () => {
  const t = await setup(3);
  try {
    const terminalId = await t.terminal();
    await withApi(async (call) => {
      for (const d of t.drivers) {
        assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, d.token)).status, 201);
      }
      const res = await call("PATCH", `/admin/terminals/${terminalId}`, t.admin.token, { status: "closed" });
      assert.equal(res.status, 200);
      assert.equal(res.json.waitingCount, 0);
      for (const d of t.drivers) assert.equal(await t.leaveReason(d.id), "terminal_closed");
      const rejoin = await call("POST", `/terminals/${terminalId}/queue/join`, t.drivers[0]!.token);
      assert.equal(rejoin.status, 409);
    });
  } finally {
    await t.cleanup();
  }
});

test("completing an account deletion erases the driver's queue rows", { skip }, async () => {
  const t = await setup(1);
  try {
    const terminalId = await t.terminal();
    const driver = t.drivers[0]!;
    await withApi(async (call) => {
      assert.equal((await call("POST", `/terminals/${terminalId}/queue/join`, driver.token)).status, 201);
      const { rows: [request] } = await t.db.execute<{ id: string }>(
        t.sql`insert into account_deletion_requests (user_id) values (${driver.id}) returning id`,
      );
      const res = await call("PATCH", `/account-deletion/requests/${request!.id}`, t.admin.token, {
        action: "complete",
        confirmDeletion: true,
      });
      assert.equal(res.status, 200);
      const { rows } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from trike_terminal_queue where driver_id = ${driver.id}`,
      );
      assert.equal(rows[0]!.n, 0);
    });
  } finally {
    await t.cleanup();
  }
});

// Not covered here: the out-of-radius sweep needs a live Redis for the
// queue:out marks; its pure boundary is covered in terminal-queue.test.ts.

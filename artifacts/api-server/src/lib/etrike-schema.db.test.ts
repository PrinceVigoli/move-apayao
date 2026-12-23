import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Migration 0031 constraints against a real Postgres. Skipped unless
 * TEST_DATABASE_URL points at a disposable database. Each case runs in a
 * transaction that is rolled back, so it leaves no rows behind.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

class Rollback extends Error {}

async function inRolledBackTx(fn: (tx: any, sql: typeof import("drizzle-orm").sql) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  try {
    await db.transaction(async (tx) => {
      await fn(tx, sql);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

/** Runs `stmt` inside a savepoint and returns the Postgres error code it raised, or null. */
async function codeOf(tx: any, sql: any, stmt: any): Promise<string | null> {
  await tx.execute(sql`savepoint probe`);
  try {
    await tx.execute(stmt);
    await tx.execute(sql`release savepoint probe`);
    return null;
  } catch (error: any) {
    await tx.execute(sql`rollback to savepoint probe`);
    return error?.code ?? error?.cause?.code ?? null;
  }
}

async function user(tx: any, sql: any, role = "passenger") {
  const email = `etrike-${randomUUID().slice(0, 8)}@example.test`;
  const { rows: [row] } = await tx.execute(sql`insert into users (email, role, full_name) values (${email}, ${role}, 'Test') returning id`);
  return row.id as string;
}

async function route(tx: any, sql: any, service: string | null = "etrike") {
  const { rows: [row] } = await tx.execute(sql`insert into loop_routes (name, service) values ('R', ${service}) returning id`);
  return row.id as number;
}

async function stop(tx: any, sql: any, routeId: number, sequence: number, isActive = true) {
  const { rows: [row] } = await tx.execute(sql`
    insert into loop_stops (route_id, name, sequence, lat, lon, is_active)
    values (${routeId}, 'S', ${sequence}, 18.0, 121.0, ${isActive}) returning id`);
  return row.id as number;
}

test("loop_routes.service accepts etrike and null only", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    assert.equal(await codeOf(tx, sql, sql`insert into loop_routes (name, service) values ('R', 'ejeep')`), "23514");
    assert.equal(await codeOf(tx, sql, sql`insert into loop_routes (name, service) values ('R', 'etrike')`), null);
    assert.equal(await codeOf(tx, sql, sql`insert into loop_routes (name) values ('R')`), null);
  });
});

test("one waiting row per passenger; a cancelled one frees the slot", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const passenger = await user(tx, sql);
    const r = await route(tx, sql);
    const s = await stop(tx, sql, r, 1);
    const insert = (key: string) => sql`
      insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, expires_at)
      values (${r}, ${s}, ${passenger}, ${key}, 'waiting', now() + interval '20 minutes')`;
    assert.equal(await codeOf(tx, sql, insert("a")), null);
    assert.equal(await codeOf(tx, sql, insert("b")), "23505");
    await tx.execute(sql`update etrike_waits set status = 'cancelled', ended_at = now(), ended_reason = 'passenger_cancelled' where passenger_id = ${passenger}`);
    assert.equal(await codeOf(tx, sql, insert("c")), null);
    assert.equal(await codeOf(tx, sql, insert("c")), "23505");
  });
});

test("one open duty session per driver", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const driver = await user(tx, sql, "driver");
    const r = await route(tx, sql);
    const open = sql`insert into etrike_duty_sessions (driver_id, route_id, started_at) values (${driver}, ${r}, now())`;
    assert.equal(await codeOf(tx, sql, open), null);
    assert.equal(await codeOf(tx, sql, open), "23505");
    await tx.execute(sql`update etrike_duty_sessions set ended_at = now() where driver_id = ${driver}`);
    assert.equal(await codeOf(tx, sql, open), null);
  });
});

test("active stops share no (route, sequence); a retired stop may", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const r = await route(tx, sql);
    await stop(tx, sql, r, 1);
    assert.equal(await codeOf(tx, sql, sql`insert into loop_stops (route_id, name, sequence, lat, lon) values (${r}, 'S', 1, 18.0, 121.0)`), "23505");
    assert.equal(await codeOf(tx, sql, sql`insert into loop_stops (route_id, name, sequence, lat, lon, is_active) values (${r}, 'S', 1, 18.0, 121.0, false)`), null);
  });
});

test("deleted accounts cannot gain waits or duty sessions", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const r = await route(tx, sql);
    const s = await stop(tx, sql, r, 1);
    const gone = await user(tx, sql);
    await tx.execute(sql`update users set deleted_at = now(), is_active = false, password_hash = null, phone = null, full_name = null, avatar_url = null where id = ${gone}`);
    assert.equal(
      await codeOf(tx, sql, sql`insert into etrike_waits (route_id, stop_id, passenger_id, client_request_id, status, expires_at)
        values (${r}, ${s}, ${gone}, 'x', 'waiting', now() + interval '20 minutes')`),
      "23514",
    );
    assert.equal(
      await codeOf(tx, sql, sql`insert into etrike_duty_sessions (driver_id, route_id, started_at) values (${gone}, ${r}, now())`),
      "23514",
    );
  });
});

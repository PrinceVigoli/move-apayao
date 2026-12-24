import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Migration 0033 (office phone numbers) against a real Postgres. Skipped
 * unless TEST_DATABASE_URL points at a disposable database. Each case runs in
 * a transaction that is rolled back, so it leaves no rows behind.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const CHECK = "23514";
const UNIQUE = "23505";
const NOT_NULL = "23502";
const TOWNS = ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];

class Rollback extends Error {}

async function inRolledBackTx(fn: (tx: any, sql: typeof import("drizzle-orm").sql) => Promise<void>) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  try {
    await db.transaction(async (tx) => {
      // Another test file may save numbers at the same time: it waits until the rollback.
      await tx.execute(sql`lock table office_phones in access exclusive mode`);
      await tx.execute(sql`delete from office_phones`);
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

test("one number for the province and one for each of the 7 towns, nothing else", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    for (const area of ["province", ...TOWNS]) {
      assert.equal(await codeOf(tx, sql, sql`insert into office_phones (area, phone) values (${area}, '09170000001')`), null, area);
    }
    assert.equal(await codeOf(tx, sql, sql`insert into office_phones (area, phone) values ('Luna', '09170000002')`), UNIQUE);
    for (const area of ["Tuguegarao", "luna", "Province", ""]) {
      assert.equal(await codeOf(tx, sql, sql`insert into office_phones (area, phone) values (${area}, '09170000001')`), CHECK, `"${area}"`);
    }
    assert.equal(await codeOf(tx, sql, sql`update office_phones set updated_by_area = 'Tuguegarao' where area = 'Luna'`), CHECK);
    assert.equal(await codeOf(tx, sql, sql`update office_phones set updated_by_area = 'Luna' where area = 'Luna'`), null);
    assert.equal(await codeOf(tx, sql, sql`update office_phones set phone = null where area = 'Luna'`), NOT_NULL);
  });
});

test("the number and the town of the admin stay when that admin's account is gone", { skip }, async () => {
  await inRolledBackTx(async (tx, sql) => {
    const email = `office-${randomUUID()}@example.test`;
    const { rows: [admin] } = await tx.execute(sql`insert into users (email, role, municipality) values (${email}, 'municipal_admin', 'Luna') returning id`);
    await tx.execute(sql`insert into office_phones (area, phone, updated_by, updated_by_area) values ('Luna', '09170000001', ${admin.id}, 'Luna')`);
    // As a server that does not know the table would do it.
    assert.equal(await codeOf(tx, sql, sql`delete from users where id = ${admin.id}`), null);
    const { rows } = await tx.execute(sql`select area, phone, updated_by, updated_by_area, updated_at is not null as dated from office_phones`);
    assert.deepEqual(rows, [{ area: "Luna", phone: "09170000001", updated_by: null, updated_by_area: "Luna", dated: true }]);
  });
});

test("0033 only adds its own table, so the old server runs on the migrated database", () => {
  const file = readFileSync(new URL("../../../../lib/db/drizzle/0033_office_phones.sql", import.meta.url), "utf8");
  const statements = file.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
  assert.ok(statements.length > 0);
  for (const statement of statements) assert.match(statement, /^(CREATE TABLE|ALTER TABLE) "office_phones" /, statement.slice(0, 80));
});

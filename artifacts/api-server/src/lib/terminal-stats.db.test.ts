import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Per-terminal daily counts against a real Postgres with PostGIS and the
 * migrated schema. Skipped unless TEST_DATABASE_URL points at a disposable
 * database. Cleans up every row it creates.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("terminalDailyStats counts completed trips and walk-ups per Manila day", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { terminalDailyStats } = await import("./terminal-stats");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const terminalIds: number[] = [];
  try {
    const createUser = async (role: string) => {
      const { rows: [user] } = await db.execute<{ id: string }>(
        sql`insert into users (email, role) values (${`stats-${run}-${userIds.length}@example.test`}, ${role}) returning id`,
      );
      userIds.push(user!.id);
      return user!.id;
    };
    const createTerminal = async (name: string) => {
      const { rows: [terminal] } = await db.execute<{ id: number }>(sql`
        insert into trike_terminals (name, position)
        values (${`${name} ${run}`}, ST_SetSRID(ST_MakePoint(121.1, 18.2), 4326)) returning id`);
      terminalIds.push(terminal!.id);
      return terminal!.id;
    };
    const passenger = await createUser("passenger");
    const driver = await createUser("driver");
    const a = await createTerminal("A");
    const b = await createTerminal("B");

    const trip = (terminalId: number | null, status: string, completedAt: string | null, pickupSource: string | null = null) => db.execute(sql`
      insert into trips (passenger_id, status, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, terminal_id, completed_at,
                         pickup_source, cancelled_by_role, cancel_stage, cancel_reason_code)
      values (${passenger}, ${status}, 18.2, 121.1, 18.21, 121.1, ${terminalId}, ${completedAt}, ${pickupSource},
              ${status === "cancelled" ? "system" : null}, ${status === "cancelled" ? "requested" : null},
              ${status === "cancelled" ? "no_driver_found" : null})`);
    let seq = 0;
    const walkUp = (terminalId: number | null, status: string, endedAt: string | null) => db.execute(sql`
      insert into walk_up_trips (driver_id, terminal_id, service_class, passenger_count, client_request_id,
                                 status, started_at, ended_at, fare)
      values (${driver}, ${terminalId}, 'ctrike', 1, ${`stats-${run}-${seq++}`}, ${status},
              ${"2031-03-01T00:00:00Z"}, ${endedAt}, ${status === "completed" ? 40 : null})`);

    // "Now" is 04:00 Manila on 2031-03-11; a 3-day range is 03-09 .. 03-11.
    const now = new Date("2031-03-10T20:00:00Z");
    await trip(a, "completed", "2031-03-08T15:59:59Z"); // Manila 03-08 23:59: out of range
    await trip(a, "completed", "2031-03-08T16:00:00Z"); // Manila 03-09 00:00: first day
    await trip(a, "completed", "2031-03-10T15:59:59Z"); // Manila 03-10 23:59
    await trip(a, "completed", "2031-03-10T16:00:00Z"); // Manila 03-11 00:00: today
    await trip(a, "completed", "2031-03-10T17:00:00Z", "terminal"); // today, terminal default
    await trip(a, "completed", "2031-03-10T17:10:00Z", "gps"); //      today, plain gps: not a terminal pickup
    await trip(a, "cancelled", null, "terminal"); //                   terminal default, not completed
    await trip(a, "cancelled", null); //                    not completed
    await trip(null, "completed", "2031-03-10T17:00:00Z"); // no terminal
    await trip(b, "completed", "2031-03-10T17:00:00Z");
    await walkUp(a, "completed", "2031-03-10T17:30:00Z"); // today
    await walkUp(a, "completed", "2031-03-10T17:45:00Z"); // today
    await walkUp(a, "cancelled", "2031-03-10T17:50:00Z"); // not completed
    await walkUp(b, "completed", "2031-03-09T01:00:00Z"); // Manila 03-09
    await walkUp(null, "completed", "2031-03-10T17:30:00Z"); // no terminal

    const stats = await terminalDailyStats(3, now);
    assert.equal(stats.today, "2031-03-11");
    assert.equal(stats.days, 3);
    const mine = stats.daily.filter((row) => terminalIds.includes(row.terminalId));
    const find = (date: string, terminalId: number) => mine.find((r) => r.date === date && r.terminalId === terminalId);

    assert.deepEqual(find("2031-03-11", a), { date: "2031-03-11", terminalId: a, trips: 3, walkUps: 2, terminalPickups: 1 });
    assert.deepEqual(find("2031-03-11", b), { date: "2031-03-11", terminalId: b, trips: 1, walkUps: 0, terminalPickups: 0 });
    assert.deepEqual(find("2031-03-10", a), { date: "2031-03-10", terminalId: a, trips: 1, walkUps: 0, terminalPickups: 0 });
    assert.deepEqual(find("2031-03-09", a), { date: "2031-03-09", terminalId: a, trips: 1, walkUps: 0, terminalPickups: 0 });
    assert.deepEqual(find("2031-03-09", b), { date: "2031-03-09", terminalId: b, trips: 0, walkUps: 1, terminalPickups: 0 });
    assert.equal(mine.length, 5, "no other (date, terminal) pair, and nothing before the range");
    assert.equal(mine.some((r) => r.date < "2031-03-09"), false);
  } finally {
    if (userIds.length > 0) {
      const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from trips where passenger_id in (${ids})`);
      await db.execute(sql`delete from walk_up_trips where driver_id in (${ids})`);
    }
    if (terminalIds.length > 0) {
      const tids = sql.join(terminalIds.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from trike_terminals where id in (${tids})`);
    }
    if (userIds.length > 0) {
      const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from users where id in (${ids})`);
    }
  }
});

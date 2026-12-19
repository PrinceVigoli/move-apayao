import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Anonymous wellness statistics (spec 2026-12-18-wellness-statistics-design)
 * against a real Postgres with the migrated schema (0030). Skipped unless
 * TEST_DATABASE_URL points at a disposable database.
 *
 * The statistics tables hold no identifiers, so a test cannot remove only
 * its own rows: every test empties both tables before and after it runs
 * (the database is disposable). Every test removes the users it created.
 * Each test holds withWellnessStatsLock throughout, so the other test files
 * that touch this global state (the retention test in wellness.db.test.ts,
 * the report test in reports/reports.db.test.ts) never run alongside it.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const STATS_VERSION = "2026-12-18";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  /** Today's Manila date, from the database clock. */
  const { rows: [clock] } = await db.execute<{ today: string }>(
    sql`select to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') as today`,
  );
  const today = clock!.today;
  const daysAgo = async (n: number) => {
    const { rows: [row] } = await db.execute<{ d: string }>(sql`select to_char(${today}::date - ${n}::int, 'YYYY-MM-DD') as d`);
    return row!.d;
  };

  /** An e-jeep driver who agreed to the given consent version at `consentedAt` (default: 60 days ago). */
  const createDriver = async (opts: { version?: string; consentedAt?: string } = {}) => {
    const email = `wstats-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, full_name) values (${email}, 'driver', 'Stats Driver') returning id`,
    );
    userIds.push(user!.id);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number)
      values (${user!.id}, 'e-jeepney', 'ejeep', 'approved', 'LIC', 'AB 1234')`);
    const consentedAt = opts.consentedAt ?? new Date(Date.now() - 60 * 86_400_000).toISOString();
    await db.execute(sql`
      insert into wellness_consents (driver_id, consented_at, consent_version)
      values (${user!.id}, ${consentedAt}, ${opts.version ?? STATS_VERSION})`);
    return user!.id;
  };

  /**
   * `count` back-to-back 5-minute windows for a driver from Manila wall-clock
   * `date` `time` (e.g. "06:00"), each with the given bpm and working-day hour.
   */
  const seedWindows = async (
    driverId: string,
    date: string,
    time: string,
    count: number,
    opts: { avgBpm?: number; maxBpm?: number; workdayHour?: number | null; receivedDaysAgo?: number } = {},
  ) => {
    const avg = opts.avgBpm ?? 80;
    const max = opts.maxBpm ?? 100;
    const received = opts.receivedDaysAgo === undefined ? sql`now()` : sql`now() - make_interval(days => ${opts.receivedDaysAgo})`;
    await db.execute(sql`
      insert into wellness_summaries (driver_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count, workday_hour, received_at)
      select ${driverId},
             ((${date}::date + ${time}::time) at time zone 'Asia/Manila') + make_interval(mins => 5 * i),
             ((${date}::date + ${time}::time) at time zone 'Asia/Manila') + make_interval(mins => 5 * i + 5),
             ${avg}, 60, ${max}, 60, ${opts.workdayHour === undefined ? 1 : opts.workdayHour}, ${received}
      from generate_series(0, ${count - 1}::int) as i`);
  };

  const monthly = async () => {
    const { rows } = await db.execute<{
      month: string;
      dimension: string;
      cell: string;
      kept_days: number;
      window_count: number;
      covered_seconds: number;
      sum_avg: number;
      sum_avg_sq: number;
      high_count: number;
      histogram: number[];
    }>(sql`select month, dimension, cell, kept_days, window_count, covered_seconds, sum_avg, sum_avg_sq, high_count, histogram
           from wellness_stats_monthly order by month, dimension, cell`);
    return rows;
  };

  const processedDays = async () => {
    const { rows } = await db.execute<{ d: string }>(sql`select to_char(manila_date, 'YYYY-MM-DD') as d from wellness_stats_days order by 1`);
    return rows.map((row) => row.d);
  };

  const summaryCount = async (driverIds: string[]) => {
    const ids = sql.join(driverIds.map((id) => sql`${id}`), sql`, `);
    const { rows: [row] } = await db.execute<{ n: number }>(sql`select count(*)::int as n from wellness_summaries where driver_id in (${ids})`);
    return row!.n;
  };

  const cleanup = async () => {
    await db.execute(sql`delete from wellness_stats_monthly`);
    await db.execute(sql`delete from wellness_stats_days`);
    await db.execute(sql`delete from sweeper_runs where name = 'wellness-retention'`);
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from wellness_summaries where driver_id in (${ids})`);
    await db.execute(sql`delete from wellness_consents where driver_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  const { aggregateWellnessStats } = await import("./wellness-stats-db");
  return { db, sql, today, daysAgo, createDriver, seedWindows, monthly, processedDays, summaryCount, cleanup, aggregateWellnessStats };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** A test that holds the wellness statistics lock and starts and ends with empty statistics tables. */
function statsTest(name: string, fn: (t: Setup) => Promise<void>): void {
  test(name, { skip }, async () => {
    const t = await setup();
    const { withWellnessStatsLock } = await import("./fixtures/wellness-stats-lock");
    await withWellnessStatsLock(async () => {
      try {
        await t.cleanup();
        await fn(t);
      } finally {
        await t.cleanup();
      }
    });
  });
}

statsTest("a morning with three drivers × 40 minutes becomes one month row with no identifiers", async (t) => {
  const day = await t.daysAgo(2);
  const drivers = [await t.createDriver(), await t.createDriver(), await t.createDriver()];
  for (const driver of drivers) await t.seedWindows(driver, day, "06:00", 8, { workdayHour: 2 });

  const result = await t.aggregateWellnessStats();
  assert.equal(result.days, 26, "today − 27 … today − 2");
  assert.equal(result.keptCells, 2, "morning and working-day hour 2");

  const rows = await t.monthly();
  const morning = rows.find((row) => row.dimension === "time_of_day" && row.cell === "morning");
  assert.ok(morning, "the morning row exists");
  assert.equal(morning.month, day.slice(0, 7));
  assert.equal(morning.kept_days, 1);
  assert.equal(morning.window_count, 24);
  assert.equal(morning.covered_seconds, 3 * 40 * 60);
  assert.equal(morning.sum_avg, 24 * 80);
  assert.equal(morning.sum_avg_sq, 24 * 80 * 80);
  assert.equal(morning.high_count, 0);
  assert.equal(morning.histogram.length, 19);
  assert.equal(morning.histogram[5], 24, "80 bpm is bucket 5 ([80, 90))");
  const hour = rows.find((row) => row.dimension === "workday_hour" && row.cell === "2");
  assert.ok(hour, "the working-day hour 2 row exists");
  assert.equal(hour.window_count, 24);
  assert.equal(rows.length, 2);
  assert.ok((await t.processedDays()).includes(day));

  const { rows: columns } = await t.db.execute<{ table_name: string; column_name: string }>(t.sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' and table_name in ('wellness_stats_monthly', 'wellness_stats_days')
    order by table_name, ordinal_position`);
  assert.deepEqual(
    columns.filter((c) => c.table_name === "wellness_stats_days").map((c) => c.column_name),
    ["manila_date", "processed_at"],
  );
  assert.deepEqual(
    columns.filter((c) => c.table_name === "wellness_stats_monthly").map((c) => c.column_name),
    // No write time either: it would date a month's last kept day.
    ["month", "dimension", "cell", "kept_days", "window_count", "covered_seconds", "sum_avg", "sum_avg_sq", "high_count", "histogram"],
  );
  const stored = JSON.stringify(rows);
  for (const driver of drivers) assert.ok(!stored.includes(driver), "no driver id is stored");
});

statsTest("two drivers only: the day is marked processed and no month row changes", async (t) => {
  const day = await t.daysAgo(3);
  for (let i = 0; i < 2; i++) await t.seedWindows(await t.createDriver(), day, "06:00", 24);
  const result = await t.aggregateWellnessStats();
  assert.equal(result.keptCells, 0);
  assert.deepEqual(await t.monthly(), []);
  assert.ok((await t.processedDays()).includes(day));
});

statsTest("a rerun, or two runs at once, counts a day once (Review Focus 3)", async (t) => {
  const day = await t.daysAgo(4);
  for (let i = 0; i < 3; i++) await t.seedWindows(await t.createDriver(), day, "11:00", 8);

  const both = await Promise.all([t.aggregateWellnessStats(), t.aggregateWellnessStats()]);
  assert.equal(both[0].keptCells + both[1].keptCells, 2, "midday and working-day hour 1, each kept by exactly one run");
  assert.equal(both[0].days + both[1].days, 26, "each day is processed by exactly one run");
  const afterBoth = await t.monthly();
  assert.deepEqual(
    afterBoth.map((row) => [row.dimension, row.cell, row.kept_days, row.window_count]),
    [
      ["time_of_day", "midday", 1, 24],
      ["workday_hour", "1", 1, 24],
    ],
  );

  assert.deepEqual(await t.aggregateWellnessStats(), { days: 0, keptCells: 0 }, "a second run adds nothing");
  assert.deepEqual(await t.monthly(), afterBoth);
});

statsTest("only days from today − 27 to today − 2 are processed", async (t) => {
  const drivers = [await t.createDriver(), await t.createDriver(), await t.createDriver()];
  const yesterday = await t.daysAgo(1);
  const tooOld = await t.daysAgo(28);
  for (const driver of drivers) {
    await t.seedWindows(driver, t.today, "00:10", 8);
    await t.seedWindows(driver, yesterday, "06:00", 8);
    await t.seedWindows(driver, tooOld, "06:00", 8);
  }
  const result = await t.aggregateWellnessStats();
  assert.equal(result.days, 26);
  assert.equal(result.keptCells, 0);
  assert.deepEqual(await t.monthly(), []);
  const days = await t.processedDays();
  assert.equal(days.length, 26);
  assert.equal(days[0], await t.daysAgo(27));
  assert.equal(days[days.length - 1], await t.daysAgo(2));
  for (const day of [t.today, yesterday, tooOld]) assert.ok(!days.includes(day), `${day} is not processed`);
});

statsTest("days missed while the API was down are all processed by the next run (Review Focus 2)", async (t) => {
  const drivers = [await t.createDriver(), await t.createDriver(), await t.createDriver()];
  const days = [await t.daysAgo(2), await t.daysAgo(6), await t.daysAgo(12)];
  for (const driver of drivers) for (const day of days) await t.seedWindows(driver, day, "15:00", 6);

  const result = await t.aggregateWellnessStats();
  assert.equal(result.keptCells, 6, "the afternoon and working-day hour 1 of each day");
  const afternoon = (await t.monthly()).filter((row) => row.cell === "afternoon");
  assert.equal(afternoon.reduce((total, row) => total + row.kept_days, 0), 3);
  assert.equal(afternoon.reduce((total, row) => total + row.window_count, 0), 3 * 3 * 6);
  // Days in the same month are added into one row: histograms element-wise.
  assert.equal(afternoon.reduce((total, row) => total + row.histogram[5]!, 0), 3 * 3 * 6);
  for (const row of afternoon) {
    assert.equal(row.histogram.length, 19);
    assert.equal(row.histogram.reduce((total, n) => total + n, 0), row.window_count);
  }
  const processed = await t.processedDays();
  for (const day of days) assert.ok(processed.includes(day));
});

statsTest("summaries under an older consent version, or from before the consent, are left out", async (t) => {
  const oldVersionDay = await t.daysAgo(3);
  const beforeConsentDay = await t.daysAgo(5);
  const a = await t.createDriver();
  const b = await t.createDriver();
  const oldVersion = await t.createDriver({ version: "2026-12-15" });
  const { rows: [late] } = await t.db.execute<{ at: string }>(
    t.sql`select to_char((${beforeConsentDay}::date + time '12:00') at time zone 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at`,
  );
  const consentedLate = await t.createDriver({ consentedAt: late!.at });
  for (const driver of [a, b, oldVersion]) await t.seedWindows(driver, oldVersionDay, "06:00", 8);
  for (const driver of [a, b, consentedLate]) await t.seedWindows(driver, beforeConsentDay, "06:00", 8);

  const result = await t.aggregateWellnessStats();
  assert.equal(result.keptCells, 0, "each morning has only two counting drivers");
  assert.deepEqual(await t.monthly(), []);
  const processed = await t.processedDays();
  assert.ok(processed.includes(oldVersionDay) && processed.includes(beforeConsentDay));
});

statsTest("withdrawn consent: the driver's summaries are left out", async (t) => {
  const day = await t.daysAgo(3);
  const drivers = [await t.createDriver(), await t.createDriver(), await t.createDriver()];
  for (const driver of drivers) await t.seedWindows(driver, day, "19:00", 8);
  await t.db.execute(t.sql`update wellness_consents set withdrawn_at = now() where driver_id = ${drivers[2]!}`);
  assert.equal((await t.aggregateWellnessStats()).keptCells, 0);
  assert.deepEqual(await t.monthly(), []);
});

statsTest("runWellnessRetention aggregates before it purges", async (t) => {
  const day = await t.daysAgo(5);
  const drivers = [await t.createDriver(), await t.createDriver(), await t.createDriver()];
  // Received 31 days ago (a delayed upload's clock, seeded directly): the
  // purge in this same run deletes these rows, so the statistics can only
  // hold them if the aggregation ran first.
  for (const driver of drivers) await t.seedWindows(driver, day, "06:00", 8, { receivedDaysAgo: 31 });

  const { runWellnessRetention } = await import("./wellness-db");
  const totals = await runWellnessRetention();
  assert.ok(totals && totals.summaries >= 24, "the 31-day-old rows were purged");
  assert.equal(await t.summaryCount(drivers), 0);
  const morning = (await t.monthly()).find((row) => row.cell === "morning");
  assert.ok(morning, "the day was aggregated before the purge");
  assert.equal(morning.kept_days, 1);
  assert.equal(morning.window_count, 24);
  assert.ok((await t.processedDays()).includes(day));
});

statsTest("the report holds a finished month back until the nightly step can no longer change it", async (t) => {
  const { loadWellnessStatsReport } = await import("./reports/wellness-stats");
  const { manilaDateRange } = await import("./manila-time");
  // A fixed past month and a "now" ten days after it, so the catch-up window
  // reaches into it; the nightly step itself (database clock) never touches
  // these dates.
  const range = manilaDateRange("2020-01-01", "2020-01-31");
  const now = new Date("2020-02-10T04:00:00Z"); // 12:00 Manila
  const histogram = `{${Array.from({ length: 19 }, (_, i) => (i === 5 ? 10 : 0)).join(",")}}`;
  await t.db.execute(t.sql`
    insert into wellness_stats_monthly (month, dimension, cell, kept_days, window_count, covered_seconds, sum_avg, sum_avg_sq, high_count, histogram)
    values ('2020-01', 'time_of_day', 'morning', 3, 10, 3000, 800, 64000, 0, ${histogram}::int[])`);
  // Processed: every day the step could still process (from 2020-01-13,
  // today − 27 − 1 day of margin) except the month's last day, as when the
  // API was down on the day it would have been processed.
  await t.db.execute(t.sql`
    insert into wellness_stats_days (manila_date)
    select d::date from generate_series(date '2020-01-13', date '2020-01-30', interval '1 day') as d`);

  const held = await loadWellnessStatsReport(range, now);
  assert.deepEqual(held.months, [], "a month that can still change is not shown");
  assert.deepEqual(held.unprocessed, ["2020-01"]);
  assert.deepEqual(held.rows, []);

  await t.db.execute(t.sql`insert into wellness_stats_days (manila_date) values (date '2020-01-31')`);
  const shown = await loadWellnessStatsReport(range, now);
  assert.deepEqual(shown.months, ["2020-01"], "every day that could change it is in: shown");
  assert.deepEqual(shown.unprocessed, []);
  assert.deepEqual(
    shown.rows.map((row) => [row.month, row.dimension, row.cell, row.keptDays, row.windowCount]),
    [["2020-01", "time_of_day", "morning", 3, 10]],
  );
  // Days older than the catch-up window can never be processed again:
  // 2020-01-01..12 were never marked, and the month is still shown above.
  // An unmarked day inside the window does hold it back again.
  await t.db.execute(t.sql`delete from wellness_stats_days where manila_date = date '2020-01-20'`);
  assert.deepEqual((await loadWellnessStatsReport(range, now)).unprocessed, ["2020-01"]);
});

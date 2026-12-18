import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import {
  db,
  wellnessConsentsTable,
  wellnessStatsDaysTable,
  wellnessStatsMonthlyTable,
  wellnessSummariesTable,
} from "@workspace/db";
import type { Transaction } from "./driver-lock";
import { WELLNESS_STATS_CONSENT_VERSION, keptDayCells, type StatsInputRow } from "./wellness-stats";

/**
 * Anonymous wellness statistics, database side (spec
 * 2026-12-18-wellness-statistics-design). The pure rules are in
 * wellness-stats.ts.
 *
 * The nightly step runs inside the wellness retention job, before its purge
 * (runWellnessRetention in wellness-db.ts). It aggregates each finished
 * Manila day from STATS_FIRST_DAY_AGO to STATS_LAST_DAY_AGO days back that is
 * not yet in `wellness_stats_days`, so days missed while the API was down are
 * caught up while their raw summaries still exist (30-day retention by
 * received_at). The lag of 2 days leaves time for a watch's late uploads.
 *
 * Each day is one transaction that inserts the day marker FIRST: a rerun, or
 * a second instance running at the same moment, finds the marker (or waits
 * on its uncommitted insert and then finds it) and skips the day, so no day
 * is ever counted twice. Driver IDs are read only to apply the 3-driver rule
 * in memory; nothing written or logged here holds one.
 */

/** The oldest day processed, in days before today (Manila). */
export const STATS_FIRST_DAY_AGO = 27;
/** The newest day processed, in days before today (Manila). */
export const STATS_LAST_DAY_AGO = 2;

export interface WellnessStatsRun {
  /** Days processed by this run (kept cells or not). */
  days: number;
  /** Day-cells that passed the 3-driver rule and were added to their month. */
  keptCells: number;
}

/** The summaries of one Manila day that may feed the statistics (the consent rule). */
async function eligibleSummaries(tx: Transaction, day: string): Promise<StatsInputRow[]> {
  const s = wellnessSummariesTable;
  const c = wellnessConsentsTable;
  const rows = await tx
    .select({
      driverId: s.driverId,
      windowStart: s.windowStart,
      windowEnd: s.windowEnd,
      avgBpm: s.avgBpm,
      maxBpm: s.maxBpm,
      workdayHour: s.workdayHour,
    })
    .from(s)
    .innerJoin(c, eq(c.driverId, s.driverId))
    .where(
      and(
        gte(s.windowStart, sql`(${day}::date)::timestamp at time zone 'Asia/Manila'`),
        lt(s.windowStart, sql`(${day}::date + 1)::timestamp at time zone 'Asia/Manila'`),
        gte(c.consentVersion, WELLNESS_STATS_CONSENT_VERSION),
        isNull(c.withdrawnAt),
        gte(s.windowStart, c.consentedAt),
      ),
    );
  return rows;
}

/**
 * Aggregates every unprocessed day in the window into the monthly rows.
 * Idempotent and safe to run concurrently. DB time only (rule 8).
 */
export async function aggregateWellnessStats(database: typeof db = db): Promise<WellnessStatsRun> {
  const pending = await database.execute<{ day: string }>(sql`
    select to_char(d, 'YYYY-MM-DD') as day
    from generate_series(
      (now() at time zone 'Asia/Manila')::date - ${STATS_FIRST_DAY_AGO}::int,
      (now() at time zone 'Asia/Manila')::date - ${STATS_LAST_DAY_AGO}::int,
      interval '1 day'
    ) as d
    where not exists (select 1 from wellness_stats_days where manila_date = d::date)
    order by d`);

  let days = 0;
  let keptCells = 0;
  for (const { day } of pending.rows) {
    const kept = await database.transaction(async (tx) => {
      const marked = await tx
        .insert(wellnessStatsDaysTable)
        .values({ manilaDate: day })
        .onConflictDoNothing()
        .returning({ manilaDate: wellnessStatsDaysTable.manilaDate });
      if (marked.length === 0) return null; // another run has (or is) processing this day

      const cells = keptDayCells(await eligibleSummaries(tx, day));
      const m = wellnessStatsMonthlyTable;
      for (const { dimension, cell, sums } of cells) {
        await tx
          .insert(m)
          .values({
            month: day.slice(0, 7),
            dimension,
            cell,
            keptDays: 1,
            windowCount: sums.windowCount,
            coveredSeconds: sums.coveredSeconds,
            sumAvg: sums.sumAvg,
            sumAvgSq: sums.sumAvgSq,
            highCount: sums.highCount,
            histogram: sums.histogram,
          })
          .onConflictDoUpdate({
            target: [m.month, m.dimension, m.cell],
            set: {
              keptDays: sql`${m.keptDays} + 1`,
              windowCount: sql`${m.windowCount} + excluded.window_count`,
              coveredSeconds: sql`${m.coveredSeconds} + excluded.covered_seconds`,
              sumAvg: sql`${m.sumAvg} + excluded.sum_avg`,
              sumAvgSq: sql`${m.sumAvgSq} + excluded.sum_avg_sq`,
              highCount: sql`${m.highCount} + excluded.high_count`,
              histogram: sql`array(
                select coalesce(a, 0) + coalesce(b, 0)
                from unnest(${m.histogram}, excluded.histogram) with ordinality as h(a, b, i)
                order by i)`,
              updatedAt: sql`now()`,
            },
          });
      }
      return cells.length;
    });
    if (kept === null) continue;
    days++;
    keptCells += kept;
  }
  return { days, keptCells };
}

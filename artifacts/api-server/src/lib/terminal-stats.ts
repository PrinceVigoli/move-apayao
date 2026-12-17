import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { addDays, manilaDate, manilaDateRange, manilaDaySql } from "./manila-time";

export const TERMINAL_STATS_DEFAULT_DAYS = 14;
export const TERMINAL_STATS_MAX_DAYS = 90;

export interface TerminalDailyStat {
  /** Manila calendar date, YYYY-MM-DD. */
  date: string;
  terminalId: number;
  /** Completed app trips booked from this terminal, by completion day. */
  trips: number;
  /** Completed walk-up trips started at this terminal, by end day. */
  walkUps: number;
  /** Of `trips`, those whose pickup the app defaulted to the nearest terminal. */
  terminalPickups: number;
}

export interface TerminalStats {
  /** Today in Manila (server clock). The last day of the range. */
  today: string;
  days: number;
  /** Only (date, terminal) pairs with at least one completed trip or walk-up. */
  daily: TerminalDailyStat[];
}

/**
 * Completed trips and walk-ups per terminal per Manila day, for the last
 * `days` days including today. Trips with no terminal are not counted.
 */
export async function terminalDailyStats(days: number, now: Date = new Date()): Promise<TerminalStats> {
  const today = manilaDate(now);
  const range = manilaDateRange(addDays(today, -(days - 1)), today);
  const tripDay = manilaDaySql(sql`completed_at`);
  const walkUpDay = manilaDaySql(sql`ended_at`);

  const { rows } = await db.execute<{ date: string; terminal_id: number; trips: number; walk_ups: number; terminal_pickups: number }>(sql`
    select date::text as date, terminal_id, sum(trips)::int as trips, sum(walk_ups)::int as walk_ups,
           sum(terminal_pickups)::int as terminal_pickups
    from (
      select ${tripDay} as date, terminal_id, count(*)::int as trips, 0 as walk_ups,
             (count(*) filter (where pickup_source = 'terminal'))::int as terminal_pickups
      from trips
      where terminal_id is not null and status = 'completed'
        and completed_at >= ${range.start} and completed_at < ${range.endExclusive}
      group by 1, 2
      union all
      select ${walkUpDay} as date, terminal_id, 0 as trips, count(*)::int as walk_ups, 0 as terminal_pickups
      from walk_up_trips
      where terminal_id is not null and status = 'completed'
        and ended_at >= ${range.start} and ended_at < ${range.endExclusive}
      group by 1, 2
    ) counts
    group by date, terminal_id
    order by date desc, terminal_id
  `);

  return {
    today,
    days,
    daily: rows.map((row) => ({
      date: row.date,
      terminalId: Number(row.terminal_id),
      trips: Number(row.trips),
      walkUps: Number(row.walk_ups),
      terminalPickups: Number(row.terminal_pickups),
    })),
  };
}

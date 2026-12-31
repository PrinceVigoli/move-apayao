import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { isIsoDate } from "./iso-date";

/**
 * The one place that knows what "a day" means for MOVE Apayao: a calendar
 * day in Asia/Manila (UTC+8 all year, no daylight saving). Reports, schedules
 * and "today" checks all use these helpers so they can never drift apart.
 *
 * Dates are plain `YYYY-MM-DD` strings. Ranges are half-open
 * `[start, endExclusive)` instants, ready for `>=` / `<` comparisons.
 * "Today" always comes from the server clock, never from a client.
 */

export const MANILA_TIME_ZONE = "Asia/Manila";
export const MANILA_UTC_OFFSET = "+08:00";
const MANILA_OFFSET_MS = 8 * 60 * 60_000;
const DAY_MS = 86_400_000;

export interface ManilaRange {
  /** First Manila date in the range. */
  startDate: string;
  /** Last Manila date in the range (inclusive). */
  endDate: string;
  /** 00:00 Manila on startDate. */
  start: Date;
  /** 00:00 Manila on the day after endDate. */
  endExclusive: Date;
}

/** The Manila calendar date of an instant (default: now). */
export function manilaDate(now: Date = new Date()): string {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  weekday: "short",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * A moment in the words of an email or a phone message. Put together from its
 * parts: some versions of Node write a narrow blank before PM, which not every
 * mail program and phone can show.
 */
export function manilaWords(at: Date): { clock: string; dayAndMonth: string; day: string; weekday: string } {
  const part = Object.fromEntries(PARTS.formatToParts(at).map(({ type, value }) => [type, value]));
  const dayAndMonth = `${part.day} ${part.month}`;
  return {
    /** "4:00 PM" */
    clock: `${part.hour}:${part.minute} ${part.dayPeriod}`,
    /** "31 Dec" */
    dayAndMonth,
    /** "31 Dec 2026" */
    day: `${dayAndMonth} ${part.year}`,
    /** "Thu, Dec 31", as the passenger app writes it. */
    weekday: `${part.weekday}, ${part.month} ${part.day}`,
  };
}

function assertDate(date: string): void {
  if (!isIsoDate(date)) throw new Error(`Invalid date: ${date}`);
}

/** Calendar arithmetic on a `YYYY-MM-DD` date (time zone independent). */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 00:00 Manila on `date`, as an instant. */
function manilaMidnight(date: string): Date {
  return new Date(`${date}T00:00:00${MANILA_UTC_OFFSET}`);
}

/** Whole Manila days from startDate through endDate. */
export function manilaDateRange(startDate: string, endDate: string): ManilaRange {
  assertDate(startDate);
  assertDate(endDate);
  return {
    startDate,
    endDate,
    start: manilaMidnight(startDate),
    endExclusive: manilaMidnight(addDays(endDate, 1)),
  };
}

export function manilaDayRange(date: string): ManilaRange {
  return manilaDateRange(date, date);
}

/** The Monday-to-Sunday week that contains `date`. */
export function manilaWeekRange(date: string): ManilaRange {
  assertDate(date);
  const sinceMonday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(date, -sinceMonday);
  return manilaDateRange(monday, addDays(monday, 6));
}

/** The calendar month that contains `date`. */
export function manilaMonthRange(date: string): ManilaRange {
  assertDate(date);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return manilaDateRange(`${date.slice(0, 7)}-01`, lastDay);
}

export type ParsedManilaRange = { ok: true; range: ManilaRange } | { ok: false; error: string };

/**
 * Strict `from`/`to` query parsing for reports (Part 9 range rules): both are
 * real `YYYY-MM-DD` Manila dates, inclusive, `to` on or after `from`, at most
 * `maxDays` days, and `to` not after today in Manila unless `allowFuture`.
 * Nothing is clamped or defaulted: anything else is an error for a 400.
 */
export function parseManilaRange(
  from: unknown,
  to: unknown,
  { maxDays = 366, allowFuture = false, now = new Date() }: { maxDays?: number; allowFuture?: boolean; now?: Date } = {},
): ParsedManilaRange {
  if (typeof from !== "string" || typeof to !== "string" || !isIsoDate(from) || !isIsoDate(to)) {
    return { ok: false, error: "from and to must be dates written as YYYY-MM-DD" };
  }
  if (to < from) return { ok: false, error: "to must be on or after from" };
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (days > maxDays) return { ok: false, error: `The range can be at most ${maxDays} days` };
  if (!allowFuture && to > manilaDate(now)) return { ok: false, error: "to can't be after today (Asia/Manila)" };
  return { ok: true, range: manilaDateRange(from, to) };
}

/**
 * The zone as an inline SQL literal. It must not be a bound parameter:
 * Postgres compares GROUP BY and SELECT expressions textually, and two
 * placeholders ($1, $4) count as different expressions.
 */
export const MANILA_ZONE_SQL = sql.raw(`'${MANILA_TIME_ZONE}'`);

/** `(<timestamptz> AT TIME ZONE 'Asia/Manila')::date` — the Manila date of a column. */
export function manilaDaySql(column: SQLWrapper): SQL<string> {
  return sql<string>`(${column} at time zone ${MANILA_ZONE_SQL})::date`;
}

/** `(now() AT TIME ZONE 'Asia/Manila')::date` — today in Manila by the DB clock. */
export const MANILA_TODAY_SQL: SQL<string> = sql<string>`(now() at time zone ${MANILA_ZONE_SQL})::date`;

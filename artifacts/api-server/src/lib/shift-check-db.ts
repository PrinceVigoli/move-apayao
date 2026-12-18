import { and, asc, desc, eq, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  driverShiftChecksTable,
  usersTable,
  type DriverShiftCheck,
} from "@workspace/db";
import type { DriverApp } from "./app-variant";
import { driverScopeCondition, type AdminScope } from "./admin-scope";
import type { Transaction } from "./driver-lock";
import { MANILA_TODAY_SQL } from "./manila-time";
import { summariseDay, type DayCheckStatus } from "./shift-check";

/**
 * Part 15 pre-shift checks against the database. "Today" is always the
 * database clock's Manila date (rules 9 and 10, A11), the same expression
 * the dispatch eligibility filter uses (C2), so the two can never disagree.
 */

type Executor = Transaction | typeof db;

export interface ShiftCheckView {
  id: number;
  manilaDate: string;
  checkedAt: string;
  answers: Record<string, boolean>;
  passed: boolean;
  failedItems: string[];
  note: string | null;
  app: string | null;
}

export function shiftCheckView(row: DriverShiftCheck): ShiftCheckView {
  return {
    id: row.id,
    manilaDate: row.manilaDate,
    checkedAt: row.checkedAt.toISOString(),
    answers: row.answers,
    passed: row.passed,
    failedItems: row.failedItems,
    note: row.note,
    app: row.app,
  };
}

/**
 * Whether the LATEST attempt of today's Manila date (DB clock) passed, for
 * the driver id expression `driverId` (M3 ruling: a later failed attempt
 * revokes an earlier pass). False when there is no attempt today.
 */
export function latestPassedTodaySql(driverId: SQLWrapper | string): SQL<boolean> {
  return sql<boolean>`coalesce((
    select c.passed from driver_shift_checks c
    where c.driver_id = ${driverId} and c.manila_date = ${MANILA_TODAY_SQL}
    order by c.checked_at desc, c.id desc
    limit 1
  ), false)`;
}

/**
 * C2 / M3, the dispatch side: a shift with no check date (an old build) is
 * always valid; one with a date is valid only while that date is today and
 * today's latest attempt passed. Used by eligibility, queue join and the
 * queue sweeper, all on the DB clock (M1). Mirrors `shiftValidFor`.
 */
export function shiftCheckValidSql(shiftCheckDate: SQLWrapper, driverId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`(${shiftCheckDate} is null
    or (${shiftCheckDate} = ${MANILA_TODAY_SQL} and ${latestPassedTodaySql(driverId)}))`;
}

/**
 * Today's Manila date and whether the driver is cleared: the latest attempt
 * today passed. Call it inside the go-online or run-control transaction (A11).
 */
export async function passedCheckToday(
  executor: Executor,
  driverId: string,
): Promise<{ today: string; passed: boolean }> {
  const { rows } = await executor.execute<{ today: string; passed: boolean }>(sql`
    select ${MANILA_TODAY_SQL}::text as today, ${latestPassedTodaySql(driverId)} as passed`);
  const row = rows[0]!;
  return { today: String(row.today), passed: row.passed === true };
}

export type RecordOutcome = { kind: "created"; check: DriverShiftCheck } | { kind: "replay"; check: DriverShiftCheck };

/**
 * Stores one attempt inside `trx` (the caller holds the driver lock). A
 * second submit with the same `clientRequestId` (a double tap or a retry,
 * even a concurrent one) inserts nothing and returns the stored attempt
 * (C18): `ON CONFLICT DO NOTHING`, then read it back.
 */
export async function recordShiftCheck(
  trx: Transaction,
  driverId: string,
  input: {
    answers: Record<string, boolean>;
    passed: boolean;
    failedItems: string[];
    note: string | null;
    app: DriverApp | null;
    clientRequestId: string;
  },
): Promise<RecordOutcome> {
  const [inserted] = await trx
    .insert(driverShiftChecksTable)
    .values({
      driverId,
      manilaDate: sql`${MANILA_TODAY_SQL}`,
      answers: input.answers,
      passed: input.passed,
      failedItems: input.failedItems,
      note: input.note,
      app: input.app,
      clientRequestId: input.clientRequestId,
    })
    .onConflictDoNothing({ target: [driverShiftChecksTable.driverId, driverShiftChecksTable.clientRequestId] })
    .returning();
  if (inserted) return { kind: "created", check: inserted };
  const [stored] = await trx
    .select()
    .from(driverShiftChecksTable)
    .where(
      and(
        eq(driverShiftChecksTable.driverId, driverId),
        eq(driverShiftChecksTable.clientRequestId, input.clientRequestId),
      ),
    );
  if (!stored) throw new Error("Shift check conflict without a stored row");
  return { kind: "replay", check: stored };
}

/**
 * The driver's check for today: the latest attempt, which decides the day
 * (M3); null when nothing was submitted today.
 */
export async function todaysCheck(driverId: string): Promise<DriverShiftCheck | null> {
  const [row] = await db
    .select()
    .from(driverShiftChecksTable)
    .where(and(eq(driverShiftChecksTable.driverId, driverId), sql`${driverShiftChecksTable.manilaDate} = ${MANILA_TODAY_SQL}`))
    .orderBy(desc(driverShiftChecksTable.checkedAt), desc(driverShiftChecksTable.id))
    .limit(1);
  return row ?? null;
}

export interface AdminShiftCheckRow {
  driverId: string;
  fullName: string | null;
  serviceClass: string;
  municipality: string | null;
  approvalStatus: string;
  status: DayCheckStatus;
  lastCheckedAt: string | null;
  failedItems: string[];
  note: string | null;
  attempts: Array<{
    id: number;
    checkedAt: string;
    passed: boolean;
    failedItems: string[];
    note: string | null;
    app: string | null;
  }>;
}

/**
 * The dashboard's day view: every approved driver in `scope` (Not done when
 * they have no attempt), plus any in-scope driver with an attempt that day
 * who is no longer approved, so no failed attempt drops out of sight.
 * Explicit columns only: no password hash, contact data or answers JSON.
 */
export async function adminShiftChecksForDay(date: string, scope: AdminScope): Promise<AdminShiftCheckRow[]> {
  // One snapshot for both reads (rule 19): a check submitted in between can't
  // appear in the attempts without its driver row, or the other way round.
  return db.transaction((trx) => readDay(trx, date, scope), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

async function readDay(trx: Transaction, date: string, scope: AdminScope): Promise<AdminShiftCheckRow[]> {
  const hasAttempt = sql`exists (
    select 1 from ${driverShiftChecksTable}
    where ${driverShiftChecksTable.driverId} = ${driverProfilesTable.userId}
      and ${driverShiftChecksTable.manilaDate} = ${date}
  )`;
  const drivers = await trx
    .select({
      driverId: driverProfilesTable.userId,
      fullName: usersTable.fullName,
      serviceClass: driverProfilesTable.serviceClass,
      municipality: driverProfilesTable.municipality,
      approvalStatus: driverProfilesTable.approvalStatus,
    })
    .from(driverProfilesTable)
    .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(
      and(
        driverScopeCondition(scope, driverProfilesTable.municipality),
        or(
          and(
            eq(driverProfilesTable.approvalStatus, "approved"),
            eq(usersTable.role, "driver"),
            // M9: deactivated or deleted accounts aren't "Not done" every day.
            eq(usersTable.isActive, true),
          ),
          hasAttempt,
        ),
      ),
    )
    .orderBy(asc(usersTable.fullName), asc(driverProfilesTable.userId));
  if (drivers.length === 0) return [];

  const attempts = await trx
    .select({
      id: driverShiftChecksTable.id,
      driverId: driverShiftChecksTable.driverId,
      checkedAt: driverShiftChecksTable.checkedAt,
      passed: driverShiftChecksTable.passed,
      failedItems: driverShiftChecksTable.failedItems,
      note: driverShiftChecksTable.note,
      app: driverShiftChecksTable.app,
    })
    .from(driverShiftChecksTable)
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, driverShiftChecksTable.driverId))
    .where(
      and(
        eq(driverShiftChecksTable.manilaDate, date),
        driverScopeCondition(scope, driverProfilesTable.municipality),
      ),
    )
    .orderBy(asc(driverShiftChecksTable.checkedAt), asc(driverShiftChecksTable.id));

  const byDriver = new Map<string, typeof attempts>();
  for (const attempt of attempts) {
    const list = byDriver.get(attempt.driverId) ?? [];
    list.push(attempt);
    byDriver.set(attempt.driverId, list);
  }

  return drivers.map((driver) => {
    const own = byDriver.get(driver.driverId) ?? [];
    const summary = summariseDay(own);
    return {
      ...driver,
      status: summary.status,
      lastCheckedAt: summary.lastCheckedAt?.toISOString() ?? null,
      failedItems: summary.failedItems,
      note: summary.note,
      attempts: own.map((a) => ({
        id: a.id,
        checkedAt: a.checkedAt.toISOString(),
        passed: a.passed,
        failedItems: a.failedItems,
        note: a.note,
        app: a.app,
      })),
    };
  });
}

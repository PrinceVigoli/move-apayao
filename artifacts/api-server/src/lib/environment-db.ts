import { and, asc, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  environmentalFactorSetsTable,
  etrikeDutySessionsTable,
  fixedLoopRunsTable,
  tripsTable,
  usersTable,
  walkUpTripsTable,
} from "@workspace/db";
import { driverIdScopeCondition, type AdminScope } from "./admin-scope";
import type { Transaction } from "./driver-lock";
import {
  ESTIMATED_LABEL,
  MEASURED_DISTANCE_SOURCES,
  calculateImpact,
  factorGapsForPeriod,
  factorSetFor,
  factorSetsApplied,
  isBackdatedCorrection,
  normalizeFactors,
  type AppliedFactorSet,
  type EnvironmentalFactors,
  type FactorSet,
  type ImpactDay,
  type ImpactFigures,
} from "./environment";
import { MANILA_ZONE_SQL, manilaDate, manilaDaySql, type ManilaRange } from "./manila-time";
import { isUniqueViolation } from "./pg-errors";
import type { ServiceClass } from "./service-class";

type Reader = Transaction | typeof db;

/** The default for the province-wide callers (the impact card, `/admin/environment`). */
const PROVINCE_SCOPE: AdminScope = { kind: "province" };

/** All factor sets, oldest first (the table is small: one row per change). */
export async function loadFactorSets(reader: Reader): Promise<FactorSet[]> {
  const rows = await reader
    .select({
      id: environmentalFactorSetsTable.id,
      effectiveFrom: environmentalFactorSetsTable.effectiveFrom,
      sourceNote: environmentalFactorSetsTable.sourceNote,
      factors: environmentalFactorSetsTable.factors,
      createdAt: environmentalFactorSetsTable.createdAt,
    })
    .from(environmentalFactorSetsTable)
    .orderBy(asc(environmentalFactorSetsTable.effectiveFrom));
  return rows.map((r) => ({ ...r, factors: normalizeFactors(r.factors), createdAt: r.createdAt.toISOString() }));
}

/**
 * Completed trike trips in the range with no `vehicle_class` (legacy rows).
 * No factor set can apply without a class, so they add no km; they are
 * counted here so the summary never under-reports silently (review M3).
 */
export async function loadNoClassCount(
  reader: Reader,
  range: Pick<ManilaRange, "start" | "endExclusive">,
  scope: AdminScope = PROVINCE_SCOPE,
): Promise<number> {
  const [row] = await reader
    .select({ count: sql<number>`count(*)::int` })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.status, "completed"),
        isNull(tripsTable.vehicleClass),
        gte(tripsTable.completedAt, range.start),
        lt(tripsTable.completedAt, range.endExclusive),
        driverIdScopeCondition(scope, tripsTable.driverId),
      ),
    );
  return row?.count ?? 0;
}

/**
 * The Manila date of the earliest e-trike duty session: from then on e-trike
 * km are GPS km driven on duty (ruling R7), read from data, not configured.
 * Null until a session exists.
 */
export async function loadEtrikeGpsKmFrom(reader: Reader): Promise<string | null> {
  const [row] = await reader
    .select({ date: sql<string | null>`(min(${etrikeDutySessionsTable.startedAt}) at time zone ${MANILA_ZONE_SQL})::date::text` })
    .from(etrikeDutySessionsTable);
  return row?.date ?? null;
}

/**
 * Everything the summary and the report read, in one repeatable-read,
 * read-only transaction (rule 19). `scope` (Part 14, Task 35) narrows the km
 * to items driven by a town's drivers; the dashboard's impact card and
 * `/admin/environment` stay province-wide and pass the province. The factor
 * sets are configuration, the same for every scope.
 */
export async function loadImpactInputs(range: ManilaRange, scope: AdminScope, database: typeof db = db): Promise<ImpactInputs> {
  return database.transaction(
    async (trx) => ({
      sets: await loadFactorSets(trx),
      days: await loadImpactDays(trx, range, scope),
      noClassCount: await loadNoClassCount(trx, range, scope),
      etrikeGpsKmFrom: await loadEtrikeGpsKmFrom(trx),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export interface ImpactInputs {
  sets: FactorSet[];
  days: ImpactDay[];
  noClassCount: number;
  etrikeGpsKmFrom: string | null;
}

/** A Manila day as `YYYY-MM-DD` text, whatever the driver's date parsing. GROUP BY keeps the bare expression. */
const asText = (day: SQL<string>) => sql<string>`(${day})::text`;

const MEASURED_SQL = sql.join(
  MEASURED_DISTANCE_SOURCES.map((s) => sql`${s}`),
  sql`, `,
);

/**
 * Km driven per (class, Manila day) in the range, from completed trike trips
 * (`travelled_km`, C8 — never the route `distance_km`), completed e-jeep runs
 * (`distance_km`, measured), completed walk-ups (`distance_m`) and closed
 * e-trike duty sessions (GPS `distance_km`, class etrike). Each item
 * is dated by when it finished. An item counts as measured when its stored
 * distance is present and its source is one of MEASURED_DISTANCE_SOURCES;
 * otherwise it is counted as unmeasured and adds no km. `scope` (Part 14)
 * keeps only items whose driver is registered in a town; the default is the
 * province.
 */
export async function loadImpactDays(
  reader: Reader,
  range: Pick<ManilaRange, "start" | "endExclusive">,
  scope: AdminScope = PROVINCE_SCOPE,
): Promise<ImpactDay[]> {
  const tripDay = manilaDaySql(tripsTable.completedAt);
  const tripMeasured = sql`${tripsTable.travelledKm} is not null and ${tripsTable.travelledKmSource} in (${MEASURED_SQL})`;
  const tripRows = await reader
    .select({
      date: asText(tripDay),
      serviceClass: tripsTable.vehicleClass,
      km: sql<number>`coalesce(sum(${tripsTable.travelledKm}) filter (where ${tripMeasured}), 0)::float8`.mapWith(Number),
      measured: sql<number>`count(*) filter (where ${tripMeasured})::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.status, "completed"),
        inArray(tripsTable.vehicleClass, ["ctrike", "etrike"]),
        gte(tripsTable.completedAt, range.start),
        lt(tripsTable.completedAt, range.endExclusive),
        driverIdScopeCondition(scope, tripsTable.driverId),
      ),
    )
    .groupBy(tripDay, tripsTable.vehicleClass);

  const runDay = manilaDaySql(fixedLoopRunsTable.endedAt);
  const runMeasured = sql`${fixedLoopRunsTable.distanceKm} is not null and ${fixedLoopRunsTable.distanceSource} in (${MEASURED_SQL})`;
  const runRows = await reader
    .select({
      date: asText(runDay),
      km: sql<number>`coalesce(sum(${fixedLoopRunsTable.distanceKm}) filter (where ${runMeasured}), 0)::float8`.mapWith(Number),
      measured: sql<number>`count(*) filter (where ${runMeasured})::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(fixedLoopRunsTable)
    .where(
      and(
        eq(fixedLoopRunsTable.status, "completed"),
        gte(fixedLoopRunsTable.endedAt, range.start),
        lt(fixedLoopRunsTable.endedAt, range.endExclusive),
        driverIdScopeCondition(scope, fixedLoopRunsTable.driverId),
      ),
    )
    .groupBy(runDay);

  const walkUpDay = manilaDaySql(walkUpTripsTable.endedAt);
  const walkUpMeasured = sql`${walkUpTripsTable.distanceM} is not null and ${walkUpTripsTable.distanceSource} in (${MEASURED_SQL})`;
  const walkUpRows = await reader
    .select({
      date: asText(walkUpDay),
      serviceClass: walkUpTripsTable.serviceClass,
      km: sql<number>`coalesce(sum(${walkUpTripsTable.distanceM}) filter (where ${walkUpMeasured}), 0)::float8 / 1000`.mapWith(Number),
      measured: sql<number>`count(*) filter (where ${walkUpMeasured})::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(walkUpTripsTable)
    .where(
      and(
        eq(walkUpTripsTable.status, "completed"),
        gte(walkUpTripsTable.endedAt, range.start),
        lt(walkUpTripsTable.endedAt, range.endExclusive),
        driverIdScopeCondition(scope, walkUpTripsTable.driverId),
      ),
    )
    .groupBy(walkUpDay, walkUpTripsTable.serviceClass);

  const dutyDay = manilaDaySql(etrikeDutySessionsTable.endedAt);
  const dutyRows = await reader
    .select({
      date: asText(dutyDay),
      km: sql<number>`coalesce(sum(${etrikeDutySessionsTable.distanceKm}), 0)::float8`.mapWith(Number),
      measured: sql<number>`count(*) filter (where ${etrikeDutySessionsTable.distanceKm} is not null)::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(etrikeDutySessionsTable)
    .where(
      and(
        gte(etrikeDutySessionsTable.endedAt, range.start),
        lt(etrikeDutySessionsTable.endedAt, range.endExclusive),
        driverIdScopeCondition(scope, etrikeDutySessionsTable.driverId),
      ),
    )
    .groupBy(dutyDay);

  const days: ImpactDay[] = [];
  const push = (date: string, serviceClass: ServiceClass, r: { km: number; measured: number; total: number }) =>
    days.push({ date: String(date), serviceClass, km: r.km, measuredCount: r.measured, unmeasuredCount: r.total - r.measured });
  for (const r of tripRows) push(r.date, r.serviceClass as ServiceClass, r);
  for (const r of runRows) push(r.date, "ejeep", r);
  for (const r of walkUpRows) push(r.date, r.serviceClass as ServiceClass, r);
  for (const r of dutyRows) push(r.date, "etrike", r);
  return days;
}

export interface ImpactSummary {
  from: string;
  to: string;
  estimated: true;
  label: typeof ESTIMATED_LABEL;
  /** Unrounded; round only for display. */
  byClass: Record<ServiceClass, ImpactFigures>;
  total: ImpactFigures;
  /** Gaps that actually nulled a figure in this period (classes with measured km). */
  missingFactors: string[];
  /** Gaps in the factors that apply to the period, all classes, independent of km. */
  factorGaps: string[];
  /** Completed trike trips with no class (legacy); not in any figure. */
  noClassCount: number;
  /** Manila date e-trike km became GPS km on duty, or null before the first session. */
  etrikeGpsKmFrom: string | null;
  factorSets: AppliedFactorSet[];
}

/** Pure assembly of the summary response from the loaded rows. */
export function buildImpactSummary(
  range: Pick<ManilaRange, "startDate" | "endDate">,
  inputs: { sets: FactorSet[]; days: ImpactDay[]; noClassCount: number; etrikeGpsKmFrom: string | null },
): ImpactSummary {
  const result = calculateImpact(inputs.days, inputs.sets);
  const factorSets = factorSetsApplied(inputs.sets, range.startDate, range.endDate);
  return {
    from: range.startDate,
    to: range.endDate,
    estimated: true,
    label: ESTIMATED_LABEL,
    byClass: result.byClass,
    total: result.total,
    missingFactors: result.missingFactors,
    factorGaps: factorGapsForPeriod(factorSets, range.startDate),
    noClassCount: inputs.noClassCount,
    etrikeGpsKmFrom: inputs.etrikeGpsKmFrom,
    factorSets,
  };
}

/** The dashboard impact card's data, read in one repeatable-read, read-only transaction (rule 19). */
export async function loadImpactSummary(range: ManilaRange): Promise<ImpactSummary> {
  // The impact card and /admin/environment are provincial-only (Part 14).
  return buildImpactSummary(range, await loadImpactInputs(range, PROVINCE_SCOPE));
}

export interface FactorSetView {
  id: number;
  effectiveFrom: string;
  sourceNote: string;
  factors: EnvironmentalFactors;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
}

/** Every set, newest effective date first, plus the one in effect today (Manila). */
export async function listFactorSets(now = new Date()): Promise<{ today: string; currentId: number | null; sets: FactorSetView[] }> {
  const rows = await db
    .select({
      id: environmentalFactorSetsTable.id,
      effectiveFrom: environmentalFactorSetsTable.effectiveFrom,
      sourceNote: environmentalFactorSetsTable.sourceNote,
      factors: environmentalFactorSetsTable.factors,
      createdBy: environmentalFactorSetsTable.createdBy,
      createdByName: usersTable.fullName,
      createdAt: environmentalFactorSetsTable.createdAt,
    })
    .from(environmentalFactorSetsTable)
    .leftJoin(usersTable, eq(usersTable.id, environmentalFactorSetsTable.createdBy))
    .orderBy(desc(environmentalFactorSetsTable.effectiveFrom));
  const sets = rows.map((r) => ({ ...r, factors: normalizeFactors(r.factors), createdAt: r.createdAt.toISOString() }));
  const today = manilaDate(now);
  return { today, currentId: factorSetFor(sets, today)?.id ?? null, sets };
}

export type CreateFactorSetResult = { status: "created"; set: FactorSetView } | { status: "conflict" };

/**
 * Inserts a new set and its `environment_factors.created` audit row in one
 * transaction. The caller has already validated the date rule (C14). A
 * concurrent create for the same `effectiveFrom` loses on the unique key
 * and gets `conflict` (409).
 *
 * The audit's `correction` is whether a backdated set was actually applied
 * (`effectiveFrom` before today, Manila); `correctionRequested` is the flag
 * as sent.
 */
export async function createFactorSet(
  input: { effectiveFrom: string; sourceNote: string; correction: boolean; factors: EnvironmentalFactors; today: string },
  actor: { id: string; fullName: string | null },
): Promise<CreateFactorSetResult> {
  try {
    const created = await db.transaction(async (trx) => {
      const [row] = await trx
        .insert(environmentalFactorSetsTable)
        .values({
          effectiveFrom: input.effectiveFrom,
          sourceNote: input.sourceNote,
          factors: input.factors,
          createdBy: actor.id,
        })
        .returning();
      await trx.insert(auditLogsTable).values({
        actorUserId: actor.id,
        action: "environment_factors.created",
        metadata: {
          factorSetId: row!.id,
          effectiveFrom: input.effectiveFrom,
          correction: isBackdatedCorrection(input),
          correctionRequested: input.correction,
        },
      });
      return row!;
    });
    return {
      status: "created",
      set: {
        id: created.id,
        effectiveFrom: created.effectiveFrom,
        sourceNote: created.sourceNote,
        factors: normalizeFactors(created.factors),
        createdBy: created.createdBy,
        createdByName: actor.fullName,
        createdAt: created.createdAt.toISOString(),
      },
    };
  } catch (err) {
    if (isUniqueViolation(err)) return { status: "conflict" };
    throw err;
  }
}

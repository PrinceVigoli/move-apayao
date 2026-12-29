import { Router, type IRouter } from "express";
import { sql, eq, and, gte, lt, desc, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { etrikeDutySessionsTable, tripsTable, fareTransactionsTable, incidentReportsTable, usersTable, fixedLoopRunsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import { parsePagination, parseDateRange } from "../lib/http";
import { hasProvincialAdminAccess, type AuthenticatedRequest } from "../middlewares/auth";
import { z } from "zod";
import { loadEtrikeGpsKmFrom } from "../lib/environment-db";
import { MANILA_TIME_ZONE, manilaDateRange, manilaDaySql } from "../lib/manila-time";
import { walkUpTripsTable } from "@workspace/db";
import { mergeEarningDays } from "../lib/earnings";
import { WALK_UP_SERVICE_LABEL } from "../lib/walk-up";
import { CANCEL_ACTORS } from "../lib/cancel-reasons";
import { tripView } from "../lib/trip-view";
import {
  CANCEL_STATS_WINDOW_DAYS,
  summarizeDriverCancellations,
  summarizePassengerCancellations,
} from "../lib/cancel-stats";

const router: IRouter = Router();

// Reporting days are Manila days (lib/manila-time.ts). manilaDaySql inlines
// the zone as a literal so SELECT and GROUP BY render identically.
const REPORTING_TIME_ZONE = MANILA_TIME_ZONE;
const reportingRange = manilaDateRange;

/**
 * GET /api/analytics/daily?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 */
router.get(
  "/analytics/daily",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const { startDate, endDate } = parseDateRange(req.query);
    const range = reportingRange(startDate, endDate);
    const reportingDay = manilaDaySql(tripsTable.createdAt);

    const dailyTrips = await db
      .select({
        date: reportingDay,
        tripCount: sql<number>`count(*)::int`,
        completedCount: sql<number>`count(*) filter (where ${tripsTable.status} = 'completed')::int`,
        cancelledCount: sql<number>`count(*) filter (where ${tripsTable.status} = 'cancelled')::int`,
        uniquePassengers: sql<number>`count(distinct ${tripsTable.passengerId})::int`,
        // SOW "passenger count": actual riders moved, not distinct accounts —
        // a group booking of 5 counts as 5. Only completed trips count.
        totalPassengers: sql<number>`coalesce(sum(${tripsTable.passengerCount}) filter (where ${tripsTable.status} = 'completed'), 0)::int`,
        totalFareCollected: sql<number>`coalesce(sum(${tripsTable.fareAmount}) filter (where ${tripsTable.status} = 'completed'), 0)`,
        avgTripDurationMinutes: sql<number>`
          coalesce(avg(
            extract(epoch from (${tripsTable.completedAt} - ${tripsTable.startedAt})) / 60
          ) filter (where ${tripsTable.status} = 'completed'), 0)
        `,
      })
      .from(tripsTable)
      .where(
        and(
          gte(tripsTable.createdAt, range.start),
          lt(tripsTable.createdAt, range.endExclusive),
        ),
      )
      .groupBy(reportingDay)
      .orderBy(reportingDay);

    const dailyDistance = await loadDailyDistance(range);
    const etrikeGpsKmFrom = await loadEtrikeGpsKmFrom(db);

    res.json({ dailyTrips, dailyDistance, etrikeGpsKmFrom, startDate, endDate, reportingTimeZone: REPORTING_TIME_ZONE });
  },
);

/**
 * Kilometres per reporting day. E-jeep: completed runs by the day they ended.
 * Trikes: completed trips by the day they completed, using the GPS-measured
 * distance when there is one and the booked estimate otherwise. Runs whose
 * distance is not recorded yet add to the run count and to ejeepUnmeasuredRuns.
 * E-trike km also include closed LGU duty sessions (GPS km while on duty), by the day they ended.
 */
async function loadDailyDistance(range: { start: Date; endExclusive: Date }) {
  const runDay = manilaDaySql(fixedLoopRunsTable.endedAt);
  const tripDay = manilaDaySql(tripsTable.completedAt);

  const runRows = await db
    .select({
      date: runDay,
      km: sql<number>`coalesce(sum(${fixedLoopRunsTable.distanceKm}), 0)::float8`,
      runs: sql<number>`count(*)::int`,
      partial: sql<number>`count(*) filter (where ${fixedLoopRunsTable.distanceSource} in ('gps_partial', 'osrm_partial'))::int`,
      noGps: sql<number>`count(*) filter (where ${fixedLoopRunsTable.distanceSource} = 'no_gps')::int`,
      unmeasured: sql<number>`count(*) filter (where ${fixedLoopRunsTable.distanceSource} is null)::int`,
    })
    .from(fixedLoopRunsTable)
    .where(
      and(
        eq(fixedLoopRunsTable.status, "completed"),
        gte(fixedLoopRunsTable.endedAt, range.start),
        lt(fixedLoopRunsTable.endedAt, range.endExclusive),
      ),
    )
    .groupBy(runDay);

  const tripKm = sql`coalesce(${tripsTable.travelledKm}, ${tripsTable.distanceKm})`;
  const tripRows = await db
    .select({
      date: tripDay,
      etrikeKm: sql<number>`coalesce(sum(${tripKm}) filter (where ${tripsTable.vehicleClass} = 'etrike'), 0)::float8`,
      ctrikeKm: sql<number>`coalesce(sum(${tripKm}) filter (where ${tripsTable.vehicleClass} = 'ctrike'), 0)::float8`,
      estimatedTrips: sql<number>`count(*) filter (where ${tripsTable.travelledKm} is null or ${tripsTable.travelledKmSource} = 'no_gps')::int`,
      partialTrips: sql<number>`count(*) filter (where ${tripsTable.travelledKmSource} in ('gps_partial', 'osrm_partial'))::int`,
    })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.status, "completed"),
        inArray(tripsTable.vehicleClass, ["etrike", "ctrike"]),
        gte(tripsTable.completedAt, range.start),
        lt(tripsTable.completedAt, range.endExclusive),
      ),
    )
    .groupBy(tripDay);

  const dutyDay = manilaDaySql(etrikeDutySessionsTable.endedAt);
  const dutyRows = await db
    .select({
      date: dutyDay,
      km: sql<number>`coalesce(sum(${etrikeDutySessionsTable.distanceKm}), 0)::float8`,
    })
    .from(etrikeDutySessionsTable)
    .where(and(gte(etrikeDutySessionsTable.endedAt, range.start), lt(etrikeDutySessionsTable.endedAt, range.endExclusive)))
    .groupBy(dutyDay);

  const blank = (date: string) => ({
    date, ejeepKm: 0, ejeepRuns: 0, ejeepPartialRuns: 0, ejeepNoGpsRuns: 0,
    ejeepUnmeasuredRuns: 0, etrikeKm: 0, ctrikeKm: 0, trikeKmEstimatedTrips: 0, trikeKmPartialTrips: 0,
  });
  const byDate = new Map<string, ReturnType<typeof blank>>();
  const row = (date: string) => {
    let existing = byDate.get(date);
    if (!existing) {
      existing = blank(date);
      byDate.set(date, existing);
    }
    return existing;
  };
  for (const r of runRows) {
    Object.assign(row(r.date), { ejeepKm: r.km, ejeepRuns: r.runs, ejeepPartialRuns: r.partial, ejeepNoGpsRuns: r.noGps, ejeepUnmeasuredRuns: r.unmeasured });
  }
  for (const t of tripRows) {
    Object.assign(row(t.date), { etrikeKm: t.etrikeKm, ctrikeKm: t.ctrikeKm, trikeKmEstimatedTrips: t.estimatedTrips, trikeKmPartialTrips: t.partialTrips });
  }
  for (const d of dutyRows) row(d.date).etrikeKm += d.km;
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * GET /api/analytics/summary
 */
router.get(
  "/analytics/summary",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const [tripStats] = await db
      .select({
        total: sql<number>`count(*)::int`,
        completed: sql<number>`count(*) filter (where ${tripsTable.status} = 'completed')::int`,
        cancelled: sql<number>`count(*) filter (where ${tripsTable.status} = 'cancelled')::int`,
        inProgress: sql<number>`count(*) filter (where ${tripsTable.status} = 'in_progress')::int`,
        totalRevenue: sql<number>`coalesce(sum(${tripsTable.fareAmount}) filter (where ${tripsTable.status} = 'completed'), 0)`,
      })
      .from(tripsTable);

    const [userStats] = await db
      .select({
        totalUsers: sql<number>`count(*)::int`,
        passengers: sql<number>`count(*) filter (where ${usersTable.role} = 'passenger')::int`,
        drivers: sql<number>`count(*) filter (where ${usersTable.role} = 'driver')::int`,
        admins: sql<number>`count(*) filter (where ${usersTable.role} = 'admin')::int`,
      })
      .from(usersTable);

    const [incidentStats] = await db
      .select({
        total: sql<number>`count(*)::int`,
        open: sql<number>`count(*) filter (where ${incidentReportsTable.status} = 'open')::int`,
        openWithoutSos: sql<number>`count(*) filter (where ${incidentReportsTable.status} = 'open' and ${incidentReportsTable.type} <> 'sos')::int`,
        accidents: sql<number>`count(*) filter (where ${incidentReportsTable.type} = 'accident')::int`,
        floods: sql<number>`count(*) filter (where ${incidentReportsTable.type} = 'flood')::int`,
      })
      .from(incidentReportsTable);

    res.json({ trips: tripStats, users: userStats, incidents: incidentStats });
  },
);

/**
 * GET /api/analytics/trips
 */
router.get(
  "/analytics/trips",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    const parsedFilters = z.object({
      status: z.enum(["requested", "matched", "accepted", "arrived", "in_progress", "completed", "cancelled"]).optional(),
      driverId: z.string().uuid().optional(),
      passengerId: z.string().uuid().optional(),
      // Part 23: who cancelled, and why.
      cancelledByRole: z.enum(CANCEL_ACTORS).optional(),
      cancelReasonCode: z.string().regex(/^[a-z_]{1,64}$/).optional(),
    }).safeParse(req.query);
    if (!parsedFilters.success) {
      res.status(400).json({ error: "Invalid analytics filter" });
      return;
    }
    const {
      status: statusFilter,
      driverId: driverIdFilter,
      passengerId: passengerIdFilter,
      cancelledByRole,
      cancelReasonCode,
    } = parsedFilters.data;

    const filters = [];
    if (statusFilter) filters.push(eq(tripsTable.status, statusFilter));
    if (driverIdFilter) filters.push(eq(tripsTable.driverId, driverIdFilter));
    if (passengerIdFilter) filters.push(eq(tripsTable.passengerId, passengerIdFilter));
    if (cancelledByRole) filters.push(eq(tripsTable.cancelledByRole, cancelledByRole));
    if (cancelReasonCode) filters.push(eq(tripsTable.cancelReasonCode, cancelReasonCode));

    const trips = await db
      .select()
      .from(tripsTable)
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(desc(tripsTable.createdAt))
      .limit(limit)
      .offset(offset);

    res.json({ trips: trips.map((trip) => tripView(trip, "admin")), limit, offset });
  },
);

/**
 * GET /api/analytics/cancellations?driverId=… | ?passengerId=…[&startDate=&endDate=]
 *
 * Part 23, over Manila calendar days (rule 10; trips by `created_at`, like
 * the other analytics routes). The default is the 30 Manila days ending
 * today, so the dashboard card and the Part 9 report agree at day
 * boundaries. For a driver, their own cancels
 * (count, rate over accepted trips, by reason), passenger no-shows, and the
 * passenger cancels on their trips, kept separate and never counted against
 * them; for a passenger, their own cancels. Information only: no flags, no
 * penalties.
 */
router.get(
  "/analytics/cancellations",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const parsed = z
      .object({ driverId: z.string().uuid().optional(), passengerId: z.string().uuid().optional() })
      .refine((q) => Boolean(q.driverId) !== Boolean(q.passengerId))
      .safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Give exactly one of driverId or passengerId" });
      return;
    }
    const { driverId, passengerId } = parsed.data;
    // Today and the 29 days before it, unless startDate/endDate are given.
    const { startDate, endDate } = parseDateRange(req.query, { defaultDays: CANCEL_STATS_WINDOW_DAYS - 1 });
    const range = reportingRange(startDate, endDate);
    const rows = await db
      .select({
        status: tripsTable.status,
        acceptedAt: tripsTable.acceptedAt,
        cancelledByRole: tripsTable.cancelledByRole,
        cancelReasonCode: tripsTable.cancelReasonCode,
        fareConfirmStatus: tripsTable.fareConfirmStatus,
      })
      .from(tripsTable)
      .where(
        and(
          driverId ? eq(tripsTable.driverId, driverId) : eq(tripsTable.passengerId, passengerId!),
          gte(tripsTable.createdAt, range.start),
          lt(tripsTable.createdAt, range.endExclusive),
        ),
      );
    res.json({
      startDate,
      endDate,
      reportingTimeZone: REPORTING_TIME_ZONE,
      windowDays: Math.round((range.endExclusive.getTime() - range.start.getTime()) / 86_400_000),
      driver: driverId ? summarizeDriverCancellations(rows) : null,
      passenger: passengerId ? summarizePassengerCancellations(rows) : null,
    });
  },
);

/**
 * GET /api/analytics/earnings
 */
router.get("/analytics/earnings", requireAuth, requireRole("driver", "admin"), async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;

  const requestedDriverId = z.string().uuid().optional().safeParse(req.query.driverId);
  if (!requestedDriverId.success) {
    res.status(400).json({ error: "Invalid driver ID" });
    return;
  }

  const driverId =
    hasProvincialAdminAccess(authReq.user.role) && requestedDriverId.data
      ? requestedDriverId.data
      : authReq.user.id;

  const { startDate, endDate } = parseDateRange(req.query);
  const range = reportingRange(startDate, endDate);
  const reportingDay = manilaDaySql(tripsTable.completedAt);
  const walkUpDay = manilaDaySql(walkUpTripsTable.endedAt);

  // Both sources in one repeatable-read, read-only snapshot (rule 19).
  const { appDays, walkUpDays } = await db.transaction(
    async (trx) => {
      const appDays = await trx
        .select({
          date: reportingDay,
          count: sql<number>`count(*)::int`,
          total: sql<number>`coalesce(sum(${tripsTable.fareAmount}), 0)::float8`.mapWith(Number),
        })
        .from(tripsTable)
        .where(
          and(
            eq(tripsTable.driverId, driverId),
            eq(tripsTable.status, "completed"),
            gte(tripsTable.completedAt, range.start),
            lt(tripsTable.completedAt, range.endExclusive),
          ),
        )
        .groupBy(reportingDay)
        .orderBy(reportingDay);
      // Walk-ups: their own source, "C-Trike/E-Trike (walk-up)" (Part 11).
      const walkUpDays = await trx
        .select({
          date: walkUpDay,
          count: sql<number>`count(*)::int`,
          total: sql<number>`coalesce(sum(${walkUpTripsTable.fare}), 0)::float8`.mapWith(Number),
        })
        .from(walkUpTripsTable)
        .where(
          and(
            eq(walkUpTripsTable.driverId, driverId),
            eq(walkUpTripsTable.status, "completed"),
            gte(walkUpTripsTable.endedAt, range.start),
            lt(walkUpTripsTable.endedAt, range.endExclusive),
          ),
        )
        .groupBy(walkUpDay)
        .orderBy(walkUpDay);
      return { appDays, walkUpDays };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  res.json({
    earnings: mergeEarningDays(appDays, walkUpDays),
    driverId,
    startDate,
    endDate,
    reportingTimeZone: REPORTING_TIME_ZONE,
    walkUpServiceLabel: WALK_UP_SERVICE_LABEL,
  });
});

export default router;

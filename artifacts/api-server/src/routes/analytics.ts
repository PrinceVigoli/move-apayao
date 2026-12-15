import { Router, type IRouter } from "express";
import { sql, eq, and, gte, lt, desc, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { tripsTable, fareTransactionsTable, incidentReportsTable, usersTable, fixedLoopRunsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middlewares/auth";
import { parsePagination, parseDateRange } from "../lib/http";
import { hasProvincialAdminAccess, type AuthenticatedRequest } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

const REPORTING_TIME_ZONE = process.env.REPORTING_TIME_ZONE ?? "Asia/Manila";
const REPORTING_UTC_OFFSET = process.env.REPORTING_UTC_OFFSET ?? "+08:00";

// Postgres must see the same GROUP BY expression as the SELECT one. Binding
// the zone as a parameter gives each use its own placeholder ($1, $4), which
// Postgres treats as different expressions and rejects. Inline a validated
// literal instead so every use is textually identical.
if (!/^[A-Za-z0-9_+\-/]+$/.test(REPORTING_TIME_ZONE)) {
  throw new Error(`Invalid REPORTING_TIME_ZONE: ${REPORTING_TIME_ZONE}`);
}
const reportingZone = sql.raw(`'${REPORTING_TIME_ZONE}'`);

function reportingRange(startDate: string, endDate: string): { start: Date; endExclusive: Date } {
  const start = new Date(`${startDate}T00:00:00${REPORTING_UTC_OFFSET}`);
  const endStart = new Date(`${endDate}T00:00:00${REPORTING_UTC_OFFSET}`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(endStart.getTime())) {
    throw new Error("Invalid reporting date range");
  }
  return { start, endExclusive: new Date(endStart.getTime() + 24 * 60 * 60 * 1000) };
}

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
    const reportingDay = sql<string>`timezone(${reportingZone}, ${tripsTable.createdAt})::date`;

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

    res.json({ dailyTrips, dailyDistance, startDate, endDate, reportingTimeZone: REPORTING_TIME_ZONE });
  },
);

/**
 * Kilometres per reporting day. E-jeep: completed runs by the day they ended.
 * Trikes: completed trips by the day they completed, using the GPS-measured
 * distance when there is one and the booked estimate otherwise. Runs whose
 * distance is not recorded yet add to the run count and to ejeepUnmeasuredRuns.
 */
async function loadDailyDistance(range: { start: Date; endExclusive: Date }) {
  const runDay = sql<string>`timezone(${reportingZone}, ${fixedLoopRunsTable.endedAt})::date`;
  const tripDay = sql<string>`timezone(${reportingZone}, ${tripsTable.completedAt})::date`;

  const runRows = await db
    .select({
      date: runDay,
      km: sql<number>`coalesce(sum(${fixedLoopRunsTable.distanceKm}), 0)::float8`,
      runs: sql<number>`count(*)::int`,
      partial: sql<number>`count(*) filter (where ${fixedLoopRunsTable.distanceSource} = 'gps_partial')::int`,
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
      partialTrips: sql<number>`count(*) filter (where ${tripsTable.travelledKmSource} = 'gps_partial')::int`,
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
    }).safeParse(req.query);
    if (!parsedFilters.success) {
      res.status(400).json({ error: "Invalid analytics filter" });
      return;
    }
    const { status: statusFilter, driverId: driverIdFilter, passengerId: passengerIdFilter } = parsedFilters.data;

    const filters = [];
    if (statusFilter) filters.push(eq(tripsTable.status, statusFilter));
    if (driverIdFilter) filters.push(eq(tripsTable.driverId, driverIdFilter));
    if (passengerIdFilter) filters.push(eq(tripsTable.passengerId, passengerIdFilter));

    const trips = await db
      .select()
      .from(tripsTable)
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(desc(tripsTable.createdAt))
      .limit(limit)
      .offset(offset);

    res.json({ trips, limit, offset });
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
  const reportingDay = sql<string>`timezone(${reportingZone}, ${tripsTable.completedAt})::date`;

  const earnings = await db
    .select({
      date: reportingDay,
      tripCount: sql<number>`count(*)::int`,
      totalEarnings: sql<number>`coalesce(sum(${tripsTable.fareAmount}), 0)`,
      avgFare: sql<number>`coalesce(avg(${tripsTable.fareAmount}), 0)`,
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

  res.json({ earnings, driverId, startDate, endDate, reportingTimeZone: REPORTING_TIME_ZONE });
});

export default router;

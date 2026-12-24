import { and, eq, gte, isNotNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  db,
  driverProfilesTable,
  fixedLoopReservationRatingsTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  fleetVehiclesTable,
  tripRatingsTable,
  tripsTable,
  usersTable,
  walkUpTripsTable,
} from "@workspace/db";
import { driverIdScopeCondition, driverScopeCondition, vehicleScopeCondition, type AdminScope } from "../admin-scope";
import type { Transaction } from "../driver-lock";
import { MEASURED_DISTANCE_SOURCES } from "../earnings";
import type { ManilaRange } from "../manila-time";
import { SERVICE_CLASSES, type ServiceClass } from "../service-class";
import {
  REPORT_SNAPSHOT,
  SERVICE_CLASS_LABELS,
  TOP_N,
  averageOf,
  capNote,
  capRows,
  keepInScope,
  roundKm,
  roundMoney,
  roundRatio,
  topN,
  type KpiRow,
  type ReportColumn,
  type ReportDatabase,
  type ReportDocument,
} from "./common";

/**
 * The `drivers` report, "Driver and vehicle performance" (Part 9, with the
 * Part 23 cancellation columns). Rows are per driver and per vehicle, so
 * they are bounded by the fleet, not by trip volume: every row is loaded and
 * the KPIs are sums over them (A15); only the sheets are capped.
 *
 * Periods match the `trips` report: trike trips by booking time, walk-ups by
 * start time, e-jeep runs and their ratings by service date. Km are measured
 * km (C8). Hours online are not recorded (availability sessions are not
 * stored, see earnings-db.ts), so that column is left out and noted.
 */

export const DRIVERS_REPORT = { key: "drivers", title: "Driver and vehicle performance" } as const;

const CLASS_LABELS = SERVICE_CLASS_LABELS;

export const MIN_RATINGS_FOR_TOP = 5;

// ---------------------------------------------------------------------------
// Sources and rows (pure)

export interface DriverProfileSource {
  driverId: string;
  name: string | null;
  serviceClass: string;
  approvalStatus: string;
  /** The profile's town (Part 14); the loader keeps only profiles in the admin's scope. */
  municipality?: string | null;
}

export interface DriverTripAgg {
  driverId: string;
  completed: number;
  /** Trips the driver accepted (the cancel-rate base, as cancel-stats.ts). */
  accepted: number;
  /** Driver cancels, passenger no-shows excluded (Part 23). */
  driverCancels: number;
  /** Driver cancels with reason passenger_no_show: the passenger's, never the driver's. */
  passengerNoShows: number;
  /** Passenger cancels on this driver's trips. */
  passengerCancels: number;
  /** Measured km of completed trips. */
  km: number;
  /** Recorded fares of completed trips. */
  fares: number;
}

export interface DriverWalkUpAgg {
  driverId: string;
  completed: number;
  km: number;
  fares: number;
}

export interface DriverRunAgg {
  driverId: string;
  completed: number;
  km: number;
}

/** Ratings of the driver by passengers; several sources may name one driver. */
export interface DriverRatingAgg {
  driverId: string;
  sum: number;
  count: number;
}

export interface DriverSources {
  profiles: DriverProfileSource[];
  trips: DriverTripAgg[];
  walkUps: DriverWalkUpAgg[];
  runs: DriverRunAgg[];
  ratings: DriverRatingAgg[];
}

export interface DriverReportRow {
  driverId: string;
  name: string;
  serviceClass: string;
  classLabel: string;
  tripsCompleted: number;
  walkUpsCompleted: number;
  runsCompleted: number;
  driverCancellations: number;
  /** Fraction; null without accepted trips. */
  driverCancelRate: number | null;
  passengerNoShows: number;
  passengerCancellations: number;
  km: number;
  /** Null for a driver with no fare-bearing work who drives an e-jeep (no fares recorded). */
  fares: number | null;
  averageRating: number | null;
  ratingCount: number;
  /** For the weighted average in the Summary. */
  ratingSum: number;
}

/** Own cancels over accepted trips, 4 decimals; null without accepted trips. */
export function driverCancelRate(driverCancels: number, accepted: number): number | null {
  return accepted > 0 ? roundRatio(driverCancels / accepted) : null;
}

function classLabel(serviceClass: string): string {
  return CLASS_LABELS[serviceClass as ServiceClass] ?? serviceClass;
}

export const completedWork = (r: DriverReportRow): number => r.tripsCompleted + r.walkUpsCompleted + r.runsCompleted;

/** Approved drivers and anyone with work or ratings in the period, by name. */
export function buildDriverRows(sources: DriverSources): DriverReportRow[] {
  const byId = <T extends { driverId: string }>(rows: T[]) => new Map(rows.map((r) => [r.driverId, r]));
  const trips = byId(sources.trips);
  const walkUps = byId(sources.walkUps);
  const runs = byId(sources.runs);
  const ratings = new Map<string, { sum: number; count: number }>();
  for (const r of sources.ratings) {
    const acc = ratings.get(r.driverId) ?? { sum: 0, count: 0 };
    acc.sum += r.sum;
    acc.count += r.count;
    ratings.set(r.driverId, acc);
  }
  const rows: DriverReportRow[] = [];
  for (const p of sources.profiles) {
    const t = trips.get(p.driverId);
    const w = walkUps.get(p.driverId);
    const run = runs.get(p.driverId);
    const rating = ratings.get(p.driverId);
    const active = Boolean(t || w || run || rating);
    if (p.approvalStatus !== "approved" && !active) continue;
    const fareBearing = t != null || w != null || p.serviceClass !== "ejeep";
    rows.push({
      driverId: p.driverId,
      name: p.name?.trim() || "(no name)",
      serviceClass: p.serviceClass,
      classLabel: classLabel(p.serviceClass),
      tripsCompleted: t?.completed ?? 0,
      walkUpsCompleted: w?.completed ?? 0,
      runsCompleted: run?.completed ?? 0,
      driverCancellations: t?.driverCancels ?? 0,
      driverCancelRate: driverCancelRate(t?.driverCancels ?? 0, t?.accepted ?? 0),
      passengerNoShows: t?.passengerNoShows ?? 0,
      passengerCancellations: t?.passengerCancels ?? 0,
      km: roundKm((t?.km ?? 0) + (w?.km ?? 0) + (run?.km ?? 0)),
      fares: fareBearing ? roundMoney((t?.fares ?? 0) + (w?.fares ?? 0)) : null,
      averageRating: averageOf(rating?.sum ?? 0, rating?.count ?? 0),
      ratingCount: rating?.count ?? 0,
      ratingSum: rating?.sum ?? 0,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.driverId.localeCompare(b.driverId));
}

export interface DriverKpis {
  drivers: number;
  /** Drivers with at least one completed trip, walk-up or run. */
  activeDrivers: number;
  tripsCompleted: number;
  walkUpsCompleted: number;
  runsCompleted: number;
  driverCancellations: number;
  passengerNoShows: number;
  passengerCancellations: number;
  km: number;
  fares: number | null;
  /** Weighted by the number of ratings. */
  averageRating: number | null;
  ratingCount: number;
}

export interface DriversSummary {
  byClass: Record<ServiceClass, DriverKpis>;
  all: DriverKpis;
  topByCompleted: DriverReportRow[];
  topByRating: DriverReportRow[];
}

function driverKpis(rows: DriverReportRow[], faresApply: boolean): DriverKpis {
  const sum = (f: (r: DriverReportRow) => number | null) => rows.reduce((a, r) => a + (f(r) ?? 0), 0);
  const ratingCount = sum((r) => r.ratingCount);
  return {
    drivers: rows.length,
    activeDrivers: rows.filter((r) => completedWork(r) > 0).length,
    tripsCompleted: sum((r) => r.tripsCompleted),
    walkUpsCompleted: sum((r) => r.walkUpsCompleted),
    runsCompleted: sum((r) => r.runsCompleted),
    driverCancellations: sum((r) => r.driverCancellations),
    passengerNoShows: sum((r) => r.passengerNoShows),
    passengerCancellations: sum((r) => r.passengerCancellations),
    km: roundKm(sum((r) => r.km)),
    fares: faresApply ? roundMoney(sum((r) => r.fares)) : null,
    averageRating: averageOf(sum((r) => r.ratingSum), ratingCount),
    ratingCount,
  };
}

export function summarizeDrivers(rows: DriverReportRow[]): DriversSummary {
  const byClass = Object.fromEntries(
    SERVICE_CLASSES.map((c) => {
      const classRows = rows.filter((r) => r.serviceClass === c);
      return [c, driverKpis(classRows, c !== "ejeep" || classRows.some((r) => r.fares != null))];
    }),
  ) as Record<ServiceClass, DriverKpis>;
  return {
    byClass,
    all: driverKpis(rows, true),
    topByCompleted: topN(
      rows.filter((r) => completedWork(r) > 0),
      TOP_N,
      (a, b) => completedWork(b) - completedWork(a) || a.name.localeCompare(b.name),
    ),
    topByRating: topN(
      rows.filter((r) => r.ratingCount >= MIN_RATINGS_FOR_TOP),
      TOP_N,
      (a, b) => (b.averageRating ?? 0) - (a.averageRating ?? 0) || b.ratingCount - a.ratingCount || a.name.localeCompare(b.name),
    ),
  };
}

export interface VehicleSource {
  plate: string | null;
  vehicleType: string | null;
  completed: number;
  km: number;
  lastSeenAt: Date | null;
  /** An active fleet vehicle: listed even without work. */
  listed: boolean;
}

export interface VehicleReportRow {
  plate: string;
  vehicleType: string | null;
  tripsCompleted: number;
  km: number;
  lastSeenAt: Date | null;
}

export const normalizePlate = (plate: string | null | undefined): string =>
  (plate ?? "").trim().replace(/\s+/g, " ").toUpperCase();

/**
 * One row per plate: fleet vehicles and the plates drivers registered, merged
 * by normalised plate. The first source that names a type wins, so pass the
 * fleet registry first. Last seen is the newest position of the vehicle or
 * of a driver registered with that plate.
 */
export function buildVehicleRows(sources: VehicleSource[]): VehicleReportRow[] {
  const merged = new Map<string, VehicleReportRow & { listed: boolean }>();
  for (const s of sources) {
    const plate = normalizePlate(s.plate);
    if (!plate) continue;
    const row = merged.get(plate) ?? { plate, vehicleType: null, tripsCompleted: 0, km: 0, lastSeenAt: null, listed: false };
    row.vehicleType ??= s.vehicleType;
    row.tripsCompleted += s.completed;
    row.km += s.km;
    if (s.lastSeenAt && (!row.lastSeenAt || s.lastSeenAt > row.lastSeenAt)) row.lastSeenAt = s.lastSeenAt;
    row.listed ||= s.listed;
    merged.set(plate, row);
  }
  return [...merged.values()]
    .filter((r) => r.listed || r.tripsCompleted > 0)
    .map(({ listed: _listed, ...r }) => ({ ...r, km: roundKm(r.km) }))
    .sort((a, b) => a.plate.localeCompare(b.plate));
}

// ---------------------------------------------------------------------------
// Document (pure)

export interface DriversReportData {
  period: { from: string; to: string };
  drivers: DriverReportRow[];
  vehicles: VehicleReportRow[];
  summary: DriversSummary;
}

const DRIVER_COLUMNS: ReportColumn[] = [
  { header: "Name", key: "name", type: "text", width: 26 },
  { header: "Class", key: "classLabel", type: "text", width: 10 },
  { header: "Trips completed", key: "tripsCompleted", type: "int", width: 10 },
  { header: "Walk-ups completed", key: "walkUpsCompleted", type: "int", width: 10 },
  { header: "Runs completed", key: "runsCompleted", type: "int", width: 10 },
  { header: "Driver cancellations", key: "driverCancellations", type: "int", width: 12 },
  { header: "Driver cancel rate", key: "driverCancelRate", type: "percent", width: 11 },
  { header: "Passenger no-shows", key: "passengerNoShows", type: "int", width: 11 },
  { header: "Passenger cancellations on their trips", key: "passengerCancellations", type: "int", width: 15 },
  { header: "Km", key: "km", type: "km", width: 11 },
  { header: "Recorded fares PHP", key: "fares", type: "money", width: 12 },
  { header: "Average rating", key: "averageRating", type: "rating", width: 9 },
  { header: "Rating count", key: "ratingCount", type: "int", width: 9 },
];

const VEHICLE_COLUMNS: ReportColumn[] = [
  { header: "Plate", key: "plate", type: "text", width: 14 },
  { header: "Type", key: "vehicleType", type: "text", width: 14 },
  { header: "Trips / runs completed", key: "tripsCompleted", type: "int", width: 12 },
  { header: "Km", key: "km", type: "km", width: 11 },
  { header: "Last seen", key: "lastSeenAt", type: "datetime", width: 17 },
];

export function driversDocument(data: DriversReportData): ReportDocument {
  const { summary } = data;
  const figures = [...SERVICE_CLASSES.map((c) => summary.byClass[c]), summary.all];
  const row = (label: string, type: KpiRow["type"], pick: (k: DriverKpis) => number | null): KpiRow => ({
    label,
    type,
    values: figures.map(pick),
  });
  const driverCap = capNote("Drivers", capRows(data.drivers));
  const vehicleCap = capNote("Vehicles", capRows(data.vehicles));
  const topDriverColumns: ReportColumn[] = [
    { header: "Driver", key: "name", type: "text" },
    { header: "Class", key: "classLabel", type: "text" },
  ];
  return {
    key: DRIVERS_REPORT.key,
    title: DRIVERS_REPORT.title,
    period: data.period,
    notes: [
      ...(driverCap ? [driverCap] : []),
      ...(vehicleCap ? [vehicleCap] : []),
      "Hours online are not recorded (driver availability sessions are not stored), so the report has no hours-online column.",
      "Listed: approved drivers, and any driver with work or ratings in the period, under their current class.",
      "Trike trips are dated by booking time, walk-ups by start time, e-jeep runs and their ratings by service date.",
      "Driver cancellations exclude passenger no-shows, which are shown separately and never counted against the driver. The cancel rate is driver cancellations over trips the driver accepted.",
      "A trip the passenger ended because they did not accept a higher fare counts for nobody: it is in neither the accepted trips nor the cancellations.",
      "Km are measured km (GPS or road-matched) of completed trips, walk-ups and e-jeep runs. Recorded fares are trike and walk-up fares; e-jeep fares are not recorded.",
      "A vehicle's plate is the fleet vehicle on the trip where there is one, otherwise the driver's registered plate.",
    ],
    kpiTables: [
      {
        columns: [...SERVICE_CLASSES.map((c) => CLASS_LABELS[c]), "All drivers"],
        rows: [
          row("Drivers listed", "int", (k) => k.drivers),
          row("Drivers with completed work", "int", (k) => k.activeDrivers),
          row("Trips completed", "int", (k) => k.tripsCompleted),
          row("Walk-ups completed", "int", (k) => k.walkUpsCompleted),
          row("Runs completed", "int", (k) => k.runsCompleted),
          row("Driver cancellations", "int", (k) => k.driverCancellations),
          row("Passenger no-shows", "int", (k) => k.passengerNoShows),
          row("Passenger cancellations on their trips", "int", (k) => k.passengerCancellations),
          row("Km (measured)", "km", (k) => k.km),
          row("Recorded fares PHP", "money", (k) => k.fares),
          row("Average rating", "rating", (k) => k.averageRating),
          row("Ratings", "int", (k) => k.ratingCount),
        ],
      },
      { columns: ["Value"], rows: [{ label: "Vehicles listed", type: "int", values: [data.vehicles.length] }] },
    ],
    sheets: [
      { name: "Drivers", columns: DRIVER_COLUMNS, rows: capRows(data.drivers).rows as unknown as Record<string, unknown>[] },
      { name: "Vehicles", columns: VEHICLE_COLUMNS, rows: capRows(data.vehicles).rows as unknown as Record<string, unknown>[] },
    ],
    tops: [
      {
        title: "Top drivers by completed trips",
        columns: [...topDriverColumns, { header: "Completed trips, walk-ups and runs", key: "completed", type: "int" }],
        rows: summary.topByCompleted.map((r) => ({ name: r.name, classLabel: r.classLabel, completed: completedWork(r) })),
      },
      {
        title: `Top drivers by rating (at least ${MIN_RATINGS_FOR_TOP} ratings)`,
        columns: [
          ...topDriverColumns,
          { header: "Average rating", key: "averageRating", type: "rating" },
          { header: "Ratings", key: "ratingCount", type: "int" },
        ],
        rows: summary.topByRating.map((r) => ({ name: r.name, classLabel: r.classLabel, averageRating: r.averageRating, ratingCount: r.ratingCount })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Database (one read-only snapshot, rule 19)

const MEASURED_SQL = sql.join(
  MEASURED_DISTANCE_SOURCES.map((s) => sql`${s}`),
  sql`, `,
);

const runDriverProfile = alias(driverProfilesTable, "report_run_driver_profile");

const num = (expr: SQL) => sql<number>`(${expr})::float8`.mapWith(Number);

/**
 * Part 14: every query below is filtered in SQL to the admin's scope (a
 * driver registered in the town); the profile list is also filtered in
 * memory (`keepInScope`) as a second check, so no other town's driver can
 * become a row even if a source query were wrong.
 */
async function loadDriverSources(trx: Transaction, range: ManilaRange, scope: AdminScope): Promise<DriverSources> {
  const T = tripsTable;
  const tripInRange = and(gte(T.createdAt, range.start), lt(T.createdAt, range.endExclusive));
  const tripCompleted = sql`${T.status} = 'completed'`;
  const tripMeasured = sql`${tripCompleted} and ${T.travelledKm} is not null and ${T.travelledKmSource} in (${MEASURED_SQL})`;
  // A ride ended over a higher fare counts for nobody, as in cancel-stats.ts.
  const fareNotDeclined = sql`${T.fareConfirmStatus} is distinct from 'declined'`;
  const driverCancel = sql`${T.status} = 'cancelled' and ${T.cancelledByRole} = 'driver'`;

  const profileRows = await trx
    .select({
      driverId: driverProfilesTable.userId,
      name: usersTable.fullName,
      serviceClass: driverProfilesTable.serviceClass,
      approvalStatus: driverProfilesTable.approvalStatus,
      municipality: driverProfilesTable.municipality,
    })
    .from(driverProfilesTable)
    .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(driverScopeCondition(scope, driverProfilesTable.municipality));
  const profiles = keepInScope(profileRows, scope, (p) => p.municipality);

  const trips = await trx
    .select({
      driverId: sql<string>`${T.driverId}`,
      completed: sql<number>`count(*) filter (where ${tripCompleted})::int`,
      accepted: sql<number>`count(*) filter (where ${T.acceptedAt} is not null)::int`,
      driverCancels: sql<number>`count(*) filter (where ${driverCancel} and ${T.cancelReasonCode} is distinct from 'passenger_no_show')::int`,
      passengerNoShows: sql<number>`count(*) filter (where ${driverCancel} and ${T.cancelReasonCode} = 'passenger_no_show')::int`,
      passengerCancels: sql<number>`count(*) filter (where ${T.status} = 'cancelled' and ${T.cancelledByRole} = 'passenger')::int`,
      km: num(sql`coalesce(sum(${T.travelledKm}) filter (where ${tripMeasured}), 0)`),
      fares: num(sql`coalesce(sum(${T.fareAmount}) filter (where ${tripCompleted}), 0)`),
    })
    .from(T)
    .where(and(isNotNull(T.driverId), tripInRange, fareNotDeclined, driverIdScopeCondition(scope, T.driverId)))
    .groupBy(T.driverId);

  const W = walkUpTripsTable;
  const walkUpCompleted = sql`${W.status} = 'completed'`;
  const walkUps = await trx
    .select({
      driverId: W.driverId,
      completed: sql<number>`count(*) filter (where ${walkUpCompleted})::int`,
      km: num(
        sql`coalesce(sum(${W.distanceM}) filter (where ${walkUpCompleted} and ${W.distanceM} is not null and ${W.distanceSource} in (${MEASURED_SQL})), 0) / 1000.0`,
      ),
      fares: num(sql`coalesce(sum(${W.fare}) filter (where ${walkUpCompleted}), 0)`),
    })
    .from(W)
    .where(and(gte(W.startedAt, range.start), lt(W.startedAt, range.endExclusive), driverIdScopeCondition(scope, W.driverId)))
    .groupBy(W.driverId);

  const run = fixedLoopRunsTable;
  const runInRange = and(gte(run.serviceDate, range.startDate), lte(run.serviceDate, range.endDate));
  const runCompleted = sql`${run.status} = 'completed'`;
  const runs = await trx
    .select({
      driverId: sql<string>`${run.driverId}`,
      completed: sql<number>`count(*) filter (where ${runCompleted})::int`,
      km: num(
        sql`coalesce(sum(${run.distanceKm}) filter (where ${runCompleted} and ${run.distanceKm} is not null and ${run.distanceSource} in (${MEASURED_SQL})), 0)`,
      ),
    })
    .from(run)
    .where(and(isNotNull(run.driverId), runInRange, driverIdScopeCondition(scope, run.driverId)))
    .groupBy(run.driverId);

  // Passengers' ratings of the driver, for trips booked in the period.
  const trikeRatings = await trx
    .select({
      driverId: tripRatingsTable.rateeId,
      sum: sql<number>`sum(${tripRatingsTable.rating})::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(tripRatingsTable)
    .innerJoin(T, eq(T.id, tripRatingsTable.tripId))
    .where(and(eq(tripRatingsTable.raterId, T.passengerId), tripInRange, driverIdScopeCondition(scope, tripRatingsTable.rateeId)))
    .groupBy(tripRatingsTable.rateeId);

  const RR = fixedLoopReservationRatingsTable;
  const ejeepRatings = await trx
    .select({
      driverId: sql<string>`${RR.driverId}`,
      sum: sql<number>`sum(${RR.rating})::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(RR)
    .innerJoin(fixedLoopReservationsTable, eq(fixedLoopReservationsTable.id, RR.reservationId))
    .innerJoin(run, eq(run.id, fixedLoopReservationsTable.runId))
    .where(and(isNotNull(RR.driverId), runInRange, driverIdScopeCondition(scope, RR.driverId)))
    .groupBy(RR.driverId);

  return { profiles, trips, walkUps, runs, ratings: [...trikeRatings, ...ejeepRatings] };
}

/**
 * Part 14 scope for vehicles: a fleet vehicle assigned to one of the town's
 * drivers at some time in the period; trip, walk-up and run activity of the
 * town's drivers; and the plates the town's drivers registered.
 */
async function loadVehicleSources(trx: Transaction, range: ManilaRange, scope: AdminScope): Promise<VehicleSource[]> {
  const T = tripsTable;
  const P = driverProfilesTable;
  const F = fleetVehiclesTable;

  const fleet = await trx
    .select({ plate: F.plateNumber, vehicleType: F.vehicleType, lastSeenAt: F.lastLocationAt, listed: F.isActive })
    .from(F)
    .where(vehicleScopeCondition(scope, F.id, { from: range.start, to: range.endExclusive }));

  const tripPlate = sql<string | null>`coalesce(${F.plateNumber}, ${P.plateNumber})`;
  const tripActivity = await trx
    .select({
      plate: tripPlate,
      vehicleType: sql<string | null>`max(coalesce(${F.vehicleType}, ${P.vehicleType}))`,
      completed: sql<number>`count(*)::int`,
      km: num(sql`coalesce(sum(${T.travelledKm}) filter (where ${T.travelledKm} is not null and ${T.travelledKmSource} in (${MEASURED_SQL})), 0)`),
    })
    .from(T)
    .leftJoin(F, eq(F.id, T.vehicleId))
    .leftJoin(P, eq(P.userId, T.driverId))
    .where(
      and(
        eq(T.status, "completed"),
        gte(T.createdAt, range.start),
        lt(T.createdAt, range.endExclusive),
        driverIdScopeCondition(scope, T.driverId),
      ),
    )
    .groupBy(tripPlate);

  const W = walkUpTripsTable;
  const walkUpActivity = await trx
    .select({
      plate: P.plateNumber,
      vehicleType: sql<string | null>`max(${P.vehicleType})`,
      completed: sql<number>`count(*)::int`,
      km: num(
        sql`coalesce(sum(${W.distanceM}) filter (where ${W.distanceM} is not null and ${W.distanceSource} in (${MEASURED_SQL})), 0) / 1000.0`,
      ),
    })
    .from(W)
    .leftJoin(P, eq(P.userId, W.driverId))
    .where(
      and(
        eq(W.status, "completed"),
        gte(W.startedAt, range.start),
        lt(W.startedAt, range.endExclusive),
        driverIdScopeCondition(scope, W.driverId),
      ),
    )
    .groupBy(P.plateNumber);

  const run = fixedLoopRunsTable;
  const runActivity = await trx
    .select({
      plate: runDriverProfile.plateNumber,
      vehicleType: sql<string | null>`max(${runDriverProfile.vehicleType})`,
      completed: sql<number>`count(*)::int`,
      km: num(
        sql`coalesce(sum(${run.distanceKm}) filter (where ${run.distanceKm} is not null and ${run.distanceSource} in (${MEASURED_SQL})), 0)`,
      ),
    })
    .from(run)
    .leftJoin(runDriverProfile, eq(runDriverProfile.userId, run.driverId))
    .where(
      and(
        eq(run.status, "completed"),
        gte(run.serviceDate, range.startDate),
        lte(run.serviceDate, range.endDate),
        driverIdScopeCondition(scope, run.driverId),
      ),
    )
    .groupBy(runDriverProfile.plateNumber);

  // Drivers' registered plates: only their last position (the driver's phone).
  const registered = await trx
    .select({ plate: P.plateNumber, vehicleType: P.vehicleType, lastSeenAt: P.lastLocationAt })
    .from(P)
    .where(and(isNotNull(P.plateNumber), driverScopeCondition(scope, P.municipality)));

  return [
    ...fleet.map((f) => ({ ...f, completed: 0, km: 0 })),
    ...[...tripActivity, ...walkUpActivity, ...runActivity].map((a) => ({ ...a, lastSeenAt: null, listed: false })),
    ...registered.map((r) => ({ ...r, completed: 0, km: 0, listed: false })),
  ];
}

/** Part 14: what a municipal admin's drivers report covers. */
export const DRIVERS_SCOPE_NOTE =
  "Only drivers registered in this municipality, their work and ratings, and the vehicles they drove, registered or were assigned in the period.";

export async function loadDriversReport(
  range: ManilaRange,
  scope: AdminScope,
  database: ReportDatabase = db,
): Promise<DriversReportData> {
  return database.transaction(async (trx) => {
    const drivers = buildDriverRows(await loadDriverSources(trx, range, scope));
    const vehicles = buildVehicleRows(await loadVehicleSources(trx, range, scope));
    return {
      period: { from: range.startDate, to: range.endDate },
      drivers,
      vehicles,
      summary: summarizeDrivers(drivers),
    };
  }, REPORT_SNAPSHOT);
}

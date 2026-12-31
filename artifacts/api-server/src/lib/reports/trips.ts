import { and, asc, eq, gt, gte, lt, lte, sql, type SQL } from "drizzle-orm";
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
  trikeTerminalsTable,
  usersTable,
  walkUpTripsTable,
} from "@workspace/db";
import { driverIdScopeCondition, type AdminScope } from "../admin-scope";
import { LEGACY_NO_DRIVER_REASON, NO_DRIVER_REASONS } from "../cancel-reasons";
import type { Transaction } from "../driver-lock";
import { measuredKm } from "../earnings";
import { manilaDate, type ManilaRange } from "../manila-time";
import { WALK_UP_SERVICE_LABEL } from "../walk-up";
import {
  DETAIL_ROW_CAP,
  REPORT_SNAPSHOT,
  TOP_N,
  averageOf,
  capNote,
  loadCapped,
  manilaWallClock,
  passengerRef,
  roundKm,
  roundMoney,
  topN,
  tripPlaceLabel,
  type CappedSource,
  type KpiRow,
  type ReportColumn,
  type ReportDatabase,
  type ReportDocument,
  type TopTable,
} from "./common";

/**
 * The `trips` report, "Trips and ridership" (Part 9): one row per trike trip,
 * walk-up trip (Part 11, its own source) and e-jeep reservation in the
 * period, and KPIs per service.
 *
 * - The period is by booking: a trike trip by `created_at`, a walk-up by
 *   `started_at`, a reservation by its run's service date. Cancelled and
 *   unfinished items are in it too.
 * - Km are measured km only (C8): `travelled_km` of a completed trip,
 *   `distance_m` of a completed walk-up, never the fare route `distance_km`.
 *   E-jeep km are recorded per run (the `ejeep-runs` report).
 * - Fares are recorded fares of completed trips and walk-ups. No e-jeep fare
 *   is recorded anywhere.
 * - The rating is the passenger's rating of the driver.
 */

export const TRIPS_REPORT = { key: "trips", title: "Trips and ridership" } as const;

export const TRIP_SERVICES = ["ctrike", "etrike", "trike", "walk_up", "ejeep"] as const;
export type TripService = (typeof TRIP_SERVICES)[number];

export const TRIP_SERVICE_LABELS: Record<TripService, string> = {
  ctrike: "C-Trike",
  etrike: "E-Trike",
  // A trike booking for "any" class that never got a driver.
  trike: "Trike (not yet assigned)",
  walk_up: WALK_UP_SERVICE_LABEL,
  ejeep: "E-Jeep",
};

export interface TripReportRow {
  /** The source row id (unique per source only). */
  id: number;
  at: Date;
  service: TripService;
  serviceLabel: string;
  reference: string;
  /** Full passenger id, for counting unique passengers only. Never written to a file. */
  passengerKey: string | null;
  passengerRef: string | null;
  pickup: string | null;
  dropoff: string | null;
  driver: string | null;
  plate: string | null;
  km: number | null;
  farePhp: number | null;
  status: string;
  rating: number | null;
  cancelledBy: string | null;
  cancelStage: string | null;
  cancelReason: string | null;
}

// ---------------------------------------------------------------------------
// Row builders (pure)

export interface TrikeTripSource {
  id: number;
  createdAt: Date;
  vehicleClass: string | null;
  requestedClass: string;
  passengerId: string;
  terminalName: string | null;
  pickupLat: number;
  pickupLon: number;
  dropoffLat: number;
  dropoffLon: number;
  driverName: string | null;
  plate: string | null;
  /** The fare route. Never shown as km driven (C8). */
  distanceKm: number | null;
  travelledKm: number | null;
  travelledKmSource: string | null;
  fareAmount: number | null;
  status: string;
  rating: number | null;
  cancelledByRole: string | null;
  cancelStage: string | null;
  cancelReasonCode: string | null;
}

/** The assigned class, else the requested one, else "trike" (an "any" booking that never got a driver). */
export function trikeService(vehicleClass: string | null, requestedClass: string): TripService {
  if (vehicleClass === "ctrike" || vehicleClass === "etrike") return vehicleClass;
  if (requestedClass === "ctrike" || requestedClass === "etrike") return requestedClass;
  return "trike";
}

export function trikeTripRow(t: TrikeTripSource): TripReportRow {
  const service = trikeService(t.vehicleClass, t.requestedClass);
  const completed = t.status === "completed";
  return {
    id: t.id,
    at: t.createdAt,
    service,
    serviceLabel: TRIP_SERVICE_LABELS[service],
    reference: `T-${t.id}`,
    passengerKey: t.passengerId,
    passengerRef: passengerRef(t.passengerId),
    // The terminal, else the point to ~1 km. Never the typed address (Part 9).
    pickup: tripPlaceLabel(t.terminalName, t.pickupLat, t.pickupLon),
    dropoff: tripPlaceLabel(null, t.dropoffLat, t.dropoffLon),
    driver: t.driverName,
    plate: t.plate,
    km: completed ? measuredKm(t.travelledKm, t.travelledKmSource) : null,
    farePhp: completed ? t.fareAmount : null,
    status: t.status,
    rating: t.rating,
    cancelledBy: t.cancelledByRole,
    cancelStage: t.cancelStage,
    cancelReason: t.cancelReasonCode,
  };
}

export interface ReservationSource {
  id: number;
  departureAt: Date;
  passengerId: string | null;
  source: string;
  pickupStop: string | null;
  dropoffStop: string | null;
  driverName: string | null;
  plate: string | null;
  status: string;
  runStatus: string;
  rating: number | null;
  cancelReasonCode: string | null;
  /** When the run took the ride away: cancelled, or ended on the way. Kept when the run was brought back. */
  runCancelledAt: Date | null;
  runCancelledBy: string | null;
}

export const WALK_IN_REF = "Walk-in";

export function reservationRow(r: ReservationSource): TripReportRow {
  const cancelled = r.status === "cancelled";
  // An older server cancelled a run without saying who, and released every reservation on it with no reason code and no time.
  const byOlderServer = r.cancelReasonCode == null && r.runStatus === "cancelled" && r.runCancelledBy == null;
  const byOperator = cancelled && (r.runCancelledAt != null || byOlderServer);
  return {
    id: r.id,
    at: r.departureAt,
    service: "ejeep",
    serviceLabel: TRIP_SERVICE_LABELS.ejeep,
    reference: `EJ-${r.id}`,
    passengerKey: r.passengerId,
    passengerRef: r.passengerId ? passengerRef(r.passengerId) : WALK_IN_REF,
    pickup: r.pickupStop,
    dropoff: r.dropoffStop,
    driver: r.driverName,
    plate: r.plate,
    km: null,
    farePhp: null,
    status: r.status,
    rating: r.rating,
    cancelledBy: cancelled ? (byOperator ? "operator" : "passenger") : null,
    cancelStage: null,
    cancelReason: cancelled ? (byOperator ? "run_cancelled" : r.cancelReasonCode) : null,
  };
}

export interface WalkUpSource {
  id: number;
  startedAt: Date;
  serviceClass: string;
  terminalName: string | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  driverName: string | null;
  plate: string | null;
  distanceM: number | null;
  distanceSource: string | null;
  fare: number | null;
  status: string;
  /** Closed by an admin force-close rather than by the driver. */
  closedByAdmin: boolean;
  closeReason: string | null;
}

export function walkUpRow(w: WalkUpSource): TripReportRow {
  const completed = w.status === "completed";
  const cancelled = w.status === "cancelled";
  return {
    id: w.id,
    at: w.startedAt,
    service: "walk_up",
    serviceLabel: TRIP_SERVICE_LABELS.walk_up,
    reference: `W-${w.id}`,
    // A walk-up passenger has no account.
    passengerKey: null,
    passengerRef: null,
    pickup: tripPlaceLabel(w.terminalName, w.startLat, w.startLon),
    dropoff: tripPlaceLabel(null, w.endLat, w.endLon),
    driver: w.driverName,
    plate: w.plate,
    km: completed && w.distanceM != null ? measuredKm(w.distanceM / 1000, w.distanceSource) : null,
    farePhp: completed ? w.fare : null,
    status: w.status,
    rating: null,
    cancelledBy: cancelled ? (w.closedByAdmin ? "admin" : "driver") : null,
    cancelStage: null,
    cancelReason: cancelled ? w.closeReason : null,
  };
}

/** Rows of every source in time order, at most `cap`. */
export function mergeTripRows(lists: readonly TripReportRow[][], cap: number = DETAIL_ROW_CAP): TripReportRow[] {
  return lists
    .flat()
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.reference.localeCompare(b.reference))
    .slice(0, cap);
}

// ---------------------------------------------------------------------------
// KPIs (pure): one aggregation over every row of the period (A15)

export interface ServiceKpis {
  total: number;
  completed: number;
  cancelled: number;
  /** E-jeep only; null elsewhere. */
  noShow: number | null;
  /** Null for walk-ups (no passenger account). */
  uniquePassengers: number | null;
  /** Measured km; null for e-jeep (recorded per run). */
  km: number | null;
  /** Recorded fares PHP; null for e-jeep (not recorded). */
  fares: number | null;
  averageRating: number | null;
  ratingCount: number;
}

export interface TripsSummary {
  byService: Record<TripService, ServiceKpis>;
  all: ServiceKpis;
  /** Top 10 Manila days by trips. */
  busiestDays: { date: string; trips: number; completed: number }[];
  /** Top 10 hours of the day by trips: 0 is the hour after midnight in Manila. */
  busiestHours: { hour: number; trips: number; completed: number }[];
  /** Top 10 pickup places or stops by trips. */
  topPickups: { pickup: string; trips: number }[];
  /** Top 10 pickup places by trike requests that ended because no driver was found. */
  noDriver: { pickup: string; requests: number; passengers: number }[];
}

interface Acc {
  total: number;
  completed: number;
  cancelled: number;
  noShow: number;
  passengers: Set<string>;
  km: number;
  fares: number;
  ratingSum: number;
  ratingCount: number;
}

const emptyAcc = (): Acc => ({
  total: 0,
  completed: 0,
  cancelled: 0,
  noShow: 0,
  passengers: new Set(),
  km: 0,
  fares: 0,
  ratingSum: 0,
  ratingCount: 0,
});

function addTo(acc: Acc, row: TripReportRow): void {
  acc.total += 1;
  if (row.status === "completed") acc.completed += 1;
  else if (row.status === "cancelled") acc.cancelled += 1;
  else if (row.status === "no_show") acc.noShow += 1;
  if (row.passengerKey) acc.passengers.add(row.passengerKey);
  acc.km += row.km ?? 0;
  acc.fares += row.farePhp ?? 0;
  if (row.rating != null) {
    acc.ratingSum += row.rating;
    acc.ratingCount += 1;
  }
}

interface TripCount {
  trips: number;
  completed: number;
}

function countTrip<K>(counts: Map<K, TripCount>, key: K, row: TripReportRow): void {
  const count = counts.get(key) ?? { trips: 0, completed: 0 };
  count.trips += 1;
  if (row.status === "completed") count.completed += 1;
  counts.set(key, count);
}

/** Never a cancel by the passenger, the driver or the office, nor an old one without a reason. */
const foundNoDriver = (row: TripReportRow): boolean =>
  row.cancelledBy === "system" && row.cancelReason != null && NO_DRIVER_REASONS.includes(row.cancelReason);

function kpis(acc: Acc, service: TripService | "all"): ServiceKpis {
  return {
    total: acc.total,
    completed: acc.completed,
    cancelled: acc.cancelled,
    noShow: service === "ejeep" || service === "all" ? acc.noShow : null,
    uniquePassengers: service === "walk_up" ? null : acc.passengers.size,
    km: service === "ejeep" ? null : roundKm(acc.km),
    fares: service === "ejeep" ? null : roundMoney(acc.fares),
    averageRating: averageOf(acc.ratingSum, acc.ratingCount),
    ratingCount: acc.ratingCount,
  };
}

/** An accumulator, so rows beyond the sheet cap are counted without being kept. */
export function createTripsSummary() {
  const byService = Object.fromEntries(TRIP_SERVICES.map((s) => [s, emptyAcc()])) as Record<TripService, Acc>;
  const all = emptyAcc();
  const days = new Map<string, TripCount>();
  const hours = new Map<number, TripCount>();
  const pickups = new Map<string, number>();
  const noDriver = new Map<string, { requests: number; passengers: Set<string> }>();
  return {
    add(row: TripReportRow): void {
      addTo(byService[row.service], row);
      addTo(all, row);
      countTrip(days, manilaDate(row.at), row);
      countTrip(hours, manilaWallClock(row.at).getUTCHours(), row);
      if (row.pickup) pickups.set(row.pickup, (pickups.get(row.pickup) ?? 0) + 1);
      if (row.pickup && foundNoDriver(row)) {
        const place = noDriver.get(row.pickup) ?? { requests: 0, passengers: new Set() };
        place.requests += 1;
        if (row.passengerKey) place.passengers.add(row.passengerKey);
        noDriver.set(row.pickup, place);
      }
    },
    result(): TripsSummary {
      return {
        byService: Object.fromEntries(TRIP_SERVICES.map((s) => [s, kpis(byService[s], s)])) as Record<TripService, ServiceKpis>,
        all: kpis(all, "all"),
        busiestDays: topN(
          [...days].map(([date, d]) => ({ date, ...d })),
          TOP_N,
          (a, b) => b.trips - a.trips || a.date.localeCompare(b.date),
        ),
        busiestHours: topN(
          [...hours].map(([hour, h]) => ({ hour, ...h })),
          TOP_N,
          (a, b) => b.trips - a.trips || a.hour - b.hour,
        ),
        topPickups: topN(
          [...pickups].map(([pickup, trips]) => ({ pickup, trips })),
          TOP_N,
          (a, b) => b.trips - a.trips || a.pickup.localeCompare(b.pickup),
        ),
        noDriver: topN(
          [...noDriver].map(([pickup, p]) => ({ pickup, requests: p.requests, passengers: p.passengers.size })),
          TOP_N,
          (a, b) => b.requests - a.requests || a.pickup.localeCompare(b.pickup),
        ),
      };
    },
  };
}

export function summarizeTrips(rows: Iterable<TripReportRow>): TripsSummary {
  const acc = createTripsSummary();
  for (const row of rows) acc.add(row);
  return acc.result();
}

// ---------------------------------------------------------------------------
// Document (pure)

export interface TripsReportData {
  period: { from: string; to: string };
  /** The sheet rows, at most the cap, in time order. */
  rows: TripReportRow[];
  totalRows: number;
  truncated: boolean;
  summary: TripsSummary;
}

const TRIP_COLUMNS: ReportColumn[] = [
  { header: "Date and time", key: "at", type: "datetime", width: 17 },
  { header: "Service", key: "serviceLabel", type: "text", width: 24 },
  { header: "Reference", key: "reference", type: "text", width: 11 },
  { header: "Passenger ref", key: "passengerRef", type: "text", width: 13 },
  { header: "Pickup", key: "pickup", type: "text", width: 32 },
  { header: "Drop-off", key: "dropoff", type: "text", width: 32 },
  { header: "Driver", key: "driver", type: "text", width: 24 },
  { header: "Plate", key: "plate", type: "text", width: 12 },
  { header: "Distance km", key: "km", type: "km", width: 12 },
  { header: "Fare PHP", key: "farePhp", type: "money", width: 11 },
  { header: "Status", key: "status", type: "text", width: 12 },
  { header: "Rating", key: "rating", type: "int", width: 8 },
  { header: "Cancelled by", key: "cancelledBy", type: "text", width: 13 },
  { header: "Cancel stage", key: "cancelStage", type: "text", width: 13 },
  { header: "Cancel reason", key: "cancelReason", type: "text", width: 24 },
];

/** The admin of a town never reads where a passenger got off: neither the column nor the places. */
function tripsSheet(rows: readonly TripReportRow[], scope: AdminScope): ReportDocument["sheets"][number] {
  const town = scope.kind === "municipality";
  return {
    name: "Trips",
    columns: town ? TRIP_COLUMNS.filter((c) => c.key !== "dropoff") : TRIP_COLUMNS,
    rows: (town ? rows.map(({ dropoff: _dropoff, ...row }) => row) : rows) as unknown as Record<string, unknown>[],
  };
}

const clockHour = (hour: number): string => `${hour % 12 || 12} ${hour % 24 < 12 ? "AM" : "PM"}`;

/** An hour of the day (0–23) as the report shows it, e.g. "7 AM – 8 AM". */
export const hourLabel = (hour: number): string => `${clockHour(hour)} – ${clockHour(hour + 1)}`;

/** With fewer passengers at a place, the numbers could tell who they were. */
const MIN_PASSENGERS_FOR_NUMBERS = 3;

function noDriverTable(places: TripsSummary["noDriver"]): TopTable {
  const few = places
    .filter((p) => p.passengers < MIN_PASSENGERS_FOR_NUMBERS)
    .map((p) => ({ pickup: p.pickup, requests: "few", passengers: "few" }))
    // By name and last: their rank among the numbers would give the number away.
    .sort((a, b) => a.pickup.localeCompare(b.pickup));
  return {
    title: "No driver found",
    columns: [
      { header: "Pickup area or terminal", key: "pickup", type: "text" },
      { header: "Requests", key: "requests", type: "int" },
      { header: "Passengers", key: "passengers", type: "int" },
    ],
    rows: [...places.filter((p) => p.passengers >= MIN_PASSENGERS_FOR_NUMBERS), ...few],
  };
}

export function tripsDocument(data: TripsReportData, scope: AdminScope): ReportDocument {
  const { summary } = data;
  // A request that never got a driver belongs to no town.
  const noDriver = scope.kind === "province" ? noDriverTable(summary.noDriver) : null;
  const services = TRIP_SERVICES.filter((s) => s !== "trike" || summary.byService.trike.total > 0);
  const columns = [...services.map((s) => TRIP_SERVICE_LABELS[s]), "All services"];
  const figures = [...services.map((s) => summary.byService[s]), summary.all];
  const row = (label: string, type: KpiRow["type"], pick: (k: ServiceKpis) => number | null): KpiRow => ({
    label,
    type,
    values: figures.map(pick),
  });
  const cap = capNote("Trips", { rows: data.rows, total: data.totalRows, truncated: data.truncated });
  return {
    key: TRIPS_REPORT.key,
    title: TRIPS_REPORT.title,
    period: data.period,
    notes: [
      ...(cap ? [cap] : []),
      "Items are dated by booking: trike trips by booking time, walk-ups by start time, e-jeep reservations by their run's departure.",
      "Km are measured km of completed trips (GPS or road-matched); a trip without a measurement adds none. E-jeep km are recorded per run: see the E-jeep runs report.",
      "Recorded fares are the fares of completed trips and walk-ups. E-jeep fares are not recorded.",
      "Walk-up and e-jeep walk-in riders have no account and are not in unique passengers.",
      "Passengers are shown only as the first 8 characters of their account id.",
      "Places are the trike terminal or e-jeep stop by name; otherwise the point rounded to 2 decimals (about 1 km). Typed addresses are never included.",
      ...(noDriver?.rows.some((r) => r.requests === "few") ? ["“few” means one or two passengers."] : []),
    ],
    kpiTables: [
      {
        columns,
        rows: [
          row("Total", "int", (k) => k.total),
          row("Completed", "int", (k) => k.completed),
          row("Cancelled", "int", (k) => k.cancelled),
          row("No-show (e-jeep)", "int", (k) => k.noShow),
          row("Unique passengers", "int", (k) => k.uniquePassengers),
          row("Total km (measured)", "km", (k) => k.km),
          row("Total recorded fares PHP", "money", (k) => k.fares),
          row("Average rating", "rating", (k) => k.averageRating),
          row("Ratings", "int", (k) => k.ratingCount),
        ],
      },
    ],
    sheets: [tripsSheet(data.rows, scope)],
    tops: [
      {
        title: "Busiest days",
        columns: [
          { header: "Date", key: "date", type: "date" },
          { header: "Trips", key: "trips", type: "int" },
          { header: "Completed", key: "completed", type: "int" },
        ],
        rows: summary.busiestDays,
      },
      {
        title: "Busiest hours",
        columns: [
          { header: "Hour", key: "hour", type: "text" },
          { header: "Trips", key: "trips", type: "int" },
          { header: "Completed", key: "completed", type: "int" },
        ],
        rows: summary.busiestHours.map((h) => ({ ...h, hour: hourLabel(h.hour) })),
      },
      {
        title: "Most-used pickup areas and stops",
        columns: [
          { header: "Pickup area or stop", key: "pickup", type: "text" },
          { header: "Trips", key: "trips", type: "int" },
        ],
        rows: summary.topPickups,
      },
      ...(noDriver ? [noDriver] : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Database (one read-only snapshot, rule 19)

const tripDriver = alias(usersTable, "report_trip_driver");
const runDriver = alias(usersTable, "report_run_driver");
const walkUpDriver = alias(usersTable, "report_walk_up_driver");
const runDriverProfile = alias(driverProfilesTable, "report_run_driver_profile");

/** The reason code. Of the older text column only this one word is read: the rest of it can be a person's own words. */
const tripCancelReason = sql<
  string | null
>`coalesce(${tripsTable.cancelReasonCode}, case when ${tripsTable.cancelReason} = ${LEGACY_NO_DRIVER_REASON} then ${tripsTable.cancelReason} end)`;

function trikeQuery(trx: Transaction, range: ManilaRange, scope: AdminScope, extra?: SQL) {
  return trx
    .select({
      id: tripsTable.id,
      createdAt: tripsTable.createdAt,
      vehicleClass: tripsTable.vehicleClass,
      requestedClass: tripsTable.requestedClass,
      passengerId: tripsTable.passengerId,
      terminalName: trikeTerminalsTable.name,
      // pickup_address / dropoff_address are never read: passenger-typed text.
      pickupLat: tripsTable.pickupLat,
      pickupLon: tripsTable.pickupLon,
      dropoffLat: tripsTable.dropoffLat,
      dropoffLon: tripsTable.dropoffLon,
      driverName: tripDriver.fullName,
      plate: sql<string | null>`coalesce(${fleetVehiclesTable.plateNumber}, ${driverProfilesTable.plateNumber})`,
      distanceKm: tripsTable.distanceKm,
      travelledKm: tripsTable.travelledKm,
      travelledKmSource: tripsTable.travelledKmSource,
      fareAmount: tripsTable.fareAmount,
      status: tripsTable.status,
      rating: tripRatingsTable.rating,
      cancelledByRole: tripsTable.cancelledByRole,
      cancelStage: tripsTable.cancelStage,
      cancelReasonCode: tripCancelReason,
    })
    .from(tripsTable)
    .leftJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, tripsTable.terminalId))
    .leftJoin(tripDriver, eq(tripDriver.id, tripsTable.driverId))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, tripsTable.driverId))
    .leftJoin(fleetVehiclesTable, eq(fleetVehiclesTable.id, tripsTable.vehicleId))
    // The passenger's rating of the driver; unique per (trip, rater).
    .leftJoin(
      tripRatingsTable,
      and(eq(tripRatingsTable.tripId, tripsTable.id), eq(tripRatingsTable.raterId, tripsTable.passengerId)),
    )
    .where(
      and(
        gte(tripsTable.createdAt, range.start),
        lt(tripsTable.createdAt, range.endExclusive),
        // Part 14: the trip's driver is registered in the town (a booking with no driver is out).
        driverIdScopeCondition(scope, tripsTable.driverId),
        extra,
      ),
    );
}

function trikeSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<TripReportRow> {
  return {
    first: async (limit) =>
      (await trikeQuery(trx, range, scope).orderBy(asc(tripsTable.createdAt), asc(tripsTable.id)).limit(limit)).map(trikeTripRow),
    after: async (afterId, limit) =>
      (await trikeQuery(trx, range, scope, gt(tripsTable.id, afterId)).orderBy(asc(tripsTable.id)).limit(limit)).map(trikeTripRow),
  };
}

function reservationQuery(trx: Transaction, range: ManilaRange, scope: AdminScope, extra?: SQL) {
  const R = fixedLoopReservationsTable;
  const run = fixedLoopRunsTable;
  return trx
    .select({
      id: R.id,
      departureAt: run.departureAt,
      passengerId: R.passengerId,
      source: R.source,
      pickupStop: sql<string | null>`${run.stops} -> ${R.pickupIndex} ->> 'name'`,
      dropoffStop: sql<string | null>`${run.stops} -> ${R.dropoffIndex} ->> 'name'`,
      driverName: runDriver.fullName,
      plate: runDriverProfile.plateNumber,
      status: R.status,
      runStatus: run.status,
      rating: fixedLoopReservationRatingsTable.rating,
      cancelReasonCode: R.cancelReasonCode,
      runCancelledAt: R.runCancelledAt,
      runCancelledBy: run.cancelledBy,
    })
    .from(R)
    .innerJoin(run, eq(run.id, R.runId))
    .leftJoin(runDriver, eq(runDriver.id, run.driverId))
    .leftJoin(runDriverProfile, eq(runDriverProfile.userId, run.driverId))
    .leftJoin(fixedLoopReservationRatingsTable, eq(fixedLoopReservationRatingsTable.reservationId, R.id))
    .where(
      and(
        gte(run.serviceDate, range.startDate),
        lte(run.serviceDate, range.endDate),
        // Part 14: the run's driver is registered in the town.
        driverIdScopeCondition(scope, run.driverId),
        extra,
      ),
    );
}

function reservationSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<TripReportRow> {
  const R = fixedLoopReservationsTable;
  return {
    first: async (limit) =>
      (await reservationQuery(trx, range, scope).orderBy(asc(fixedLoopRunsTable.departureAt), asc(R.id)).limit(limit)).map(
        reservationRow,
      ),
    after: async (afterId, limit) =>
      (await reservationQuery(trx, range, scope, gt(R.id, afterId)).orderBy(asc(R.id)).limit(limit)).map(reservationRow),
  };
}

function walkUpQuery(trx: Transaction, range: ManilaRange, scope: AdminScope, extra?: SQL) {
  const W = walkUpTripsTable;
  return trx
    .select({
      id: W.id,
      startedAt: W.startedAt,
      serviceClass: W.serviceClass,
      terminalName: trikeTerminalsTable.name,
      startLat: sql<number | null>`ST_Y(${W.startPosition})`,
      startLon: sql<number | null>`ST_X(${W.startPosition})`,
      endLat: sql<number | null>`ST_Y(${W.endPosition})`,
      endLon: sql<number | null>`ST_X(${W.endPosition})`,
      driverName: walkUpDriver.fullName,
      plate: driverProfilesTable.plateNumber,
      distanceM: W.distanceM,
      distanceSource: W.distanceSource,
      fare: W.fare,
      status: W.status,
      closedByAdmin: sql<boolean>`(${W.closedBy} is not null)`,
      closeReason: W.closeReason,
    })
    .from(W)
    .leftJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, W.terminalId))
    .leftJoin(walkUpDriver, eq(walkUpDriver.id, W.driverId))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, W.driverId))
    .where(
      and(
        gte(W.startedAt, range.start),
        lt(W.startedAt, range.endExclusive),
        // Part 14: the walk-up's driver is registered in the town.
        driverIdScopeCondition(scope, W.driverId),
        extra,
      ),
    );
}

function walkUpSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<TripReportRow> {
  const W = walkUpTripsTable;
  const toRow = (r: Awaited<ReturnType<typeof walkUpQuery>>[number]) =>
    walkUpRow({ ...r, fare: r.fare == null ? null : Number(r.fare) });
  return {
    first: async (limit) => (await walkUpQuery(trx, range, scope).orderBy(asc(W.startedAt), asc(W.id)).limit(limit)).map(toRow),
    after: async (afterId, limit) =>
      (await walkUpQuery(trx, range, scope, gt(W.id, afterId)).orderBy(asc(W.id)).limit(limit)).map(toRow),
  };
}

/** Part 14: what a municipal admin's trips report covers. */
export const TRIPS_SCOPE_NOTE =
  "Only trike trips, walk-ups and e-jeep reservations whose driver is registered in this municipality. Trike bookings that never got a driver are not included.";

/**
 * Loads the report in one repeatable-read, read-only snapshot. The Summary
 * is aggregated over every row of every source; the sheet keeps the first
 * DETAIL_ROW_CAP rows in time order. `scope` filters every query in SQL
 * (Part 14): a municipal admin's report holds only their town's drivers' items.
 */
export async function loadTripsReport(
  range: ManilaRange,
  scope: AdminScope,
  database: ReportDatabase = db,
): Promise<TripsReportData> {
  return database.transaction(async (trx) => {
    const summary = createTripsSummary();
    const trike = await loadCapped(trikeSource(trx, range, scope), summary.add);
    const ejeep = await loadCapped(reservationSource(trx, range, scope), summary.add);
    const walkUps = await loadCapped(walkUpSource(trx, range, scope), summary.add);
    const totalRows = trike.total + ejeep.total + walkUps.total;
    const rows = mergeTripRows([trike.rows, ejeep.rows, walkUps.rows]);
    return {
      period: { from: range.startDate, to: range.endDate },
      rows,
      totalRows,
      truncated: totalRows > rows.length,
      summary: summary.result(),
    };
  }, REPORT_SNAPSHOT);
}

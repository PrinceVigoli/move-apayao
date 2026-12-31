import { and, asc, eq, gte, lt, lte, ne, or } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  fixedLoopPlacesTable,
  fixedLoopReservationsTable,
  fixedLoopRunsTable,
  fixedLoopServicesTable,
  usersTable,
  type FixedLoopCanceller,
  type FixedLoopCancelReason,
} from "@workspace/db";
import { driverIdScopeCondition, type AdminScope } from "../admin-scope";
import { measuredKm, passengersForReservations, type PlaceRow } from "../earnings";
import { LATE_DEPARTURE_MS } from "../fixed-loop";
import { SEATED_CAPACITY, STANDING_CAPACITY } from "../fixed-loop-schedule";
import type { ManilaRange } from "../manila-time";
import {
  REPORT_SNAPSHOT,
  TOP_N,
  capNote,
  capRows,
  roundKm,
  roundRatio,
  topN,
  type ReportColumn,
  type ReportDatabase,
  type ReportDocument,
} from "./common";

/**
 * The `ejeep-runs` report, "E-jeep runs and loops" (Part 9): one row per
 * fixed-loop run whose service date is in the period. Runs are bounded by
 * the timetable (16 a day), so every run is loaded and the KPIs are computed
 * from all of them (A15); only the sheet is capped. A planned run that can
 * still leave is not in the file: it says what happened.
 *
 * Passenger figures are places, seats and standing, counted once per
 * reservation however many segments it spans (C10, the shared
 * passengersForReservations). Walk-ins already are reservations.
 * Km are the run's measured distance (C8).
 */

export const EJEEP_RUNS_REPORT = { key: "ejeep-runs", title: "E-jeep runs and loops" } as const;

/** Places on one e-jeep (seated + standing). */
export const RUN_CAPACITY = SEATED_CAPACITY + STANDING_CAPACITY;

export const DIRECTION_LABELS: Record<string, string> = { to_asc: "To ASC", to_pudtol: "To Pudtol" };

/** The words of a list. The messages to passengers say the same in whole sentences. */
export const CANCELLED_BY_LABELS: Record<FixedLoopCanceller, string> = {
  driver: "the driver",
  office: "the office",
  switch: "the e-jeep was switched off",
};
export const CANCEL_REASON_LABELS: Record<FixedLoopCancelReason, string> = {
  broken: "e-jeep broken",
  weather: "bad weather",
  road_closed: "road closed",
  no_driver: "no driver",
  holiday: "holiday",
  other: "other reason",
};
/** Only those that differ from the code. The loader leaves out planned runs that can still leave, so one still scheduled did not. */
const STATUS_LABELS: Record<string, string> = { scheduled: "did not leave", on_route: "on the road" };

// ---------------------------------------------------------------------------
// Rows (pure)

export interface RunSource {
  id: number;
  serviceDate: string;
  routeName: string;
  direction: string;
  departureAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  status: string;
  driverName: string | null;
  plate: string | null;
  distanceKm: number | null;
  distanceSource: string | null;
  /** Set on a cancelled run, and on a completed one that ended on the way. */
  cancelReasonCode: FixedLoopCancelReason | null;
  cancelledBy: FixedLoopCanceller | null;
}

/** One distinct place of a reservation (segments already collapsed or not: both count once). */
export interface RunPlaceSource extends PlaceRow {
  runId: number;
  status: string;
  source: string;
}

export interface RunReportRow {
  id: number;
  serviceDate: string;
  routeName: string;
  directionLabel: string;
  departureAt: Date;
  startedAt: Date | null;
  /** Null for a run that never started: a cancel is not an end. */
  endedAt: Date | null;
  status: string;
  statusLabel: string;
  /** In words, also for a run that ended on the way; null when an older server cancelled it. */
  cancelledBy: string | null;
  reason: string | null;
  driver: string | null;
  plate: string | null;
  capacity: number;
  /** App reservations not cancelled (confirmed, boarded, completed or no-show), in places. */
  reserved: number;
  /** Boarded or completed, app and walk-in, in places. */
  boarded: number;
  noShows: number;
  /** Walk-in reservations not cancelled, in places. */
  walkIns: number;
  cancelled: number;
  /** Measured km; null when not measured. */
  km: number | null;
  /** boarded / capacity; null for a run that was cancelled or did not leave. */
  loadFactor: number | null;
}

const RESERVED = ["confirmed", "boarded", "completed", "no_show"];
const ABOARD = ["boarded", "completed"];
const WITHOUT_LOAD_FACTOR = ["cancelled", "scheduled"];

export function buildRunRows(runs: readonly RunSource[], places: readonly RunPlaceSource[]): RunReportRow[] {
  const byRun = new Map<number, RunPlaceSource[]>();
  for (const p of places) {
    const list = byRun.get(p.runId) ?? [];
    list.push(p);
    byRun.set(p.runId, list);
  }
  return runs.map((run) => {
    const runPlaces = byRun.get(run.id) ?? [];
    const count = (keep: (p: RunPlaceSource) => boolean) => passengersForReservations(runPlaces.filter(keep));
    const boarded = count((p) => ABOARD.includes(p.status));
    return {
      id: run.id,
      serviceDate: run.serviceDate,
      routeName: run.routeName,
      directionLabel: DIRECTION_LABELS[run.direction] ?? run.direction,
      departureAt: run.departureAt,
      startedAt: run.startedAt,
      endedAt: run.startedAt && run.endedAt,
      status: run.status,
      statusLabel: run.status === "completed" && run.cancelledBy ? "ended on the way" : (STATUS_LABELS[run.status] ?? run.status),
      cancelledBy: run.cancelledBy && CANCELLED_BY_LABELS[run.cancelledBy],
      reason: run.cancelReasonCode && CANCEL_REASON_LABELS[run.cancelReasonCode],
      driver: run.driverName,
      plate: run.plate,
      capacity: RUN_CAPACITY,
      reserved: count((p) => p.source === "app" && RESERVED.includes(p.status)),
      boarded,
      noShows: count((p) => p.status === "no_show"),
      walkIns: count((p) => p.source === "walk_in" && p.status !== "cancelled"),
      cancelled: count((p) => p.status === "cancelled"),
      km: measuredKm(run.distanceKm, run.distanceSource),
      loadFactor: WITHOUT_LOAD_FACTOR.includes(run.status) ? null : roundRatio(boarded / RUN_CAPACITY),
    };
  });
}

export interface RunsSummary {
  runs: number;
  /** Also those that ended on the way. */
  completedRuns: number;
  endedOnTheWayRuns: number;
  cancelledRuns: number;
  didNotLeaveRuns: number;
  /** Mean of boarded / capacity over completed runs; null without one. */
  averageLoadFactor: number | null;
  /** No-show places over reserved app places; null without reservations. */
  noShowRate: number | null;
  km: number;
  /** Completed runs without a measured distance. */
  unmeasuredRuns: number;
  passengersCarried: number;
  reserved: number;
  noShows: number;
  walkIns: number;
  fullestRuns: RunReportRow[];
  routesByNoShows: { route: string; noShows: number; runs: number }[];
}

const routeOf = (r: RunReportRow) => `${r.routeName} (${r.directionLabel})`;

export function summarizeRuns(rows: readonly RunReportRow[]): RunsSummary {
  const completed = rows.filter((r) => r.status === "completed");
  const sum = (xs: readonly RunReportRow[], f: (r: RunReportRow) => number | null) => xs.reduce((a, r) => a + (f(r) ?? 0), 0);
  const reserved = sum(rows, (r) => r.reserved);
  const noShows = sum(rows, (r) => r.noShows);
  const routes = new Map<string, { noShows: number; runs: number }>();
  for (const r of rows) {
    const route = routes.get(routeOf(r)) ?? { noShows: 0, runs: 0 };
    route.noShows += r.noShows;
    route.runs += 1;
    routes.set(routeOf(r), route);
  }
  return {
    runs: rows.length,
    completedRuns: completed.length,
    endedOnTheWayRuns: completed.filter((r) => r.cancelledBy).length,
    cancelledRuns: rows.filter((r) => r.status === "cancelled").length,
    didNotLeaveRuns: rows.filter((r) => r.status === "scheduled").length,
    averageLoadFactor: completed.length
      ? roundRatio(completed.reduce((a, r) => a + r.boarded / r.capacity, 0) / completed.length)
      : null,
    noShowRate: reserved > 0 ? roundRatio(noShows / reserved) : null,
    km: roundKm(sum(rows, (r) => r.km)),
    unmeasuredRuns: completed.filter((r) => r.km == null).length,
    passengersCarried: sum(rows, (r) => r.boarded),
    reserved,
    noShows,
    walkIns: sum(rows, (r) => r.walkIns),
    fullestRuns: topN(
      completed,
      TOP_N,
      (a, b) => b.boarded - a.boarded || a.departureAt.getTime() - b.departureAt.getTime() || a.id - b.id,
    ),
    routesByNoShows: topN(
      [...routes].filter(([, r]) => r.noShows > 0).map(([route, r]) => ({ route, ...r })),
      TOP_N,
      (a, b) => b.noShows - a.noShows || a.route.localeCompare(b.route),
    ),
  };
}

// ---------------------------------------------------------------------------
// Document (pure)

export interface EjeepRunsReportData {
  period: { from: string; to: string };
  runs: RunReportRow[];
  summary: RunsSummary;
}

const RUN_COLUMNS: ReportColumn[] = [
  { header: "Date", key: "serviceDate", type: "date", width: 11 },
  { header: "Route", key: "routeName", type: "text", width: 22 },
  { header: "Direction", key: "directionLabel", type: "text", width: 11 },
  { header: "Scheduled departure", key: "departureAt", type: "datetime", width: 17 },
  { header: "Actual start", key: "startedAt", type: "datetime", width: 17 },
  { header: "Actual end", key: "endedAt", type: "datetime", width: 17 },
  { header: "Status", key: "statusLabel", type: "text", width: 17 },
  { header: "Cancelled by", key: "cancelledBy", type: "text", width: 28 },
  { header: "Reason", key: "reason", type: "text", width: 14 },
  { header: "Driver", key: "driver", type: "text", width: 24 },
  { header: "Plate", key: "plate", type: "text", width: 12 },
  { header: "Capacity", key: "capacity", type: "int", width: 9 },
  { header: "Reserved", key: "reserved", type: "int", width: 9 },
  { header: "Boarded", key: "boarded", type: "int", width: 9 },
  { header: "No-shows", key: "noShows", type: "int", width: 9 },
  { header: "Walk-ins", key: "walkIns", type: "int", width: 9 },
  { header: "Cancelled", key: "cancelled", type: "int", width: 9 },
  { header: "Km", key: "km", type: "km", width: 10 },
  { header: "Boarded per place", key: "loadFactor", type: "percent", width: 19 },
];

export function ejeepRunsDocument(data: EjeepRunsReportData): ReportDocument {
  const s = data.summary;
  const capped = capRows(data.runs);
  const cap = capNote("Runs", capped);
  return {
    key: EJEEP_RUNS_REPORT.key,
    title: EJEEP_RUNS_REPORT.title,
    period: data.period,
    notes: [
      ...(cap ? [cap] : []),
      `Passenger figures are places (seats and standing), each counted once per reservation. Capacity is ${SEATED_CAPACITY} seated + ${STANDING_CAPACITY} standing.`,
      "Boarded per place is the boarded places divided by the capacity; the average is over completed runs. It can be more than 100%, because a place is used again when someone gets off. It does not mean the e-jeep was too full.",
      "The no-show rate is no-show places over reserved app places.",
      "No-shows include booked places the driver had not marked when the trip ended.",
      "Cancelled places include people whose trip was cancelled and later ran again.",
      "A run did not leave when nobody started it in the driver's app. Planned runs whose time is not over yet are not in this file.",
      "Km are the measured distance of each run (GPS or road-matched); a run without a measurement adds none.",
    ],
    kpiTables: [
      {
        columns: ["Value"],
        rows: [
          { label: "Runs", type: "int", values: [s.runs] },
          { label: "Completed runs", type: "int", values: [s.completedRuns] },
          { label: "Completed runs that ended on the way", type: "int", values: [s.endedOnTheWayRuns] },
          { label: "Cancelled runs", type: "int", values: [s.cancelledRuns] },
          { label: "Runs that did not leave", type: "int", values: [s.didNotLeaveRuns] },
          { label: "Average boarded per place", type: "percent", values: [s.averageLoadFactor] },
          { label: "No-show rate", type: "percent", values: [s.noShowRate] },
          { label: "Total km", type: "km", values: [s.km] },
          { label: "Completed runs without measured km", type: "int", values: [s.unmeasuredRuns] },
          { label: "Passengers carried", type: "int", values: [s.passengersCarried] },
          { label: "Reserved places", type: "int", values: [s.reserved] },
          { label: "No-show places", type: "int", values: [s.noShows] },
          { label: "Walk-in places", type: "int", values: [s.walkIns] },
        ],
      },
    ],
    sheets: [{ name: "Runs", columns: RUN_COLUMNS, rows: capped.rows as unknown as Record<string, unknown>[] }],
    tops: [
      {
        title: "Runs with the most passengers",
        columns: [
          { header: "Departure", key: "departureAt", type: "datetime" },
          { header: "Route", key: "route", type: "text" },
          { header: "Boarded", key: "boarded", type: "int" },
          { header: "Boarded per place", key: "loadFactor", type: "percent" },
        ],
        rows: s.fullestRuns.map((r) => ({ departureAt: r.departureAt, route: routeOf(r), boarded: r.boarded, loadFactor: r.loadFactor })),
      },
      {
        title: "Routes with the most no-shows",
        columns: [
          { header: "Route", key: "route", type: "text" },
          { header: "No-show places", key: "noShows", type: "int" },
          { header: "Runs", key: "runs", type: "int" },
        ],
        rows: s.routesByNoShows,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Database (one read-only snapshot, rule 19)

/** Part 14: what a municipal admin's e-jeep runs report covers. */
export const EJEEP_RUNS_SCOPE_NOTE =
  "Only e-jeep runs driven by drivers registered in this municipality. Runs with no driver assigned are not included.";

/**
 * `scope` filters both queries in SQL (Part 14): a municipal admin's report
 * holds only runs whose driver is registered in their town, and the places
 * on those runs. `now` decides which planned runs can still leave.
 */
export async function loadEjeepRunsReport(
  range: ManilaRange,
  scope: AdminScope,
  database: ReportDatabase = db,
  now: Date = new Date(),
): Promise<EjeepRunsReportData> {
  const run = fixedLoopRunsTable;
  const inRange = and(
    gte(run.serviceDate, range.startDate),
    lte(run.serviceDate, range.endDate),
    or(ne(run.status, "scheduled"), lt(run.departureAt, new Date(now.getTime() - LATE_DEPARTURE_MS))),
    driverIdScopeCondition(scope, run.driverId),
  );
  return database.transaction(async (trx) => {
    const runs = await trx
      .select({
        id: run.id,
        serviceDate: run.serviceDate,
        routeName: fixedLoopServicesTable.name,
        direction: run.direction,
        departureAt: run.departureAt,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        status: run.status,
        driverName: usersTable.fullName,
        plate: driverProfilesTable.plateNumber,
        distanceKm: run.distanceKm,
        distanceSource: run.distanceSource,
        cancelReasonCode: run.cancelReasonCode,
        cancelledBy: run.cancelledBy,
      })
      .from(run)
      .innerJoin(fixedLoopServicesTable, eq(fixedLoopServicesTable.id, run.serviceId))
      .leftJoin(usersTable, eq(usersTable.id, run.driverId))
      .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, run.driverId))
      .where(inRange)
      .orderBy(asc(run.departureAt), asc(run.id));
    // One row per place per reservation: DISTINCT collapses the segments.
    const places = await trx
      .selectDistinct({
        runId: fixedLoopReservationsTable.runId,
        reservationId: fixedLoopPlacesTable.reservationId,
        status: fixedLoopReservationsTable.status,
        source: fixedLoopReservationsTable.source,
        placeType: fixedLoopPlacesTable.placeType,
        placeNumber: fixedLoopPlacesTable.placeNumber,
      })
      .from(fixedLoopReservationsTable)
      .innerJoin(fixedLoopPlacesTable, eq(fixedLoopPlacesTable.reservationId, fixedLoopReservationsTable.id))
      .innerJoin(run, eq(run.id, fixedLoopReservationsTable.runId))
      .where(inRange);
    const rows = buildRunRows(runs, places);
    return { period: { from: range.startDate, to: range.endDate }, runs: rows, summary: summarizeRuns(rows) };
  }, REPORT_SNAPSHOT);
}

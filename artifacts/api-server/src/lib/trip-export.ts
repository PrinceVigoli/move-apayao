/**
 * Driver trip history export (Part 19, Task 49), pure part: request parsing,
 * row builders and the format-independent document that the Excel and PDF
 * writers (trip-export-render.ts) draw. The database reads are in
 * trip-export-db.ts.
 *
 * - Trike drivers: one row per completed trip (app trips and walk-ups), with
 *   the fare parts from Part 18's `fareBreakdown`. No passenger name, phone
 *   or id, and never the passenger-typed address: the source types below do
 *   not even have those fields. Places are the terminal's name or a point
 *   rounded to about 1 km (`tripPlaceLabel`). The passengers' stars are only
 *   in the office's file: the privacy text says ratings are for the office.
 *   The admin of a town gets it without the drop-off (`withoutDropoff`).
 * - E-Jeep drivers: one row per completed run, with passengers counted as
 *   places once per reservation (C10). No fare is recorded for e-jeep.
 * - Money is summed in integer centavos and km in integer metres, so every
 *   total equals the sum of its rows exactly. Km are measured km only (C8).
 * - Dates are Manila days; at most 366 days; `from` not in the future.
 */
import { fareBreakdownCentavos, measuredKm, passengersForReservations, toCentavos, type PlaceRow } from "./earnings";
import type { FarePolicyParts } from "./fare";
import { manilaDate, manilaDateRange, parseManilaRange, type ManilaRange } from "./manila-time";
import { DIRECTION_LABELS } from "./reports/ejeep-runs";
import { tripPlaceLabel, type ReportColumn } from "./reports/common";
import { parseReportFormat, type ReportFormat } from "./reports/range";

export const TRIP_EXPORT_MAX_DAYS = 366;
export const EXPORT_TITLE = "Trip history";
export const NO_TRIPS_TEXT = "No trips in this period";
/** The footer of every PDF. Not an official receipt; no seals or official styling. */
export const EXPORT_FOOTER = "Generated from MOVE Apayao records. Fares are recorded as collected in cash.";

// ---------------------------------------------------------------------------
// Request

export type TripExportRequest = { ok: true; range: ManilaRange; format: ReportFormat } | { ok: false; error: string };

/**
 * `?from&to&format=pdf|xlsx`. Dates are Manila days: real `YYYY-MM-DD`, `to`
 * on or after `from`, at most 366 days, and `from` not after today. A `to`
 * after today is cut back to today (the app's "This month" sends the month's
 * last day); nothing else is clamped or defaulted.
 */
export function resolveTripExportRequest(
  query: { from?: unknown; to?: unknown; format?: unknown },
  now: Date = new Date(),
): TripExportRequest {
  const format = parseReportFormat(query.format);
  if (!format) return { ok: false, error: "format must be pdf or xlsx" };
  const parsed = parseManilaRange(query.from, query.to, { maxDays: TRIP_EXPORT_MAX_DAYS, allowFuture: true, now });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const today = manilaDate(now);
  if (parsed.range.startDate > today) return { ok: false, error: "from can't be after today (Asia/Manila)" };
  const range = parsed.range.endDate > today ? manilaDateRange(parsed.range.startDate, today) : parsed.range;
  return { ok: true, range, format };
}

/** `move-trips-<yyyymmdd>-<yyyymmdd>.<ext>` */
export function tripExportFilename(range: Pick<ManilaRange, "startDate" | "endDate">, format: ReportFormat): string {
  return `move-trips-${range.startDate.replaceAll("-", "")}-${range.endDate.replaceAll("-", "")}.${format}`;
}

// ---------------------------------------------------------------------------
// Document

export type ExportKind = "trike" | "ejeep";

export interface ExportDriver {
  name: string;
  plate: string | null;
}

export interface ExportTotals {
  /** Trips (trike) or runs (e-jeep). */
  count: number;
  /** Measured km only. */
  km: number;
  passengers: number;
  /** Cash fare total in pesos; null for e-jeep (no fare is recorded). */
  fare: number | null;
}

export interface TripExportRow {
  [key: string]: unknown;
}

export interface TripExportDocument<Row = TripExportRow> {
  kind: ExportKind;
  driver: ExportDriver;
  period: { from: string; to: string };
  generatedAt: Date;
  columns: ReportColumn[];
  rows: Row[];
  totals: ExportTotals;
  /** No trips or runs in the period: the file says "No trips in this period". */
  empty: boolean;
}

const toPesos = (centavos: number): number => centavos / 100;
const toMetres = (km: number): number => Math.round(km * 1000);

// ---------------------------------------------------------------------------
// Trike

/** A completed app trip, with its own fare policy row (or the legacy snapshot). No passenger fields. */
export interface TrikeExportTrip {
  id: number;
  completedAt: Date;
  terminalName: string | null;
  pickupLat: number;
  pickupLon: number;
  dropoffLat: number;
  dropoffLon: number;
  distanceKm: number | null;
  /** The driver's road to the pickup that the fare also covers; null before release 2. */
  pickupLegKm: number | null;
  travelledKm: number | null;
  travelledKmSource: string | null;
  passengerCount: number;
  fareAmount: number | null;
  /** The passenger's rating of the driver for this trip, if any. */
  rating: number | null;
  policy: FarePolicyParts | null;
}

/** A completed walk-up trip (the driver typed its fare). No passenger fields. */
export interface WalkUpExportTrip {
  id: number;
  endedAt: Date;
  terminalName: string | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  distanceM: number | null;
  distanceSource: string | null;
  passengerCount: number;
  fare: number | null;
}

export interface TrikeExportRow {
  [key: string]: unknown;
  source: "App trip" | "Walk-up";
  id: number;
  at: Date;
  pickup: string | null;
  dropoff: string | null;
  km: number | null;
  passengers: number;
  fare: number;
  /** The fare parts; null for a walk-up (no breakdown). `distance` covers the road to the pickup and the trip. */
  base: number | null;
  distance: number | null;
  extraPassengers: number | null;
  minimumTopUp: number | null;
  /** Rounding to whole pesos and anything the trip's policy cannot explain, so the parts add up to the fare. */
  other: number | null;
  /** Always null in the driver's own file. */
  rating: number | null;
}

export const TRIKE_COLUMNS: ReportColumn[] = [
  { header: "Completed", key: "at", type: "datetime", width: 17 },
  { header: "Type", key: "source", type: "text", width: 10 },
  { header: "Pickup", key: "pickup", type: "text", width: 28 },
  { header: "Drop-off", key: "dropoff", type: "text", width: 28 },
  { header: "Km", key: "km", type: "km", width: 9 },
  { header: "Passengers", key: "passengers", type: "int", width: 11 },
  { header: "Fare (cash) PHP", key: "fare", type: "money", width: 14 },
  { header: "Base PHP", key: "base", type: "money", width: 10 },
  { header: "Distance PHP", key: "distance", type: "money", width: 12 },
  { header: "Extra passengers PHP", key: "extraPassengers", type: "money", width: 14 },
  { header: "Minimum top-up PHP", key: "minimumTopUp", type: "money", width: 14 },
  { header: "Other PHP", key: "other", type: "money", width: 10 },
];
const RATING_COLUMN: ReportColumn = { header: "Rating", key: "rating", type: "int", width: 8 };

interface Built<Row> {
  row: Row;
  at: number;
  fareC: number;
  metres: number | null;
}

/** Trike trips and walk-ups, oldest first, with exact totals. */
export function buildTrikeExport(input: {
  driver: ExportDriver;
  range: { from: string; to: string };
  trips: readonly TrikeExportTrip[];
  walkUps: readonly WalkUpExportTrip[];
  generatedAt: Date;
  /** The office's file: with the passengers' stars. */
  forOffice?: boolean;
}): TripExportDocument<TrikeExportRow> {
  const built: Built<TrikeExportRow>[] = [];
  for (const t of input.trips) {
    const parts = fareBreakdownCentavos(
      { fareAmount: t.fareAmount, distanceKm: t.distanceKm, pickupLegKm: t.pickupLegKm, passengerCount: t.passengerCount },
      t.policy,
    );
    const km = measuredKm(t.travelledKm, t.travelledKmSource);
    built.push({
      at: t.completedAt.getTime(),
      fareC: parts.total,
      metres: km == null ? null : toMetres(km),
      row: {
        source: "App trip",
        id: t.id,
        at: t.completedAt,
        // The terminal, else the point to ~1 km. Never the typed address (Part 9).
        pickup: tripPlaceLabel(t.terminalName, t.pickupLat, t.pickupLon),
        dropoff: tripPlaceLabel(null, t.dropoffLat, t.dropoffLon),
        km,
        passengers: t.passengerCount,
        fare: toPesos(parts.total),
        base: toPesos(parts.base),
        distance: toPesos(parts.distance),
        extraPassengers: toPesos(parts.extraPassengers),
        minimumTopUp: toPesos(parts.minimumTopUp),
        other: toPesos(parts.rounding + parts.unexplained),
        rating: input.forOffice ? t.rating : null,
      },
    });
  }
  for (const w of input.walkUps) {
    const fareC = toCentavos(w.fare ?? 0);
    const km = measuredKm(w.distanceM == null ? null : w.distanceM / 1000, w.distanceSource);
    built.push({
      at: w.endedAt.getTime(),
      fareC,
      metres: km == null ? null : toMetres(km),
      row: {
        source: "Walk-up",
        id: w.id,
        at: w.endedAt,
        pickup: tripPlaceLabel(w.terminalName, w.startLat, w.startLon),
        dropoff: tripPlaceLabel(null, w.endLat, w.endLon),
        km,
        passengers: w.passengerCount,
        fare: toPesos(fareC),
        base: null,
        distance: null,
        extraPassengers: null,
        minimumTopUp: null,
        other: null,
        rating: null,
      },
    });
  }
  built.sort((a, b) => a.at - b.at || a.row.source.localeCompare(b.row.source) || a.row.id - b.row.id);

  let fareC = 0;
  let metres = 0;
  let passengers = 0;
  for (const b of built) {
    fareC += b.fareC;
    metres += b.metres ?? 0;
    passengers += b.row.passengers;
  }
  return {
    kind: "trike",
    driver: input.driver,
    period: input.range,
    generatedAt: input.generatedAt,
    columns: input.forOffice ? [...TRIKE_COLUMNS, RATING_COLUMN] : TRIKE_COLUMNS,
    rows: built.map((b) => b.row),
    totals: { count: built.length, km: metres / 1000, passengers, fare: toPesos(fareC) },
    empty: built.length === 0,
  };
}

/** The same file for the admin of a town, who never reads where a passenger got off: neither the column nor the places. */
export function withoutDropoff(doc: TripExportDocument): TripExportDocument {
  return {
    ...doc,
    columns: doc.columns.filter((c) => c.key !== "dropoff"),
    rows: doc.rows.map(({ dropoff: _dropoff, ...row }) => row),
  };
}

// ---------------------------------------------------------------------------
// E-Jeep

/** A completed run and the places of its completed reservations. No passenger fields. */
export interface EjeepExportRun {
  id: number;
  serviceName: string;
  direction: string;
  startedAt: Date | null;
  endedAt: Date;
  distanceKm: number | null;
  distanceSource: string | null;
  places: readonly PlaceRow[];
}

export interface EjeepExportRow {
  [key: string]: unknown;
  id: number;
  /** Manila date the run ended. */
  date: string;
  loop: string;
  startedAt: Date | null;
  endedAt: Date;
  km: number | null;
  passengers: number;
}

export const EJEEP_COLUMNS: ReportColumn[] = [
  { header: "Date", key: "date", type: "date", width: 11 },
  { header: "Loop", key: "loop", type: "text", width: 34 },
  { header: "Started", key: "startedAt", type: "datetime", width: 17 },
  { header: "Ended", key: "endedAt", type: "datetime", width: 17 },
  { header: "Km", key: "km", type: "km", width: 9 },
  { header: "Passengers", key: "passengers", type: "int", width: 11 },
];

/** E-jeep runs, oldest first, with exact totals. No fare: none is recorded. */
export function buildEjeepExport(input: {
  driver: ExportDriver;
  range: { from: string; to: string };
  runs: readonly EjeepExportRun[];
  generatedAt: Date;
}): TripExportDocument<EjeepExportRow> {
  const sorted = [...input.runs].sort((a, b) => a.endedAt.getTime() - b.endedAt.getTime() || a.id - b.id);
  let metres = 0;
  let passengers = 0;
  const rows = sorted.map((r): EjeepExportRow => {
    const km = measuredKm(r.distanceKm, r.distanceSource);
    const people = passengersForReservations(r.places);
    metres += km == null ? 0 : toMetres(km);
    passengers += people;
    return {
      id: r.id,
      date: manilaDate(r.endedAt),
      loop: `${r.serviceName} (${DIRECTION_LABELS[r.direction] ?? r.direction})`,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      km,
      passengers: people,
    };
  });
  return {
    kind: "ejeep",
    driver: input.driver,
    period: input.range,
    generatedAt: input.generatedAt,
    columns: EJEEP_COLUMNS,
    rows,
    totals: { count: rows.length, km: metres / 1000, passengers, fare: null },
    empty: rows.length === 0,
  };
}

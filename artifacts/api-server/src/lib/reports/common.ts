/**
 * The shared shape of a downloadable admin report (Part 9) and the helpers
 * every report uses. A report module (lib/reports/<report>.ts) loads plain
 * rows and KPIs, then maps them to a `ReportDocument`; the writers
 * (render-xlsx.ts, and render-pdf.ts from Task 19) only ever see the
 * document, so the data never depends on the output format.
 *
 * Personal data (Data Privacy Act minimisation): a passenger appears only as
 * `passengerRef` (the first 8 characters of the account id); drivers and
 * staff by name; places by their label or by coordinates rounded to 3
 * decimals. No phone, email or full passenger id is ever put in a document.
 */

import type { db } from "@workspace/db";
import { DELETED_TRIP_COORD_DECIMALS } from "../account-deletion-erase";
import { canActOnDriver, type AdminScope } from "../admin-scope";
import type { ServiceClass } from "../service-class";

export const SERVICE_CLASS_LABELS: Record<ServiceClass, string> = { ejeep: "E-Jeep", ctrike: "C-Trike", etrike: "E-Trike" };

/** The database a report loader reads: the app's `db`; tests pass a recording stand-in. */
export type ReportDatabase = typeof db;

/**
 * Part 14, pure: the rows whose driver municipality is in `scope` (every row
 * for the province; for a town only that town's, never a null one). The SQL
 * filters already do this; loaders apply it again where rows carry the town.
 */
export function keepInScope<T>(rows: readonly T[], scope: AdminScope, municipalityOf: (row: T) => string | null | undefined): T[] {
  return scope.kind === "province" ? [...rows] : rows.filter((row) => canActOnDriver(scope, municipalityOf(row)));
}

/** Rule 19 / A15: every report reads inside one read-only snapshot. */
export const REPORT_SNAPSHOT = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

/** Part 9: a detail sheet shows at most this many rows. */
export const DETAIL_ROW_CAP = 50_000;
/** Rows fetched per query while counting a source that is over the cap. */
export const DETAIL_PAGE_SIZE = 5_000;

export const PASSENGER_REF_LENGTH = 8;
const COORD_DECIMALS = 3;
const MANILA_OFFSET_MS = 8 * 60 * 60_000;

// ---------------------------------------------------------------------------
// Document model

/**
 * How a value is written. `datetime` values are instants (Date), shown as
 * Manila wall time; `date` values are `YYYY-MM-DD` Manila dates; `percent`
 * values are fractions (0.25 = 25%); `rating` is an average on 1–5.
 */
export type CellType = "text" | "int" | "number" | "money" | "km" | "percent" | "rating" | "date" | "datetime";

export type CellValue = string | number | Date | null;

export interface ReportColumn {
  header: string;
  key: string;
  type: CellType;
  /** Excel column width in characters. */
  width?: number;
}

export type ReportRow = Record<string, unknown>;

export interface ReportSheet {
  name: string;
  columns: ReportColumn[];
  rows: ReportRow[];
}

export interface KpiRow {
  label: string;
  type: CellType;
  /** One value per KPI table column; null is shown blank (not applicable or no data). */
  values: (number | string | null)[];
}

export interface KpiTable {
  title?: string;
  /** The value columns; the first column is always the KPI label. */
  columns: string[];
  rows: KpiRow[];
}

/** A "top 10" table: in the PDF, and on the Excel file's Summary sheet. */
export interface TopTable {
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
}

export interface ReportDocument {
  key: string;
  /** e.g. "Trips and ridership"; the PDF title is "MOVE Apayao — <title>". */
  title: string;
  period: { from: string; to: string };
  /** Shown on the Summary under the generated line: caveats, the row-cap note. */
  notes: string[];
  kpiTables: KpiTable[];
  sheets: ReportSheet[];
  tops: TopTable[];
  /**
   * Part 14 (Task 35): the town a municipal admin's report covers, shown as
   * "Municipality: <name>" under the title. Absent or null for a
   * province-wide report, which keeps the Part 9 layout.
   */
  municipality?: string | null;
}

// ---------------------------------------------------------------------------
// Personal data

/** The first 8 characters of a passenger's account id; never the whole id. */
export function passengerRef(id: string | null | undefined): string | null {
  return id ? id.slice(0, PASSENGER_REF_LENGTH) : null;
}

/**
 * A person as a report shows them: a passenger by reference only, anyone
 * else (drivers, staff) by name, because they are accountable operators.
 */
export function personLabel(person: { role: string | null; fullName: string | null; id: string | null }): string | null {
  if (!person.role && !person.id) return null;
  if (person.role === "passenger") return passengerRef(person.id);
  return person.fullName?.trim() || "(no name)";
}

export function roundCoord(value: number, decimals: number = COORD_DECIMALS): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

/** `"lat, lon"` rounded to 3 decimals (about 110 m) by default, or null. */
export function coordinateLabel(
  lat: number | null | undefined,
  lon: number | null | undefined,
  decimals: number = COORD_DECIMALS,
): string | null {
  if (lat == null || lon == null) return null;
  return `${roundCoord(lat, decimals)}, ${roundCoord(lon, decimals)}`;
}

/**
 * Trip and reservation places are rounded to 2 decimals (about 1 km), the
 * same coarsening account deletion applies to a deleted passenger's trips.
 */
export const TRIP_PLACE_DECIMALS = DELETED_TRIP_COORD_DECIMALS;

/**
 * A trip's pickup or drop-off as a report shows it (Part 9): the terminal's
 * name when there is one (a public, named place from the curated terminal
 * list), otherwise the point rounded to 2 decimals. The stored address text
 * is passenger-typed (it may be a home address), so it is never an input
 * here and can never be exported.
 */
export function tripPlaceLabel(
  terminalName: string | null | undefined,
  lat: number | null | undefined,
  lon: number | null | undefined,
): string | null {
  return terminalName?.trim() || coordinateLabel(lat, lon, TRIP_PLACE_DECIMALS);
}

// ---------------------------------------------------------------------------
// Numbers and time

export const roundMoney = (value: number): number => Math.round(value * 100) / 100;
export const roundKm = (value: number): number => Math.round(value * 1000) / 1000;
export const roundRatio = (value: number): number => Math.round(value * 10_000) / 10_000;
export const roundRating = (value: number): number => Math.round(value * 100) / 100;

/** Average of `sum / count`, rounded to 2 decimals; null without ratings. */
export function averageOf(sum: number, count: number): number | null {
  return count > 0 ? roundRating(sum / count) : null;
}

/** The Manila wall-clock time of an instant, as a Date whose UTC fields hold it. */
export function manilaWallClock(instant: Date): Date {
  return new Date(instant.getTime() + MANILA_OFFSET_MS);
}

/** `YYYY-MM-DD HH:mm` in Manila. */
export function formatManilaDateTime(instant: Date): string {
  return manilaWallClock(instant).toISOString().slice(0, 16).replace("T", " ");
}

/** `Generated <Manila time> by <admin name>` (Part 9). */
export function generatedLine(generatedAt: Date, generatedBy: string): string {
  return `Generated ${formatManilaDateTime(generatedAt)} (Asia/Manila) by ${generatedBy}`;
}

/** Part 14: the scope line under the title of a municipal admin's report. */
export function municipalityLine(municipality: string): string {
  return `Municipality: ${municipality}`;
}

/** The lines under the title: the municipality (scoped reports only), then the period. */
export function headerLines(doc: Pick<ReportDocument, "period" | "municipality">): string[] {
  return [...(doc.municipality ? [municipalityLine(doc.municipality)] : []), periodLine(doc.period)];
}

/** The period line under the title. */
export function periodLine(period: { from: string; to: string }): string {
  return `Period: ${period.from} to ${period.to} (Asia/Manila days, inclusive)`;
}

// ---------------------------------------------------------------------------
// Capped detail sources (Part 9 row cap, A15)

export interface Capped<T> {
  /** The sheet rows: at most the cap, in sheet order. */
  rows: T[];
  /** Every row the source has for the period. */
  total: number;
  truncated: boolean;
}

export interface CappedSource<T extends { id: number }> {
  /** The first `limit` rows in sheet order. */
  first(limit: number): Promise<T[]>;
  /** Up to `limit` rows with `id > afterId` (ids are positive), in id order, with the same filter as `first`. */
  after(afterId: number, limit: number): Promise<T[]>;
}

/**
 * Loads one detail source for a sheet and its KPIs. `onRow` sees every row
 * of the source exactly once, so the Summary is computed by the same pure
 * aggregation whether or not the sheet is capped (A15). Under the cap that is
 * one query; over it, the sheet keeps the first `cap` rows and the rest are
 * read in pages (keyset on id, inside the caller's snapshot) and only counted.
 */
export async function loadCapped<T extends { id: number }>(
  source: CappedSource<T>,
  onRow: (row: T) => void,
  cap: number = DETAIL_ROW_CAP,
  pageSize: number = DETAIL_PAGE_SIZE,
): Promise<Capped<T>> {
  const first = await source.first(cap + 1);
  if (first.length <= cap) {
    for (const row of first) onRow(row);
    return { rows: first, total: first.length, truncated: false };
  }
  let total = 0;
  // Serial ids start at 1. (A huge negative bound would overflow an int4 parameter.)
  let afterId = 0;
  for (;;) {
    const page = await source.after(afterId, pageSize);
    for (const row of page) onRow(row);
    total += page.length;
    if (page.length < pageSize) break;
    afterId = page[page.length - 1]!.id;
  }
  return { rows: first.slice(0, cap), total, truncated: true };
}

/** Caps rows that are already all in memory (sources bounded by fleet size). */
export function capRows<T>(rows: T[], cap: number = DETAIL_ROW_CAP): Capped<T> {
  return { rows: rows.length > cap ? rows.slice(0, cap) : rows, total: rows.length, truncated: rows.length > cap };
}

/** The Summary note for a capped sheet, or null when every row is shown. */
export function capNote(sheet: string, loaded: Capped<unknown>, cap: number = DETAIL_ROW_CAP): string | null {
  if (!loaded.truncated) return null;
  const n = (v: number) => v.toLocaleString("en-US");
  return `The "${sheet}" sheet shows the first ${n(cap)} of ${n(loaded.total)} rows (row limit). The Summary counts every row.`;
}

/** The first `n` items by `compare`, without mutating the input. */
export function topN<T>(items: Iterable<T>, n: number, compare: (a: T, b: T) => number): T[] {
  return [...items].sort(compare).slice(0, n);
}

export const TOP_N = 10;

/** Stands in place of a "top 10" table without rows. */
export const NO_ROWS_TEXT = "No data for this period.";

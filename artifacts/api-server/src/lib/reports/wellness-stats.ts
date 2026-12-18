import { gte, inArray } from "drizzle-orm";
import { db, wellnessStatsDaysTable, wellnessStatsMonthlyTable } from "@workspace/db";
import { addDays, manilaDate, manilaMonthRange, type ManilaRange } from "../manila-time";
import {
  STATS_HIGH_BPM,
  STATS_MIN_DRIVERS,
  STATS_MIN_DRIVER_SECONDS,
  STATS_REPORT_LAG_DAYS,
  TIME_OF_DAY_BANDS,
  WELLNESS_STATS_CONSENT_VERSION,
  WORKDAY_HOURS,
  cellFigures,
  type StatsCellSums,
  type StatsDimension,
  type TimeOfDayBand,
} from "../wellness-stats";
import { STATS_FIRST_DAY_AGO } from "../wellness-stats-db";
import { REPORT_SNAPSHOT, type KpiRow, type KpiTable, type ReportColumn, type ReportDatabase, type ReportDocument, type ReportRow } from "./common";

/**
 * The "Wellness statistics (anonymous)" report (spec
 * 2026-12-18-wellness-statistics-design), for the project's DOST reporting.
 * It reads only `wellness_stats_monthly`, which holds sums of day-cells that
 * passed the 3-driver / 30-minute rule and no identifier of any kind (written
 * by the nightly step in lib/wellness-stats-db.ts). Nothing here reads raw
 * summaries, drivers or devices.
 *
 * Only whole Manila months inside the requested range that ended at least
 * STATS_REPORT_LAG_DAYS days ago, and whose days the nightly step has all
 * processed (or can no longer process), are shown: a month is shown only once
 * it can no longer change, so two downloads a day apart can never be
 * subtracted to reveal a single day. The notes name the months left out. A
 * month cell with no stored row shows "Too few drivers".
 *
 * Province-wide only, for superadmins and admins with wellness access
 * (canDownloadReport in ./index.ts; the route checks it before loading).
 */

export const WELLNESS_STATS_REPORT = {
  key: "wellness-stats",
  title: "Wellness statistics (anonymous)",
} as const;

/** One stored month cell, as the report reads it: sums only. */
export interface MonthlyStatsRow extends StatsCellSums {
  /** `YYYY-MM`, Manila. */
  month: string;
  dimension: StatsDimension;
  cell: string;
  /** Days of the month whose day-cell passed the 3-driver rule. */
  keptDays: number;
}

/** What the document is built from. */
export interface WellnessStatsInput {
  range: Pick<ManilaRange, "startDate" | "endDate">;
  /** `YYYY-MM`, the months shown, in order. */
  months: string[];
  /** `YYYY-MM`, months the range touches that are partial or not yet finished. */
  excluded: string[];
  /** `YYYY-MM`, finished months held back until the nightly step has processed all their days. */
  unprocessed?: string[];
  rows: MonthlyStatsRow[];
}

/**
 * The months of a range: `included` lie wholly inside it and ended on or
 * before `today − STATS_REPORT_LAG_DAYS` (Manila); every other month the range
 * touches is `excluded`. Both in calendar order, as `YYYY-MM`.
 */
export function reportableMonths(
  range: Pick<ManilaRange, "startDate" | "endDate">,
  today: string,
): { included: string[]; excluded: string[] } {
  const lastAllowed = addDays(today, -STATS_REPORT_LAG_DAYS);
  const included: string[] = [];
  const excluded: string[] = [];
  let first = `${range.startDate.slice(0, 7)}-01`;
  while (first <= range.endDate) {
    const month = manilaMonthRange(first);
    const whole = month.startDate >= range.startDate && month.endDate <= range.endDate;
    (whole && month.endDate <= lastAllowed ? included : excluded).push(first.slice(0, 7));
    first = addDays(month.endDate, 1);
  }
  return { included, excluded };
}

/**
 * The oldest day whose processing can still hold a month back: the nightly
 * step (wellness-stats-db.ts) processes days from today − STATS_FIRST_DAY_AGO
 * on, by the database's clock; one more day covers a difference between the
 * API's and the database's date around midnight.
 */
export function oldestUnsettledDay(today: string): string {
  return addDays(today, -(STATS_FIRST_DAY_AGO + 1));
}

/**
 * The months among `months` (finished, `YYYY-MM`) that the nightly step could
 * still change: some day from max(month start, oldestUnsettledDay(today)) to
 * the month's last day is not in `processed` (the dates in
 * `wellness_stats_days`). A day older than that can never be processed, so it
 * does not hold its month back. Showing a month only once it is settled means
 * two downloads can never differ by a single late-processed day.
 */
export function unprocessedMonths(months: readonly string[], today: string, processed: ReadonlySet<string>): string[] {
  const oldest = oldestUnsettledDay(today);
  return months.filter((month) => {
    const { startDate, endDate } = manilaMonthRange(`${month}-01`);
    for (let day = startDate > oldest ? startDate : oldest; day <= endDate; day = addDays(day, 1)) {
      if (!processed.has(day)) return true;
    }
    return false;
  });
}

/**
 * Reads the month rows of the months the range shows, in one read-only
 * snapshot (rule 19). `now` decides which months have finished; in the same
 * snapshot, a finished month whose days the nightly step has not all
 * processed yet is held back (`unprocessed`).
 */
export async function loadWellnessStatsReport(
  range: ManilaRange,
  now: Date,
  database: ReportDatabase = db,
): Promise<WellnessStatsInput> {
  const today = manilaDate(now);
  const { included: finished, excluded } = reportableMonths(range, today);
  if (finished.length === 0) return { range, months: [], excluded, unprocessed: [], rows: [] };
  const m = wellnessStatsMonthlyTable;
  const d = wellnessStatsDaysTable;
  const { months, unprocessed, rows } = await database.transaction(async (tx) => {
    const marked = await tx.select({ day: d.manilaDate }).from(d).where(gte(d.manilaDate, oldestUnsettledDay(today)));
    const unprocessed = unprocessedMonths(finished, today, new Set(marked.map((row) => row.day)));
    const months = finished.filter((month) => !unprocessed.includes(month));
    if (months.length === 0) return { months, unprocessed, rows: [] };
    const rows = await tx
      .select({
        month: m.month,
        dimension: m.dimension,
        cell: m.cell,
        keptDays: m.keptDays,
        windowCount: m.windowCount,
        coveredSeconds: m.coveredSeconds,
        sumAvg: m.sumAvg,
        sumAvgSq: m.sumAvgSq,
        highCount: m.highCount,
        histogram: m.histogram,
      })
      .from(m)
      .where(inArray(m.month, months));
    return { months, unprocessed, rows };
  }, REPORT_SNAPSHOT);
  return {
    range,
    months,
    excluded,
    unprocessed,
    rows: rows.map((row) => ({ ...row, dimension: row.dimension as StatsDimension })),
  };
}

// ---------------------------------------------------------------------------
// Document (pure)

const BAND_LABELS: Record<TimeOfDayBand, string> = {
  morning: "Morning (05:00–10:00)",
  midday: "Midday (10:00–14:00)",
  afternoon: "Afternoon (14:00–18:00)",
  evening: "Evening (18:00–22:00)",
  night: "Night (22:00–05:00)",
};

const hourLabel = (hour: string): string => (hour === WORKDAY_HOURS.at(-1) ? `Hour ${hour}+` : `Hour ${hour}`);

const GROUPINGS: { dimension: StatsDimension; sheet: string; kpiTitle: string; cells: { cell: string; label: string }[] }[] = [
  {
    dimension: "time_of_day",
    sheet: "By time of day",
    kpiTitle: "by time of day",
    cells: TIME_OF_DAY_BANDS.map((band) => ({ cell: band, label: BAND_LABELS[band] })),
  },
  {
    dimension: "workday_hour",
    sheet: "By hour of working day",
    kpiTitle: "by hour of working day",
    cells: WORKDAY_HOURS.map((hour) => ({ cell: hour, label: hourLabel(hour) })),
  },
];

const STATUS_KEPT = "Enough drivers";
const STATUS_TOO_FEW = "Too few drivers";

/** The figures of one month cell; null figures when no day-cell was kept. */
interface CellLine {
  keptDays: number | null;
  hoursCovered: number | null;
  avgBpm: number | null;
  p10Bpm: number | null;
  p90Bpm: number | null;
  highShare: number | null;
  status: string;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function cellLine(row: MonthlyStatsRow | undefined): CellLine {
  const figures = row && row.keptDays > 0 ? cellFigures(row) : null;
  if (!row || !figures) {
    return { keptDays: null, hoursCovered: null, avgBpm: null, p10Bpm: null, p90Bpm: null, highShare: null, status: STATUS_TOO_FEW };
  }
  return {
    keptDays: row.keptDays,
    // Whole hours: a finer figure, with the average, would give each cell's sum.
    hoursCovered: Math.round(figures.hoursCovered),
    avgBpm: round1(figures.avgBpm),
    p10Bpm: round1(figures.p10Bpm),
    p90Bpm: round1(figures.p90Bpm),
    highShare: round4(figures.highShare),
    status: STATUS_KEPT,
  };
}

/** The figure columns: the Excel header, and a label the PDF's standard fonts can draw. */
const FIGURES: { key: keyof CellLine; header: string; label: string; type: ReportColumn["type"]; width: number }[] = [
  { key: "keptDays", header: "Days with enough drivers", label: "Days with enough drivers", type: "int", width: 12 },
  { key: "hoursCovered", header: "Hours covered", label: "Hours covered", type: "int", width: 10 },
  { key: "avgBpm", header: "Average bpm", label: "Average bpm", type: "number", width: 10 },
  { key: "p10Bpm", header: "Typical low (10th pct)", label: "Typical low (10th pct)", type: "number", width: 12 },
  { key: "p90Bpm", header: "Typical high (90th pct)", label: "Typical high (90th pct)", type: "number", width: 12 },
  {
    key: "highShare",
    header: `Share of high readings (≥${STATS_HIGH_BPM} bpm)`,
    label: `Share of high readings (${STATS_HIGH_BPM} bpm or more)`,
    type: "percent",
    width: 14,
  },
];

const COLUMNS: ReportColumn[] = [
  { header: "Month", key: "month", type: "text", width: 9 },
  { header: "Group", key: "group", type: "text", width: 24 },
  ...FIGURES.map(({ key, header, type, width }): ReportColumn => ({ header, key, type, width })),
  { header: "Status", key: "status", type: "text", width: 16 },
];

const minutes = STATS_MIN_DRIVER_SECONDS / 60;

/** The method note (spec: how figures are made, the 3-driver rule, anonymity, retention, consent). */
const METHOD_NOTES = [
  `Anonymous, grouped statistics for the project's DOST reporting, for the whole pilot (about 4 drivers take part). ` +
    `A day counts toward a time-of-day band or an hour of the working day only if at least ${STATS_MIN_DRIVERS} drivers ` +
    `each wore a watch for at least ${minutes} minutes in it; days with fewer add nothing, and a group with no such day ` +
    `shows "${STATUS_TOO_FEW}". No driver, vehicle, day or time is stored or shown.`,
  `The statistics are computed each night from the 5-minute heart-rate summaries before the raw data is deleted ` +
    `(after 30 days, or at once when a driver stops sharing), and are kept after that deletion. Only data shared after ` +
    `a driver agreed to the wellness consent of ${WELLNESS_STATS_CONSENT_VERSION} counts.`,
  `Average bpm is the mean of the 5-minute averages. The typical range is their 10th to 90th percentile, estimated ` +
    `from 10-bpm groups. A high reading is a 5-minute period whose highest reading was ${STATS_HIGH_BPM} bpm or more. ` +
    `Hours of the working day count from the driver's first going online that Manila day; hour ` +
    `${WORKDAY_HOURS.at(-1)}+ is the ${WORKDAY_HOURS.at(-1)}th hour and later. Hours covered add up each driver's watch time, in whole hours.`,
];

const lagNote = `a month is shown only when it lies wholly inside the selected range and ended at least ${STATS_REPORT_LAG_DAYS} days ago (Asia/Manila)`;

/** The note on finished months held back, or "" when there are none. */
const unprocessedNote = (months: readonly string[]): string =>
  months.length
    ? `Finished, but not yet fully processed by the nightly statistics step (shown once every day of the month is in, so the figures never change after they first appear): ${months.join(", ")}.`
    : "";

export function wellnessStatsDocument(input: WellnessStatsInput): ReportDocument {
  const period = { from: input.range.startDate, to: input.range.endDate };
  const emptySheets = GROUPINGS.map((g) => ({ name: g.sheet, columns: COLUMNS, rows: [] as ReportRow[] }));
  const unprocessed = unprocessedNote(input.unprocessed ?? []);
  if (input.months.length === 0) {
    const left = input.excluded.length ? ` Left out: ${input.excluded.join(", ")}.` : "";
    return {
      key: WELLNESS_STATS_REPORT.key,
      title: WELLNESS_STATS_REPORT.title,
      period,
      notes: [`No finished months in the selected range: ${lagNote}.${left}${unprocessed ? ` ${unprocessed}` : ""}`],
      kpiTables: [],
      sheets: emptySheets,
      tops: [],
    };
  }

  const shown = new Set(input.months);
  const stored = new Map<string, MonthlyStatsRow>();
  for (const row of input.rows) {
    if (shown.has(row.month)) stored.set(`${row.month}|${row.dimension}|${row.cell}`, row);
  }
  const lineOf = (month: string, dimension: StatsDimension, cell: string) => cellLine(stored.get(`${month}|${dimension}|${cell}`));

  const sheets = GROUPINGS.map((g) => ({
    name: g.sheet,
    columns: COLUMNS,
    rows: input.months.flatMap((month) =>
      g.cells.map(({ cell, label }): ReportRow => ({ month, group: label, ...lineOf(month, g.dimension, cell) })),
    ),
  }));

  // The same figures as KPI tables, one per month and grouping, so the PDF
  // (which prints the Summary, not the sheets) carries them too.
  const kpiTables: KpiTable[] = input.months.flatMap((month) =>
    GROUPINGS.map((g): KpiTable => {
      const lines = g.cells.map(({ cell }) => lineOf(month, g.dimension, cell));
      return {
        title: `${month}: ${g.kpiTitle}`,
        columns: g.cells.map((c) => c.label),
        rows: [
          ...FIGURES.map(({ key, label, type }): KpiRow => ({ label, type, values: lines.map((l) => l[key]) })),
          { label: "Status", type: "text", values: lines.map((l) => l.status) },
        ],
      };
    }),
  );

  return {
    key: WELLNESS_STATS_REPORT.key,
    title: WELLNESS_STATS_REPORT.title,
    period,
    notes: [
      ...METHOD_NOTES,
      `Months shown: ${input.months.join(", ")}.`,
      ...(input.excluded.length
        ? [`Left out (partial or not yet finished; ${lagNote}): ${input.excluded.join(", ")}.`]
        : []),
      ...(unprocessed ? [unprocessed] : []),
    ],
    kpiTables,
    sheets,
    tops: [],
  };
}

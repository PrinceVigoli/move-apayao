/**
 * Anonymous wellness statistics for the project's DOST reporting (spec
 * 2026-12-18-wellness-statistics-design). Pure: no database, no logger.
 *
 * The unit is a (Manila day, cell) pair, where a cell is a time-of-day band
 * or an hour of the driver's working day. A day-cell is kept only if at least
 * STATS_MIN_DRIVERS drivers each contributed STATS_MIN_DRIVER_SECONDS of
 * windows to it (the union of their windows, so overlaps count once); then
 * all of its windows count (from every driver), and only sums are kept: no
 * driver ID, device ID or timestamp ever leaves this module.
 * Otherwise nothing from the day-cell is returned. The database side is
 * wellness-stats-db.ts.
 */

/** A day-cell needs at least this many drivers who each count toward it. */
export const STATS_MIN_DRIVERS = 3;
/** A driver counts toward a day-cell with at least this many seconds of windows in it. */
export const STATS_MIN_DRIVER_SECONDS = 1800;
/** A window is a high reading when its highest reading is at least this. */
export const STATS_HIGH_BPM = 120;
/** The report shows only months that ended at least this many days ago (Manila). */
export const STATS_REPORT_LAG_DAYS = 3;
/** Only summaries shared under this wellness consent version (or later) count. */
export const WELLNESS_STATS_CONSENT_VERSION = "2026-12-18";

/**
 * Histogram of window average bpm, for the typical range: 19 buckets of
 * 10 bpm from 30 (bucket i is [30 + 10i, 40 + 10i)); the plausible maximum,
 * 220, falls in the last bucket.
 */
export const STATS_HIST_MIN = 30;
export const STATS_HIST_WIDTH = 10;
export const STATS_HIST_BUCKETS = 19;

export type StatsDimension = "time_of_day" | "workday_hour";

/** Manila bands by the window's start: 05–10, 10–14, 14–18, 18–22, 22–05. */
export const TIME_OF_DAY_BANDS = ["morning", "midday", "afternoon", "evening", "night"] as const;
export type TimeOfDayBand = (typeof TIME_OF_DAY_BANDS)[number];
/** Hours of the working day; "6" stands for the 6th and later. */
export const WORKDAY_HOURS = ["1", "2", "3", "4", "5", "6"] as const;

/** Manila is UTC+8 all year (no daylight saving); see manila-time.ts. */
const MANILA_OFFSET_MS = 8 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** The time-of-day band of an instant, by Manila wall-clock time. */
export function timeOfDayBand(at: Date): TimeOfDayBand {
  const hour = Math.floor((at.getTime() + MANILA_OFFSET_MS) / HOUR_MS) % 24;
  const manilaHour = hour < 0 ? hour + 24 : hour;
  if (manilaHour >= 5 && manilaHour < 10) return "morning";
  if (manilaHour >= 10 && manilaHour < 14) return "midday";
  if (manilaHour >= 14 && manilaHour < 18) return "afternoon";
  if (manilaHour >= 18 && manilaHour < 22) return "evening";
  return "night";
}

/** One stored summary, as the nightly job reads it for one Manila day. */
export interface StatsInputRow {
  driverId: string;
  windowStart: Date;
  windowEnd: Date;
  avgBpm: number;
  maxBpm: number;
  /** 1–6 (6 = "6th and later"), or null when the working-day start was unknown (the row is left out). */
  workdayHour: number | null;
}

/** What a kept day-cell, and a month cell, stores: sums only. */
export interface StatsCellSums {
  windowCount: number;
  /**
   * Time covered, in whole seconds: for each driver the length of the union
   * of their windows (overlaps count once), added up over drivers.
   */
  coveredSeconds: number;
  /** Sum and sum of squares of the windows' average bpm. */
  sumAvg: number;
  sumAvgSq: number;
  /** Windows whose highest reading was at least STATS_HIGH_BPM. */
  highCount: number;
  /** Window counts by average bpm; length STATS_HIST_BUCKETS. */
  histogram: number[];
}

export interface KeptDayCell {
  dimension: StatsDimension;
  cell: string;
  sums: StatsCellSums;
}

function histogramBucket(avgBpm: number): number {
  const bucket = Math.floor((avgBpm - STATS_HIST_MIN) / STATS_HIST_WIDTH);
  return Math.min(STATS_HIST_BUCKETS - 1, Math.max(0, bucket));
}

/**
 * The length of the union of one driver's windows, in ms: overlapping or
 * repeated windows count once. Ingest can store the same window twice under
 * slightly different starts (a retried POST whose clock skew was measured
 * again), so a plain sum could let a driver reach 30 minutes with 15.
 */
function unionMs(rows: readonly StatsInputRow[]): number {
  const spans = rows
    .map((row) => [row.windowStart.getTime(), row.windowEnd.getTime()] as const)
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let runStart = 0;
  let runEnd = -Infinity;
  for (const [start, end] of spans) {
    if (start > runEnd) {
      if (runEnd > runStart) total += runEnd - runStart;
      runStart = start;
      runEnd = end;
    } else if (end > runEnd) {
      runEnd = end;
    }
  }
  if (runEnd > runStart) total += runEnd - runStart;
  return total;
}

/** The 3-driver / 30-minute rule, then sums of every window in the cell. */
function keptSums(rows: readonly StatsInputRow[]): StatsCellSums | null {
  const rowsByDriver = new Map<string, StatsInputRow[]>();
  for (const row of rows) {
    const driverRows = rowsByDriver.get(row.driverId);
    if (driverRows) driverRows.push(row);
    else rowsByDriver.set(row.driverId, [row]);
  }
  let counting = 0;
  let coveredMs = 0;
  for (const driverRows of rowsByDriver.values()) {
    const ms = unionMs(driverRows);
    coveredMs += ms;
    if (ms >= STATS_MIN_DRIVER_SECONDS * 1000) counting++;
  }
  if (counting < STATS_MIN_DRIVERS) return null;

  const histogram = new Array<number>(STATS_HIST_BUCKETS).fill(0);
  let sumAvg = 0;
  let sumAvgSq = 0;
  let highCount = 0;
  for (const row of rows) {
    sumAvg += row.avgBpm;
    sumAvgSq += row.avgBpm * row.avgBpm;
    if (row.maxBpm >= STATS_HIGH_BPM) highCount++;
    histogram[histogramBucket(row.avgBpm)]!++;
  }
  return { windowCount: rows.length, coveredSeconds: Math.round(coveredMs / 1000), sumAvg, sumAvgSq, highCount, histogram };
}

/**
 * One Manila day's summaries (the caller selects the day and the consent
 * rule) to the day-cells that pass the 3-driver / 30-minute rule: bands in
 * TIME_OF_DAY_BANDS order, then working-day hours 1–6. Rows with no valid
 * working-day hour feed neither dimension, so both start from the same rows
 * (a month's band totals minus its hour totals cannot isolate those rows).
 * The result holds no driver IDs and no timestamps.
 */
export function keptDayCells(rows: readonly StatsInputRow[]): KeptDayCell[] {
  const byBand = new Map<string, StatsInputRow[]>();
  const byHour = new Map<string, StatsInputRow[]>();
  const add = (groups: Map<string, StatsInputRow[]>, key: string, row: StatsInputRow) => {
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  };
  for (const row of rows) {
    if (row.workdayHour === null || !Number.isInteger(row.workdayHour) || row.workdayHour < 1) continue;
    add(byBand, timeOfDayBand(row.windowStart), row);
    add(byHour, String(Math.min(row.workdayHour, WORKDAY_HOURS.length)), row);
  }

  const kept: KeptDayCell[] = [];
  const collect = (dimension: StatsDimension, cells: readonly string[], groups: Map<string, StatsInputRow[]>) => {
    for (const cell of cells) {
      const sums = keptSums(groups.get(cell) ?? []);
      if (sums) kept.push({ dimension, cell, sums });
    }
  };
  collect("time_of_day", TIME_OF_DAY_BANDS, byBand);
  collect("workday_hour", WORKDAY_HOURS, byHour);
  return kept;
}

function assertHistogram(histogram: readonly number[]): void {
  if (histogram.length !== STATS_HIST_BUCKETS) {
    throw new Error(`A statistics histogram has ${STATS_HIST_BUCKETS} buckets, not ${histogram.length}`);
  }
}

/** Two cells' sums added together (histograms element-wise); inputs unchanged. */
export function addSums(a: StatsCellSums, b: StatsCellSums): StatsCellSums {
  assertHistogram(a.histogram);
  assertHistogram(b.histogram);
  return {
    windowCount: a.windowCount + b.windowCount,
    coveredSeconds: a.coveredSeconds + b.coveredSeconds,
    sumAvg: a.sumAvg + b.sumAvg,
    sumAvgSq: a.sumAvgSq + b.sumAvgSq,
    highCount: a.highCount + b.highCount,
    histogram: a.histogram.map((count, i) => count + b.histogram[i]!),
  };
}

/** The figures the report shows for a cell. */
export interface CellFigures {
  /** Window-weighted mean of the windows' average bpm. */
  avgBpm: number;
  /** Typical range: 10th and 90th percentile of window average bpm (from the histogram). */
  p10Bpm: number;
  p90Bpm: number;
  /** Share of windows whose highest reading was at least STATS_HIGH_BPM (0–1). */
  highShare: number;
  hoursCovered: number;
}

/** Percentile `p` (0–1) of the histogram, interpolating linearly inside the bucket. */
function histogramPercentile(histogram: readonly number[], total: number, p: number): number {
  const target = p * total;
  let before = 0;
  for (let i = 0; i < histogram.length; i++) {
    const count = histogram[i]!;
    if (count > 0 && before + count >= target) {
      return STATS_HIST_MIN + STATS_HIST_WIDTH * (i + (target - before) / count);
    }
    before += count;
  }
  return STATS_HIST_MIN + STATS_HIST_WIDTH * histogram.length;
}

/** A cell's report figures, or null when it holds no windows. */
export function cellFigures(sums: StatsCellSums): CellFigures | null {
  assertHistogram(sums.histogram);
  const histTotal = sums.histogram.reduce((total, count) => total + count, 0);
  if (sums.windowCount <= 0 || histTotal <= 0) return null;
  return {
    avgBpm: sums.sumAvg / sums.windowCount,
    p10Bpm: histogramPercentile(sums.histogram, histTotal, 0.1),
    p90Bpm: histogramPercentile(sums.histogram, histTotal, 0.9),
    highShare: sums.highCount / sums.windowCount,
    hoursCovered: sums.coveredSeconds / 3600,
  };
}

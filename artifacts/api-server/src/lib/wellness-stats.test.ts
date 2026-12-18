import assert from "node:assert/strict";
import test from "node:test";
import {
  STATS_HIGH_BPM,
  STATS_HIST_BUCKETS,
  STATS_HIST_MIN,
  STATS_HIST_WIDTH,
  STATS_MIN_DRIVERS,
  STATS_MIN_DRIVER_SECONDS,
  STATS_REPORT_LAG_DAYS,
  TIME_OF_DAY_BANDS,
  WELLNESS_STATS_CONSENT_VERSION,
  WORKDAY_HOURS,
  addSums,
  cellFigures,
  keptDayCells,
  timeOfDayBand,
  type StatsCellSums,
  type StatsInputRow,
} from "./wellness-stats";

const MIN_MS = 60_000;

/** The instant of Manila wall-clock `hh:mm` on 2027-01-12 (UTC = Manila − 8 h). */
function manila(hh: number, mm = 0): Date {
  return new Date(Date.UTC(2027, 0, 12, hh - 8, mm));
}

const DRIVER_A = "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DRIVER_B = "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DRIVER_C = "33333333-cccc-4ccc-8ccc-cccccccccccc";
const DRIVER_D = "44444444-dddd-4ddd-8ddd-dddddddddddd";

/**
 * `count` back-to-back 5-minute windows for one driver, starting at `start`,
 * in working-day hour 1. Optional per-window overrides (bpm, working-day hour).
 */
function windows(
  driverId: string,
  start: Date,
  count: number,
  overrides: Partial<Omit<StatsInputRow, "driverId" | "windowStart" | "windowEnd">> = {},
): StatsInputRow[] {
  return Array.from({ length: count }, (_, i) => {
    const windowStart = new Date(start.getTime() + i * 5 * MIN_MS);
    return {
      driverId,
      windowStart,
      windowEnd: new Date(windowStart.getTime() + 5 * MIN_MS),
      avgBpm: 80,
      maxBpm: 100,
      workdayHour: 1,
      ...overrides,
    };
  });
}

/** The kept time-of-day cells only (the band rules below; hours are tested apart). */
const bandCells = (rows: readonly StatsInputRow[]) => keptDayCells(rows).filter((k) => k.dimension === "time_of_day");

const emptySums = (): StatsCellSums => ({
  windowCount: 0,
  coveredSeconds: 0,
  sumAvg: 0,
  sumAvgSq: 0,
  highCount: 0,
  histogram: new Array<number>(STATS_HIST_BUCKETS).fill(0),
});

// ---- constants ---------------------------------------------------------------

test("statistics constants (spec: 3 drivers, 30 minutes, 120 bpm, 3-day lag)", () => {
  assert.equal(STATS_MIN_DRIVERS, 3);
  assert.equal(STATS_MIN_DRIVER_SECONDS, 1800);
  assert.equal(STATS_HIGH_BPM, 120);
  assert.equal(STATS_REPORT_LAG_DAYS, 3);
  assert.equal(WELLNESS_STATS_CONSENT_VERSION, "2026-12-18");
  assert.equal(STATS_HIST_MIN, 30);
  assert.equal(STATS_HIST_WIDTH, 10);
  assert.equal(STATS_HIST_BUCKETS, 19);
  assert.deepEqual([...TIME_OF_DAY_BANDS], ["morning", "midday", "afternoon", "evening", "night"]);
  assert.deepEqual([...WORKDAY_HOURS], ["1", "2", "3", "4", "5", "6"]);
});

// ---- timeOfDayBand -----------------------------------------------------------

test("timeOfDayBand uses Manila wall-clock time at the band edges", () => {
  assert.equal(timeOfDayBand(manila(0, 0)), "night");
  assert.equal(timeOfDayBand(manila(4, 59)), "night");
  assert.equal(timeOfDayBand(manila(5, 0)), "morning");
  assert.equal(timeOfDayBand(manila(9, 59)), "morning");
  assert.equal(timeOfDayBand(manila(10, 0)), "midday");
  assert.equal(timeOfDayBand(manila(13, 59)), "midday");
  assert.equal(timeOfDayBand(manila(14, 0)), "afternoon");
  assert.equal(timeOfDayBand(manila(17, 59)), "afternoon");
  assert.equal(timeOfDayBand(manila(18, 0)), "evening");
  assert.equal(timeOfDayBand(manila(21, 59)), "evening");
  assert.equal(timeOfDayBand(manila(22, 0)), "night");
  assert.equal(timeOfDayBand(manila(23, 59)), "night");
});

// ---- keptDayCells: the 3-driver / 30-minute rule ------------------------------

test("three drivers with 30 minutes each in the morning: one kept cell, no driver IDs", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6),
    ...windows(DRIVER_B, manila(6), 6),
    ...windows(DRIVER_C, manila(7), 6),
  ];
  const kept = bandCells(rows);
  assert.equal(kept.length, 1);
  const [cell] = kept;
  assert.equal(cell!.dimension, "time_of_day");
  assert.equal(cell!.cell, "morning");
  assert.equal(cell!.sums.windowCount, 18);
  assert.equal(cell!.sums.coveredSeconds, 5400);
  assert.equal(cell!.sums.sumAvg, 18 * 80);
  assert.equal(cell!.sums.sumAvgSq, 18 * 80 * 80);
  assert.equal(cell!.sums.histogram.length, STATS_HIST_BUCKETS);
  const json = JSON.stringify(keptDayCells(rows));
  for (const id of [DRIVER_A, DRIVER_B, DRIVER_C]) assert.ok(!json.includes(id), `result leaks ${id}`);
  // Nothing that could identify a driver or a moment: only the cell keys and sums.
  assert.deepEqual(Object.keys(cell!).sort(), ["cell", "dimension", "sums"]);
  assert.deepEqual(Object.keys(cell!.sums).sort(), [
    "coveredSeconds",
    "highCount",
    "histogram",
    "sumAvg",
    "sumAvgSq",
    "windowCount",
  ]);
});

test("two drivers, however long, are not enough", () => {
  const rows = [...windows(DRIVER_A, manila(6), 24), ...windows(DRIVER_B, manila(6), 24)];
  assert.deepEqual(keptDayCells(rows), []);
});

test("one driver making up most of a day-cell with two at 20 minutes: discarded (Review Focus 5)", () => {
  const rows = [
    ...windows(DRIVER_A, manila(5), 36), // 3 h
    ...windows(DRIVER_B, manila(6), 4), // 20 min
    ...windows(DRIVER_C, manila(7), 4), // 20 min
  ];
  assert.deepEqual(keptDayCells(rows), []);
});

test("a driver just under 30 minutes does not count (29 min 59 s)", () => {
  const short = windows(DRIVER_C, manila(7), 6);
  const last = short[5]!;
  last.windowEnd = new Date(last.windowEnd.getTime() - 1000);
  const rows = [...windows(DRIVER_A, manila(6), 6), ...windows(DRIVER_B, manila(6), 6), ...short];
  assert.deepEqual(keptDayCells(rows), []);
});

test("overlapping windows count once toward a driver's 30 minutes (stored retries): discarded", () => {
  // C: three 5-minute windows (15 min), each stored again 1 s later, as a
  // retried POST with a re-measured clock skew can do: 30 min by sum, 15 min by union.
  const once = windows(DRIVER_C, manila(7), 3);
  const again = once.map((row) => ({
    ...row,
    windowStart: new Date(row.windowStart.getTime() + 1000),
    windowEnd: new Date(row.windowEnd.getTime() + 1000),
  }));
  const rows = [...windows(DRIVER_A, manila(6), 6), ...windows(DRIVER_B, manila(6), 6), ...once, ...again];
  assert.deepEqual(keptDayCells(rows), []);
});

test("hours covered count a driver's overlapping windows once; other drivers' windows add up", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6),
    ...windows(DRIVER_A, manila(6), 6), // the same 30 minutes stored twice
    ...windows(DRIVER_B, manila(6), 6), // the same clock time, but another driver
    ...windows(DRIVER_C, manila(6), 6),
  ];
  const kept = bandCells(rows);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.sums.windowCount, 24);
  assert.equal(kept[0]!.sums.coveredSeconds, 5400);
});

test("a fourth driver under 30 minutes: the cell is kept and their windows are included", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6),
    ...windows(DRIVER_B, manila(6), 6),
    ...windows(DRIVER_C, manila(6), 6),
    ...windows(DRIVER_D, manila(8), 2), // 10 min
  ];
  const kept = bandCells(rows);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.cell, "morning");
  assert.equal(kept[0]!.sums.windowCount, 20);
  assert.equal(kept[0]!.sums.coveredSeconds, 6000);
});

test("bands are judged separately: a driver's minutes in one band do not count in another", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6),
    ...windows(DRIVER_B, manila(6), 6),
    ...windows(DRIVER_C, manila(9, 45), 6), // 15 min morning, 15 min midday
  ];
  assert.deepEqual(bandCells(rows), []);
});

test("working-day hour cells: kept with three drivers; rows with no working-day hour feed neither dimension", () => {
  // Both dimensions start from the same rows, so a month's band totals minus
  // its hour totals cannot isolate the rows that have no hour.
  const rows = [
    ...windows(DRIVER_A, manila(6), 6, { workdayHour: 1 }),
    ...windows(DRIVER_B, manila(6), 6, { workdayHour: 1 }),
    ...windows(DRIVER_C, manila(6), 6, { workdayHour: 1 }),
    ...windows(DRIVER_A, manila(11), 6, { workdayHour: null }),
    ...windows(DRIVER_B, manila(11), 6, { workdayHour: null }),
    ...windows(DRIVER_C, manila(11), 6, { workdayHour: null }),
    ...windows(DRIVER_A, manila(7), 2, { workdayHour: null }),
  ];
  const kept = keptDayCells(rows);
  assert.deepEqual(
    kept.map((k) => `${k.dimension}/${k.cell}/${k.sums.windowCount}`),
    ["time_of_day/morning/18", "workday_hour/1/18"],
  );
});

test("working-day hour 6 stands for the 6th and later; cells come in a fixed order", () => {
  const rows = [DRIVER_A, DRIVER_B, DRIVER_C].flatMap((id) => [
    ...windows(id, manila(19), 6, { workdayHour: 6 }),
    ...windows(id, manila(6), 6, { workdayHour: 2 }),
  ]);
  const kept = keptDayCells(rows);
  assert.deepEqual(
    kept.map((k) => `${k.dimension}/${k.cell}`),
    ["time_of_day/morning", "time_of_day/evening", "workday_hour/2", "workday_hour/6"],
  );
});

test("an empty day keeps nothing", () => {
  assert.deepEqual(keptDayCells([]), []);
});

// ---- high readings and the histogram -----------------------------------------

test("highCount counts windows whose highest reading is 120 bpm or more", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6, { maxBpm: 119 }),
    ...windows(DRIVER_B, manila(6), 6, { maxBpm: 120 }),
    ...windows(DRIVER_C, manila(6), 6, { maxBpm: 150 }),
  ];
  const [cell] = keptDayCells(rows);
  assert.equal(cell!.sums.highCount, 12);
});

test("histogram buckets of 10 bpm from 30; 220 falls in the last bucket", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6, { avgBpm: 30, maxBpm: 30 }),
    ...windows(DRIVER_B, manila(6), 6, { avgBpm: 39.9, maxBpm: 40 }),
    ...windows(DRIVER_C, manila(6), 3, { avgBpm: 40, maxBpm: 40 }),
    ...windows(DRIVER_C, manila(6, 15), 3, { avgBpm: 220, maxBpm: 220 }),
  ];
  const [cell] = keptDayCells(rows);
  const expected = new Array<number>(STATS_HIST_BUCKETS).fill(0);
  expected[0] = 12;
  expected[1] = 3;
  expected[18] = 3;
  assert.deepEqual(cell!.sums.histogram, expected);
});

// ---- addSums ------------------------------------------------------------------

test("addSums adds every field and the histograms element-wise, without changing its inputs", () => {
  const a: StatsCellSums = { ...emptySums(), windowCount: 2, coveredSeconds: 600, sumAvg: 150, sumAvgSq: 11_300, highCount: 1 };
  a.histogram[4] = 2;
  const b: StatsCellSums = { ...emptySums(), windowCount: 3, coveredSeconds: 900, sumAvg: 270, sumAvgSq: 24_300, highCount: 0 };
  b.histogram[4] = 1;
  b.histogram[6] = 2;
  const total = addSums(a, b);
  assert.equal(total.windowCount, 5);
  assert.equal(total.coveredSeconds, 1500);
  assert.equal(total.sumAvg, 420);
  assert.equal(total.sumAvgSq, 35_600);
  assert.equal(total.highCount, 1);
  assert.equal(total.histogram[4], 3);
  assert.equal(total.histogram[6], 2);
  assert.equal(a.histogram[4], 2);
  assert.equal(b.histogram[4], 1);
});

test("addSums rejects a histogram of the wrong length", () => {
  assert.throws(() => addSums(emptySums(), { ...emptySums(), histogram: [1, 2, 3] }));
});

// ---- cellFigures ---------------------------------------------------------------

test("cellFigures: window-weighted mean, share of high readings and hours covered", () => {
  const rows = [
    ...windows(DRIVER_A, manila(6), 6, { avgBpm: 70, maxBpm: 90 }),
    ...windows(DRIVER_B, manila(6), 6, { avgBpm: 80, maxBpm: 100 }),
    ...windows(DRIVER_C, manila(6), 6, { avgBpm: 90, maxBpm: 125 }),
  ];
  const [cell] = keptDayCells(rows);
  const figures = cellFigures(cell!.sums);
  assert.ok(figures);
  assert.equal(figures.avgBpm, 80);
  assert.equal(figures.highShare, 1 / 3);
  assert.equal(figures.hoursCovered, 5400 / 3600);
  // 10th percentile inside the 70–80 bucket, 90th inside the 90–100 bucket.
  assert.ok(figures.p10Bpm >= 70 && figures.p10Bpm < 80, `p10 ${figures.p10Bpm}`);
  assert.ok(figures.p90Bpm >= 90 && figures.p90Bpm < 100, `p90 ${figures.p90Bpm}`);
  assert.ok(figures.p10Bpm <= figures.p90Bpm);
});

test("cellFigures interpolates linearly inside a bucket", () => {
  const sums = emptySums();
  sums.windowCount = 10;
  sums.coveredSeconds = 3000;
  sums.sumAvg = 10 * 75;
  sums.sumAvgSq = 10 * 75 * 75;
  sums.histogram[4] = 10; // all in 70–80
  const figures = cellFigures(sums);
  assert.ok(figures);
  assert.equal(figures.p10Bpm, 71);
  assert.equal(figures.p90Bpm, 79);
});

test("cellFigures is null for empty sums", () => {
  assert.equal(cellFigures(emptySums()), null);
});

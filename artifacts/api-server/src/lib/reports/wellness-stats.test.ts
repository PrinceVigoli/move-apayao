import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import ExcelJS from "exceljs";
import type { AdminScope } from "../admin-scope";
import { addDays, manilaDateRange } from "../manila-time";
import { STATS_HIST_BUCKETS } from "../wellness-stats";
import { REPORT_KEYS, canDownloadReport } from "./index";
import { writeReportPdf } from "./render-pdf";
import { writeReportXlsx } from "./render-xlsx";
import {
  WELLNESS_STATS_REPORT,
  reportableMonths,
  unprocessedMonths,
  wellnessStatsDocument,
  type MonthlyStatsRow,
} from "./wellness-stats";

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };

// ---------------------------------------------------------------------------
// Which months a range shows

test("reportableMonths: whole months that ended at least 3 days ago; the month in progress is left out", () => {
  assert.deepEqual(reportableMonths(manilaDateRange("2027-01-01", "2027-03-31"), "2027-03-15"), {
    included: ["2027-01", "2027-02"],
    excluded: ["2027-03"],
  });
});

test("reportableMonths: a month only partly inside the range is left out", () => {
  assert.deepEqual(reportableMonths(manilaDateRange("2027-01-10", "2027-02-28"), "2027-03-03"), {
    included: ["2027-02"],
    excluded: ["2027-01"],
  });
});

test("reportableMonths: a month that ended less than 3 days ago is left out", () => {
  assert.deepEqual(reportableMonths(manilaDateRange("2027-01-10", "2027-02-28"), "2027-03-02"), {
    included: [],
    excluded: ["2027-01", "2027-02"],
  });
});

test("reportableMonths: across a year end, and a one-day range", () => {
  assert.deepEqual(reportableMonths(manilaDateRange("2026-11-01", "2027-01-31"), "2027-02-04"), {
    included: ["2026-11", "2026-12", "2027-01"],
    excluded: [],
  });
  assert.deepEqual(reportableMonths(manilaDateRange("2027-01-31", "2027-01-31"), "2027-06-01"), {
    included: [],
    excluded: ["2027-01"],
  });
});

/** Every date from `from` to `to`, inclusive. */
function datesFrom(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

test("unprocessedMonths: a finished month with an unmarked day the nightly step may still process is held back", () => {
  // Today 2027-02-10: the nightly step can still process days from 2027-01-14
  // (today − 27); one more day of margin makes 2027-01-13 the first one checked.
  const all = new Set(datesFrom("2027-01-13", "2027-02-08"));
  assert.deepEqual(unprocessedMonths(["2027-01"], "2027-02-10", all), []);
  for (const missing of ["2027-01-13", "2027-01-20", "2027-01-31"]) {
    const marked = new Set([...all].filter((d) => d !== missing));
    assert.deepEqual(unprocessedMonths(["2027-01"], "2027-02-10", marked), ["2027-01"], missing);
  }
  // Older days can never be processed again: a gap there does not hold the month back.
  assert.deepEqual(unprocessedMonths(["2027-01"], "2027-02-10", new Set(datesFrom("2027-01-13", "2027-01-31"))), []);
});

test("unprocessedMonths: a month that ended before the catch-up window is settled whatever is marked", () => {
  assert.deepEqual(unprocessedMonths(["2026-11", "2026-12"], "2027-02-10", new Set()), []);
  assert.deepEqual(unprocessedMonths(["2026-12", "2027-01"], "2027-02-10", new Set()), ["2027-01"]);
});

// ---------------------------------------------------------------------------
// The document

function histogramWith(entries: Record<number, number>): number[] {
  const histogram = new Array<number>(STATS_HIST_BUCKETS).fill(0);
  for (const [bucket, count] of Object.entries(entries)) histogram[Number(bucket)] = count;
  return histogram;
}

function row(month: string, dimension: MonthlyStatsRow["dimension"], cell: string, over: Partial<MonthlyStatsRow> = {}): MonthlyStatsRow {
  // 10 windows: 5 at 70–80 bpm, 5 at 80–90 bpm; average 80; 2 high.
  return {
    month,
    dimension,
    cell,
    keptDays: 4,
    windowCount: 10,
    coveredSeconds: 3 * 3600,
    sumAvg: 800,
    sumAvgSq: 64_250,
    highCount: 2,
    histogram: histogramWith({ 4: 5, 5: 5 }),
    ...over,
  };
}

const EXPECTED_COLUMNS = [
  "Month",
  "Group",
  "Days with enough drivers",
  "Hours covered",
  "Average bpm",
  "Typical low (10th pct)",
  "Typical high (90th pct)",
  "Share of high readings (≥120 bpm)",
  "Status",
];

const range = manilaDateRange("2027-01-01", "2027-03-31");

test("document: one row per month and cell, bands in order then working-day hours 1 to 6+", () => {
  const doc = wellnessStatsDocument({
    range,
    months: ["2027-01", "2027-02"],
    excluded: ["2027-03"],
    rows: [row("2027-01", "time_of_day", "morning"), row("2027-02", "workday_hour", "6")],
  });
  assert.equal(doc.key, WELLNESS_STATS_REPORT.key);
  assert.equal(doc.title, "Wellness statistics (anonymous)");
  assert.deepEqual(doc.period, { from: "2027-01-01", to: "2027-03-31" });
  assert.deepEqual(
    doc.sheets.map((s) => s.name),
    ["By time of day", "By hour of working day"],
  );
  for (const sheet of doc.sheets) assert.deepEqual(sheet.columns.map((c) => c.header), EXPECTED_COLUMNS, sheet.name);

  const [bands, hours] = doc.sheets;
  assert.deepEqual(
    bands!.rows.map((r) => [r.month, r.group]),
    ["2027-01", "2027-02"].flatMap((m) => [
      [m, "Morning (05:00–10:00)"],
      [m, "Midday (10:00–14:00)"],
      [m, "Afternoon (14:00–18:00)"],
      [m, "Evening (18:00–22:00)"],
      [m, "Night (22:00–05:00)"],
    ]),
  );
  assert.deepEqual(
    hours!.rows.map((r) => [r.month, r.group]),
    ["2027-01", "2027-02"].flatMap((m) => ["Hour 1", "Hour 2", "Hour 3", "Hour 4", "Hour 5", "Hour 6+"].map((g) => [m, g])),
  );
});

test("document: a stored cell shows its figures; a cell with no stored row shows 'Too few drivers' and blanks", () => {
  const doc = wellnessStatsDocument({
    range,
    months: ["2027-01"],
    excluded: [],
    rows: [row("2027-01", "time_of_day", "morning"), row("2027-01", "workday_hour", "2", { highCount: 5 })],
  });
  const [bands, hours] = doc.sheets;
  const morning = bands!.rows[0]!;
  assert.equal(morning.keptDays, 4);
  assert.equal(morning.hoursCovered, 3);
  assert.equal(morning.avgBpm, 80);
  assert.equal(morning.p10Bpm, 72);
  assert.equal(morning.p90Bpm, 88);
  assert.equal(morning.highShare, 0.2);
  assert.equal(morning.status, "Enough drivers");
  const midday = bands!.rows[1]!;
  assert.equal(midday.status, "Too few drivers");
  for (const key of ["keptDays", "hoursCovered", "avgBpm", "p10Bpm", "p90Bpm", "highShare"]) {
    assert.equal(midday[key], null, key);
  }
  assert.equal(hours!.rows[1]!.highShare, 0.5);
  assert.equal(hours!.rows[0]!.status, "Too few drivers");

  // The PDF carries the same figures as KPI tables: one per month and grouping.
  assert.deepEqual(
    doc.kpiTables.map((t) => t.title),
    ["2027-01: by time of day", "2027-01: by hour of working day"],
  );
  const bandTable = doc.kpiTables[0]!;
  assert.deepEqual(bandTable.columns, ["Morning (05:00–10:00)", "Midday (10:00–14:00)", "Afternoon (14:00–18:00)", "Evening (18:00–22:00)", "Night (22:00–05:00)"]);
  const avg = bandTable.rows.find((r) => r.label === "Average bpm")!;
  assert.deepEqual(avg.values, [80, null, null, null, null]);
  const status = bandTable.rows.find((r) => r.label === "Status")!;
  assert.deepEqual(status.values, ["Enough drivers", "Too few drivers", "Too few drivers", "Too few drivers", "Too few drivers"]);
  assert.equal(doc.kpiTables[1]!.columns.at(-1), "Hour 6+");
  // Text the PDF's standard fonts can draw (no "≥" in KPI labels or notes).
  for (const text of [...doc.notes, ...doc.kpiTables.flatMap((t) => [t.title ?? "", ...t.columns, ...t.rows.map((r) => r.label)])]) {
    assert.doesNotMatch(text, /[^\u0000-ÿ–—’]/, text);
  }
  assert.deepEqual(doc.tops, []);
});

test("document: rows for months not shown are ignored", () => {
  const doc = wellnessStatsDocument({
    range,
    months: ["2027-01"],
    excluded: ["2027-03"],
    rows: [row("2027-03", "time_of_day", "morning")],
  });
  assert.equal(doc.sheets[0]!.rows.length, 5);
  assert.ok(doc.sheets[0]!.rows.every((r) => r.month === "2027-01" && r.status === "Too few drivers"));
});

test("document: the method note, and the months left out are named", () => {
  const doc = wellnessStatsDocument({ range, months: ["2027-01", "2027-02"], excluded: ["2027-03"], rows: [] });
  const notes = doc.notes.join("\n");
  assert.match(notes, /3 drivers/);
  assert.match(notes, /30 minutes/);
  assert.match(notes, /anonymous/i);
  assert.match(notes, /kept after/i);
  assert.match(notes, /2026-12-18/);
  assert.match(notes, /about 4 drivers/i);
  assert.match(notes, /2027-03/);
  assert.match(notes, /2027-01, 2027-02/);
  const none = wellnessStatsDocument({ range, months: ["2027-01"], excluded: [], rows: [] });
  assert.doesNotMatch(none.notes.join("\n"), /[Ll]eft out/);
});

test("document: months not yet fully processed are left out and named on their own", () => {
  const doc = wellnessStatsDocument({
    range,
    months: ["2027-01"],
    excluded: ["2027-03"],
    unprocessed: ["2027-02"],
    rows: [row("2027-02", "time_of_day", "morning")],
  });
  const notes = doc.notes.join("\n");
  assert.match(notes, /Months shown: 2027-01\./);
  assert.match(notes, /not yet fully processed[^\n]*: 2027-02\./);
  assert.match(notes, /Left out \(partial or not yet finished[^\n]*: 2027-03\./);
  assert.ok(doc.sheets[0]!.rows.every((r) => r.month === "2027-01"));

  const none = wellnessStatsDocument({ range, months: [], excluded: ["2027-03"], unprocessed: ["2027-02"], rows: [] });
  assert.equal(none.notes.length, 1);
  assert.match(none.notes[0]!, /^No finished months in the selected range/);
  assert.match(none.notes[0]!, /Left out: 2027-03\./);
  assert.match(none.notes[0]!, /not yet fully processed[^\n]*: 2027-02\./);
});

test("document: hours covered are shown in whole hours", () => {
  const doc = wellnessStatsDocument({
    range,
    months: ["2027-01"],
    excluded: [],
    rows: [row("2027-01", "time_of_day", "morning", { coveredSeconds: 3 * 3600 + 1700 })],
  });
  assert.equal(doc.sheets[0]!.rows[0]!.hoursCovered, 3);
  assert.equal(doc.sheets[0]!.columns.find((c) => c.key === "hoursCovered")!.type, "int");
});

test("document: no finished month in the range gives one note and empty sheets (still downloadable)", () => {
  const doc = wellnessStatsDocument({
    range: manilaDateRange("2027-03-01", "2027-03-10"),
    months: [],
    excluded: ["2027-03"],
    rows: [row("2027-03", "time_of_day", "morning")],
  });
  assert.equal(doc.notes.length, 1);
  assert.match(doc.notes[0]!, /^No finished months in the selected range/);
  assert.match(doc.notes[0]!, /2027-03/);
  assert.deepEqual(
    doc.sheets.map((s) => [s.name, s.rows.length]),
    [
      ["By time of day", 0],
      ["By hour of working day", 0],
    ],
  );
  assert.deepEqual(doc.kpiTables, []);
  assert.deepEqual(doc.tops, []);
});

test("document: nothing in it can identify a driver (no ids, no days, no timestamps)", () => {
  const doc = wellnessStatsDocument({ range, months: ["2027-01"], excluded: [], rows: [row("2027-01", "time_of_day", "night")] });
  const json = JSON.stringify(doc);
  assert.doesNotMatch(json, /driver_?id|deviceId|"20\d\d-\d\d-\d\d[T ]/i);
});

// ---------------------------------------------------------------------------
// Who may download it

test("canDownloadReport: wellness statistics only for superadmins and granted admins, province scope", () => {
  const key = "wellness-stats" as const;
  assert.equal(canDownloadReport(key, { role: "superadmin" }, PROVINCE), true);
  assert.equal(canDownloadReport(key, { role: "superadmin", canViewWellness: false }, PROVINCE), true);
  assert.equal(canDownloadReport(key, { role: "admin", canViewWellness: true }, PROVINCE), true);
  assert.equal(canDownloadReport(key, { role: "admin", canViewWellness: false }, PROVINCE), false);
  assert.equal(canDownloadReport(key, { role: "admin" }, PROVINCE), false);
  assert.equal(canDownloadReport(key, { role: "municipal_admin", canViewWellness: true }, LUNA), false);
  assert.equal(canDownloadReport(key, { role: "developer", canViewWellness: true }, PROVINCE), false);
  // Never outside the province scope, whatever the role says.
  assert.equal(canDownloadReport(key, { role: "superadmin" }, LUNA), false);
});

test("canDownloadReport: the other reports are unchanged (the scope guard decides)", () => {
  for (const key of REPORT_KEYS.filter((k) => k !== "wellness-stats")) {
    const cases: [{ role: string }, AdminScope][] = [
      [{ role: "admin" }, PROVINCE],
      [{ role: "superadmin" }, PROVINCE],
      [{ role: "municipal_admin" }, LUNA],
    ];
    for (const [user, scope] of cases) {
      assert.equal(canDownloadReport(key, user, scope), true, `${key} ${user.role}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Rendering: both writers take the real document, with figures and without.

async function collect(write: (out: PassThrough) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  await write(out);
  return Buffer.concat(chunks);
}

test("the document renders as Excel (figures in the sheets) and as a PDF (figures in its tables)", async () => {
  const meta = { generatedAt: new Date("2027-03-10T16:30:00Z"), generatedBy: "Office Admin" };
  const doc = wellnessStatsDocument({ range, months: ["2027-01", "2027-02"], excluded: ["2027-03"], rows: [row("2027-01", "time_of_day", "morning")] });
  const xlsx = await collect((out) => writeReportXlsx(doc, meta, out));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx as unknown as ArrayBuffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["Summary", "By time of day", "By hour of working day"]);
  const bands = wb.getWorksheet("By time of day")!;
  assert.deepEqual((bands.getRow(2).values as unknown[]).slice(1), ["2027-01", "Morning (05:00–10:00)", 4, 3, 80, 72, 88, 0.2, "Enough drivers"]);
  assert.equal(bands.getRow(3).getCell(9).value, "Too few drivers");
  assert.equal(bands.getRow(3).getCell(5).value, null);

  const pdf = await collect((out) => writeReportPdf(doc, meta, out));
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");

  const empty = wellnessStatsDocument({ range, months: [], excluded: ["2027-01", "2027-02", "2027-03"], rows: [] });
  assert.equal((await collect((out) => writeReportPdf(empty, meta, out))).subarray(0, 4).toString("latin1"), "%PDF");
  const emptyBook = new ExcelJS.Workbook();
  await emptyBook.xlsx.load((await collect((out) => writeReportXlsx(empty, meta, out))) as unknown as ArrayBuffer);
  assert.equal(emptyBook.getWorksheet("By time of day")!.rowCount, 1);
});

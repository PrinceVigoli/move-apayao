import assert from "node:assert/strict";
import test from "node:test";
import { parseReportFormat, parseReportRange, reportFilename, REPORT_CONTENT_TYPES } from "./range";

// 2027-03-10T16:30:00Z is 00:30 on 2027-03-11 in Manila.
const now = new Date("2027-03-10T16:30:00Z");

test("parseReportRange: Manila calendar days, inclusive, as half-open instants", () => {
  const parsed = parseReportRange("2027-03-01", "2027-03-02", now);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.range.startDate, "2027-03-01");
  assert.equal(parsed.range.endDate, "2027-03-02");
  // 00:00 Manila on the first day is 16:00 UTC the day before.
  assert.equal(parsed.range.start.toISOString(), "2027-02-28T16:00:00.000Z");
  // 00:00 Manila on the day after the last day.
  assert.equal(parsed.range.endExclusive.toISOString(), "2027-03-02T16:00:00.000Z");
});

test("parseReportRange: one day is allowed (from = to)", () => {
  const parsed = parseReportRange("2027-03-05", "2027-03-05", now);
  assert.equal(parsed.ok, true);
});

test("parseReportRange: today in Manila is allowed, tomorrow is not", () => {
  // The UTC date is still 03-10, but Manila is already on 03-11.
  assert.equal(parseReportRange("2027-03-11", "2027-03-11", now).ok, true);
  const future = parseReportRange("2027-03-01", "2027-03-12", now);
  assert.equal(future.ok, false);
  if (!future.ok) assert.match(future.error, /today/);
});

test("parseReportRange: at most 366 days", () => {
  // 2028 is a leap year: 2028-01-01 .. 2028-12-31 is exactly 366 days.
  const later = new Date("2029-06-01T00:00:00Z");
  assert.equal(parseReportRange("2028-01-01", "2028-12-31", later).ok, true);
  const tooLong = parseReportRange("2027-12-31", "2028-12-31", later);
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.match(tooLong.error, /366/);
});

test("parseReportRange: to before from is rejected", () => {
  const parsed = parseReportRange("2027-03-05", "2027-03-04", now);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.match(parsed.error, /on or after/);
});

test("parseReportRange: missing or malformed dates are rejected, never defaulted", () => {
  for (const [from, to] of [
    [undefined, "2027-03-01"],
    ["2027-03-01", undefined],
    ["2027-3-1", "2027-03-02"],
    ["2027-02-30", "2027-03-02"],
    [["2027-03-01"], "2027-03-02"],
    ["2027-03-01T00:00:00Z", "2027-03-02"],
  ] as const) {
    const parsed = parseReportRange(from, to, now);
    assert.equal(parsed.ok, false, `${String(from)} .. ${String(to)}`);
    if (!parsed.ok) assert.equal(typeof parsed.error, "string");
  }
});

test("parseReportFormat accepts only xlsx and pdf", () => {
  assert.equal(parseReportFormat("xlsx"), "xlsx");
  assert.equal(parseReportFormat("pdf"), "pdf");
  for (const bad of [undefined, "", "XLSX", "csv", ["xlsx"]]) assert.equal(parseReportFormat(bad), null);
});

test("reportFilename and content types follow Part 9", () => {
  const parsed = parseReportRange("2027-03-01", "2027-03-07", now);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(reportFilename("ejeep-runs", parsed.range, "xlsx"), "move-apayao-ejeep-runs_2027-03-01_to_2027-03-07.xlsx");
  assert.equal(reportFilename("trips", parsed.range, "pdf"), "move-apayao-trips_2027-03-01_to_2027-03-07.pdf");
  assert.equal(REPORT_CONTENT_TYPES.xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(REPORT_CONTENT_TYPES.pdf, "application/pdf");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXPORT_OFFLINE_MESSAGE,
  EXPORT_RATE_LIMIT_MESSAGE,
  exportErrorMessage,
  exportFilenameFromDisposition,
  exportPeriodSummary,
  exportPresetRange,
  exportRangeFor,
  exportUrl,
  fallbackExportFilename,
  headerValue,
  parseErrorBody,
  validateExportRange,
} from "./trip-export";

test("presets are Manila days", () => {
  assert.deepEqual(exportPresetRange("this-month", "2026-12-17"), { from: "2026-12-01", to: "2026-12-17" });
  assert.deepEqual(exportPresetRange("last-month", "2026-12-17"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(exportPresetRange("last-month", "2026-01-05"), { from: "2025-12-01", to: "2025-12-31" });
  assert.deepEqual(exportPresetRange("last-month", "2026-03-01"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(exportPresetRange("this-year", "2026-12-17"), { from: "2026-01-01", to: "2026-12-17" });
});

test("a full year is allowed, a leap-year span is the 366-day limit", () => {
  assert.equal(validateExportRange("2026-01-01", "2026-12-31", "2026-12-31").ok, true);
  assert.equal(validateExportRange("2024-01-01", "2024-12-31", "2026-12-31").ok, true); // 366 days
  const over = validateExportRange("2024-01-01", "2025-01-01", "2026-12-31");
  assert.equal(over.ok, false);
  if (!over.ok) assert.match(over.message, /366/);
});

test("range checks give a message for each failure", () => {
  const today = "2026-12-17";
  assert.equal(validateExportRange("", "2026-12-01", today).ok, false);
  assert.equal(validateExportRange("2026-02-30", "2026-03-01", today).ok, false);
  assert.equal(validateExportRange("2026-12-18", "2026-12-18", today).ok, false);
  assert.equal(validateExportRange("2026-12-10", "2026-12-01", today).ok, false);
});

test("an end day after today is clamped to today", () => {
  assert.deepEqual(validateExportRange("2026-12-01", "2026-12-31", "2026-12-17"), {
    ok: true,
    from: "2026-12-01",
    to: "2026-12-17",
  });
});

test("custom needs picked days; presets ignore them", () => {
  assert.equal(exportRangeFor("custom", null, "2026-12-17").ok, false);
  assert.deepEqual(exportRangeFor("custom", { from: "2026-12-01", to: "2026-12-05" }, "2026-12-17"), {
    ok: true,
    from: "2026-12-01",
    to: "2026-12-05",
  });
  assert.deepEqual(exportRangeFor("this-month", null, "2026-12-17"), {
    ok: true,
    from: "2026-12-01",
    to: "2026-12-17",
  });
});

test("url and fallback filename", () => {
  assert.equal(
    exportUrl("https://api.example.com/", "2026-12-01", "2026-12-17", "xlsx"),
    "https://api.example.com/api/drivers/me/trips/export?from=2026-12-01&to=2026-12-17&format=xlsx",
  );
  assert.equal(fallbackExportFilename("2026-12-01", "2026-12-17", "pdf"), "move-trips-20261201-20261217.pdf");
});

test("filename from Content-Disposition is sanitised", () => {
  const fb = "move-trips-20261201-20261217.pdf";
  assert.equal(exportFilenameFromDisposition('attachment; filename="move-trips-20261101-20261130.xlsx"', fb), "move-trips-20261101-20261130.xlsx");
  assert.equal(exportFilenameFromDisposition("attachment; filename=a.pdf", fb), "a.pdf");
  assert.equal(exportFilenameFromDisposition('attachment; filename="../../etc/passwd"', fb), "passwd");
  assert.equal(exportFilenameFromDisposition('attachment; filename="a b?.pdf"', fb), "a_b_.pdf");
  assert.equal(exportFilenameFromDisposition('attachment; filename=".."', fb), fb);
  assert.equal(exportFilenameFromDisposition(null, fb), fb);
  assert.equal(exportFilenameFromDisposition("attachment", fb), fb);
});

test("header lookup ignores case", () => {
  assert.equal(headerValue({ "content-disposition": "x" }, "Content-Disposition"), "x");
  assert.equal(headerValue({}, "Content-Disposition"), null);
  assert.equal(headerValue(null, "x"), null);
});

test("error wording", () => {
  assert.equal(exportErrorMessage({ offline: true }), EXPORT_OFFLINE_MESSAGE);
  assert.equal(EXPORT_OFFLINE_MESSAGE, "You're offline. Connect to download your trip history.");
  assert.equal(exportErrorMessage({ status: 429, body: { error: "other text", code: "EXPORT_RATE_LIMITED" } }), EXPORT_RATE_LIMIT_MESSAGE);
  assert.equal(EXPORT_RATE_LIMIT_MESSAGE, "Too many downloads. Try again later.");
  assert.equal(exportErrorMessage({ status: 400, body: { error: "from is in the future" } }), "from is in the future");
  assert.match(exportErrorMessage({ status: 400, body: null }), /can't be used/);
  assert.match(exportErrorMessage({ status: 500 }), /error 500/);
  assert.match(exportErrorMessage({ status: null }), /Try again/);
  assert.match(exportErrorMessage({ status: 401 }), /Sign in/);
});

test("error body parsing and summary", () => {
  assert.deepEqual(parseErrorBody('{"error":"x"}'), { error: "x" });
  assert.equal(parseErrorBody("<html>"), null);
  assert.equal(parseErrorBody(null), null);
  assert.equal(exportPeriodSummary("2026-12-01", "2026-12-17"), "Dec 1, 2026 – Dec 17, 2026");
  assert.equal(exportPeriodSummary("2026-12-01", "2026-12-01"), "Dec 1, 2026");
});

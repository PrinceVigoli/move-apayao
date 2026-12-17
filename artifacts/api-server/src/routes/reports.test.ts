import assert from "node:assert/strict";
import test from "node:test";
import { resolveReportRequest } from "./reports";

const now = new Date("2027-03-10T16:30:00Z"); // 2027-03-11 00:30 in Manila
const valid = { from: "2027-03-01", to: "2027-03-11", format: "xlsx" };

test("a valid Excel request resolves to the report, format and Manila range", () => {
  const r = resolveReportRequest("ejeep-runs", valid, now);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.definition.key, "ejeep-runs");
  assert.equal(r.format, "xlsx");
  assert.equal(r.range.startDate, "2027-03-01");
  assert.equal(r.range.endDate, "2027-03-11");
});

test("an unknown report is 404", () => {
  assert.deepEqual(resolveReportRequest("passengers", valid, now), { ok: false, status: 404, error: "Unknown report" });
});

test("a bad format or bad dates are 400 with an error message", () => {
  for (const query of [
    { ...valid, format: "csv" },
    { ...valid, format: undefined },
    { ...valid, to: "2027-03-12" },
    { ...valid, from: "2027-03-05", to: "2027-03-04" },
    { ...valid, from: "2026-03-01" },
    { ...valid, from: "March 1" },
  ]) {
    const r = resolveReportRequest("trips", query, now);
    assert.equal(r.ok, false, JSON.stringify(query));
    if (!r.ok) {
      assert.equal(r.status, 400);
      assert.ok(r.error.length > 0);
    }
  }
});

test("PDF is 501 until Task 19, after the range is validated", () => {
  const pdf = resolveReportRequest("safety", { ...valid, format: "pdf" }, now);
  assert.equal(pdf.ok, false);
  if (!pdf.ok) assert.equal(pdf.status, 501);
  const badRange = resolveReportRequest("safety", { ...valid, format: "pdf", to: "2027-04-01" }, now);
  assert.equal(badRange.ok, false);
  if (!badRange.ok) assert.equal(badRange.status, 400);
});

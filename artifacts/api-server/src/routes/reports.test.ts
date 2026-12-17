import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { requireAuth } from "../middlewares/auth";
import { reportDownloadLimiter } from "../lib/rate-limit";
import router, { reportAuditValues, requireReportAdmin, resolveReportRequest } from "./reports";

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

test("a PDF request resolves for every report, and a bad range is still 400", () => {
  for (const report of ["trips", "drivers", "ejeep-runs", "safety", "sustainability"]) {
    const pdf = resolveReportRequest(report, { ...valid, format: "pdf" }, now);
    assert.equal(pdf.ok, true, report);
    if (pdf.ok) assert.equal(pdf.format, "pdf");
  }
  const badRange = resolveReportRequest("safety", { ...valid, format: "pdf", to: "2027-04-01" }, now);
  assert.equal(badRange.ok, false);
  if (!badRange.ok) assert.equal(badRange.status, 400);
});

test("only admins and superadmins pass the report guard", () => {
  for (const role of ["admin", "superadmin", "municipal_admin", "developer", "driver", "passenger"]) {
    let passed = false;
    let status = 0;
    const response = { status(code: number) { status = code; return this; }, json() {} };
    requireReportAdmin({ user: { role } } as unknown as Request, response as unknown as Response, () => { passed = true; });
    const allowed = role === "admin" || role === "superadmin";
    assert.equal(passed, allowed, role);
    assert.equal(status, allowed ? 0 : 403, role);
  }
});

test("the route runs auth, the admin guard and the download limiter before its handler", () => {
  type Layer = { route?: { path: string; stack: { handle: unknown }[] } };
  const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/admin/reports/:report");
  assert.ok(layer?.route);
  const handles = layer.route.stack.map((s) => s.handle);
  assert.deepEqual(handles.slice(0, 3), [requireAuth, requireReportAdmin, reportDownloadLimiter]);
  assert.equal(handles.length, 4);
});

test("the audit row: report.downloaded with report, from, to and format", () => {
  const r = resolveReportRequest("drivers", valid, now);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(reportAuditValues("admin-1", r), {
    actorUserId: "admin-1",
    action: "report.downloaded",
    metadata: { report: "drivers", from: "2027-03-01", to: "2027-03-11", format: "xlsx" },
  });
});

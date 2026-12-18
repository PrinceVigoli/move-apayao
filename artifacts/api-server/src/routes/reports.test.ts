import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { requireAuth } from "../middlewares/auth";
import type { AdminScope } from "../lib/admin-scope";
import { reportDownloadLimiter } from "../lib/rate-limit";
import { scopedDocument } from "../lib/reports";
import type { ReportDocument } from "../lib/reports/common";
import router, {
  reportAuditValues,
  reportFilenameFor,
  reportHandler,
  requireReportScope,
  resolveReportRequest,
  type ReportDeps,
} from "./reports";

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const SANTA_MARCELA: AdminScope = { kind: "municipality", municipality: "Santa Marcela" };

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
  for (const report of ["trips", "drivers", "ejeep-runs", "safety", "sustainability", "wellness-stats"]) {
    const pdf = resolveReportRequest(report, { ...valid, format: "pdf" }, now);
    assert.equal(pdf.ok, true, report);
    if (pdf.ok) assert.equal(pdf.format, "pdf");
  }
  const badRange = resolveReportRequest("safety", { ...valid, format: "pdf", to: "2027-04-01" }, now);
  assert.equal(badRange.ok, false);
  if (!badRange.ok) assert.equal(badRange.status, 400);
});

test("the report guard admits admins, superadmins and a municipal admin with a town (Part 14)", () => {
  for (const [user, allowed] of [
    [{ role: "admin" }, true],
    [{ role: "superadmin" }, true],
    [{ role: "municipal_admin", municipality: "Luna" }, true],
    // Fail closed: a municipal admin without a valid town has no scope.
    [{ role: "municipal_admin", municipality: null }, false],
    [{ role: "municipal_admin", municipality: "Manila" }, false],
    [{ role: "developer" }, false],
    [{ role: "driver" }, false],
    [{ role: "driver_applicant" }, false],
    [{ role: "passenger" }, false],
  ] as const) {
    let passed = false;
    let status = 0;
    const response = { status(code: number) { status = code; return this; }, json() {} };
    requireReportScope({ user } as unknown as Request, response as unknown as Response, () => { passed = true; });
    assert.equal(passed, allowed, JSON.stringify(user));
    assert.equal(status, allowed ? 0 : 403, JSON.stringify(user));
  }
});

test("the route runs auth, the scope guard and the download limiter before its handler", () => {
  type Layer = { route?: { path: string; stack: { handle: unknown }[] } };
  const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/admin/reports/:report");
  assert.ok(layer?.route);
  const handles = layer.route.stack.map((s) => s.handle);
  assert.deepEqual(handles.slice(0, 3), [requireAuth, requireReportScope, reportDownloadLimiter]);
  assert.equal(handles.length, 4);
});

test("the audit row: report.downloaded with report, from, to, format and the municipality", () => {
  const r = resolveReportRequest("drivers", valid, now);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(reportAuditValues("admin-1", r, PROVINCE), {
    actorUserId: "admin-1",
    action: "report.downloaded",
    metadata: { report: "drivers", from: "2027-03-01", to: "2027-03-11", format: "xlsx", municipality: null },
  });
  assert.deepEqual(reportAuditValues("muni-1", r, SANTA_MARCELA).metadata, {
    report: "drivers",
    from: "2027-03-01",
    to: "2027-03-11",
    format: "xlsx",
    municipality: "Santa Marcela",
  });
});

test("the filename: Part 9's for the province, with the town for a municipal admin", () => {
  const r = resolveReportRequest("trips", valid, now);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(reportFilenameFor(r, PROVINCE), "move-apayao-trips_2027-03-01_to_2027-03-11.xlsx");
  assert.equal(reportFilenameFor(r, LUNA), "move-apayao-trips_luna_2027-03-01_to_2027-03-11.xlsx");
  assert.equal(reportFilenameFor(r, SANTA_MARCELA), "move-apayao-trips_santa-marcela_2027-03-01_to_2027-03-11.xlsx");
});

// ---------------------------------------------------------------------------
// Scope resolution through the real guard and handler (loader, audit and
// renderer stubbed): the scope is the account's, whatever the query says.

interface Captured {
  scopes: AdminScope[];
  audits: ReturnType<typeof reportAuditValues>[];
  rendered: ReportDocument[];
  headers: Record<string, string>;
  status: number;
  body: unknown;
}

function emptyDocument(key: string, title: string, period: { from: string; to: string }): ReportDocument {
  return { key, title, period, notes: [], kpiTables: [], sheets: [], tops: [] };
}

async function download(user: Record<string, unknown>, query: Record<string, unknown>, report = "trips"): Promise<Captured> {
  const captured: Captured = { scopes: [], audits: [], rendered: [], headers: {}, status: 0, body: undefined };
  const deps: ReportDeps = {
    load: async (definition, range, _now, scope) => {
      captured.scopes.push(scope);
      // The real scope marking, on an empty document.
      const doc = emptyDocument(definition.key, definition.title, { from: range.startDate, to: range.endDate });
      return scopedDocument(doc, scope, definition.scopeNote);
    },
    audit: async (values) => {
      captured.audits.push(values);
    },
    render: async (_format, doc) => {
      captured.rendered.push(doc);
    },
  };
  const req = { user: { id: "u-1", email: "a@example.test", fullName: "A", ...user }, params: { report }, query };
  const res = {
    headersSent: false,
    status(code: number) {
      captured.status = code;
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      return res;
    },
    setHeader(name: string, value: string) {
      captured.headers[name] = value;
      return res;
    },
  };
  let next = false;
  requireReportScope(req as unknown as Request, res as unknown as Response, () => {
    next = true;
  });
  if (!next) return captured;
  await reportHandler(deps)(req as unknown as Request, res as unknown as Response);
  return captured;
}

// Today in Manila, so the handler's own clock accepts the range.
const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const WIDENING_QUERIES: Record<string, unknown>[] = [
  {},
  { municipality: "Pudtol" },
  { municipality: "" },
  { municipality: ["Luna", "Pudtol"] },
  { scope: "province" },
  { scope: { kind: "province" } },
  { adminScope: "province" },
  { kind: "province", municipality: null },
];

test("a municipal admin's scope is always their own town, whatever the query says", async () => {
  for (const extra of WIDENING_QUERIES) {
    const got = await download({ role: "municipal_admin", municipality: "Luna" }, { from: today, to: today, format: "xlsx", ...extra });
    const label = JSON.stringify(extra);
    assert.equal(got.status, 200, label);
    assert.deepEqual(got.scopes, [LUNA], label);
    assert.equal(got.audits[0]?.metadata.municipality, "Luna", label);
    assert.equal(got.rendered[0]?.municipality, "Luna", label);
    assert.match(got.rendered[0]?.notes[0] ?? "", /registered in this municipality/, label);
    assert.equal(
      got.headers["Content-Disposition"],
      `attachment; filename="move-apayao-trips_luna_${today}_to_${today}.xlsx"`,
      label,
    );
  }
});

test("a provincial admin's scope stays the province, whatever the query says", async () => {
  for (const role of ["admin", "superadmin"]) {
    for (const extra of WIDENING_QUERIES) {
      // A stray municipality on a provincial account narrows nothing either.
      const got = await download({ role, municipality: "Luna" }, { from: today, to: today, format: "pdf", ...extra });
      const label = `${role} ${JSON.stringify(extra)}`;
      assert.equal(got.status, 200, label);
      assert.deepEqual(got.scopes, [PROVINCE], label);
      assert.equal(got.audits[0]?.metadata.municipality, null, label);
      assert.equal(got.rendered[0]?.municipality, null, label);
      assert.deepEqual(got.rendered[0]?.notes, [], label);
      assert.equal(got.headers["Content-Disposition"], `attachment; filename="move-apayao-trips_${today}_to_${today}.pdf"`, label);
    }
  }
});

test("no scope, no report: refused before anything is loaded or audited", async () => {
  for (const user of [{ role: "municipal_admin", municipality: null }, { role: "passenger" }, { role: "developer" }]) {
    const got = await download(user, { from: today, to: today, format: "xlsx", scope: "province", municipality: "Luna" });
    assert.equal(got.status, 403, JSON.stringify(user));
    assert.deepEqual(got.scopes, []);
    assert.deepEqual(got.audits, []);
  }
});

test("the handler fails closed on its own if the guard were ever skipped", async () => {
  let status = 0;
  let touched = false;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json() {
      return res;
    },
  };
  const req = { user: { id: "u", role: "admin" }, params: { report: "trips" }, query: { from: today, to: today, format: "xlsx" } };
  await reportHandler({
    load: async () => {
      touched = true;
      throw new Error("must not load");
    },
    audit: async () => {
      touched = true;
    },
    render: async () => {
      touched = true;
    },
  })(req as unknown as Request, res as unknown as Response);
  assert.equal(status, 403);
  assert.equal(touched, false);
});

test("a bad request is answered before loading or auditing, for a municipal admin too", async () => {
  const got = await download({ role: "municipal_admin", municipality: "Luna" }, { from: today, to: today, format: "csv" });
  assert.equal(got.status, 400);
  assert.deepEqual(got.scopes, []);
  assert.deepEqual(got.audits, []);
});

// ---------------------------------------------------------------------------
// Wellness statistics (spec 2026-12-18-wellness-statistics-design): only
// superadmins and admins granted wellness access, province scope.

test("wellness statistics without wellness access: 403 before anything is loaded or audited", async () => {
  for (const user of [
    { role: "admin" },
    { role: "admin", canViewWellness: false },
    { role: "municipal_admin", municipality: "Luna", canViewWellness: true },
  ]) {
    const got = await download(user, { from: today, to: today, format: "xlsx" }, "wellness-stats");
    const label = JSON.stringify(user);
    assert.equal(got.status, 403, label);
    assert.deepEqual(got.body, { error: "WELLNESS_ACCESS_REQUIRED" }, label);
    assert.deepEqual(got.scopes, [], label);
    assert.deepEqual(got.audits, [], label);
    assert.deepEqual(got.rendered, [], label);
  }
});

test("wellness statistics with wellness access: loaded, audited and sent like the other reports", async () => {
  for (const user of [{ role: "superadmin" }, { role: "admin", canViewWellness: true }]) {
    const got = await download(user, { from: today, to: today, format: "pdf" }, "wellness-stats");
    const label = JSON.stringify(user);
    assert.equal(got.status, 200, label);
    assert.deepEqual(got.scopes, [PROVINCE], label);
    assert.equal(got.audits.length, 1, label);
    assert.equal(got.audits[0]!.metadata.report, "wellness-stats", label);
    assert.equal(got.rendered.length, 1, label);
    assert.equal(got.headers["Content-Disposition"], `attachment; filename="move-apayao-wellness-stats_${today}_to_${today}.pdf"`, label);
  }
});

test("the access check does not change who may download the other reports", async () => {
  for (const report of ["trips", "drivers", "ejeep-runs", "safety", "sustainability"]) {
    const got = await download({ role: "admin", canViewWellness: false }, { from: today, to: today, format: "xlsx" }, report);
    assert.equal(got.status, 200, report);
    assert.equal(got.audits.length, 1, report);
  }
});

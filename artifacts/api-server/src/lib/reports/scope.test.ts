import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import { tripsTable } from "@workspace/db";
import { driverIdScopeCondition, vehicleScopeCondition, type AdminScope } from "../admin-scope";
import { manilaDateRange } from "../manila-time";
import { headerLines, keepInScope, municipalityLine, type ReportDatabase, type ReportDocument } from "./common";
import { REPORT_KEYS, REPORTS, scopedDocument } from "./index";
import { municipalitySlug, reportFilename } from "./range";
import { writeReportPdf } from "./render-pdf";

/**
 * Part 14 (Task 35): municipality-scoped reports. The scope is enforced in
 * the SQL of every report query; these tests check the filter helpers, run
 * every report loader against a recording database (no Postgres needed) to
 * prove each data query carries the town, and check the pure helpers that
 * mark a document and its filename with the town. The data-level proof
 * (other towns' rows really are left out) is in reports-scope.db.test.ts.
 */

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const PUDTOL: AdminScope = { kind: "municipality", municipality: "Pudtol" };
const dialect = new PgDialect();
const render = (condition: ReturnType<typeof driverIdScopeCondition>) => dialect.sqlToQuery(condition!);

// ---------------------------------------------------------------------------
// SQL filter helpers

test("driverIdScopeCondition: no filter for the province, the town's driver profiles for a town, false for none", () => {
  assert.equal(driverIdScopeCondition(PROVINCE, tripsTable.driverId), undefined);
  const town = render(driverIdScopeCondition(LUNA, tripsTable.driverId));
  assert.equal(
    town.sql,
    `"trips"."driver_id" in (select scope_dp.user_id from driver_profiles scope_dp where scope_dp.municipality = $1)`,
  );
  assert.deepEqual(town.params, ["Luna"]);
  assert.equal(render(driverIdScopeCondition(null, tripsTable.driverId)).sql, "false");
});

test("driverIdScopeCondition takes any expression, e.g. the driver of a linked trip", () => {
  const linked = render(driverIdScopeCondition(PUDTOL, sql`(select scope_t.driver_id from trips scope_t where scope_t.id = ${1})`));
  assert.match(linked.sql, /^\(select scope_t\.driver_id from trips scope_t where scope_t\.id = \$1\) in \(select scope_dp\.user_id/);
  assert.deepEqual(linked.params, [1, "Pudtol"]);
});

test("vehicleScopeCondition: a vehicle assigned to one of the town's drivers during the span", () => {
  const from = new Date("2027-03-01T00:00:00Z");
  const to = new Date("2027-03-02T00:00:00Z");
  assert.equal(vehicleScopeCondition(PROVINCE, sql`v.id`, { from, to }), undefined);
  assert.equal(render(vehicleScopeCondition(null, sql`v.id`, { from, to })).sql, "false");
  const town = render(vehicleScopeCondition(LUNA, sql`v.id`, { from, to }));
  assert.match(town.sql, /^exists \(select 1 from vehicle_driver_assignments scope_vda join driver_profiles scope_dp/);
  assert.match(town.sql, /scope_vda\.vehicle_id = v\.id and scope_dp\.municipality = \$1/);
  // Overlap: assigned before the span ends, not unassigned before it starts.
  assert.match(town.sql, /scope_vda\.assigned_at < coalesce\(\$2, 'infinity'::timestamptz\)/);
  assert.match(town.sql, /scope_vda\.unassigned_at is null or scope_vda\.unassigned_at >= \$3/);
  assert.deepEqual(town.params, ["Luna", to, from]);
});

// ---------------------------------------------------------------------------
// Every report query, recorded

interface Recorded {
  text: string;
  params: unknown[];
}

/** A drizzle db over a fake pg client: records every statement and returns no rows. */
function recordingDatabase(): { database: ReportDatabase; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const client = {
    query: async (config: string | { text: string; values?: unknown[] }, params?: unknown[]) => {
      const text = typeof config === "string" ? config : config.text;
      queries.push({ text, params: params ?? (typeof config === "string" ? [] : config.values ?? []) });
      return { rows: [], rowCount: 0, fields: [], command: "SELECT" };
    },
  };
  return { database: drizzle({ client: client as never }) as unknown as ReportDatabase, queries };
}

const range = manilaDateRange("2027-03-01", "2027-03-07");
const now = new Date("2027-03-10T00:00:00Z");
const isControl = (q: Recorded) => /^(begin|commit|rollback)\b/i.test(q.text.trim());
// The emission factor sets and the e-trike GPS-km switch-over date are the same for every scope.
const isConfiguration = (q: Recorded) =>
  /from "environmental_factor_sets"/.test(q.text) || /min\("started_at"\).*from "etrike_duty_sessions"/.test(q.text);

async function recordReport(key: (typeof REPORT_KEYS)[number], scope: AdminScope) {
  const { database, queries } = recordingDatabase();
  const doc = await REPORTS[key].load(range, now, scope, database);
  return { doc, queries, data: queries.filter((q) => !isControl(q) && !isConfiguration(q)) };
}

// Wellness statistics are province-wide only (no town to filter by); see below.
const TOWN_SCOPED_KEYS = REPORT_KEYS.filter((key) => key !== "wellness-stats");

for (const key of TOWN_SCOPED_KEYS) {
  test(`${key}: every data query of a municipal admin's report is filtered to their town in SQL`, async () => {
    const { data, queries } = await recordReport(key, LUNA);
    assert.ok(data.length > 0, "the loader ran its queries");
    // One read-only snapshot (rule 19), also when scoped.
    assert.match(queries[0]!.text, /^begin isolation level repeatable read read only/i);
    for (const q of data) {
      assert.match(q.text, /(scope_dp\.municipality|"driver_profiles"\."municipality") = \$\d+/, `unscoped query:\n${q.text}`);
      assert.ok(q.params.includes("Luna"), `query without the town:\n${q.text}`);
      assert.ok(!q.params.includes("Pudtol"));
    }
  });

  test(`${key}: another town's report never carries Luna, and the province's carries no town filter`, async () => {
    const pudtol = await recordReport(key, PUDTOL);
    for (const q of pudtol.data) {
      assert.ok(q.params.includes("Pudtol"), q.text);
      assert.ok(!q.params.includes("Luna"), q.text);
    }
    const province = await recordReport(key, PROVINCE);
    assert.equal(province.data.length, pudtol.data.length, "the same queries, without the filter");
    for (const q of province.data) {
      assert.doesNotMatch(q.text, /scope_dp|scope_vda|"municipality" = \$/, q.text);
    }
  });

  test(`${key}: the document names the town and leads with what it covers; the province's is unchanged`, async () => {
    const town = await recordReport(key, LUNA);
    assert.equal(town.doc.municipality, "Luna");
    assert.equal(town.doc.notes[0], REPORTS[key].scopeNote);
    assert.match(REPORTS[key].scopeNote, /registered in this municipality/);
    const province = await recordReport(key, PROVINCE);
    assert.equal(province.doc.municipality, null);
    assert.ok(!province.doc.notes.includes(REPORTS[key].scopeNote));
  });
}

test("the safety report scopes each source by the right link to a driver", async () => {
  const { data } = await recordReport("safety", LUNA);
  const find = (table: string) => data.filter((q) => new RegExp(`from "${table}"`).test(q.text));
  // Incidents: an SOS of one of the town's drivers. Not a passenger's report on their trip or run.
  const [incidents] = find("incident_reports");
  assert.match(incidents!.text, /"incident_reports"\."type" = \$\d+ and "incident_reports"\."reporter_id" in \(select scope_dp\.user_id/);
  assert.ok(incidents!.params.includes("sos"));
  assert.doesNotMatch(incidents!.text, /from trips|from fixed_loop_runs/);
  assert.match(REPORTS.safety.scopeNote, /only SOS/);
  // Ratings: the trip's driver (both directions); the rated e-jeep driver.
  assert.match(find("trip_ratings")[0]!.text, /"trips"\."driver_id" in \(select scope_dp\.user_id/);
  assert.match(find("fixed_loop_reservation_ratings")[0]!.text, /"fixed_loop_reservation_ratings"\."driver_id" in \(select/);
  // App feedback: sent by one of the town's drivers.
  assert.match(find("app_feedback")[0]!.text, /"app_feedback"\."reporter_id" in \(select scope_dp\.user_id/);
  // Tracker alerts: the vehicle was assigned to one of the town's drivers while the alert ran.
  const [alerts] = find("tracker_alerts");
  assert.match(alerts!.text, /scope_vda\.vehicle_id = "tracker_alerts"\."vehicle_id"/);
  assert.match(alerts!.text, /coalesce\("tracker_alerts"\."ended_at", 'infinity'::timestamptz\)/);
  assert.match(alerts!.text, /scope_vda\.unassigned_at >= "tracker_alerts"\."started_at"/);
});

test("the province's safety report keeps every kind of incident", async () => {
  const { data } = await recordReport("safety", PROVINCE);
  const incidents = data.find((q) => q.text.includes('from "incident_reports"'))!;
  assert.doesNotMatch(incidents.text, /"incident_reports"\."type" = /);
  assert.ok(!incidents.params.includes("sos"));
});

test("the safety report asks for complaints on trike trips and on e-jeep reservations", async () => {
  const { data } = await recordReport("safety", PROVINCE);
  for (const table of ["trip_ratings", "fixed_loop_reservation_ratings"]) {
    const query = data.find((q) => q.text.includes(`from "${table}"`))!;
    assert.ok(query.text.includes(`to_jsonb("${table}"."tags") ?| array[`), query.text);
    assert.ok(query.params.includes("Left me at the wrong place"), table);
  }
});

test("the trips report scopes trike trips, reservations and walk-ups by their driver", async () => {
  const { data } = await recordReport("trips", LUNA);
  assert.equal(data.length, 3);
  assert.match(data[0]!.text, /"trips"\."driver_id" in \(select scope_dp/);
  assert.match(data[1]!.text, /"fixed_loop_runs"\."driver_id" in \(select scope_dp/);
  assert.match(data[2]!.text, /"walk_up_trips"\."driver_id" in \(select scope_dp/);
});

test("the trips report has the requests without a driver for the province only", async () => {
  const titles = async (scope: AdminScope) => (await recordReport("trips", scope)).doc.tops.map((t) => t.title);
  const town = await titles(LUNA);
  assert.ok(!town.includes("No driver found"));
  assert.deepEqual(await titles(PROVINCE), [...town, "No driver found"]);
});

test("the trips report also knows the requests that the first server version ended, with the reason as text only", async () => {
  const { data } = await recordReport("trips", PROVINCE);
  const trike = data[0]!;
  assert.ok(trike.text.includes(`coalesce("trips"."cancel_reason_code", case when "trips"."cancel_reason" = `), trike.text);
  assert.ok(trike.params.includes("no_driver_available"));
});

test("the drivers report scopes the profile list by the profile's own town, and fleet vehicles by assignment", async () => {
  const { data } = await recordReport("drivers", LUNA);
  const profiles = data.find((q) => /from "driver_profiles" inner join "users"/.test(q.text))!;
  assert.match(profiles.text, /where "driver_profiles"\."municipality" = \$1/);
  const fleet = data.find((q) => /from "fleet_vehicles"/.test(q.text) && !/from "trips"/.test(q.text))!;
  assert.match(fleet.text, /scope_vda\.vehicle_id = "fleet_vehicles"\."id"/);
});

// ---------------------------------------------------------------------------
// Pure helpers

test("keepInScope: everything for the province, only the town's rows (never a null town) for a town", () => {
  const rows = [
    { id: 1, municipality: "Luna" },
    { id: 2, municipality: "Pudtol" },
    { id: 3, municipality: null },
    { id: 4, municipality: undefined },
    { id: 5, municipality: "luna" },
  ];
  const pick = (r: (typeof rows)[number]) => r.municipality;
  assert.deepEqual(keepInScope(rows, PROVINCE, pick).map((r) => r.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(keepInScope(rows, LUNA, pick).map((r) => r.id), [1]);
  assert.deepEqual(keepInScope(rows, PUDTOL, pick).map((r) => r.id), [2]);
  assert.deepEqual(keepInScope([], LUNA, pick), []);
});

const baseDoc: ReportDocument = {
  key: "trips",
  title: "Trips and ridership",
  period: { from: "2027-03-01", to: "2027-03-07" },
  notes: ["A note."],
  kpiTables: [],
  sheets: [],
  tops: [],
};

test("scopedDocument: a town's document names it and leads with the scope note; the province's has no town", () => {
  const town = scopedDocument(baseDoc, LUNA, "Only Luna.");
  assert.equal(town.municipality, "Luna");
  assert.deepEqual(town.notes, ["Only Luna.", "A note."]);
  const province = scopedDocument(baseDoc, PROVINCE, "Only Luna.");
  assert.equal(province.municipality, null);
  assert.deepEqual(province.notes, ["A note."]);
  assert.equal(baseDoc.notes.length, 1, "the input is not changed");
});

test("headerLines: 'Municipality: <name>' first for a town, only the period for the province", () => {
  assert.equal(municipalityLine("Santa Marcela"), "Municipality: Santa Marcela");
  assert.deepEqual(headerLines({ ...baseDoc, municipality: "Luna" }), [
    "Municipality: Luna",
    "Period: 2027-03-01 to 2027-03-07 (Asia/Manila days, inclusive)",
  ]);
  assert.deepEqual(headerLines(baseDoc), ["Period: 2027-03-01 to 2027-03-07 (Asia/Manila days, inclusive)"]);
  assert.deepEqual(headerLines({ ...baseDoc, municipality: null }), headerLines(baseDoc));
});

test("reportFilename names the town for a municipal admin and keeps Part 9's name for the province", () => {
  const r = { startDate: "2027-03-01", endDate: "2027-03-07" };
  assert.equal(reportFilename("safety", r, "pdf"), "move-apayao-safety_2027-03-01_to_2027-03-07.pdf");
  assert.equal(reportFilename("safety", r, "pdf", null), "move-apayao-safety_2027-03-01_to_2027-03-07.pdf");
  assert.equal(reportFilename("safety", r, "pdf", "Luna"), "move-apayao-safety_luna_2027-03-01_to_2027-03-07.pdf");
  assert.equal(
    reportFilename("ejeep-runs", r, "xlsx", "Santa Marcela"),
    "move-apayao-ejeep-runs_santa-marcela_2027-03-01_to_2027-03-07.xlsx",
  );
  for (const town of ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"]) {
    assert.match(municipalitySlug(town), /^[a-z]+(-[a-z]+)*$/, town);
  }
});

test("writeReportPdf renders a municipal admin's report", async () => {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk);
      cb();
    },
  });
  await writeReportPdf({ ...baseDoc, municipality: "Santa Marcela" }, { generatedAt: now, generatedBy: "Luna Office" }, out);
  const pdf = Buffer.concat(chunks);
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
});

test("wellness-stats: a town's load is refused before any query; the province's reads only the anonymous month rows", async () => {
  const town = recordingDatabase();
  await assert.rejects(REPORTS["wellness-stats"].load(range, now, LUNA, town.database), /province-wide only/);
  assert.deepEqual(town.queries, []);

  const province = recordingDatabase();
  const finished = manilaDateRange("2027-01-01", "2027-02-28");
  const doc = await REPORTS["wellness-stats"].load(finished, now, PROVINCE, province.database);
  assert.equal(doc.municipality, null);
  assert.match(province.queries[0]!.text, /^begin isolation level repeatable read read only/i);
  const data = province.queries.filter((q) => !isControl(q));
  assert.equal(data.length, 2);
  // First the processed-day marks (no day is marked here), in the same snapshot.
  assert.match(data[0]!.text, /from "wellness_stats_days"/);
  assert.deepEqual(data[0]!.params, ["2027-02-10"]);
  // 2027-02 is held back (its last days may still be processed); 2027-01 is settled.
  assert.match(data[1]!.text, /from "wellness_stats_monthly"/);
  assert.deepEqual(data[1]!.params, ["2027-01"]);
  for (const q of data) assert.doesNotMatch(q.text, /wellness_summaries|driver|device|users/);
  assert.match(doc.notes.join("\n"), /not yet fully processed[^\n]*: 2027-02\./);
});

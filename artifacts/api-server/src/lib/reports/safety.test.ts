import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { fixedLoopReservationRatingsTable, tripRatingsTable } from "@workspace/db";
import { COMPLAINT_TAGS } from "../rating-tags";
import {
  alertDurationMinutes,
  alertRow,
  createSafetySummary,
  feedbackRow,
  incidentRow,
  listedRating,
  ratingRow,
  safetyDocument,
  type AlertSource,
  type IncidentSource,
  type RatingSource,
} from "./safety";

const PASSENGER = "abcdef12-0000-0000-0000-000000000000";
const now = new Date("2027-03-10T00:00:00Z");

function incident(over: Partial<IncidentSource> = {}): IncidentSource {
  return {
    id: 1,
    createdAt: new Date("2027-03-01T00:00:00Z"),
    type: "accident",
    severity: "high",
    status: "open",
    description: "Minor collision",
    reporterId: PASSENGER,
    reporterRole: "passenger",
    reporterName: "Maria Santos",
    tripId: 5,
    fixedLoopRunId: null,
    tripMessageId: null,
    vehiclePlate: "ABC 123",
    lat: 18.1234567,
    lon: 121.7654321,
    photoUrl: "https://cdn.example.test/p/1.jpg",
    lastLocationAt: null,
    acknowledgedAt: null,
    acknowledgedByName: null,
    resolvedAt: null,
    resolvedByName: null,
    closingResult: null,
    closingNote: null,
    cancelledByReporter: false,
    ...over,
  };
}

function rating(over: Partial<RatingSource> = {}): RatingSource {
  return {
    id: 1,
    createdAt: new Date("2027-03-02T00:00:00Z"),
    serviceLabel: "E-Trike",
    reference: "T-5",
    raterRole: "passenger",
    raterId: PASSENGER,
    raterName: "Maria Santos",
    rateeRole: "driver",
    rateeId: "driver-1",
    rateeName: "Juan Dela Cruz",
    rating: 2,
    comment: "Late",
    tags: ["late"],
    ...over,
  };
}

function alert(over: Partial<AlertSource> = {}): AlertSource {
  return {
    id: 1,
    plate: "TRK 1",
    kind: "silent",
    startedAt: new Date("2027-03-01T00:00:00Z"),
    endedAt: new Date("2027-03-01T01:30:00Z"),
    acknowledgedAt: null,
    acknowledgedByName: null,
    ...over,
  };
}

test("incidentRow: every field but the photo, reporter masked when a passenger, position rounded", () => {
  const row = incidentRow(incident());
  assert.equal(row.reporter, "abcdef12");
  assert.equal(row.reporterRole, "passenger");
  assert.equal(row.position, "18.123, 121.765");
  assert.equal(row.photoUrl, "https://cdn.example.test/p/1.jpg");
  assert.equal(row.description, "Minor collision");
  assert.equal(incidentRow(incident({ reporterRole: "driver", reporterName: "Juan Dela Cruz" })).reporter, "Juan Dela Cruz");
  // An embedded image is never copied into the report.
  assert.equal(incidentRow(incident({ photoUrl: "data:image/png;base64,AAAA" })).photoUrl, "(embedded image, not exported)");
  assert.equal(incidentRow(incident({ lat: null, lon: null })).position, null);
  assert.equal(Object.values(row).some((v) => String(v).includes(PASSENGER)), false);
});

test("a closed SOS says in words how it ended, and what the office wrote, right after who closed it", () => {
  const read = (over: Partial<IncidentSource>) => {
    const none = { rows: [], total: 0, truncated: false };
    const doc = safetyDocument({
      period: { from: "2027-03-01", to: "2027-03-09" },
      incidents: { rows: [incidentRow(incident({ type: "sos", status: "resolved", resolvedByName: "Ana Reyes", ...over }))], total: 1, truncated: false },
      ratings: none,
      feedback: none,
      alerts: none,
      summary: createSafetySummary().result(),
    });
    const { columns, rows } = doc.sheets[0]!;
    const from = columns.findIndex((c) => c.header === "Resolved by");
    return columns.slice(from, from + 3).map((c) => [c.header, rows[0]![c.key]]);
  };
  assert.deepEqual(read({ closingResult: "help_came", closingNote: "The police took him home." }), [
    ["Resolved by", "Ana Reyes"],
    ["How it ended", "Help came"],
    ["Office note", "The police took him home."],
  ]);
  assert.deepEqual(
    (["driver_safe", "false_alarm", "other", null] as const).map((closingResult) => read({ closingResult })[1]![1]),
    ["The driver is safe", "False alarm", "Something else", null],
  );
});

test("ratingRow: passengers as references, drivers by name", () => {
  const row = ratingRow(rating());
  assert.equal(row.rater, "abcdef12");
  assert.equal(row.about, "Juan Dela Cruz");
  assert.equal(row.tags, "late");
  const byDriver = ratingRow(rating({ raterRole: "driver", raterId: "driver-1", raterName: "Juan Dela Cruz", rateeRole: "passenger", rateeId: PASSENGER, rateeName: "Maria Santos" }));
  assert.equal(byDriver.rater, "Juan Dela Cruz");
  assert.equal(byDriver.about, "abcdef12");
});

test("feedbackRow masks a passenger reporter", () => {
  const row = feedbackRow({ id: 4, createdAt: now, category: "bug", status: "open", message: "Map froze", appVersion: "1.2.0", platform: "android", reporterRole: "passenger", reporterId: PASSENGER, reporterName: "Maria" });
  assert.equal(row.reporter, "abcdef12");
  assert.equal(row.message, "Map froze");
});

test("alertDurationMinutes: to the end, or to now while still open", () => {
  assert.equal(alertDurationMinutes(new Date("2027-03-01T00:00:00Z"), new Date("2027-03-01T01:30:29Z"), now), 90);
  assert.equal(alertDurationMinutes(new Date("2027-03-09T23:00:00Z"), null, now), 60);
  const open = alertRow(alert({ endedAt: null, startedAt: new Date("2027-03-09T22:00:00Z") }), now);
  assert.equal(open.open, "Open");
  assert.equal(open.durationMinutes, 120);
});

test("safety summary: counts by type, severity and status equal the incident rows (A15)", () => {
  const summary = createSafetySummary();
  const incidents = [
    incidentRow(incident({ id: 1, type: "accident", severity: "high", status: "open" })),
    incidentRow(incident({ id: 2, type: "accident", severity: "low", status: "resolved" })),
    incidentRow(incident({ id: 3, type: "sos", severity: "critical", status: "reviewing" })),
    incidentRow(incident({ id: 4, type: "flood", severity: "high", status: "resolved" })),
  ];
  incidents.forEach(summary.addIncident);
  [ratingRow(rating()), ratingRow(rating({ id: 2, rating: 5, comment: "Great" })), ratingRow(rating({ id: 3, rating: 1, comment: null }))].forEach(summary.addRating);
  summary.addFeedback(feedbackRow({ id: 1, createdAt: now, category: "bug", status: "open", message: "x".repeat(12), appVersion: null, platform: null, reporterRole: "driver", reporterId: "d", reporterName: "D" }));
  [
    alertRow(alert({ id: 1, kind: "silent" }), now),
    alertRow(alert({ id: 2, kind: "power_cut", startedAt: new Date("2027-03-01T00:00:00Z"), endedAt: new Date("2027-03-01T00:10:00Z") }), now),
    alertRow(alert({ id: 3, kind: "silent", startedAt: new Date("2027-03-09T20:00:00Z"), endedAt: null }), now),
  ].forEach(summary.addAlert);
  const s = summary.result();

  assert.equal(s.incidents.total, incidents.length);
  assert.deepEqual(s.incidents.byType.find((t) => t.key === "accident"), { key: "accident", total: 2, open: 1, reviewing: 0, resolved: 1 });
  assert.equal(s.incidents.bySeverity.reduce((a, r) => a + r.total, 0), incidents.length);
  assert.deepEqual(s.incidents.bySeverity.map((r) => r.key), ["critical", "high", "low"]);
  assert.equal(s.incidents.open, 2, "open and reviewing count as not resolved");
  assert.equal(s.incidents.resolved, 2);

  assert.equal(s.ratings.total, 3);
  assert.equal(s.ratings.lowRatings, 2);
  assert.equal(s.ratings.withComment, 2);
  assert.equal(s.feedback.total, 1);
  assert.deepEqual(s.feedback.byCategory, [{ key: "bug", count: 1 }]);

  const silent = s.alerts.byKind.find((k) => k.key === "silent")!;
  assert.deepEqual(silent, { key: "silent", alerts: 2, open: 1, minutes: 90 + 240 });
  assert.deepEqual(s.alerts.longest.map((a) => a.durationMinutes), [240, 90, 10]);
});

test("ratings listed: 1 or 2 stars, a comment or a complaint word, on trike trips and on e-jeep reservations", () => {
  for (const [table, name] of [
    [tripRatingsTable, "trip_ratings"],
    [fixedLoopReservationRatingsTable, "fixed_loop_reservation_ratings"],
  ] as const) {
    const { sql, params } = new PgDialect().sqlToQuery(listedRating(table)!);
    assert.equal(
      sql,
      `("${name}"."rating" <= $1 or nullif(btrim("${name}"."comment"), '') is not null` +
        ` or to_jsonb("${name}"."tags") ?| array[$2, $3, $4, $5, $6]::text[])`,
    );
    assert.deepEqual(params, [2, ...COMPLAINT_TAGS]);
  }
});

test("a rating listed for its complaint only is not counted as a low rating", () => {
  const summary = createSafetySummary();
  summary.addRating(ratingRow(rating({ rating: 4, comment: null, tags: ["Asked for more than the fare"] })));
  const { ratings } = summary.result();
  assert.deepEqual(ratings, { total: 1, lowRatings: 0, withComment: 0, trike: 1, ejeep: 0 });
});

test("safetyDocument: the four Part 9 sheets", () => {
  const summary = createSafetySummary().result();
  const doc = safetyDocument({
    period: { from: "2027-03-01", to: "2027-03-09" },
    incidents: { rows: [], total: 0, truncated: false },
    ratings: { rows: [], total: 0, truncated: false },
    feedback: { rows: [], total: 0, truncated: false },
    alerts: { rows: [], total: 0, truncated: false },
    summary,
  });
  assert.equal(doc.title, "Incidents, feedback and tracker alerts");
  assert.deepEqual(doc.sheets.map((s) => s.name), ["Incidents", "Ratings & comments", "App feedback", "Tracker alerts"]);
  assert.deepEqual(
    doc.sheets[3]!.columns.map((c) => c.header).slice(0, 6),
    ["Vehicle plate", "Kind", "Started", "Ended", "Duration (min)", "Acknowledged by"],
  );
  assert.equal(doc.sheets[0]!.columns.some((c) => c.header === "Photo URL"), true);
  assert.ok(
    doc.notes.includes(
      "Ratings listed: every rating with a comment, of 2 stars or lower, or with a complaint (Unsafe driving, Asked for more than the fare, Not polite, Left me at the wrong place, Unsafe behavior), by passengers and by drivers, on trike trips and e-jeep reservations.",
    ),
  );
});

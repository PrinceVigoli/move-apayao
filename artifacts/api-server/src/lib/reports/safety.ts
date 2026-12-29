import { and, asc, eq, gt, gte, isNull, lt, lte, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  appFeedbackTable,
  db,
  fixedLoopReservationRatingsTable,
  fleetVehiclesTable,
  incidentReportsTable,
  trackerAlertsTable,
  tripRatingsTable,
  tripsTable,
  usersTable,
  type SosClosingResult,
} from "@workspace/db";
import { driverIdScopeCondition, vehicleScopeCondition, type AdminScope } from "../admin-scope";
import type { Transaction } from "../driver-lock";
import type { ManilaRange } from "../manila-time";
import { COMPLAINT_TAGS } from "../rating-tags";
import {
  DETAIL_ROW_CAP,
  REPORT_SNAPSHOT,
  TOP_N,
  capNote,
  coordinateLabel,
  loadCapped,
  personLabel,
  topN,
  type Capped,
  type CappedSource,
  type KpiTable,
  type ReportColumn,
  type ReportDatabase,
  type ReportDocument,
} from "./common";
import { TRIP_SERVICE_LABELS, trikeService } from "./trips";

/**
 * The `safety` report, "Incidents, feedback and tracker alerts" (Part 9).
 * Incidents, ratings and app feedback are in the period by when they were
 * submitted; tracker alerts (Part 8) when they overlap it. Each sheet is
 * capped; the Summary counts every row (A15).
 */

export const SAFETY_REPORT = { key: "safety", title: "Incidents, feedback and tracker alerts" } as const;

/** Ratings at or below this are "low", and listed even without a comment or a complaint. */
export const LOW_RATING_MAX = 2;

const SEVERITY_ORDER = ["critical", "high", "medium", "low"];
const EMBEDDED_PHOTO = "(embedded image, not exported)";
const MAX_URL_LENGTH = 2000;

/** The words the office chose from when it closed the SOS. */
const HOW_IT_ENDED: Record<SosClosingResult, string> = {
  help_came: "Help came",
  driver_safe: "The driver is safe",
  false_alarm: "False alarm",
  other: "Something else",
};

// ---------------------------------------------------------------------------
// Rows (pure)

export interface IncidentSource {
  id: number;
  createdAt: Date;
  type: string;
  severity: string;
  status: string;
  description: string | null;
  reporterId: string;
  reporterRole: string | null;
  reporterName: string | null;
  tripId: number | null;
  fixedLoopRunId: number | null;
  tripMessageId: number | null;
  vehiclePlate: string | null;
  lat: number | null;
  lon: number | null;
  photoUrl: string | null;
  lastLocationAt: Date | null;
  acknowledgedAt: Date | null;
  acknowledgedByName: string | null;
  resolvedAt: Date | null;
  resolvedByName: string | null;
  closingResult: SosClosingResult | null;
  closingNote: string | null;
  cancelledByReporter: boolean;
}

export interface IncidentReportRow {
  id: number;
  createdAt: Date;
  type: string;
  severity: string;
  status: string;
  description: string | null;
  reporterRole: string | null;
  reporter: string | null;
  tripId: number | null;
  fixedLoopRunId: number | null;
  tripMessageId: number | null;
  vehiclePlate: string | null;
  position: string | null;
  photoUrl: string | null;
  lastLocationAt: Date | null;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  howItEnded: string | null;
  officeNote: string | null;
  cancelledByReporter: string;
}

/** A link to the photo; an inline (data:) image is never copied into the file. */
function photoLink(url: string | null): string | null {
  if (!url) return null;
  if (url.startsWith("data:")) return EMBEDDED_PHOTO;
  return url.length > MAX_URL_LENGTH ? `${url.slice(0, MAX_URL_LENGTH)}…` : url;
}

const staffName = (name: string | null): string | null => (name == null ? null : name.trim() || "(no name)");

export function incidentRow(i: IncidentSource): IncidentReportRow {
  return {
    id: i.id,
    createdAt: i.createdAt,
    type: i.type,
    severity: i.severity,
    status: i.status,
    description: i.description,
    reporterRole: i.reporterRole,
    reporter: personLabel({ role: i.reporterRole, fullName: i.reporterName, id: i.reporterId }),
    tripId: i.tripId,
    fixedLoopRunId: i.fixedLoopRunId,
    tripMessageId: i.tripMessageId,
    vehiclePlate: i.vehiclePlate,
    position: coordinateLabel(i.lat, i.lon),
    photoUrl: photoLink(i.photoUrl),
    lastLocationAt: i.lastLocationAt,
    acknowledgedAt: i.acknowledgedAt,
    acknowledgedBy: staffName(i.acknowledgedByName),
    resolvedAt: i.resolvedAt,
    resolvedBy: staffName(i.resolvedByName),
    howItEnded: i.closingResult && HOW_IT_ENDED[i.closingResult],
    officeNote: i.closingNote,
    cancelledByReporter: i.cancelledByReporter ? "Yes" : "No",
  };
}

export interface RatingSource {
  /** trip_ratings.id, or the reservation id for an e-jeep rating. */
  id: number;
  createdAt: Date;
  serviceLabel: string;
  reference: string;
  /** The rater's part in the trip: passenger or driver. */
  raterRole: "passenger" | "driver";
  raterId: string | null;
  raterName: string | null;
  rateeRole: "passenger" | "driver";
  rateeId: string | null;
  rateeName: string | null;
  rating: number;
  comment: string | null;
  tags: string[];
}

export interface RatingReportRow {
  id: number;
  createdAt: Date;
  serviceLabel: string;
  reference: string;
  ratedBy: string;
  rater: string | null;
  about: string | null;
  rating: number;
  comment: string | null;
  tags: string;
}

export function ratingRow(r: RatingSource): RatingReportRow {
  return {
    id: r.id,
    createdAt: r.createdAt,
    serviceLabel: r.serviceLabel,
    reference: r.reference,
    ratedBy: r.raterRole,
    rater: personLabel({ role: r.raterRole, fullName: r.raterName, id: r.raterId }),
    about: personLabel({ role: r.rateeRole, fullName: r.rateeName, id: r.rateeId }),
    rating: r.rating,
    comment: r.comment,
    tags: r.tags.join(", "),
  };
}

export interface FeedbackSource {
  id: number;
  createdAt: Date;
  category: string;
  status: string;
  message: string;
  appVersion: string | null;
  platform: string | null;
  reporterRole: string | null;
  reporterId: string;
  reporterName: string | null;
}

export interface FeedbackReportRow {
  id: number;
  createdAt: Date;
  category: string;
  status: string;
  message: string;
  appVersion: string | null;
  platform: string | null;
  reporterRole: string | null;
  reporter: string | null;
}

export function feedbackRow(f: FeedbackSource): FeedbackReportRow {
  return {
    id: f.id,
    createdAt: f.createdAt,
    category: f.category,
    status: f.status,
    message: f.message,
    appVersion: f.appVersion,
    platform: f.platform,
    reporterRole: f.reporterRole,
    reporter: personLabel({ role: f.reporterRole, fullName: f.reporterName, id: f.reporterId }),
  };
}

export interface AlertSource {
  id: number;
  plate: string | null;
  kind: string;
  startedAt: Date;
  endedAt: Date | null;
  acknowledgedAt: Date | null;
  acknowledgedByName: string | null;
}

export interface AlertReportRow {
  id: number;
  plate: string | null;
  kind: string;
  startedAt: Date;
  endedAt: Date | null;
  /** To the end, or to the report time while the alert is open. */
  durationMinutes: number;
  acknowledgedBy: string | null;
  acknowledgedAt: Date | null;
  open: "Open" | "Closed";
}

export function alertDurationMinutes(startedAt: Date, endedAt: Date | null, now: Date): number {
  return Math.max(0, Math.round(((endedAt ?? now).getTime() - startedAt.getTime()) / 60_000));
}

export function alertRow(a: AlertSource, now: Date): AlertReportRow {
  return {
    id: a.id,
    plate: a.plate,
    kind: a.kind,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    durationMinutes: alertDurationMinutes(a.startedAt, a.endedAt, now),
    acknowledgedBy: staffName(a.acknowledgedByName),
    acknowledgedAt: a.acknowledgedAt,
    open: a.endedAt ? "Closed" : "Open",
  };
}

// ---------------------------------------------------------------------------
// KPIs (pure): one aggregation over every row (A15)

export interface StatusCounts {
  key: string;
  total: number;
  open: number;
  reviewing: number;
  resolved: number;
}

export interface SafetySummary {
  incidents: {
    total: number;
    /** Open or reviewing: not resolved yet. */
    open: number;
    resolved: number;
    byType: StatusCounts[];
    bySeverity: StatusCounts[];
  };
  ratings: { total: number; lowRatings: number; withComment: number; trike: number; ejeep: number };
  feedback: { total: number; byCategory: { key: string; count: number }[]; byStatus: { key: string; count: number }[] };
  alerts: {
    total: number;
    open: number;
    byKind: { key: string; alerts: number; open: number; minutes: number }[];
    /** The 10 longest, open ones measured to the report time. */
    longest: AlertReportRow[];
  };
}

function countStatus(map: Map<string, StatusCounts>, key: string, status: string): void {
  const c = map.get(key) ?? { key, total: 0, open: 0, reviewing: 0, resolved: 0 };
  c.total += 1;
  if (status === "open") c.open += 1;
  else if (status === "reviewing") c.reviewing += 1;
  else if (status === "resolved") c.resolved += 1;
  map.set(key, c);
}

const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
const counts = (map: Map<string, number>) =>
  [...map].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

const severityRank = (s: string) => {
  const i = SEVERITY_ORDER.indexOf(s);
  return i < 0 ? SEVERITY_ORDER.length : i;
};

/** An accumulator, so rows beyond a sheet cap are counted without being kept. */
export function createSafetySummary() {
  const byType = new Map<string, StatusCounts>();
  const bySeverity = new Map<string, StatusCounts>();
  let incidents = 0;
  let resolved = 0;
  const ratings = { total: 0, lowRatings: 0, withComment: 0, trike: 0, ejeep: 0 };
  const categories = new Map<string, number>();
  const feedbackStatuses = new Map<string, number>();
  let feedback = 0;
  const kinds = new Map<string, { key: string; alerts: number; open: number; minutes: number }>();
  let longest: AlertReportRow[] = [];
  return {
    addIncident(row: IncidentReportRow): void {
      incidents += 1;
      if (row.status === "resolved") resolved += 1;
      countStatus(byType, row.type, row.status);
      countStatus(bySeverity, row.severity, row.status);
    },
    addRating(row: RatingReportRow): void {
      ratings.total += 1;
      if (row.rating <= LOW_RATING_MAX) ratings.lowRatings += 1;
      if (row.comment?.trim()) ratings.withComment += 1;
      if (row.serviceLabel === TRIP_SERVICE_LABELS.ejeep) ratings.ejeep += 1;
      else ratings.trike += 1;
    },
    addFeedback(row: FeedbackReportRow): void {
      feedback += 1;
      bump(categories, row.category);
      bump(feedbackStatuses, row.status);
    },
    addAlert(row: AlertReportRow): void {
      const k = kinds.get(row.kind) ?? { key: row.kind, alerts: 0, open: 0, minutes: 0 };
      k.alerts += 1;
      if (row.open === "Open") k.open += 1;
      k.minutes += row.durationMinutes;
      kinds.set(row.kind, k);
      // Bounded: never more than TOP_N + 1 kept.
      longest = topN([...longest, row], TOP_N, (a, b) => b.durationMinutes - a.durationMinutes || a.id - b.id);
    },
    result(): SafetySummary {
      const kindList = [...kinds.values()].sort((a, b) => a.key.localeCompare(b.key));
      return {
        incidents: {
          total: incidents,
          open: incidents - resolved,
          resolved,
          byType: [...byType.values()].sort((a, b) => b.total - a.total || a.key.localeCompare(b.key)),
          bySeverity: [...bySeverity.values()].sort(
            (a, b) => severityRank(a.key) - severityRank(b.key) || a.key.localeCompare(b.key),
          ),
        },
        ratings: { ...ratings },
        feedback: { total: feedback, byCategory: counts(categories), byStatus: counts(feedbackStatuses) },
        alerts: {
          total: kindList.reduce((a, k) => a + k.alerts, 0),
          open: kindList.reduce((a, k) => a + k.open, 0),
          byKind: kindList,
          longest,
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Document (pure)

export interface SafetyReportData {
  period: { from: string; to: string };
  incidents: Capped<IncidentReportRow>;
  ratings: Capped<RatingReportRow>;
  feedback: Capped<FeedbackReportRow>;
  alerts: Capped<AlertReportRow>;
  summary: SafetySummary;
}

const INCIDENT_COLUMNS: ReportColumn[] = [
  { header: "ID", key: "id", type: "int", width: 7 },
  { header: "Reported", key: "createdAt", type: "datetime", width: 17 },
  { header: "Type", key: "type", type: "text", width: 14 },
  { header: "Severity", key: "severity", type: "text", width: 10 },
  { header: "Status", key: "status", type: "text", width: 11 },
  { header: "Description", key: "description", type: "text", width: 40 },
  { header: "Reporter role", key: "reporterRole", type: "text", width: 12 },
  { header: "Reporter", key: "reporter", type: "text", width: 22 },
  { header: "Trip ID", key: "tripId", type: "int", width: 8 },
  { header: "E-jeep run ID", key: "fixedLoopRunId", type: "int", width: 9 },
  { header: "Chat message ID", key: "tripMessageId", type: "int", width: 10 },
  { header: "Vehicle plate", key: "vehiclePlate", type: "text", width: 12 },
  { header: "Position (rounded)", key: "position", type: "text", width: 18 },
  { header: "Photo URL", key: "photoUrl", type: "text", width: 30 },
  { header: "Last location at", key: "lastLocationAt", type: "datetime", width: 17 },
  { header: "Acknowledged at", key: "acknowledgedAt", type: "datetime", width: 17 },
  { header: "Acknowledged by", key: "acknowledgedBy", type: "text", width: 20 },
  { header: "Resolved at", key: "resolvedAt", type: "datetime", width: 17 },
  { header: "Resolved by", key: "resolvedBy", type: "text", width: 20 },
  { header: "How it ended", key: "howItEnded", type: "text", width: 18 },
  { header: "Office note", key: "officeNote", type: "text", width: 40 },
  { header: "Cancelled by reporter", key: "cancelledByReporter", type: "text", width: 10 },
];

const RATING_COLUMNS: ReportColumn[] = [
  { header: "Date and time", key: "createdAt", type: "datetime", width: 17 },
  { header: "Service", key: "serviceLabel", type: "text", width: 24 },
  { header: "Reference", key: "reference", type: "text", width: 11 },
  { header: "Rated by", key: "ratedBy", type: "text", width: 10 },
  { header: "Rater", key: "rater", type: "text", width: 22 },
  { header: "About", key: "about", type: "text", width: 22 },
  { header: "Rating", key: "rating", type: "int", width: 7 },
  { header: "Comment", key: "comment", type: "text", width: 48 },
  { header: "Tags", key: "tags", type: "text", width: 24 },
];

const FEEDBACK_COLUMNS: ReportColumn[] = [
  { header: "ID", key: "id", type: "int", width: 7 },
  { header: "Submitted", key: "createdAt", type: "datetime", width: 17 },
  { header: "Category", key: "category", type: "text", width: 11 },
  { header: "Status", key: "status", type: "text", width: 11 },
  { header: "Message", key: "message", type: "text", width: 60 },
  { header: "App version", key: "appVersion", type: "text", width: 11 },
  { header: "Platform", key: "platform", type: "text", width: 10 },
  { header: "Reporter role", key: "reporterRole", type: "text", width: 12 },
  { header: "Reporter", key: "reporter", type: "text", width: 22 },
];

const ALERT_COLUMNS: ReportColumn[] = [
  { header: "Vehicle plate", key: "plate", type: "text", width: 13 },
  { header: "Kind", key: "kind", type: "text", width: 11 },
  { header: "Started", key: "startedAt", type: "datetime", width: 17 },
  { header: "Ended", key: "endedAt", type: "datetime", width: 17 },
  { header: "Duration (min)", key: "durationMinutes", type: "int", width: 10 },
  { header: "Acknowledged by", key: "acknowledgedBy", type: "text", width: 20 },
  { header: "Acknowledged at", key: "acknowledgedAt", type: "datetime", width: 17 },
  { header: "Status", key: "open", type: "text", width: 8 },
];

function statusTable(title: string, rows: StatusCounts[], allLabel: string): KpiTable {
  const total = rows.reduce(
    (a, r) => ({ total: a.total + r.total, open: a.open + r.open, reviewing: a.reviewing + r.reviewing, resolved: a.resolved + r.resolved }),
    { total: 0, open: 0, reviewing: 0, resolved: 0 },
  );
  return {
    title,
    columns: ["Total", "Open", "Reviewing", "Resolved"],
    rows: [...rows, { key: allLabel, ...total }].map((r) => ({
      label: r.key,
      type: "int",
      values: [r.total, r.open, r.reviewing, r.resolved],
    })),
  };
}

export function safetyDocument(data: SafetyReportData): ReportDocument {
  const s = data.summary;
  const notes = [
    capNote("Incidents", data.incidents),
    capNote("Ratings & comments", data.ratings),
    capNote("App feedback", data.feedback),
    capNote("Tracker alerts", data.alerts),
  ].filter((n): n is string => n != null);
  const rows = <T>(c: Capped<T>) => c.rows as unknown as Record<string, unknown>[];
  return {
    key: SAFETY_REPORT.key,
    title: SAFETY_REPORT.title,
    period: data.period,
    notes: [
      ...notes,
      "Incidents, ratings and app feedback are in the period by when they were submitted; tracker alerts when they overlap it.",
      `Ratings listed: every rating with a comment, of ${LOW_RATING_MAX} stars or lower, or with a complaint (${COMPLAINT_TAGS.join(", ")}), by passengers and by drivers, on trike trips and e-jeep reservations.`,
      "Open tracker alerts are measured to the time this report was generated.",
      "Passengers are shown only as the first 8 characters of their account id. Positions are rounded to 3 decimals. Photos are linked, not included.",
    ],
    kpiTables: [
      statusTable("Incidents by type", s.incidents.byType, "All incidents"),
      statusTable("Incidents by severity", s.incidents.bySeverity, "All incidents"),
      {
        title: "Open versus resolved",
        columns: ["Incidents"],
        rows: [
          { label: "Not resolved (open or reviewing)", type: "int", values: [s.incidents.open] },
          { label: "Resolved", type: "int", values: [s.incidents.resolved] },
        ],
      },
      {
        title: "Ratings and app feedback",
        columns: ["Value"],
        rows: [
          { label: "Ratings listed", type: "int", values: [s.ratings.total] },
          { label: `Ratings of ${LOW_RATING_MAX} stars or lower`, type: "int", values: [s.ratings.lowRatings] },
          { label: "Ratings with a comment", type: "int", values: [s.ratings.withComment] },
          { label: "Trike ratings listed", type: "int", values: [s.ratings.trike] },
          { label: "E-jeep ratings listed", type: "int", values: [s.ratings.ejeep] },
          { label: "App feedback", type: "int", values: [s.feedback.total] },
          ...s.feedback.byCategory.map((c) => ({ label: `App feedback: ${c.key}`, type: "int" as const, values: [c.count] })),
          ...s.feedback.byStatus.map((c) => ({ label: `App feedback ${c.key}`, type: "int" as const, values: [c.count] })),
        ],
      },
      {
        title: "Tracker alerts",
        columns: ["Alerts", "Open now", "Total minutes"],
        rows: [
          ...s.alerts.byKind.map((k) => ({ label: k.key, type: "int" as const, values: [k.alerts, k.open, k.minutes] })),
          {
            label: "All alerts",
            type: "int",
            values: [s.alerts.total, s.alerts.open, s.alerts.byKind.reduce((a, k) => a + k.minutes, 0)],
          },
        ],
      },
    ],
    sheets: [
      { name: "Incidents", columns: INCIDENT_COLUMNS, rows: rows(data.incidents) },
      { name: "Ratings & comments", columns: RATING_COLUMNS, rows: rows(data.ratings) },
      { name: "App feedback", columns: FEEDBACK_COLUMNS, rows: rows(data.feedback) },
      { name: "Tracker alerts", columns: ALERT_COLUMNS, rows: rows(data.alerts) },
    ],
    tops: [
      {
        title: "Longest tracker outages",
        columns: [
          { header: "Vehicle plate", key: "plate", type: "text" },
          { header: "Kind", key: "kind", type: "text" },
          { header: "Started", key: "startedAt", type: "datetime" },
          { header: "Duration (min)", key: "durationMinutes", type: "int" },
          { header: "Status", key: "open", type: "text" },
        ],
        rows: s.alerts.longest as unknown as Record<string, unknown>[],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Database (one read-only snapshot, rule 19)

const reporter = alias(usersTable, "report_reporter");
const acknowledger = alias(usersTable, "report_acknowledger");
const resolver = alias(usersTable, "report_resolver");
const rater = alias(usersTable, "report_rater");
const ratee = alias(usersTable, "report_ratee");

/**
 * Part 14: a town's report holds the incidents that its office may read, the
 * SOS of drivers registered there (lib/incident-access.ts). What passengers
 * report is for the province, also when it is about one of these drivers.
 */
export function incidentScopeCondition(scope: AdminScope): SQL | undefined {
  const I = incidentReportsTable;
  return scope.kind === "province" ? undefined : and(eq(I.type, "sos"), driverIdScopeCondition(scope, I.reporterId));
}

function incidentSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<IncidentReportRow> {
  const I = incidentReportsTable;
  const query = (extra?: SQL) =>
    trx
      .select({
        id: I.id,
        createdAt: I.createdAt,
        type: I.type,
        severity: I.severity,
        status: I.status,
        description: I.description,
        reporterId: I.reporterId,
        reporterRole: reporter.role,
        reporterName: reporter.fullName,
        tripId: I.tripId,
        fixedLoopRunId: I.fixedLoopRunId,
        tripMessageId: I.tripMessageId,
        vehiclePlate: I.vehiclePlate,
        lat: I.lat,
        lon: I.lon,
        photoUrl: I.photoUrl,
        lastLocationAt: I.lastLocationAt,
        acknowledgedAt: I.acknowledgedAt,
        acknowledgedByName: acknowledger.fullName,
        resolvedAt: I.resolvedAt,
        resolvedByName: resolver.fullName,
        closingResult: I.closingResult,
        closingNote: I.closingNote,
        cancelledByReporter: I.cancelledByReporter,
      })
      .from(I)
      .leftJoin(reporter, eq(reporter.id, I.reporterId))
      .leftJoin(acknowledger, eq(acknowledger.id, I.acknowledgedBy))
      .leftJoin(resolver, eq(resolver.id, I.resolvedBy))
      .where(and(gte(I.createdAt, range.start), lt(I.createdAt, range.endExclusive), incidentScopeCondition(scope), extra));
  return {
    first: async (limit) => (await query().orderBy(asc(I.createdAt), asc(I.id)).limit(limit)).map(incidentRow),
    after: async (afterId, limit) => (await query(gt(I.id, afterId)).orderBy(asc(I.id)).limit(limit)).map(incidentRow),
  };
}

const hasComment = (column: SQLWrapper) => sql`nullif(btrim(${column}), '') is not null`;

/** `to_jsonb`: the trike table keeps the words as json, the e-jeep table as a text array. */
const hasComplaint = (column: SQLWrapper) =>
  sql`to_jsonb(${column}) ?| array[${sql.join(COMPLAINT_TAGS.map((tag) => sql`${tag}`), sql`, `)}]::text[]`;

/** The ratings the office reads one by one. */
export function listedRating(R: typeof tripRatingsTable | typeof fixedLoopReservationRatingsTable): SQL | undefined {
  return or(lte(R.rating, LOW_RATING_MAX), hasComment(R.comment), hasComplaint(R.tags));
}

function trikeRatingSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<RatingReportRow> {
  const R = tripRatingsTable;
  const T = tripsTable;
  const query = (extra?: SQL) =>
    trx
      .select({
        id: R.id,
        createdAt: R.createdAt,
        tripId: T.id,
        vehicleClass: T.vehicleClass,
        requestedClass: T.requestedClass,
        passengerId: T.passengerId,
        raterId: R.raterId,
        raterName: rater.fullName,
        rateeId: R.rateeId,
        rateeName: ratee.fullName,
        rating: R.rating,
        comment: R.comment,
        tags: R.tags,
      })
      .from(R)
      .innerJoin(T, eq(T.id, R.tripId))
      .leftJoin(rater, eq(rater.id, R.raterId))
      .leftJoin(ratee, eq(ratee.id, R.rateeId))
      .where(
        and(
          gte(R.createdAt, range.start),
          lt(R.createdAt, range.endExclusive),
          listedRating(R),
          // Part 14: ratings either way on a trip driven by one of the town's drivers.
          driverIdScopeCondition(scope, T.driverId),
          extra,
        ),
      );
  const toRow = (r: Awaited<ReturnType<typeof query>>[number]) => {
    const byPassenger = r.raterId === r.passengerId;
    return ratingRow({
      id: r.id,
      createdAt: r.createdAt,
      serviceLabel: TRIP_SERVICE_LABELS[trikeService(r.vehicleClass, r.requestedClass)],
      reference: `T-${r.tripId}`,
      raterRole: byPassenger ? "passenger" : "driver",
      raterId: r.raterId,
      raterName: r.raterName,
      rateeRole: byPassenger ? "driver" : "passenger",
      rateeId: r.rateeId,
      rateeName: r.rateeName,
      rating: r.rating,
      comment: r.comment,
      tags: r.tags ?? [],
    });
  };
  return {
    first: async (limit) => (await query().orderBy(asc(R.createdAt), asc(R.id)).limit(limit)).map(toRow),
    after: async (afterId, limit) => (await query(gt(R.id, afterId)).orderBy(asc(R.id)).limit(limit)).map(toRow),
  };
}

function ejeepRatingSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<RatingReportRow> {
  const R = fixedLoopReservationRatingsTable;
  const query = (extra?: SQL) =>
    trx
      .select({
        reservationId: R.reservationId,
        createdAt: R.createdAt,
        passengerId: R.passengerId,
        driverId: R.driverId,
        driverName: ratee.fullName,
        rating: R.rating,
        comment: R.comment,
        tags: R.tags,
      })
      .from(R)
      .leftJoin(ratee, eq(ratee.id, R.driverId))
      .where(
        and(
          gte(R.createdAt, range.start),
          lt(R.createdAt, range.endExclusive),
          listedRating(R),
          // Part 14: the rated driver is registered in the town.
          driverIdScopeCondition(scope, R.driverId),
          extra,
        ),
      );
  const toRow = (r: Awaited<ReturnType<typeof query>>[number]) =>
    ratingRow({
      id: r.reservationId,
      createdAt: r.createdAt,
      serviceLabel: TRIP_SERVICE_LABELS.ejeep,
      reference: `EJ-${r.reservationId}`,
      raterRole: "passenger",
      raterId: r.passengerId,
      raterName: null,
      rateeRole: "driver",
      rateeId: r.driverId,
      rateeName: r.driverName,
      rating: r.rating,
      comment: r.comment,
      tags: r.tags ?? [],
    });
  return {
    first: async (limit) => (await query().orderBy(asc(R.createdAt), asc(R.reservationId)).limit(limit)).map(toRow),
    after: async (afterId, limit) =>
      (await query(gt(R.reservationId, afterId)).orderBy(asc(R.reservationId)).limit(limit)).map(toRow),
  };
}

function feedbackSource(trx: Transaction, range: ManilaRange, scope: AdminScope): CappedSource<FeedbackReportRow> {
  const F = appFeedbackTable;
  const query = (extra?: SQL) =>
    trx
      .select({
        id: F.id,
        createdAt: F.createdAt,
        category: F.category,
        status: F.status,
        message: F.message,
        appVersion: F.appVersion,
        platform: F.platform,
        reporterId: F.reporterId,
        reporterRole: reporter.role,
        reporterName: reporter.fullName,
      })
      .from(F)
      .leftJoin(reporter, eq(reporter.id, F.reporterId))
      .where(
        and(
          gte(F.createdAt, range.start),
          lt(F.createdAt, range.endExclusive),
          // Part 14: feedback sent by one of the town's drivers (passengers' feedback is in no town's report).
          driverIdScopeCondition(scope, F.reporterId),
          extra,
        ),
      );
  return {
    first: async (limit) => (await query().orderBy(asc(F.createdAt), asc(F.id)).limit(limit)).map(feedbackRow),
    after: async (afterId, limit) => (await query(gt(F.id, afterId)).orderBy(asc(F.id)).limit(limit)).map(feedbackRow),
  };
}

function alertSource(trx: Transaction, range: ManilaRange, now: Date, scope: AdminScope): CappedSource<AlertReportRow> {
  const A = trackerAlertsTable;
  const query = (extra?: SQL) =>
    trx
      .select({
        id: A.id,
        plate: fleetVehiclesTable.plateNumber,
        kind: A.kind,
        startedAt: A.startedAt,
        endedAt: A.endedAt,
        acknowledgedAt: A.acknowledgedAt,
        acknowledgedByName: acknowledger.fullName,
      })
      .from(A)
      .leftJoin(fleetVehiclesTable, eq(fleetVehiclesTable.id, A.vehicleId))
      .leftJoin(acknowledger, eq(acknowledger.id, A.acknowledgedBy))
      // Overlaps the period: started before its end, not ended before its start.
      .where(
        and(
          lt(A.startedAt, range.endExclusive),
          or(isNull(A.endedAt), gte(A.endedAt, range.start)),
          // Part 14: the vehicle was assigned to one of the town's drivers while the alert ran.
          vehicleScopeCondition(scope, A.vehicleId, { from: A.startedAt, to: A.endedAt }),
          extra,
        ),
      );
  const toRow = (r: AlertSource) => alertRow(r, now);
  return {
    first: async (limit) => (await query().orderBy(asc(A.startedAt), asc(A.id)).limit(limit)).map(toRow),
    after: async (afterId, limit) => (await query(gt(A.id, afterId)).orderBy(asc(A.id)).limit(limit)).map(toRow),
  };
}

/** Part 14: what a municipal admin's safety report covers. */
export const SAFETY_SCOPE_NOTE =
  "The incidents in this file are only SOS of drivers registered in this municipality, no other reports. The ratings are on these drivers' trips and runs, the app feedback is what they sent, and the tracker alerts are of vehicles assigned to them while the alert ran.";

/** `scope` filters every query in SQL (Part 14). */
export async function loadSafetyReport(
  range: ManilaRange,
  now: Date,
  scope: AdminScope,
  database: ReportDatabase = db,
): Promise<SafetyReportData> {
  return database.transaction(async (trx) => {
    const summary = createSafetySummary();
    const incidents = await loadCapped(incidentSource(trx, range, scope), summary.addIncident);
    const trikeRatings = await loadCapped(trikeRatingSource(trx, range, scope), summary.addRating);
    const ejeepRatings = await loadCapped(ejeepRatingSource(trx, range, scope), summary.addRating);
    const feedback = await loadCapped(feedbackSource(trx, range, scope), summary.addFeedback);
    const alerts = await loadCapped(alertSource(trx, range, now, scope), summary.addAlert);
    const ratingTotal = trikeRatings.total + ejeepRatings.total;
    const ratingRows = [...trikeRatings.rows, ...ejeepRatings.rows]
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.reference.localeCompare(b.reference))
      .slice(0, DETAIL_ROW_CAP);
    return {
      period: { from: range.startDate, to: range.endDate },
      incidents,
      ratings: { rows: ratingRows, total: ratingTotal, truncated: ratingTotal > ratingRows.length },
      feedback,
      alerts,
      summary: summary.result(),
    };
  }, REPORT_SNAPSHOT);
}

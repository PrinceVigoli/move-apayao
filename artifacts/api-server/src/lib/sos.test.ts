import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  SOS_AUDIT_THROTTLE_MS,
  SOS_OPEN,
  SOS_REUSE_WINDOW_MS,
  SOS_TRAIL_MAX_POINTS,
  SOS_TRAIL_MIN_SPACING_MS,
  applySosLocation,
  canRaiseSos,
  clampCapture,
  shouldReuseOpenSos,
  shouldWriteLocationAudit,
  sosCreateOutcome,
  sosPushMessage,
  sosPushRecipients,
  sosReportColumns,
  sosTransition,
  trailPointDecision,
} from "./sos";

const NOW = new Date("2026-12-17T08:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

test("SOS_OPEN is open + reviewing, and matches the one-open-SOS index predicate (rule 2)", () => {
  assert.deepEqual([...SOS_OPEN], ["open", "reviewing"]);
  const migration = readFileSync(new URL("../../../../lib/db/drizzle/0020_driver_sos.sql", import.meta.url), "utf8");
  const index = migration.match(/CREATE UNIQUE INDEX "incident_reports_one_open_sos"[^;]*/)?.[0] ?? "";
  assert.ok(index.length > 0, "the partial unique index exists");
  assert.match(index, /\("reporter_id"\)/);
  assert.match(index, /"incident_reports"\."type" = 'sos'/);
  assert.ok(index.includes(`"incident_reports"."status" in (${SOS_OPEN.map((s) => `'${s}'`).join(", ")})`), index);
  assert.match(migration, /CREATE UNIQUE INDEX "incident_reports_sos_request_idx"[^;]*\("reporter_id","client_request_id"\)/);
  assert.match(migration, /CREATE UNIQUE INDEX "incident_location_updates_incident_captured_idx"[^;]*\("incident_id","captured_at"\)/);
});

test("migration 0020: the trail FK is not cascade (C17), acknowledged_by and the run are set null", () => {
  const migration = readFileSync(new URL("../../../../lib/db/drizzle/0020_driver_sos.sql", import.meta.url), "utf8");
  assert.doesNotMatch(migration, /ON DELETE cascade/i, "audit-like trail rows never cascade (C17, rule 23)");
  assert.match(migration, /incident_location_updates_incident_id_incident_reports_id_fk" FOREIGN KEY \("incident_id"\) REFERENCES "public"\."incident_reports"\("id"\) ON DELETE no action/);
  assert.match(migration, /incident_reports_acknowledged_by_users_id_fk"[^;]*ON DELETE set null/);
  assert.match(migration, /incident_reports_fixed_loop_run_id_fixed_loop_runs_id_fk"[^;]*ON DELETE set null/);
  assert.match(migration, /ALTER COLUMN "lat" DROP NOT NULL/);
  assert.match(migration, /ALTER COLUMN "lon" DROP NOT NULL/);
  // Only an SOS may lack a position.
  assert.match(migration, /incident_reports_position_check" CHECK \(\("incident_reports"\."lat" is null\) = \("incident_reports"\."lon" is null\) and \("incident_reports"\."type" = 'sos' or "incident_reports"\."lat" is not null\)\)/);
});

test("shouldReuseOpenSos: an open or reviewing SOS is reused at any age (A8 ruling)", () => {
  assert.equal(shouldReuseOpenSos(null, NOW), false);
  assert.equal(shouldReuseOpenSos({ status: "open", createdAt: ago(60_000) }, NOW), true);
  assert.equal(shouldReuseOpenSos({ status: "open", createdAt: ago(3 * 60 * 60_000) }, NOW), true, "hours old, still open");
  assert.equal(shouldReuseOpenSos({ status: "reviewing", createdAt: ago(24 * 60 * 60_000) }, NOW), true);
});

test("shouldReuseOpenSos: a resolved SOS is reused only inside the 10-minute window", () => {
  assert.equal(SOS_REUSE_WINDOW_MS, 10 * 60_000);
  assert.equal(shouldReuseOpenSos({ status: "resolved", createdAt: ago(SOS_REUSE_WINDOW_MS - 1) }, NOW), true);
  assert.equal(shouldReuseOpenSos({ status: "resolved", createdAt: ago(SOS_REUSE_WINDOW_MS) }, NOW), false);
  assert.equal(shouldReuseOpenSos({ status: "resolved", createdAt: ago(60 * 60_000) }, NOW), false);
});

test("sosCreateOutcome: replay, reuse, or create (A8)", () => {
  const open = { status: "open", createdAt: ago(30 * 60_000) };
  const resolvedRecent = { status: "resolved", createdAt: ago(2 * 60_000) };
  const resolvedOld = { status: "resolved", createdAt: ago(20 * 60_000) };
  // The same sosRequestId seen before: always that incident, whatever its state.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: true, openSos: null, latestSos: resolvedOld, hasRequestId: true, now: NOW }), "replay");
  // An open SOS: reuse at any age, with or without a request id.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: open, latestSos: open, hasRequestId: true, now: NOW }), "reuse");
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: open, latestSos: open, hasRequestId: false, now: NOW }), "reuse");
  // A new request id is a new press: a resolved SOS never swallows it.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: null, latestSos: resolvedRecent, hasRequestId: true, now: NOW }), "create");
  // Without a request id, the 10-minute window stands in for the key.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: null, latestSos: resolvedRecent, hasRequestId: false, now: NOW }), "reuse");
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: null, latestSos: resolvedOld, hasRequestId: false, now: NOW }), "create");
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: null, latestSos: null, hasRequestId: true, now: NOW }), "create");
});

test("canRaiseSos (C16): driver or driver_applicant with a driver profile, nothing else", () => {
  const profile = { approvalStatus: "approved" };
  assert.equal(canRaiseSos({ role: "driver" }, profile), true);
  assert.equal(canRaiseSos({ role: "driver_applicant" }, { approvalStatus: "revoked" }), true, "a revoked driver keeps SOS");
  assert.equal(canRaiseSos({ role: "driver_applicant" }, { approvalStatus: "pending" }), true);
  assert.equal(canRaiseSos({ role: "driver" }, null), false, "no driver profile");
  for (const role of ["passenger", "admin", "superadmin", "municipal_admin", "developer"]) {
    assert.equal(canRaiseSos({ role }, profile), false, role);
  }
});

test("sosPushRecipients: provincial admins always, municipal admins only for the driver's town", () => {
  const admins = [
    { id: "a", role: "admin", municipality: null },
    { id: "s", role: "superadmin", municipality: null },
    { id: "luna", role: "municipal_admin", municipality: "Luna" },
    { id: "pudtol", role: "municipal_admin", municipality: "Pudtol" },
    { id: "d", role: "driver", municipality: null },
    { id: "dev", role: "developer", municipality: null },
  ];
  assert.deepEqual(sosPushRecipients(admins, "Luna"), ["a", "s", "luna"]);
  assert.deepEqual(sosPushRecipients(admins, "Pudtol"), ["a", "s", "pudtol"]);
  assert.deepEqual(sosPushRecipients(admins, null), ["a", "s"], "no town: provincial only");
  assert.deepEqual(sosPushRecipients(admins, "Flora"), ["a", "s"]);
  assert.deepEqual(sosPushRecipients([{ id: "a", role: "admin", municipality: null }, { id: "a", role: "admin", municipality: null }], "Luna"), ["a"], "deduplicated");
});

test("sosPushMessage: Part 17 copy and a deep link to the incident", () => {
  assert.deepEqual(sosPushMessage({ driverName: "Juan Dela Cruz", plate: "ABC 123", incidentId: 42 }), {
    title: "SOS from Juan Dela Cruz",
    body: "ABC 123 · tap to open",
    data: { type: "sos", incidentId: 42 },
    channelId: "rides",
  });
  const fallback = sosPushMessage({ driverName: null, plate: null, incidentId: 7 });
  assert.equal(fallback.title, "SOS from a driver");
  assert.equal(fallback.body, "No plate · tap to open");
});

test("applySosLocation (A9): only a newer capture moves the latest position", () => {
  const empty = { lat: null, lon: null, lastLocationAt: null };
  const first = applySosLocation(empty, { lat: 18.1, lon: 121.1, capturedAt: ago(60_000) });
  assert.deepEqual(first, { moved: true, lat: 18.1, lon: 121.1, lastLocationAt: ago(60_000) });
  const current = { lat: 18.1, lon: 121.1, lastLocationAt: ago(60_000) };
  const older = applySosLocation(current, { lat: 18.0, lon: 121.0, capturedAt: ago(120_000) });
  assert.deepEqual(older, { moved: false, ...current }, "an out-of-order point does not move the latest position");
  const same = applySosLocation(current, { lat: 18.0, lon: 121.0, capturedAt: ago(60_000) });
  assert.equal(same.moved, false, "an equal capture time is not newer");
  const newer = applySosLocation(current, { lat: 18.2, lon: 121.2, capturedAt: ago(30_000) });
  assert.deepEqual(newer, { moved: true, lat: 18.2, lon: 121.2, lastLocationAt: ago(30_000) });
});

test("shouldWriteLocationAudit: at most one sos.location audit row a minute per incident", () => {
  assert.equal(SOS_AUDIT_THROTTLE_MS, 60_000);
  assert.equal(shouldWriteLocationAudit(null, NOW), true);
  assert.equal(shouldWriteLocationAudit(ago(59_999), NOW), false);
  assert.equal(shouldWriteLocationAudit(ago(60_000), NOW), true);
  assert.equal(shouldWriteLocationAudit(ago(5 * 60_000), NOW), true);
});

test("trailPointDecision: spacing and the per-incident cap bound the trail", () => {
  assert.equal(SOS_TRAIL_MIN_SPACING_MS, 10_000);
  assert.equal(SOS_TRAIL_MAX_POINTS, 2_880);
  assert.equal(trailPointDecision({ nearestGapMs: null, count: 0 }), "store");
  assert.equal(trailPointDecision({ nearestGapMs: 30_000, count: 10 }), "store");
  assert.equal(trailPointDecision({ nearestGapMs: SOS_TRAIL_MIN_SPACING_MS, count: 10 }), "store");
  assert.equal(trailPointDecision({ nearestGapMs: SOS_TRAIL_MIN_SPACING_MS - 1, count: 10 }), "too_close");
  assert.equal(trailPointDecision({ nearestGapMs: 0, count: 10 }), "too_close", "the same capture again");
  assert.equal(trailPointDecision({ nearestGapMs: null, count: SOS_TRAIL_MAX_POINTS }), "full");
});

test("clampCapture: a capture in the future (after skew correction) is clamped to server time", () => {
  assert.deepEqual(clampCapture(ago(1_000), NOW), ago(1_000));
  assert.deepEqual(clampCapture(new Date(NOW.getTime() + 5_000), NOW), NOW);
});

test("sosTransition: acknowledge, cancel, resolve and location by state (A9, rule 1)", () => {
  // acknowledge: open -> reviewing only
  assert.equal(sosTransition({ status: "open" }, "acknowledge", { sameActor: false }), "apply");
  assert.equal(sosTransition({ status: "reviewing" }, "acknowledge", { sameActor: true }), "replay");
  assert.equal(sosTransition({ status: "reviewing" }, "acknowledge", { sameActor: false }), "conflict");
  assert.equal(sosTransition({ status: "resolved" }, "acknowledge", { sameActor: true }), "closed");
  // cancel (driver): open | reviewing -> resolved
  assert.equal(sosTransition({ status: "open" }, "cancel", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "reviewing" }, "cancel", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "resolved", cancelledByReporter: true }, "cancel", { sameActor: true }), "replay");
  assert.equal(sosTransition({ status: "resolved", cancelledByReporter: false }, "cancel", { sameActor: true }), "closed");
  // resolve (office): open | reviewing -> resolved
  assert.equal(sosTransition({ status: "open" }, "resolve", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "reviewing" }, "resolve", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "resolved" }, "resolve", { sameActor: true }), "closed");
  // location: appends only while open or reviewing
  assert.equal(sosTransition({ status: "open" }, "location", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "reviewing" }, "location", { sameActor: true }), "apply");
  assert.equal(sosTransition({ status: "resolved" }, "location", { sameActor: true }), "closed");
});

test("sosReportColumns: acknowledged-by, time to acknowledge and cancelled by the driver (safety report)", () => {
  const created = new Date("2026-12-17T08:00:00.000Z");
  assert.deepEqual(
    sosReportColumns({
      createdAt: created,
      acknowledgedAt: new Date("2026-12-17T08:02:30.000Z"),
      acknowledgedByName: "Officer A",
      cancelledByReporter: false,
    }),
    { acknowledgedBy: "Officer A", timeToAcknowledgeSec: 150, cancelledByDriver: false },
  );
  assert.deepEqual(
    sosReportColumns({ createdAt: created, acknowledgedAt: null, acknowledgedByName: null, cancelledByReporter: true }),
    { acknowledgedBy: null, timeToAcknowledgeSec: null, cancelledByDriver: true },
  );
});

test("account deletion closes an open SOS and keeps the trail as evidence (C17, rule 23)", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  assert.match(src, /closeSosForDeletedAccount\(tx,uid,actor\.id\)/);
  assert.doesNotMatch(src, /delete from incident_location_updates/, "the trail is incident evidence");
});

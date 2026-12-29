import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  SOS_AUDIT_THROTTLE_MS,
  SOS_OPEN,
  SOS_POINT_LOOKBACK_MS,
  SOS_PUSH_MAX_PER_WINDOW,
  SOS_PUSH_WINDOW_MS,
  SOS_REDIRECT_GRACE_MS,
  SOS_TRAIL_MAX_POINTS,
  SOS_TRAIL_MIN_SPACING_MS,
  applySosLocation,
  canRaiseSos,
  clampCapture,
  closingIsSaved,
  isOfficeSosRequest,
  isSosLimiterExempt,
  shouldReuseOpenSos,
  shouldWriteLocationAudit,
  sosCreateOutcome,
  sosPointAcceptance,
  sosPushAllowed,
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

test("shouldReuseOpenSos: a resolved SOS is never reused, however recent (I1 ruling)", () => {
  assert.equal(shouldReuseOpenSos({ status: "resolved", createdAt: ago(1_000) }, NOW), false);
  assert.equal(shouldReuseOpenSos({ status: "resolved", createdAt: ago(60 * 60_000) }, NOW), false);
});

test("sosCreateOutcome: replay, reuse, or create (A8, I1)", () => {
  const open = { status: "open", createdAt: ago(30 * 60_000) };
  // The same sosRequestId seen before: always that incident, whatever its state.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: true, openSos: null, now: NOW }), "replay");
  // An open SOS: reuse at any age, with or without a request id.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: open, now: NOW }), "reuse");
  // No open SOS: create, keyed or keyless.
  assert.equal(sosCreateOutcome({ sameRequestIdSeen: false, openSos: null, now: NOW }), "create");
});

test("sosPushAllowed (I3): at most 3 created-SOS pushes per driver per 10 minutes; the first always", () => {
  assert.equal(SOS_PUSH_MAX_PER_WINDOW, 3);
  assert.equal(SOS_PUSH_WINDOW_MS, 10 * 60_000);
  assert.equal(sosPushAllowed(1), true, "the first SOS is never suppressed");
  assert.equal(sosPushAllowed(3), true);
  assert.equal(sosPushAllowed(4), false);
  assert.equal(sosPushAllowed(40), false);
});

test("sosPointAcceptance (I2): redirect grace of 60 s, lookback of 10 min", () => {
  const target = { createdAt: NOW };
  assert.equal(SOS_REDIRECT_GRACE_MS, 60_000);
  assert.equal(SOS_POINT_LOOKBACK_MS, 10 * 60_000);
  // Redirected from a closed id.
  assert.equal(sosPointAcceptance(target, ago(SOS_REDIRECT_GRACE_MS), true), "accept");
  assert.equal(sosPointAcceptance(target, ago(SOS_REDIRECT_GRACE_MS + 1), true), "stale_redirect");
  assert.equal(sosPointAcceptance(target, new Date(NOW.getTime() + 5_000), true), "accept");
  // Posted to its own SOS: a short offline backlog from before the press is kept.
  assert.equal(sosPointAcceptance(target, ago(5 * 60_000), false), "accept");
  assert.equal(sosPointAcceptance(target, ago(SOS_POINT_LOOKBACK_MS), false), "accept");
  assert.equal(sosPointAcceptance(target, ago(SOS_POINT_LOOKBACK_MS + 1), false), "too_old");
});

test("closing an SOS again: the same words or none are as saved, other words are not", () => {
  const saved = { closingResult: "help_came", closingNote: "The police took him home." };
  const sent = { result: "help_came", note: "The police took him home." };
  assert.equal(closingIsSaved(sent, saved), true);
  assert.equal(closingIsSaved(null, saved), true, "a page from before the update sends no words");
  assert.equal(closingIsSaved({ ...sent, note: "She is at home." }, saved), false);
  assert.equal(closingIsSaved({ ...sent, note: null }, saved), false);
  assert.equal(closingIsSaved({ ...sent, result: "other" }, saved), false);
  assert.equal(closingIsSaved(sent, { closingResult: null, closingNote: null }), false);
});

test("isSosLimiterExempt (I4): only SOS raise, cancel and location POSTs skip the per-IP limiter", () => {
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sos"), true);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sos/"), true);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sos/12/cancel"), true);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sos/12/location?x=1"), true);
  assert.equal(isSosLimiterExempt("GET", "/api/drivers/me/sos/active"), false);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sos/12/other"), false);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/sosx"), false);
  assert.equal(isSosLimiterExempt("POST", "/api/admin/sos/12/acknowledge"), false);
  assert.equal(isSosLimiterExempt("POST", "/api/drivers/me/location"), false);
});

test("isOfficeSosRequest: what the office needs to hear an alarm and to answer it, and nothing else", () => {
  const yes = [
    ["GET", "/api/admin/sos/active"],
    ["GET", "/api/admin/sos/12"],
    ["GET", "/api/admin/sos/12/trail?x=1"],
    ["POST", "/api/admin/sos/12/acknowledge"],
    ["PATCH", "/api/incidents/12"],
    ["GET", "/api/admin/emergency-phones"],
    ["GET", "/api/admin/office-phones/"],
  ] as const;
  for (const [method, url] of yes) assert.equal(isOfficeSosRequest(method, url, false), true, `${method} ${url}`);
  const no = [
    ["GET", "/api/incidents"],
    ["PUT", "/api/admin/emergency-phones"],
    ["POST", "/api/admin/sos/test-email"],
    ["GET", "/api/admin/sosx/active"],
    ["GET", "/api/rides/12"],
    ["POST", "/api/drivers/me/sos"],
  ] as const;
  for (const [method, url] of no) assert.equal(isOfficeSosRequest(method, url, true), false, `${method} ${url}`);
  // An office that can't renew its sign-in can't ask for SOS either. A phone renews without the office's cookie.
  assert.equal(isOfficeSosRequest("POST", "/api/auth/refresh", true), true);
  assert.equal(isOfficeSosRequest("POST", "/api/auth/refresh", false), false);
});

test("phones that use up the limit of a shared internet address do not silence the alarm in an office behind it", async (t) => {
  const [{ default: express }, { default: cookieParser }, { generalLimiter, officeSosLimiter }] = await Promise.all([
    import("express"),
    import("cookie-parser"),
    import("./rate-limit"),
  ]);
  const app = express();
  app.use(cookieParser());
  app.use("/api", generalLimiter, officeSosLimiter, (_req, res) => void res.json({}));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const ask = async (path: string, init?: RequestInit) => {
    const res = await fetch(at + path, init);
    await res.arrayBuffer();
    return res.status;
  };
  for (let round = 0; round < 13; round++) await Promise.all(Array.from({ length: 50 }, () => ask("/etrikes/map")));
  assert.equal(await ask("/etrikes/map"), 429);
  assert.equal(await ask("/admin/sos/active"), 200);
  assert.equal(await ask("/auth/refresh", { method: "POST", headers: { cookie: "moveapayao_staff_refresh=x" } }), 200);
  assert.equal(await ask("/auth/refresh", { method: "POST" }), 429);
  // It has a limit too: a page that is stuck in a loop can't ask without end.
  for (let round = 0; round < 13; round++) await Promise.all(Array.from({ length: 50 }, () => ask("/admin/sos/active")));
  assert.equal(await ask("/admin/sos/active"), 429);
});

test("generalLimiter skips the SOS routes (I4)", async () => {
  const { generalLimiter } = await import("./rate-limit");
  const src = readFileSync(new URL("./rate-limit.ts", import.meta.url), "utf8");
  assert.match(src, /generalLimiter = makeLimiter\("general"[^;]*isSosLimiterExempt\(req\.method, req\.originalUrl\)/);
  // A skipped request passes straight through without touching the store.
  let nextCalled = false;
  const req = { method: "POST", originalUrl: "/api/drivers/me/sos", ip: "1.2.3.4", headers: {}, app: { get: () => false } };
  await generalLimiter(req as never, { setHeader() {}, getHeader() {} } as never, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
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
  // M3: the same admin resolving again is a replay; anyone else, or a
  // driver-cancelled SOS, is closed.
  assert.equal(sosTransition({ status: "resolved", cancelledByReporter: false }, "resolve", { sameActor: true }), "replay");
  assert.equal(sosTransition({ status: "resolved", cancelledByReporter: false }, "resolve", { sameActor: false }), "closed");
  assert.equal(sosTransition({ status: "resolved", cancelledByReporter: true }, "resolve", { sameActor: true }), "closed");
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

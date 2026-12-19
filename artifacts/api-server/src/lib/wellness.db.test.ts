import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 13 driver wellness against a real Postgres with the migrated schema
 * (0023). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created, including the global switch row.
 * No PostGIS is needed.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  const createUser = async (role: string, name: string, extra: { municipality?: string } = {}) => {
    const email = `well-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, full_name, municipality) values (${email}, ${role}, ${name}, ${extra.municipality ?? null}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token, email };
  };

  const createDriver = async (name: string, serviceClass = "ejeep") => {
    const user = await createUser("driver", name);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number)
      values (${user.id}, ${serviceClass === "ejeep" ? "e-jeepney" : "e-trike"}, ${serviceClass}, 'approved', 'LIC', 'AB 1234')`);
    return user;
  };

  const count = async (table: string, driverId: string) => {
    const { rows: [row] } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.raw(table)} where driver_id = ${driverId}`,
    );
    return row!.n;
  };

  const audits = async (action: string, actorId: string) => {
    const { rows: [row] } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from audit_logs where action = ${action} and actor_user_id = ${actorId}`,
    );
    return row!.n;
  };

  const cleanup = async () => {
    await db.execute(sql`delete from system_settings where key = 'wellness_monitoring_enabled'`);
    await db.execute(sql`delete from sweeper_runs where name = 'wellness-retention'`);
    await db.execute(sql`delete from wellness_pairings where driver_id is null and created_at > now() - interval '1 hour'`);
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from wellness_summaries where driver_id in (${ids})`);
    await db.execute(sql`delete from wellness_pairings where driver_id in (${ids})`);
    await db.execute(sql`delete from wellness_devices where driver_id in (${ids})`);
    await db.execute(sql`delete from wellness_consents where driver_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, createUser, createDriver, count, audits, cleanup };
}

type Result = { status: number; json: any; headers: Headers };
type Call = (method: string, path: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<Result>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, opts = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text; // e.g. the rate limiter's plain-text 429
    }
    return { status: res.status, json, headers: res.headers };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

const EJEEP = { "x-move-app": "ejeep-driver" };

function summaryBody(minutesAgo = 1, extra: Record<string, unknown> = {}) {
  const end = new Date(Date.now() - minutesAgo * 60_000);
  return {
    windowStart: new Date(end.getTime() - 5 * 60_000).toISOString(),
    windowEnd: end.toISOString(),
    avgBpm: 82.5,
    minBpm: 70,
    maxBpm: 101,
    sampleCount: 60,
    ...extra,
  };
}

/** Consent, online (shift started an hour ago), pair the watch. Returns the device token. */
async function pairedDriver(call: Call, driver: { id: string; token: string }, t: Awaited<ReturnType<typeof setup>>) {
  assert.equal((await call("POST", "/drivers/me/wellness/consent", { token: driver.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP })).status, 200);
  assert.equal((await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: true } })).status, 200);
  await t.db.execute(t.sql`update driver_profiles set shift_started_at = now() - interval '1 hour' where user_id = ${driver.id}`);
  const pairing = await call("POST", "/wellness/pairings");
  assert.equal(pairing.status, 201);
  assert.equal((await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: pairing.json.code }, headers: EJEEP })).status, 200);
  const poll = await call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: { "x-poll-secret": pairing.json.pollSecret } });
  assert.equal(poll.json.status, "linked");
  return poll.json.deviceToken as string;
}

test("off by default: nothing is accepted or shown, and the switch is superadmin-only", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const admin = await t.createUser("admin", "Admin");
    const driver = await t.createDriver("Juan Off");
    await withApi(async (call) => {
      const setting = await call("GET", "/admin/settings/wellness", { token: superadmin.token });
      assert.deepEqual([setting.status, setting.json.enabled], [200, false]);
      assert.equal(setting.headers.get("cache-control"), "no-store");
      assert.equal((await call("GET", "/admin/settings/wellness", { token: admin.token })).status, 403, "no grant yet");
      assert.equal((await call("PUT", "/admin/settings/wellness", { token: admin.token, body: { enabled: true } })).status, 403);

      const consent = await call("POST", "/drivers/me/wellness/consent", { token: driver.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP });
      assert.deepEqual([consent.status, consent.json.code], [409, "WELLNESS_DISABLED"]);
      const pairing = await call("POST", "/wellness/pairings");
      assert.deepEqual([pairing.status, pairing.json.code], [409, "WELLNESS_DISABLED"]);
      const mine = await call("GET", "/drivers/me/wellness", { token: driver.token, headers: EJEEP });
      assert.deepEqual([mine.status, mine.json.enabled, mine.json.summaries], [200, false, []]);
      const list = await call("GET", "/admin/wellness/drivers", { token: superadmin.token });
      assert.deepEqual([list.status, list.json.enabled, list.json.drivers], [200, false, []]);
      assert.equal(await t.audits("wellness.viewed_list", superadmin.id), 0, "nothing shown, nothing audited");
    });
  } finally {
    await t.cleanup();
  }
});

test("full flow: consent, pair, ingest, reads with wellness access, every read audited", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const admin = await t.createUser("admin", "Admin");
    const municipal = await t.createUser("municipal_admin", "Muni", { municipality: "Luna" });
    const driver = await t.createDriver("Juan Dela Cruz");
    const other = await t.createDriver("Pedro Penduko");
    const trike = await t.createDriver("Trike Driver", "etrike");
    await withApi(async (call) => {
      const on = await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      assert.deepEqual([on.status, on.json.enabled, on.json.updatedBy], [200, true, superadmin.id]);
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      assert.equal(await t.audits("settings.wellness_toggled", superadmin.id), 1, "a repeat is not a toggle");

      // Consent: e-jeep only, explicit current version, the trike app is the wrong app.
      assert.equal((await call("POST", "/drivers/me/wellness/consent", { token: trike.token, body: { consentVersion: "2026-12-18" } })).json.code, "WELLNESS_EJEEP_ONLY");
      assert.equal((await call("GET", "/drivers/me/wellness", { token: driver.token, headers: { "x-move-app": "trike-driver" } })).json.code, "WRONG_SERVICE_APP");
      const old = await call("POST", "/drivers/me/wellness/consent", { token: driver.token, body: { consentVersion: "2026-01-01" }, headers: EJEEP });
      assert.deepEqual([old.status, old.json.code], [409, "WELLNESS_CONSENT_OUTDATED"]);
      const badCode = await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: "ABCDEF" }, headers: EJEEP });
      assert.deepEqual([badCode.status, badCode.json.code], [409, "WELLNESS_CONSENT_REQUIRED"]);

      const consent = await call("POST", "/drivers/me/wellness/consent", { token: driver.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP });
      assert.deepEqual([consent.status, consent.json.consent.consented, consent.json.linked], [200, true, false]);
      await call("POST", "/drivers/me/wellness/consent", { token: driver.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP });
      assert.equal(await t.audits("wellness.consented", driver.id), 1, "idempotent");

      // Pairing: pending, link (replay ok, another driver refused), token exactly once.
      const pairing = await call("POST", "/wellness/pairings");
      assert.equal(pairing.status, 201);
      assert.match(pairing.json.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
      const { rows: [stored] } = await t.db.execute<{ code_hash: string; poll_secret_hash: string }>(
        t.sql`select code_hash, poll_secret_hash from wellness_pairings where id = ${pairing.json.pairingId}`,
      );
      assert.ok(stored!.code_hash !== pairing.json.code && stored!.poll_secret_hash !== pairing.json.pollSecret, "hashes only");
      const secret = { "x-poll-secret": pairing.json.pollSecret };
      assert.equal((await call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: secret })).json.status, "pending");
      assert.equal((await call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: { "x-poll-secret": "x".repeat(43) } })).status, 404);

      const typed = pairing.json.code.toLowerCase().replace(/^(...)/, "$1-");
      const link = await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: typed }, headers: EJEEP });
      assert.deepEqual([link.status, link.json.pairingPending, link.json.linked], [200, true, false]);
      assert.equal((await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: pairing.json.code }, headers: EJEEP })).status, 200, "replay");
      await call("POST", "/drivers/me/wellness/consent", { token: other.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP });
      const stolen = await call("POST", "/drivers/me/wellness/link", { token: other.token, body: { code: pairing.json.code }, headers: EJEEP });
      assert.deepEqual([stolen.status, stolen.json.code], [404, "PAIRING_CODE_INVALID"]);

      const issued = await call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: secret });
      assert.equal(issued.json.status, "linked");
      assert.match(issued.json.deviceToken, /^movewell_[A-Za-z0-9_-]{43}$/);
      assert.deepEqual((await call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: secret })).json, { status: "linked_elsewhere_or_used" });
      const device = { authorization: `Device ${issued.json.deviceToken}` };

      // Ingest: offline first, then online.
      const offline = await call("POST", "/wellness/summaries", { body: summaryBody(), headers: device });
      assert.deepEqual([offline.status, offline.json], [202, { stored: false, reason: "offline" }]);
      const online = await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: true } });
      const shiftStartedAt = online.json.profile.shiftStartedAt;
      assert.ok(shiftStartedAt, "availability returns shift_started_at");
      // Window ending before the shift started: offline.
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(1), headers: device })).json.reason, "offline");
      const { rows: [earlier] } = await t.db.execute<{ at: string }>(t.sql`
        update driver_profiles set shift_started_at = now() - interval '2 hours' where user_id = ${driver.id}
        returning to_char(shift_started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
      const again = await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: true } });
      assert.ok(Math.abs(Date.parse(again.json.profile.shiftStartedAt) - Date.parse(earlier!.at)) <= 1, "going online again keeps the shift start");

      const body = summaryBody(1);
      const ok = await call("POST", "/wellness/summaries", { body, headers: device });
      assert.deepEqual([ok.status, ok.json], [201, { stored: true }]);
      assert.equal((await call("POST", "/wellness/summaries", { body, headers: device })).json.reason, "duplicate");
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(1, { maxBpm: 240 }), headers: device })).json.reason, "implausible");
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(-30), headers: device })).json.reason, "implausible", "future");
      // A watch 6 minutes fast is corrected with sentAt (C5).
      const fast = 6 * 60_000;
      const skewed = summaryBody(7);
      const shifted = {
        ...skewed,
        windowStart: new Date(Date.parse(skewed.windowStart) + fast).toISOString(),
        windowEnd: new Date(Date.parse(skewed.windowEnd) + fast).toISOString(),
        sentAt: new Date(Date.now() + fast).toISOString(),
      };
      assert.equal((await call("POST", "/wellness/summaries", { body: shifted, headers: device })).status, 201);
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(), headers: { authorization: `Device movewell_${"A".repeat(43)}` } })).status, 401);
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody() })).status, 401);
      assert.equal(await t.count("wellness_summaries", driver.id), 2);

      // Driver's own view.
      const mine = await call("GET", "/drivers/me/wellness", { token: driver.token, headers: EJEEP });
      assert.deepEqual([mine.json.enabled, mine.json.linked, mine.json.summaries.length, mine.json.pairingPending], [true, true, 2, false]);

      // Admin access: a separate grant, superadmins always, never a municipal admin.
      assert.equal((await call("GET", "/admin/wellness/drivers", { token: admin.token })).status, 403);
      assert.equal((await call("GET", "/admin/wellness/drivers", { token: municipal.token })).status, 403);
      assert.equal((await call("PATCH", `/admin/users/${driver.id}/wellness-access`, { token: superadmin.token, body: { canViewWellness: true } })).status, 409);
      assert.equal((await call("PATCH", `/admin/users/${admin.id}/wellness-access`, { token: admin.token, body: { canViewWellness: true } })).status, 403);
      const grant = await call("PATCH", `/admin/users/${admin.id}/wellness-access`, { token: superadmin.token, body: { canViewWellness: true } });
      assert.deepEqual([grant.status, grant.json.user.canViewWellness], [200, true]);
      assert.equal(await t.audits("user.wellness_access_changed", superadmin.id), 1);
      const users = await call("GET", "/auth/users?limit=100", { token: superadmin.token });
      assert.equal(users.json.users.find((u: { id: string }) => u.id === admin.id).canViewWellness, true);

      const list = await call("GET", "/admin/wellness/drivers", { token: admin.token });
      assert.equal(list.status, 200);
      assert.equal(list.headers.get("cache-control"), "no-store");
      const row = list.json.drivers.find((d: { driverId: string }) => d.driverId === driver.id);
      assert.ok(row, "the consented, online e-jeep driver is listed");
      assert.ok(!list.json.drivers.some((d: { driverId: string }) => d.driverId === other.id), "consented but offline: not listed");
      assert.equal(row.name, "Juan Dela Cruz");
      assert.equal(row.shiftSummaries.length, 2);
      assert.equal(row.latest.maxBpm, 101);
      assert.equal(row.minutesSinceLatest, 0);
      assert.equal(row.drivingTimes.onShiftMinutes, 120);
      assert.equal(row.drivingTimes.sinceLastBreakMinutes, 0, "two idle hours with no runs: on a break");
      assert.equal(await t.audits("wellness.viewed_list", admin.id), 1);
      // M6: the same admin re-reading the same list within 60 s is one audit row.
      assert.equal((await call("GET", "/admin/wellness/drivers", { token: admin.token })).status, 200);
      assert.equal(await t.audits("wellness.viewed_list", admin.id), 1, "repeat within 60 s coalesced");
      await t.db.execute(t.sql`update audit_logs set created_at = now() - interval '61 seconds' where actor_user_id = ${admin.id} and action = 'wellness.viewed_list'`);
      assert.equal((await call("GET", "/admin/wellness/drivers", { token: admin.token })).status, 200);
      assert.equal(await t.audits("wellness.viewed_list", admin.id), 2, "after 60 s it is audited again");

      const history = await call("GET", `/admin/wellness/drivers/${driver.id}/history`, { token: superadmin.token });
      assert.deepEqual([history.status, history.json.summaries.length, history.json.driver.name], [200, 2, "Juan Dela Cruz"]);
      assert.equal(await t.audits("wellness.viewed_driver", superadmin.id), 1);
      assert.equal((await call("GET", `/admin/wellness/drivers/${trike.id}/history`, { token: superadmin.token })).status, 404);

      // Revoking the grant takes effect on the next request.
      await call("PATCH", `/admin/users/${admin.id}/wellness-access`, { token: superadmin.token, body: { canViewWellness: false } });
      assert.equal((await call("GET", "/admin/wellness/drivers", { token: admin.token })).status, 403);

      // Off again: hidden, ingest ignored, consent and watch kept.
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: false } });
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: device })).json.reason, "disabled");
      assert.deepEqual((await call("GET", "/admin/wellness/drivers", { token: superadmin.token })).json.drivers, []);
      const hidden = await call("GET", "/drivers/me/wellness", { token: driver.token, headers: EJEEP });
      assert.deepEqual([hidden.json.enabled, hidden.json.linked, hidden.json.consent.consented, hidden.json.summaries], [false, true, true, []]);
      assert.equal(await t.count("wellness_summaries", driver.id), 2, "kept for the 30-day schedule");

      // Going offline clears the shift start.
      const off = await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: false } });
      assert.equal(off.json.profile.shiftStartedAt, null);
    });
  } finally {
    await t.cleanup();
  }
});

test("withdraw then late ingest → zero summaries; the watch token stops working (A16 c)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Withdraw Driver");
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const token = await pairedDriver(call, driver, t);
      const device = { authorization: `Device ${token}` };
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: device })).status, 201);

      // Deterministic interleaving: an ingest that arrives while a withdrawal
      // holds the consent row waits for it, then sees the withdrawal.
      let blocked: Promise<Result> | undefined;
      await t.db.transaction(async (tx) => {
        await tx.execute(t.sql`select 1 from wellness_consents where driver_id = ${driver.id} for update`);
        blocked = call("POST", "/wellness/summaries", { body: summaryBody(0.4), headers: device });
        await new Promise((r) => setTimeout(r, 400));
        await tx.execute(t.sql`update wellness_consents set withdrawn_at = now() where driver_id = ${driver.id}`);
        await tx.execute(t.sql`delete from wellness_summaries where driver_id = ${driver.id}`);
      });
      const waited = await blocked!;
      assert.deepEqual([waited.status, waited.json], [202, { stored: false, reason: "no_consent" }]);
      assert.equal(await t.count("wellness_summaries", driver.id), 0, "the waiting ingest stored nothing");
      // Consent again to race the real endpoint below.
      await t.db.execute(t.sql`update wellness_consents set withdrawn_at = null where driver_id = ${driver.id}`);

      // Withdraw races a burst of ingests: whatever the interleaving, nothing survives.
      const results = await Promise.all([
        call("DELETE", "/drivers/me/wellness", { token: driver.token, headers: EJEEP }),
        ...[1, 2, 3, 4, 5].map((i) => call("POST", "/wellness/summaries", { body: summaryBody(i * 0.1), headers: device })),
      ]);
      assert.equal(results[0]!.status, 200);
      assert.deepEqual([results[0]!.json.consent.consented, results[0]!.json.linked], [false, false]);
      for (const r of results.slice(1)) assert.ok([201, 202, 401].includes(r.status), String(r.status));

      const late = await call("POST", "/wellness/summaries", { body: summaryBody(0.05), headers: device });
      assert.equal(late.status, 401);
      assert.equal(await t.count("wellness_summaries", driver.id), 0);
      const { rows: [active] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from wellness_devices where driver_id = ${driver.id} and revoked_at is null`,
      );
      assert.equal(active!.n, 0);
      assert.equal(await t.audits("wellness.withdrawn", driver.id), 1);
      // Withdrawing again is fine, from any driver app (M3: a driver moved to
      // trike can still opt out from the Trike app).
      assert.equal((await call("DELETE", "/drivers/me/wellness", { token: driver.token, headers: EJEEP })).status, 200);
      assert.equal(
        (await call("DELETE", "/drivers/me/wellness", { token: driver.token, headers: { "x-move-app": "trike-driver" } })).status,
        200,
      );
    });
  } finally {
    await t.cleanup();
  }
});

test("leftover check: a driver moved to trike sees yes/no from the Trike app, deletes there, then sees no", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const admin = await t.createUser("admin", "Admin");
    const moved = await t.createDriver("Moved Driver");
    const empty = await t.createDriver("Empty Driver", "etrike");
    const withdrawnOnly = await t.createDriver("Withdrawn Driver", "etrike");
    const TRIKE = { "x-move-app": "trike-driver" };
    await withApi(async (call) => {
      const leftover = (driver: { token: string }, headers: Record<string, string> = TRIKE) =>
        call("GET", "/drivers/me/wellness/leftover", { token: driver.token, headers });

      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const token = await pairedDriver(call, moved, t);
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: { authorization: `Device ${token}` } })).status, 201);

      // Reclassed to trike, switch still on: yes, from either app, no figures.
      await t.db.execute(t.sql`update driver_profiles set service_class = 'etrike', vehicle_type = 'e-trike' where user_id = ${moved.id}`);
      const on = await leftover(moved);
      assert.deepEqual([on.status, on.json], [200, { hasData: true }]);
      assert.equal(on.headers.get("cache-control"), "no-store");
      assert.deepEqual((await leftover(moved, EJEEP)).json, { hasData: true });

      // Switch off, and only the summaries remain (consent withdrawn and the
      // watch revoked outside the app): still yes until they are deleted.
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: false } });
      await t.db.execute(t.sql`update wellness_consents set withdrawn_at = now() where driver_id = ${moved.id}`);
      await t.db.execute(t.sql`update wellness_devices set revoked_at = now() where driver_id = ${moved.id}`);
      assert.ok((await t.count("wellness_summaries", moved.id)) > 0);
      assert.deepEqual((await leftover(moved)).json, { hasData: true });

      // Delete from the Trike app: everything goes, and the check says no.
      assert.equal((await call("DELETE", "/drivers/me/wellness", { token: moved.token, headers: TRIKE })).status, 200);
      assert.equal(await t.count("wellness_summaries", moved.id), 0);
      assert.deepEqual((await leftover(moved)).json, { hasData: false });

      // A driver with nothing, and one with only a withdrawn consent: no.
      assert.deepEqual((await leftover(empty)).json, { hasData: false });
      await t.db.execute(t.sql`
        insert into wellness_consents (driver_id, consented_at, withdrawn_at, consent_version)
        values (${withdrawnOnly.id}, now() - interval '2 days', now() - interval '1 day', '2026-12-18')`);
      assert.deepEqual((await leftover(withdrawnOnly)).json, { hasData: false });

      // Drivers only; signed in.
      assert.equal((await call("GET", "/drivers/me/wellness/leftover", { token: admin.token })).status, 403);
      assert.equal((await call("GET", "/drivers/me/wellness/leftover", { headers: TRIKE })).status, 401);
    });
  } finally {
    await t.cleanup();
  }
});

test("hasWellnessLeftover: an active consent, an unrevoked watch, a pending code or a summary each count", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const { hasWellnessLeftover } = await import("./wellness-db");
    const driver = await t.createDriver("Each Kind", "etrike");
    const hex = (c: string) => c.repeat(64);
    assert.equal(await hasWellnessLeftover(driver.id), false);

    await t.db.execute(t.sql`
      insert into wellness_consents (driver_id, consented_at, consent_version) values (${driver.id}, now(), '2026-12-18')`);
    assert.equal(await hasWellnessLeftover(driver.id), true, "active consent");
    await t.db.execute(t.sql`update wellness_consents set withdrawn_at = now() where driver_id = ${driver.id}`);
    assert.equal(await hasWellnessLeftover(driver.id), false, "withdrawn consent");

    const { rows: [device] } = await t.db.execute<{ id: string }>(t.sql`
      insert into wellness_devices (driver_id, token_hash) values (${driver.id}, ${hex("a")}) returning id`);
    assert.equal(await hasWellnessLeftover(driver.id), true, "linked watch");
    await t.db.execute(t.sql`update wellness_devices set revoked_at = now() where id = ${device!.id}`);
    assert.equal(await hasWellnessLeftover(driver.id), false, "revoked watch");

    await t.db.execute(t.sql`
      insert into wellness_pairings (code_hash, poll_secret_hash, expires_at, driver_id, linked_at)
      values (${hex("b")}, ${hex("c")}, now() + interval '5 minutes', ${driver.id}, now())`);
    assert.equal(await hasWellnessLeftover(driver.id), true, "pending code");
    await t.db.execute(t.sql`
      update wellness_pairings set created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes'
      where driver_id = ${driver.id}`);
    assert.equal(await hasWellnessLeftover(driver.id), false, "expired code");

    await t.db.execute(t.sql`
      insert into wellness_summaries (driver_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count)
      values (${driver.id}, now() - interval '10 days 5 minutes', now() - interval '10 days', 80, 70, 90, 60)`);
    assert.equal(await hasWellnessLeftover(driver.id), true, "a summary");
  } finally {
    await t.cleanup();
  }
});

test("one active device per driver; concurrent polls issue the token once (A16 b, d)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Two Watches");
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const first = await pairedDriver(call, driver, t);

      // A second watch: link, then three concurrent polls.
      const pairing = await call("POST", "/wellness/pairings");
      await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: pairing.json.code }, headers: EJEEP });
      const secret = { "x-poll-secret": pairing.json.pollSecret };
      const polls = await Promise.all([1, 2, 3].map(() => call("GET", `/wellness/pairings/${pairing.json.pairingId}`, { headers: secret })));
      const tokens = polls.filter((p) => p.json.status === "linked");
      assert.equal(tokens.length, 1, "exactly one poll gets the token");
      assert.equal(polls.filter((p) => p.json.status === "linked_elsewhere_or_used").length, 2);

      const { rows: [active] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from wellness_devices where driver_id = ${driver.id} and revoked_at is null`,
      );
      assert.equal(active!.n, 1);
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: { authorization: `Device ${first}` } })).status, 401, "the old watch is revoked");
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: { authorization: `Device ${tokens[0]!.json.deviceToken}` } })).status, 201);

      // Two drivers typing the same code at once: one wins.
      const other = await t.createDriver("Racer");
      await call("POST", "/drivers/me/wellness/consent", { token: other.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP });
      const third = await call("POST", "/wellness/pairings");
      const links = await Promise.all(
        [driver, other].map((d) => call("POST", "/drivers/me/wellness/link", { token: d.token, body: { code: third.json.code }, headers: EJEEP })),
      );
      assert.deepEqual(links.map((l) => l.status).sort(), [200, 404]);
    });
  } finally {
    await t.cleanup();
  }
});

test("retention: summaries older than 30 days and expired pairings go, once a day (A18)", { skip }, async () => {
  const t = await setup();
  // The job's sweeper_runs row and lock, and the statistics step it now runs
  // first, are shared with wellness-stats.db.test.ts: never alongside it.
  const { withWellnessStatsLock } = await import("./fixtures/wellness-stats-lock");
  await withWellnessStatsLock(() => retentionTest(t));
});

async function retentionTest(t: Awaited<ReturnType<typeof setup>>): Promise<void> {
  // The statistics step marks the days it processes; remove the marks this test adds.
  const { rows: before } = await t.db.execute<{ d: string }>(t.sql`select manila_date::text as d from wellness_stats_days`);
  try {
    await t.cleanup();
    const driver = await t.createDriver("Old Data");
    await t.db.execute(t.sql`
      insert into wellness_summaries (driver_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count, received_at)
      values (${driver.id}, now() - interval '31 days 5 minutes', now() - interval '31 days', 80, 70, 90, 10, now() - interval '31 days'),
             (${driver.id}, now() - interval '29 days 5 minutes', now() - interval '29 days', 80, 70, 90, 10, now() - interval '29 days')`);
    const { rows: [pairing] } = await t.db.execute<{ id: string }>(t.sql`
      insert into wellness_pairings (code_hash, poll_secret_hash, expires_at, created_at)
      values (${"a".repeat(64)}, ${"b".repeat(64)}, now() - interval '1 minute', now() - interval '11 minutes') returning id`);
    const { runWellnessRetention } = await import("./wellness-db");
    const first = await runWellnessRetention();
    assert.ok(first && first.summaries >= 1 && first.pairings >= 1);
    assert.equal(await t.count("wellness_summaries", driver.id), 1, "the 29-day-old summary stays");
    const { rows: gone } = await t.db.execute(t.sql`select 1 from wellness_pairings where id = ${pairing!.id}`);
    assert.equal(gone.length, 0);
    assert.equal(await runWellnessRetention(), null, "already ran today");
  } finally {
    await t.cleanup();
    const kept = before.map((row) => row.d);
    await t.db.execute(
      kept.length
        ? t.sql`delete from wellness_stats_days where manila_date::text not in (${t.sql.join(kept.map((d) => t.sql`${d}`), t.sql`, `)})`
        : t.sql`delete from wellness_stats_days`,
    );
  }
}

test("account deletion deletes all wellness data (rule 23)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Deleted Driver");
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const token = await pairedDriver(call, driver, t);
      assert.equal((await call("POST", "/wellness/summaries", { body: summaryBody(0.5), headers: { authorization: `Device ${token}` } })).status, 201);
    });
    const { deleteWellnessDataForAccount } = await import("./wellness-db");
    await t.db.transaction((tx) => deleteWellnessDataForAccount(tx, driver.id));
    for (const table of ["wellness_summaries", "wellness_pairings", "wellness_devices", "wellness_consents"]) {
      assert.equal(await t.count(table, driver.id), 0, table);
    }
  } finally {
    await t.cleanup();
  }
});

test("a window that began before the shift is not stored or listed; one starting at the shift start is (gap 1)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Straddle Driver");
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const device = { authorization: `Device ${await pairedDriver(call, driver, t)}` };
      // The shift started 2 minutes ago, on a whole millisecond so JS dates compare exactly.
      const { rows: [shift] } = await t.db.execute<{ at: string }>(t.sql`
        update driver_profiles set shift_started_at = date_trunc('milliseconds', now()) - interval '2 minutes' where user_id = ${driver.id}
        returning to_char(shift_started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`);
      const shiftStart = Date.parse(shift!.at);
      const window = (startOffsetMs: number, endOffsetMs: number) => ({
        ...summaryBody(),
        windowStart: new Date(shiftStart + startOffsetMs).toISOString(),
        windowEnd: new Date(shiftStart + endOffsetMs).toISOString(),
      });

      // Ends inside the shift but holds a minute of pre-shift heart rate: "offline".
      const straddling = await call("POST", "/wellness/summaries", { body: window(-60_000, 60_000), headers: device });
      assert.deepEqual([straddling.status, straddling.json], [202, { stored: false, reason: "offline" }]);
      assert.equal((await call("POST", "/wellness/summaries", { body: window(-1, 60_000), headers: device })).json.reason, "offline", "1 ms early");
      assert.equal(await t.count("wellness_summaries", driver.id), 0);
      // Starting exactly at the shift start is stored.
      const atStart = await call("POST", "/wellness/summaries", { body: window(0, 90_000), headers: device });
      assert.deepEqual([atStart.status, atStart.json], [201, { stored: true }]);

      // A straddling row already in the table (stored under the old rule) is left out of "this shift".
      await t.db.execute(t.sql`
        insert into wellness_summaries (driver_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count)
        values (${driver.id}, ${new Date(shiftStart - 4 * 60_000).toISOString()}::timestamptz, ${new Date(shiftStart + 30_000).toISOString()}::timestamptz, 80, 70, 90, 10)`);
      const list = await call("GET", "/admin/wellness/drivers", { token: superadmin.token });
      const row = list.json.drivers.find((d: { driverId: string }) => d.driverId === driver.id);
      assert.ok(row, "listed");
      assert.deepEqual(
        row.shiftSummaries.map((s: { windowStart: string }) => s.windowStart),
        [new Date(shiftStart).toISOString()],
      );
    });
  } finally {
    await t.cleanup();
  }
});

test("removing a stale wellness grant works on any account, granting stays admins-only; both superadmin writes are rate-limited (gaps 2, 23)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const developer = await t.createUser("developer", "Demoted Admin");
    const driver = await t.createDriver("Stale Grant");
    // Grants left over from before these accounts stopped being admins.
    await t.db.execute(t.sql`update users set can_view_wellness = true where id in (${developer.id}, ${driver.id})`);
    const column = async (id: string) => {
      const { rows: [row] } = await t.db.execute<{ can_view_wellness: boolean }>(t.sql`select can_view_wellness from users where id = ${id}`);
      return row!.can_view_wellness;
    };
    await withApi(async (call) => {
      const path = (id: string) => `/admin/users/${id}/wellness-access`;
      const grant = await call("PATCH", path(developer.id), { token: superadmin.token, body: { canViewWellness: true } });
      assert.deepEqual([grant.status, grant.json.code], [409, "WELLNESS_ACCESS_ADMINS_ONLY"]);
      for (const target of [developer, driver]) {
        const removed = await call("PATCH", path(target.id), { token: superadmin.token, body: { canViewWellness: false } });
        assert.deepEqual([removed.status, removed.json.user.canViewWellness], [200, false]);
        assert.equal(await column(target.id), false);
      }
      assert.equal(await t.audits("user.wellness_access_changed", superadmin.id), 2, "each removal audited");
      assert.equal((await call("PATCH", path(developer.id), { token: superadmin.token, body: { canViewWellness: false } })).status, 200);
      assert.equal(await t.audits("user.wellness_access_changed", superadmin.id), 2, "no change, no audit row");

      // Gap 2: sensitiveActionLimiter, 10 a minute per superadmin, shared by the two writes.
      // Four were used above (the 409 counts too); six more pass, the eleventh is refused.
      for (let i = 0; i < 6; i++) {
        assert.equal((await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: i % 2 === 0 } })).status, 200, `call ${i + 5}`);
      }
      assert.equal((await call("PATCH", path(developer.id), { token: superadmin.token, body: { canViewWellness: false } })).status, 429);
      assert.equal((await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } })).status, 429);
    });
  } finally {
    await t.cleanup();
  }
});

test("pairing expiry, withdrawal before the token is collected, and list audits record whose data was shown (gap 22)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Expiry Driver");
    const lastListAudit = async () => {
      const { rows: [row] } = await t.db.execute<{ metadata: { driverIds: string[]; count: number } }>(t.sql`
        select metadata from audit_logs where actor_user_id = ${superadmin.id} and action = 'wellness.viewed_list'
        order by id desc limit 1`);
      return row!.metadata;
    };
    const activeDevices = async () => {
      const { rows: [row] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from wellness_devices where driver_id = ${driver.id} and revoked_at is null`,
      );
      return row!.n;
    };
    const ids = (list: Result) => list.json.drivers.map((d: { driverId: string }) => d.driverId).sort();
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });

      // The list audit records exactly the driver ids shown, even when none of ours are.
      const before = await call("GET", "/admin/wellness/drivers", { token: superadmin.token });
      assert.equal(before.status, 200);
      assert.ok(!ids(before).includes(driver.id));
      assert.deepEqual(await lastListAudit(), { driverIds: ids(before), count: ids(before).length });

      const consent = { token: driver.token, body: { consentVersion: "2026-12-18" }, headers: EJEEP };
      assert.equal((await call("POST", "/drivers/me/wellness/consent", consent)).status, 200);

      // Expired: the code no longer links and the watch is told to start again.
      const expired = await call("POST", "/wellness/pairings");
      // created_at moves back too: the table checks expires_at > created_at.
      await t.db.execute(
        t.sql`update wellness_pairings set created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute' where id = ${expired.json.pairingId}`,
      );
      const late = await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: expired.json.code }, headers: EJEEP });
      assert.deepEqual([late.status, late.json.code], [404, "PAIRING_CODE_INVALID"]);
      const expiredPoll = await call("GET", `/wellness/pairings/${expired.json.pairingId}`, { headers: { "x-poll-secret": expired.json.pollSecret } });
      assert.deepEqual([expiredPoll.status, expiredPoll.json], [200, { status: "expired" }]);
      const { rows: [unclaimed] } = await t.db.execute<{ driver_id: string | null }>(
        t.sql`select driver_id from wellness_pairings where id = ${expired.json.pairingId}`,
      );
      assert.equal(unclaimed!.driver_id, null, "an expired code is never claimed");

      // Linked, then withdrawn before the watch collected its token: the pairing is gone, no token.
      const withdrawn = await call("POST", "/wellness/pairings");
      const linked = await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: withdrawn.json.code }, headers: EJEEP });
      assert.deepEqual([linked.status, linked.json.pairingPending], [200, true]);
      assert.equal((await call("DELETE", "/drivers/me/wellness", { token: driver.token, headers: EJEEP })).status, 200);
      const afterWithdraw = await call("GET", `/wellness/pairings/${withdrawn.json.pairingId}`, { headers: { "x-poll-secret": withdrawn.json.pollSecret } });
      assert.equal(afterWithdraw.status, 404);
      assert.equal(afterWithdraw.json.deviceToken, undefined);
      assert.equal(await activeDevices(), 0);

      // Linked, then the consent stops being current before collection: no token either.
      assert.equal((await call("POST", "/drivers/me/wellness/consent", consent)).status, 200);
      const outdated = await call("POST", "/wellness/pairings");
      assert.equal((await call("POST", "/drivers/me/wellness/link", { token: driver.token, body: { code: outdated.json.code }, headers: EJEEP })).status, 200);
      await t.db.execute(t.sql`update wellness_consents set consent_version = '2026-01-01' where driver_id = ${driver.id}`);
      const outdatedPoll = await call("GET", `/wellness/pairings/${outdated.json.pairingId}`, { headers: { "x-poll-secret": outdated.json.pollSecret } });
      assert.deepEqual(outdatedPoll.json, { status: "linked_elsewhere_or_used" });
      assert.equal(await activeDevices(), 0);
      await t.db.execute(t.sql`update wellness_consents set consent_version = '2026-12-18' where driver_id = ${driver.id}`);

      // Online and paired: the next list audit names this driver among those shown.
      await pairedDriver(call, driver, t);
      const after = await call("GET", "/admin/wellness/drivers", { token: superadmin.token });
      assert.ok(ids(after).includes(driver.id));
      assert.deepEqual(await lastListAudit(), { driverIds: ids(after), count: ids(after).length });
    });
  } finally {
    await t.cleanup();
  }
});

test("working-day start: kept through an offline break on the same Manila day, reset by the next day's first going-online (Review Focus 1)", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const driver = await t.createDriver("Workday Driver");
    const workday = async () => {
      const { rows: [row] } = await t.db.execute<{ at: string | null; fresh: boolean | null; today: boolean | null }>(t.sql`
        select workday_started_at::text as at,
               workday_started_at >= now() - interval '1 minute' as fresh,
               (workday_started_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date as today
        from driver_profiles where user_id = ${driver.id}`);
      return row!;
    };
    // 00:00 Manila today, as an instant: the same Manila date as now, but clearly not "now".
    const manilaMidnight = t.sql`(date_trunc('day', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila')`;
    await withApi(async (call) => {
      const online = async () => assert.equal((await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: true } })).status, 200);
      const offline = async () => assert.equal((await call("PUT", "/drivers/availability", { token: driver.token, body: { isAvailable: false } })).status, 200);

      assert.equal((await workday()).at, null, "never online");
      await online();
      assert.deepEqual([(await workday()).fresh, (await workday()).today], [true, true], "the first going-online sets it to now");

      // (a) Online earlier today, then offline (a break) and online again: the first start stays.
      await t.db.execute(t.sql`update driver_profiles set workday_started_at = ${manilaMidnight} where user_id = ${driver.id}`);
      const earlier = (await workday()).at;
      await offline();
      assert.equal((await workday()).at, earlier, "going offline keeps it");
      await online();
      assert.equal((await workday()).at, earlier, "going online again the same Manila day keeps it");
      await online();
      assert.equal((await workday()).at, earlier, "a restore or double tap keeps it");

      // (b) Online since 23:30 yesterday (Manila), still online after midnight, then offline and online again.
      await t.db.execute(t.sql`update driver_profiles set workday_started_at = ${manilaMidnight} - interval '30 minutes' where user_id = ${driver.id}`);
      const yesterday = (await workday()).at;
      assert.equal((await workday()).today, false);
      await offline();
      assert.equal((await workday()).at, yesterday, "going offline after midnight keeps it");
      await online();
      const reset = await workday();
      assert.notEqual(reset.at, yesterday);
      assert.deepEqual([reset.fresh, reset.today], [true, true], "the new day's first going-online sets it to now");
    });
  } finally {
    await t.cleanup();
  }
});

test("each stored summary records its hour of the working day: 2 h 10 min in is hour 3; unknown or later start is null", { skip }, async () => {
  const t = await setup();
  try {
    await t.cleanup();
    const superadmin = await t.createUser("superadmin", "Super");
    const driver = await t.createDriver("Hour Driver");
    await withApi(async (call) => {
      await call("PUT", "/admin/settings/wellness", { token: superadmin.token, body: { enabled: true } });
      const device = { authorization: `Device ${await pairedDriver(call, driver, t)}` };
      const hourOf = async (windowStart: string) => {
        const { rows: [row] } = await t.db.execute<{ workday_hour: number | null }>(
          t.sql`select workday_hour from wellness_summaries where driver_id = ${driver.id} and window_start = ${windowStart}::timestamptz`,
        );
        assert.ok(row, `stored ${windowStart}`);
        return row.workday_hour;
      };

      // (c) The window starts 2 h 10 min after the working-day start.
      const third = summaryBody(1);
      await t.db.execute(t.sql`
        update driver_profiles set workday_started_at = ${third.windowStart}::timestamptz - interval '2 hours 10 minutes' where user_id = ${driver.id}`);
      assert.equal((await call("POST", "/wellness/summaries", { body: third, headers: device })).status, 201);
      assert.equal(await hourOf(third.windowStart), 3);

      // No working-day start (a shift from before the column existed): stored, hour unknown.
      await t.db.execute(t.sql`update driver_profiles set workday_started_at = null where user_id = ${driver.id}`);
      const unknown = summaryBody(7);
      assert.equal((await call("POST", "/wellness/summaries", { body: unknown, headers: device })).status, 201);
      assert.equal(await hourOf(unknown.windowStart), null);

      // A working-day start after the window (reset after midnight while the shift start was kept): hour unknown.
      await t.db.execute(t.sql`update driver_profiles set workday_started_at = now() - interval '3 minutes' where user_id = ${driver.id}`);
      const before = summaryBody(13);
      assert.equal((await call("POST", "/wellness/summaries", { body: before, headers: device })).status, 201);
      assert.equal(await hourOf(before.windowStart), null);
    });
  } finally {
    await t.cleanup();
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 17 driver SOS against a real Postgres with the migrated schema
 * (0020). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created. No PostGIS is needed.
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
  const extra = { routes: [] as number[], vehicles: [] as number[], services: [] as number[], runs: [] as number[] };

  const createUser = async (role: string, municipality: string | null = null, name = `SOS ${run}`) => {
    const email = `sos-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality, full_name, phone)
          values (${email}, ${role}, ${municipality}, ${name}, ${`+63${Math.floor(Math.random() * 1e10)}`}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const createDriver = async (
    municipality: string | null = "Luna",
    opts: { role?: string; approval?: string; lat?: number | null; lon?: number | null } = {},
  ) => {
    const user = await createUser(opts.role ?? "driver", null, `Driver ${run}`);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number,
                                   current_lat, current_lon, last_location_at)
      values (${user.id}, 'e-trike', 'etrike', ${opts.approval ?? "approved"}, ${municipality}, 'LIC', 'ABC 123',
              ${opts.lat ?? null}, ${opts.lon ?? null}, ${opts.lat != null ? sql`now() - interval '2 minutes'` : null})`);
    return user;
  };

  const sosRows = async (driverId: string) => {
    const { rows } = await db.execute<{
      id: number; status: string; lat: number | null; lon: number | null; last_location_at: string | null;
      trip_id: number | null; fixed_loop_run_id: number | null; vehicle_plate: string | null; severity: string;
      acknowledged_by: string | null; cancelled_by_reporter: boolean; resolved_by: string | null;
    }>(sql`select id, status, lat, lon, last_location_at::text, trip_id, fixed_loop_run_id, vehicle_plate, severity,
                  acknowledged_by, cancelled_by_reporter, resolved_by
             from incident_reports where reporter_id = ${driverId} and type = 'sos' order by id`);
    return rows;
  };

  const trail = async (incidentId: number) => {
    const { rows } = await db.execute<{ captured_at: string; x: number; y: number }>(
      sql`select captured_at::text, (position)[0] as x, (position)[1] as y from incident_location_updates
           where incident_id = ${incidentId} order by captured_at`,
    );
    return rows;
  };

  const audits = async (driverId: string, action: string) => {
    const { rows: [row] } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from audit_logs where action = ${action} and (actor_user_id = ${driverId} or target_user_id = ${driverId})`,
    );
    return row!.n;
  };

  /** An e-jeep run in `status` driven by `driverId`'s loop vehicle. */
  const createRun = async (driverId: string, status: string) => {
    const { rows: [route] } = await db.execute<{ id: number }>(sql`insert into loop_routes (name) values (${`sos ${run}`}) returning id`);
    extra.routes.push(route!.id);
    const { rows: [vehicle] } = await db.execute<{ id: number }>(
      sql`insert into loop_vehicles (route_id, driver_id, status) values (${route!.id}, ${driverId}, 'on_route') returning id`,
    );
    extra.vehicles.push(vehicle!.id);
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const { rows: [service] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`sos-${run}-${vehicle!.id}`}, ${`SOS ${run}`}, ${vehicle!.id}, 'EJ-7', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    extra.services.push(service!.id);
    const { rows: [jeepRun] } = await db.execute<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at,
                                   stops, status, started_at, driver_id)
      values (${service!.id}, ${vehicle!.id}, 'EJ-7', current_date, 'to_asc', now(), now() + interval '1 hour',
              ${stops}::jsonb, ${status}, now(), ${driverId})
      returning id`);
    extra.runs.push(jeepRun!.id);
    return jeepRun!.id;
  };

  const cleanup = async () => {
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from incident_location_updates where incident_id in (select id from incident_reports where reporter_id in (${ids}))`);
    await db.execute(sql`delete from incident_reports where reporter_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from account_deletion_requests where user_id in (${ids})`);
    if (extra.runs.length) await db.execute(sql`delete from fixed_loop_runs where id in (${sql.join(extra.runs.map((i) => sql`${i}`), sql`, `)})`);
    if (extra.services.length) await db.execute(sql`delete from fixed_loop_services where id in (${sql.join(extra.services.map((i) => sql`${i}`), sql`, `)})`);
    if (extra.vehicles.length) {
      await db.execute(sql`delete from vehicle_driver_assignments where driver_id in (${ids})`);
      await db.execute(sql`delete from loop_vehicles where id in (${sql.join(extra.vehicles.map((i) => sql`${i}`), sql`, `)})`);
    }
    if (extra.routes.length) await db.execute(sql`delete from loop_routes where id in (${sql.join(extra.routes.map((i) => sql`${i}`), sql`, `)})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, run, createUser, createDriver, sosRows, trail, audits, createRun, cleanup };
}

type Call = (
  method: string,
  path: string,
  token: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<{ status: number; json: any }>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

test("idempotent create: concurrent double taps and a retry make one SOS and one sos.raised (A8)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const body = { sosRequestId: randomUUID(), lat: 18.2, lon: 121.1, accuracyM: 8, capturedAt: iso(1_000) };
      const [a, b] = await Promise.all([
        call("POST", "/drivers/me/sos", driver.token, body),
        call("POST", "/drivers/me/sos", driver.token, body),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 201]);
      const created = a.status === 201 ? a : b;
      const other = a.status === 201 ? b : a;
      assert.equal(created.json.outcome, "created");
      assert.equal(other.json.outcome, "replay");
      assert.equal(other.json.sos.id, created.json.sos.id);

      // A second concurrent press with a different id while it is open: reuse, never a 2nd SOS.
      const [c, d] = await Promise.all([
        call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() }),
        call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() }),
      ]);
      assert.equal(c.status, 200);
      assert.equal(d.status, 200);
      assert.equal(c.json.outcome, "reused");

      const rows = await t.sosRows(driver.id);
      assert.equal(rows.length, 1, "one incident");
      assert.equal(rows[0]!.severity, "critical");
      assert.equal(rows[0]!.status, "open");
      assert.equal(rows[0]!.vehicle_plate, "ABC 123");
      assert.equal(await t.audits(driver.id, "sos.raised"), 1, "one raise, so one push wave");
      assert.equal((await t.trail(rows[0]!.id)).length, 1, "the first point is the start of the trail");
    });
  } finally {
    await t.cleanup();
  }
});

test("an open SOS is reused at any age; a keyless raise after a resolve always creates (I1)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const firstKey = randomUUID();
      const first = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: firstKey });
      assert.equal(first.status, 201);
      const id = first.json.sos.id as number;
      await t.db.execute(t.sql`update incident_reports set created_at = now() - interval '3 hours' where id = ${id}`);
      const late = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID(), lat: 18.3, lon: 121.3, capturedAt: iso(0) });
      assert.equal(late.status, 200);
      assert.equal(late.json.outcome, "reused");
      assert.equal(late.json.sos.id, id, "three hours old and still open: reused");
      assert.equal(late.json.sos.lat, 18.3, "the retry's point moved the latest position");

      // Cancelled by the driver; a keyless raise right after is a new SOS.
      assert.equal((await call("POST", `/drivers/me/sos/${id}/cancel`, driver.token, {})).status, 200);
      await t.db.execute(t.sql`update incident_reports set created_at = now() - interval '1 minute' where id = ${id}`);
      const keyless = await call("POST", "/drivers/me/sos", driver.token, {});
      assert.equal(keyless.status, 201);
      assert.equal(keyless.json.outcome, "created");
      assert.notEqual(keyless.json.sos.id, id);
      assert.equal(keyless.json.sos.status, "open");

      // M2: replaying the first (resolved) key names the open SOS too.
      const replay = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: firstKey });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.outcome, "replay");
      assert.equal(replay.json.sos.id, id);
      assert.equal(replay.json.sos.status, "resolved");
      assert.equal(replay.json.currentOpen.id, keyless.json.sos.id);

      // A new request id is a new press even right after a resolve.
      await call("POST", `/drivers/me/sos/${keyless.json.sos.id}/cancel`, driver.token, {});
      const again = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      assert.equal(again.status, 201);
      assert.equal(again.json.currentOpen, undefined, "currentOpen is only on 200 responses");
      assert.equal((await t.sosRows(driver.id)).length, 3);
    });
  } finally {
    await t.cleanup();
  }
});

test("C1: a replayed cancel for SOS A never resolves the newer SOS B", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    await withApi(async (call) => {
      const a = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const aId = a.json.sos.id as number;
      assert.equal((await call("POST", `/drivers/me/sos/${aId}/cancel`, driver.token, {})).status, 200);
      const b = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      assert.equal(b.status, 201);
      const bId = b.json.sos.id as number;

      // The lost-response retry of A's cancel arrives after B was raised.
      const replay = await call("POST", `/drivers/me/sos/${aId}/cancel`, driver.token, {});
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(replay.json.sos.id, aId, "the answer is about A");
      const rows = await t.sosRows(driver.id);
      assert.equal(rows.find((r) => r.id === bId)!.status, "open", "B stays open");
      assert.equal((await call("GET", "/drivers/me/sos/active", driver.token)).json.sos.id, bId);
      assert.equal(await t.audits(driver.id, "sos.cancelled"), 1);

      // The office resolved C; a late cancel for C while D is open: 409, D untouched.
      const resolveB = await call("PATCH", `/incidents/${bId}`, admin.token, { status: "resolved" });
      assert.equal(resolveB.status, 200);
      const d = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const lateCancel = await call("POST", `/drivers/me/sos/${bId}/cancel`, driver.token, {});
      assert.equal(lateCancel.status, 409);
      assert.equal(lateCancel.json.code, "SOS_CLOSED");
      assert.equal(lateCancel.json.sos.id, bId);
      assert.equal((await t.sosRows(driver.id)).find((r) => r.id === d.json.sos.id)!.status, "open", "D stays open");
    });
  } finally {
    await t.cleanup();
  }
});

test("I3: at most 3 pushed SOS per driver per 10 minutes; the rest are created, not pushed, and audited", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver(null, { role: "driver_applicant", approval: "pending" });
    await withApi(async (call) => {
      for (let i = 0; i < 5; i++) {
        const raised = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
        assert.equal(raised.status, 201, `press ${i + 1} always creates`);
        assert.equal((await call("POST", `/drivers/me/sos/${raised.json.sos.id}/cancel`, driver.token, {})).status, 200);
      }
      assert.equal((await t.sosRows(driver.id)).length, 5);
      assert.equal(await t.audits(driver.id, "sos.raised"), 5);
      assert.equal(await t.audits(driver.id, "sos.push_throttled"), 2, "presses 4 and 5 were not pushed");
    });
  } finally {
    await t.cleanup();
  }
});

test("M1: a deactivated or deleted account cannot raise an SOS", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await t.db.execute(t.sql`update users set is_active = false where id = ${driver.id}`);
    const { raiseSos } = await import("./sos-db");
    const result = await raiseSos({ id: driver.id, role: "driver" }, { sosRequestId: randomUUID() }, { app: null });
    assert.equal(result.kind, "inactive");
    assert.equal((await t.sosRows(driver.id)).length, 0);
  } finally {
    await t.cleanup();
  }
});

test("missing coordinates come from the driver profile, or stay null; gates never block an SOS (C16)", { skip }, async () => {
  const t = await setup();
  try {
    const withFix = await t.createDriver("Luna", { lat: 18.05, lon: 121.05 });
    const noFix = await t.createDriver("Luna");
    const revoked = await t.createDriver(null, { role: "driver_applicant", approval: "revoked" });
    const passenger = await t.createUser("passenger");
    await withApi(async (call) => {
      // The wrong app header, no shift, no pre-shift check: still accepted.
      const a = await call("POST", "/drivers/me/sos", withFix.token, { sosRequestId: randomUUID() }, { "x-move-app": "ejeep-driver" });
      assert.equal(a.status, 201, JSON.stringify(a.json));
      assert.equal(a.json.sos.lat, 18.05);
      assert.equal(a.json.sos.lon, 121.05);
      assert.ok(a.json.sos.lastLocationAt);
      const b = await call("POST", "/drivers/me/sos", noFix.token, { sosRequestId: randomUUID(), note: "  help  " });
      assert.equal(b.status, 201);
      assert.equal(b.json.sos.lat, null);
      assert.equal(b.json.sos.lon, null);
      assert.equal((await t.trail(b.json.sos.id)).length, 0);
      // A revoked driver (driver_applicant) with no municipality keeps SOS.
      const c = await call("POST", "/drivers/me/sos", revoked.token, { sosRequestId: randomUUID() });
      assert.equal(c.status, 201);
      // Not a driver: 403.
      assert.equal((await call("POST", "/drivers/me/sos", passenger.token, {})).status, 403);
      // Half a position is a 400.
      assert.equal((await call("POST", "/drivers/me/sos", noFix.token, { lat: 18 })).status, 400);
      // GET active.
      const active = await call("GET", "/drivers/me/sos/active", noFix.token);
      assert.equal(active.json.sos.id, b.json.sos.id);
    });
  } finally {
    await t.cleanup();
  }
});

test("trail: spacing, out-of-order points, skew correction, audit throttle, stale id and closed (A9, C5, C18)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    await withApi(async (call) => {
      const raised = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const id = raised.json.sos.id as number;
      const post = (body: Record<string, unknown>, sosId = id) => call("POST", `/drivers/me/sos/${sosId}/location`, driver.token, body);

      const p1 = await post({ lat: 18.1, lon: 121.1, capturedAt: iso(60_000) });
      assert.equal(p1.status, 200);
      assert.equal(p1.json.stored, true);
      // The same capture again (a retry): no second row.
      assert.equal((await post({ lat: 18.1, lon: 121.1, capturedAt: new Date(Date.parse(p1.json.sos.lastLocationAt)).toISOString() })).json.stored, false);
      // 5 s later: too close for the trail, but newer, so the latest moves.
      const close = await post({ lat: 18.11, lon: 121.11, capturedAt: new Date(Date.parse(p1.json.sos.lastLocationAt) + 5_000).toISOString() });
      assert.equal(close.json.stored, false);
      assert.equal(close.json.sos.lat, 18.11);
      // A late, older point joins the trail but does not move the latest position.
      const old = await post({ lat: 17.9, lon: 120.9, capturedAt: iso(120_000) });
      assert.equal(old.json.stored, true);
      assert.equal(old.json.sos.lat, 18.11);
      // A phone 6 minutes fast: corrected by sentAt, stored, and it is now the latest.
      const fast = 6 * 60_000;
      const skewed = await post({ lat: 18.2, lon: 121.2, capturedAt: new Date(Date.now() + fast - 1_000).toISOString(), sentAt: new Date(Date.now() + fast).toISOString() });
      assert.equal(skewed.json.stored, true);
      assert.equal(skewed.json.sos.lat, 18.2);
      assert.ok(Date.parse(skewed.json.sos.lastLocationAt) <= Date.now(), "not in the future after correction");

      const points = await t.trail(id);
      assert.equal(points.length, 3);
      assert.deepEqual(points.map((p) => p.y), [17.9, 18.1, 18.2], "x = lon, y = lat, by capture time");
      assert.equal(await t.audits(driver.id, "sos.location"), 1, "throttled to one a minute");

      // Closed: 409 SOS_CLOSED; a stale id moves to the driver's new open SOS.
      const cancelled = await call("POST", `/drivers/me/sos/${id}/cancel`, driver.token, { note: "I'm safe now" });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.json.sos.status, "resolved");
      assert.equal(cancelled.json.sos.cancelledByReporter, true);
      const closed = await post({ lat: 18.3, lon: 121.3, capturedAt: iso(0) });
      assert.equal(closed.status, 409);
      assert.equal(closed.json.code, "SOS_CLOSED");
      const second = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const secondId = second.json.sos.id as number;
      // I2: a point captured before B existed, posted with A's id, stays out of B.
      const queued = await post({ lat: 17.5, lon: 120.5, capturedAt: iso(5 * 60_000) }, id);
      assert.equal(queued.status, 409);
      assert.equal(queued.json.code, "SOS_CLOSED");
      assert.equal(queued.json.sos.id, id);
      assert.equal((await t.trail(secondId)).length, 0, "not in B's trail");
      assert.equal((await t.sosRows(driver.id)).find((r) => r.id === secondId)!.lat, null, "B's position not moved");
      // A fresh point with the stale id moves to the open SOS (A8).
      const stale = await post({ lat: 18.4, lon: 121.4, capturedAt: iso(0) }, id);
      assert.equal(stale.status, 200);
      assert.equal(stale.json.sos.id, secondId, "stale id resolved to the open SOS (A8)");
      // I2: a point captured long before its own SOS is ignored.
      const ancient = await post({ lat: 10, lon: 120, capturedAt: iso(3 * 60 * 60_000) }, secondId);
      assert.equal(ancient.status, 200);
      assert.equal(ancient.json.stored, false);
      assert.equal((await t.trail(secondId)).length, 1);
      // Someone else's or a missing id with no open SOS: 404.
      const other = await t.createDriver();
      const foreign = await call("POST", `/drivers/me/sos/${id}/location`, other.token, { lat: 1, lon: 1, capturedAt: iso(0) });
      assert.equal(foreign.status, 404);
      assert.equal(foreign.json.code, "SOS_NOT_FOUND");
    });
  } finally {
    await t.cleanup();
  }
});

test("cancel is idempotent; after the office resolves it the driver gets 409 SOS_CLOSED", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    await withApi(async (call) => {
      const a = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const id = a.json.sos.id as number;
      assert.equal((await call("POST", `/drivers/me/sos/${id}/cancel`, driver.token, {})).status, 200);
      const replay = await call("POST", `/drivers/me/sos/${id}/cancel`, driver.token, {});
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(await t.audits(driver.id, "sos.cancelled"), 1);
      assert.equal((await call("GET", "/drivers/me/sos/active", driver.token)).json.sos, null);

      const b = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID() });
      const resolved = await call("PATCH", `/incidents/${b.json.sos.id}`, admin.token, { status: "resolved" });
      assert.equal(resolved.status, 200);
      assert.equal(resolved.json.report.status, "resolved");
      // M3: the same admin resolving again is a 200 replay.
      const again = await call("PATCH", `/incidents/${b.json.sos.id}`, admin.token, { status: "resolved" });
      assert.equal(again.status, 200, JSON.stringify(again.json));
      const late = await call("POST", `/drivers/me/sos/${b.json.sos.id}/cancel`, driver.token, {});
      assert.equal(late.status, 409);
      assert.equal(late.json.code, "SOS_CLOSED");
      // A resolved SOS never reopens through the PATCH.
      const reopen = await call("PATCH", `/incidents/${b.json.sos.id}`, admin.token, { status: "reviewing" });
      assert.equal(reopen.status, 409);
      assert.equal(reopen.json.code, "SOS_CLOSED");
      assert.equal(await t.audits(driver.id, "sos.resolved"), 1);
    });
  } finally {
    await t.cleanup();
  }
});

test("scoping matrix: province sees all, a municipal admin only their town; acknowledge rules (Part 14, A9)", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createDriver("Luna", { lat: 18.1, lon: 121.1 });
    const pudtol = await t.createDriver("Pudtol");
    const noTown = await t.createDriver(null);
    const admin = await t.createUser("admin");
    const admin2 = await t.createUser("superadmin");
    const lunaAdmin = await t.createUser("municipal_admin", "Luna");
    await withApi(async (call) => {
      const ids: Record<string, number> = {};
      for (const [name, d] of [["luna", luna], ["pudtol", pudtol], ["none", noTown]] as const) {
        ids[name] = (await call("POST", "/drivers/me/sos", d.token, { sosRequestId: randomUUID() })).json.sos.id;
      }
      const mine = (items: Array<{ id: number }>) => items.map((i) => i.id).filter((id) => Object.values(ids).includes(id)).sort();

      const all = await call("GET", "/admin/sos/active", admin.token);
      assert.equal(all.status, 200);
      assert.deepEqual(mine(all.json.items), Object.values(ids).sort());
      const lunaView = await call("GET", "/admin/sos/active", lunaAdmin.token);
      assert.deepEqual(mine(lunaView.json.items), [ids.luna]);
      const item = lunaView.json.items.find((i: { id: number }) => i.id === ids.luna);
      assert.equal(item.driver.name, `Driver ${t.run}`);
      assert.ok(item.driver.phone);
      assert.equal(item.plate, "ABC 123");
      assert.equal(item.latestLocation.lat, 18.1, "positions for the SOS scope");
      const text = JSON.stringify(all.json);
      for (const secret of ["passwordHash", "password_hash", "email", "licenseNumber", "clientRequestId"]) {
        assert.ok(!text.includes(secret), `no ${secret} in the admin list`);
      }

      // Out of scope is 404 for detail, trail and acknowledge.
      assert.equal((await call("GET", `/admin/sos/${ids.pudtol}`, lunaAdmin.token)).status, 404);
      assert.equal((await call("GET", `/admin/sos/${ids.none}/trail`, lunaAdmin.token)).status, 404);
      assert.equal((await call("POST", `/admin/sos/${ids.pudtol}/acknowledge`, lunaAdmin.token)).status, 404);
      assert.equal((await call("GET", `/admin/sos/${ids.luna}/trail`, lunaAdmin.token)).json.points.length, 1);

      // Acknowledge: municipal admin in scope; same admin again = replay; another admin = 409.
      const ack = await call("POST", `/admin/sos/${ids.luna}/acknowledge`, lunaAdmin.token);
      assert.equal(ack.status, 200);
      assert.equal(ack.json.sos.status, "reviewing");
      assert.equal(ack.json.sos.acknowledgedBy.id, lunaAdmin.id);
      assert.equal((await call("POST", `/admin/sos/${ids.luna}/acknowledge`, lunaAdmin.token)).json.idempotentReplay, true);
      const second = await call("POST", `/admin/sos/${ids.luna}/acknowledge`, admin2.token);
      assert.equal(second.status, 409);
      assert.equal(second.json.code, "SOS_ALREADY_ACKNOWLEDGED");
      const { rows: [audit] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from audit_logs where action = 'sos.acknowledged' and actor_user_id = ${lunaAdmin.id} and metadata->>'scope' = 'municipality:Luna'`,
      );
      assert.equal(audit!.n, 1);
      // Driver still sees it as open-for-sending, acknowledged.
      const driverView = await call("GET", "/drivers/me/sos/active", luna.token);
      assert.equal(driverView.json.sos.status, "reviewing");
      assert.equal(driverView.json.sos.acknowledged, true);

      // Resolving stays provincial: a municipal admin is refused the PATCH.
      assert.equal((await call("PATCH", `/incidents/${ids.luna}`, lunaAdmin.token, { status: "resolved" })).status, 403);
      assert.equal((await call("PATCH", `/incidents/${ids.luna}`, admin.token, { status: "resolved" })).status, 200);
      const ackClosed = await call("POST", `/admin/sos/${ids.luna}/acknowledge`, admin.token);
      assert.equal(ackClosed.status, 409);
      assert.equal(ackClosed.json.code, "SOS_CLOSED");
      // Drivers and passengers never reach the admin list.
      assert.equal((await call("GET", "/admin/sos/active", luna.token)).status, 403);
      // The incident list filters by type.
      const listed = await call("GET", "/incidents?type=sos&limit=100", admin.token);
      assert.equal(listed.status, 200);
      assert.ok(listed.json.reports.every((r: { type: string }) => r.type === "sos"));
      assert.equal((await call("GET", "/incidents?type=nope", admin.token)).status, 400);
    });
  } finally {
    await t.cleanup();
  }
});

test("an SOS during an active trip or e-jeep run is linked and leaves the work unchanged (rule 13)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const passenger = await t.createUser("passenger");
    const jeepDriver = await t.createDriver("Luna");
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true, is_available = false where user_id = ${driver.id}`);
    const { rows: [trip] } = await t.db.execute<{ id: number }>(t.sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, matched_at, accepted_at, started_at)
      values (${passenger.id}, ${driver.id}, 18.2, 121.1, 18.21, 121.1, 'in_progress', now(), now(), now()) returning id`);
    const runId = await t.createRun(jeepDriver.id, "on_route");
    const snapshot = async () => {
      const { rows: [row] } = await t.db.execute(t.sql`
        select t.status, t.driver_id, t.cancelled_at, t.completed_at, p.is_on_shift, p.is_available
          from trips t join driver_profiles p on p.user_id = t.driver_id where t.id = ${trip!.id}`);
      return row;
    };
    const runState = async () => {
      const { rows: [row] } = await t.db.execute(t.sql`select status, current_stop_index, ended_at from fixed_loop_runs where id = ${runId}`);
      return row;
    };
    const before = await snapshot();
    const runBefore = await runState();
    await withApi(async (call) => {
      const sos = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID(), lat: 18.2, lon: 121.1 });
      assert.equal(sos.status, 201);
      assert.equal(sos.json.sos.tripId, trip!.id);
      await call("POST", `/drivers/me/sos/${sos.json.sos.id}/location`, driver.token, { lat: 18.21, lon: 121.1, capturedAt: iso(0) });
      await call("POST", `/drivers/me/sos/${sos.json.sos.id}/cancel`, driver.token, {});

      const jeep = await call("POST", "/drivers/me/sos", jeepDriver.token, { sosRequestId: randomUUID() });
      assert.equal(jeep.status, 201);
      assert.equal(jeep.json.sos.fixedLoopRunId, runId);
      assert.equal((await t.sosRows(jeepDriver.id))[0]!.vehicle_plate, "ABC 123");
    });
    assert.deepEqual(await snapshot(), before, "the trip and the driver's shift are untouched");
    assert.deepEqual(await runState(), runBefore, "the run is untouched");
  } finally {
    await t.cleanup();
  }
});

test("account deletion closes the open SOS as resolved and keeps the trail (C17)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    await withApi(async (call) => {
      const sos = await call("POST", "/drivers/me/sos", driver.token, { sosRequestId: randomUUID(), lat: 18.2, lon: 121.1, capturedAt: iso(60_000) });
      const id = sos.json.sos.id as number;
      await call("POST", `/drivers/me/sos/${id}/location`, driver.token, { lat: 18.21, lon: 121.11, capturedAt: iso(0) });
      const { rows: [request] } = await t.db.execute<{ id: string }>(
        t.sql`insert into account_deletion_requests (user_id) values (${driver.id}) returning id`,
      );
      const done = await call("PATCH", `/account-deletion/requests/${request!.id}`, admin.token, {
        action: "complete",
        confirmDeletion: true,
        retentionReason: "SOS incidents are kept as safety evidence for the office.",
        retentionUntil: new Date(Date.now() + 86_400_000 * 365).toISOString(),
      });
      assert.equal(done.status, 200, JSON.stringify(done.json));
      const [row] = await t.sosRows(driver.id);
      assert.equal(row!.status, "resolved");
      assert.equal(row!.resolved_by, admin.id);
      assert.equal(row!.cancelled_by_reporter, false);
      assert.equal((await t.trail(id)).length, 2, "the trail is kept as evidence");
      const { rows: [audit] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from audit_logs where action = 'sos.resolved' and metadata->>'reason' = 'account_deleted' and target_user_id = ${driver.id}`,
      );
      assert.equal(audit!.n, 1);
      // The deleted account can no longer post (401: inactive).
      assert.equal((await call("POST", `/drivers/me/sos/${id}/location`, driver.token, { lat: 1, lon: 1, capturedAt: iso(0) })).status, 401);
    });
  } finally {
    await t.cleanup();
  }
});

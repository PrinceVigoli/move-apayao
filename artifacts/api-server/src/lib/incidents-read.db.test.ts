import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * GET /incidents and GET /incidents/:id for a municipal admin, against a real
 * Postgres with the migrated schema. Skipped unless TEST_DATABASE_URL points
 * at a disposable database. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const userIds: string[] = [];
  const run = randomUUID().slice(0, 8);

  const createUser = async (role: string, municipality: string | null = null) => {
    const email = `inc-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality, full_name, phone)
          values (${email}, ${role}, ${municipality}, ${`Inc ${run}`}, ${`+63${Math.floor(Math.random() * 1e10)}`}) returning id`,
    );
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };

  /** A driver whose profile municipality is `municipality` (null: none), or no profile at all. */
  const createDriver = async (municipality: string | null, withProfile = true) => {
    const user = await createUser("driver");
    if (withProfile) {
      await db.execute(sql`
        insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
        values (${user.id}, 'e-trike', 'etrike', 'approved', ${municipality}, 'LIC', 'ABC 123')`);
    }
    return user;
  };

  const createIncident = async (reporterId: string, type: string, ageMinutes = 0) => {
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into incident_reports (reporter_id, type, lat, lon, severity, status, created_at)
      values (${reporterId}, ${type}, 18.2, 121.1, 'high', 'open', now() - (${ageMinutes} * interval '1 minute'))
      returning id`);
    return row!.id;
  };

  const cleanup = async () => {
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from incident_reports where reporter_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, createUser, createDriver, createIncident, cleanup };
}

type Call = (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any }>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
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

test("a municipal admin lists and opens only their own town's SOS; province and users unchanged", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createDriver("Luna");
    const lunaTwo = await t.createDriver("Luna");
    const pudtol = await t.createDriver("Pudtol");
    const noTown = await t.createDriver(null);
    const noProfile = await t.createDriver(null, false);
    const lunaAdmin = await t.createUser("municipal_admin", "Luna");
    // No municipal admin without a town: users_municipal_admin_municipality_check forbids that row.
    // The null-town scope stays covered by admin-scope.test.ts.
    const admin = await t.createUser("admin");
    const passenger = await t.createUser("passenger");

    const sosLuna = await t.createIncident(luna.id, "sos", 1);
    const sosLunaOld = await t.createIncident(lunaTwo.id, "sos", 120);
    const sosPudtol = await t.createIncident(pudtol.id, "sos", 2);
    const sosNoTown = await t.createIncident(noTown.id, "sos", 3);
    const sosNoProfile = await t.createIncident(noProfile.id, "sos", 4);
    const floodLuna = await t.createIncident(luna.id, "flood", 5);
    const accidentLuna = await t.createIncident(lunaTwo.id, "accident", 6);
    // A report the municipal admin raised themselves is not in their view.
    const ownReport = await t.createIncident(lunaAdmin.id, "fleet_issue", 7);
    const passengerReport = await t.createIncident(passenger.id, "safety_report", 8);

    const all = [sosLuna, sosLunaOld, sosPudtol, sosNoTown, sosNoProfile, floodLuna, accidentLuna, ownReport, passengerReport];
    const mine = (items: Array<{ id: number }>) => items.map((i) => i.id).filter((id) => all.includes(id));

    await withApi(async (call) => {
      // Newest first, in-town SOS only (past SOS included).
      const town = await call("GET", "/incidents?limit=100", lunaAdmin.token);
      assert.equal(town.status, 200);
      assert.deepEqual(mine(town.json.reports), [sosLuna, sosLunaOld]);
      assert.ok(town.json.reports.every((r: { type: string }) => r.type === "sos"));
      assert.deepEqual(mine((await call("GET", "/incidents?type=sos&limit=100", lunaAdmin.token)).json.reports), [sosLuna, sosLunaOld]);

      // Any other type: an empty list, never that type.
      for (const type of ["flood", "accident", "fleet_issue", "safety_report", "chat_report"]) {
        const other = await call("GET", `/incidents?type=${type}&limit=100`, lunaAdmin.token);
        assert.equal(other.status, 200, type);
        assert.deepEqual(other.json.reports, [], type);
      }

      // Pagination as before.
      const page = await call("GET", "/incidents?limit=1&offset=1", lunaAdmin.token);
      assert.equal(page.json.limit, 1);
      assert.equal(page.json.offset, 1);
      assert.equal(page.json.reports.length <= 1, true);

      // Query params can't widen it.
      for (const q of ["municipality=Pudtol", "scope=province", "reporterId=" + pudtol.id]) {
        const widened = await call("GET", `/incidents?type=sos&limit=100&${q}`, lunaAdmin.token);
        assert.deepEqual(mine(widened.json.reports), [sosLuna, sosLunaOld], q);
      }

      // Detail: in town 200; out of town, no town, no profile, non-SOS and own report all 404.
      assert.equal((await call("GET", `/incidents/${sosLuna}`, lunaAdmin.token)).status, 200);
      for (const id of [sosPudtol, sosNoTown, sosNoProfile, floodLuna, accidentLuna, ownReport, passengerReport]) {
        assert.equal((await call("GET", `/incidents/${id}`, lunaAdmin.token)).status, 404, String(id));
      }

      // Resolving stays provincial.
      assert.equal((await call("PATCH", `/incidents/${sosLuna}`, lunaAdmin.token, { status: "resolved" })).status, 403);

      // The list and each detail view are audited (the list at most once per 10 minutes).
      const { rows: [audit] } = await t.db.execute<{ n: number }>(
        t.sql`select count(*)::int as n from audit_logs
               where actor_user_id = ${lunaAdmin.id} and action = 'municipal_admin.viewed_drivers' and metadata->>'list' = 'incidents'`,
      );
      assert.equal(audit!.n, 1);

      // Province: everything, unchanged.
      const province = await call("GET", "/incidents?limit=100", admin.token);
      assert.deepEqual(mine(province.json.reports).sort(), [...all].sort());
      // An ordinary user: only their own reports; someone else's is 403.
      assert.deepEqual(mine((await call("GET", "/incidents?limit=100", passenger.token)).json.reports), [passengerReport]);
      assert.equal((await call("GET", `/incidents/${sosLuna}`, passenger.token)).status, 403);
    });
  } finally {
    await t.cleanup();
  }
});

test("a municipal admin asks for one status: only those SOS, and still no other town's", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createDriver("Luna");
    const lunaTwo = await t.createDriver("Luna");
    const pudtol = await t.createDriver("Pudtol");
    const lunaAdmin = await t.createUser("municipal_admin", "Luna");
    const open = await t.createIncident(luna.id, "sos", 5);
    const closed = await t.createIncident(lunaTwo.id, "sos", 1);
    const others = [await t.createIncident(pudtol.id, "sos", 1), await t.createIncident(luna.id, "flood", 1)];
    await t.db.execute(t.sql`update incident_reports set status = 'resolved', resolved_at = now() where id = ${closed}`);

    await withApi(async (call) => {
      for (const [query, expected] of [
        ["status=open", [open]],
        ["status=open&type=sos", [open]],
        ["status=resolved", [closed]],
        ["status=reviewing", []],
        ["withoutSos=false", [closed, open]],
      ] as const) {
        const { status, json } = await call("GET", `/incidents?${query}&limit=100`, lunaAdmin.token);
        assert.equal(status, 200, query);
        const got = json.reports.map((r: { id: number }) => r.id);
        assert.deepEqual(got.filter((id: number) => [open, closed, ...others].includes(id)), expected, query);
      }
      // Without its SOS a town has nothing here.
      const { status, json } = await call("GET", "/incidents?withoutSos=true&limit=100", lunaAdmin.token);
      assert.deepEqual([status, json.reports], [200, []]);
    });
  } finally {
    await t.cleanup();
  }
});

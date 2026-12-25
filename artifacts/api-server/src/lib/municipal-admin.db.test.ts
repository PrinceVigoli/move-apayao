import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { watchPushes } from "./push-test-kit";

/**
 * Part 14 municipal admin against a real Postgres with the migrated schema
 * (0018). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created.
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
  const emails: string[] = [];

  const createUser = async (role: string, municipality: string | null = null) => {
    const email = `muni-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality) values (${email}, ${role}, ${municipality}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  /** An applicant (pending) or an approved driver in `municipality` (null allowed). */
  const createDriver = async (municipality: string | null, status: "pending" | "approved" = "pending") => {
    const user = await createUser(status === "approved" ? "driver" : "driver_applicant");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, 'e-trike', 'etrike', ${status}, ${municipality}, 'LIC', 'PLATE')`);
    return user;
  };

  const profile = async (userId: string) => {
    const { rows: [row] } = await db.execute<{ approval_status: string; municipality: string | null; role: string }>(
      sql`select p.approval_status, p.municipality, u.role from driver_profiles p join users u on u.id = p.user_id where p.user_id = ${userId}`,
    );
    return row!;
  };

  const audits = async (targetUserId: string) => {
    const { rows } = await db.execute<{ id: number; action: string; actor_user_id: string; metadata: any }>(
      sql`select id::int as id, action, actor_user_id, metadata from audit_logs where target_user_id = ${targetUserId} order by id`,
    );
    return rows;
  };

  const cleanup = async () => {
    if (emails.length) {
      const extra = sql.join(emails.map((e) => sql`${e}`), sql`, `);
      const { rows } = await db.execute<{ id: string }>(sql`select id from users where email in (${extra})`);
      userIds.push(...rows.map((r) => r.id));
    }
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from subscriptions where user_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, run, createUser, createDriver, profile, audits, emails, cleanup };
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

test("the push after an approval names the app the driver signs in to", { skip }, async () => {
  const t = await setup();
  const phones = await watchPushes();
  try {
    const admin = await t.createUser("admin");
    await withApi(async (call) => {
      for (const [serviceClass, app] of [["ejeep", "MOVE LGU Driver"], ["etrike", "MOVE LGU Driver"], ["ctrike", "MOVE C-trike Driver"]] as const) {
        const driver = await t.createDriver("Luna");
        await t.db.execute(t.sql`update driver_profiles set service_class = ${serviceClass} where user_id = ${driver.id}`);
        const to = await phones.phoneOf(driver.id);
        assert.equal((await call("PATCH", `/admin/drivers/${driver.id}/approval`, admin.token, { status: "approved" })).status, 200);
        assert.deepEqual((await phones.next(1)).map((push) => [push.to, push.title, push.body]),
          [[to, "Driver application approved", `You can now sign in to the ${app} app.`]], serviceClass);
      }
    });
  } finally {
    phones.stop();
    await t.cleanup();
  }
});

test("a municipal admin can't see or approve another municipality's driver", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createUser("municipal_admin", "Luna");
    const province = await t.createUser("admin");
    const ownDriver = await t.createDriver("Luna");
    const otherDriver = await t.createDriver("Pudtol");
    const noTownDriver = await t.createDriver(null);
    const approvedOther = await t.createDriver("Pudtol", "approved");
    const created = new Set([ownDriver.id, otherDriver.id, noTownDriver.id, approvedOther.id]);

    await withApi(async (call) => {
      // List: only Luna's drivers.
      const list = await call("GET", "/admin/drivers/applications", luna.token);
      assert.equal(list.status, 200);
      const seen = list.json.applications.filter((a: any) => created.has(a.userId)).map((a: any) => a.userId);
      assert.deepEqual(seen, [ownDriver.id]);
      assert.ok(list.json.applications.every((a: any) => a.municipality === "Luna"), "no other town leaks");
      const all = await call("GET", "/admin/drivers/applications", province.token);
      assert.equal(all.json.applications.filter((a: any) => created.has(a.userId)).length, 4);

      // Detail: other towns and no-town drivers are 404, not 403.
      assert.equal((await call("GET", `/admin/drivers/${otherDriver.id}`, luna.token)).status, 404);
      assert.equal((await call("GET", `/admin/drivers/${noTownDriver.id}`, luna.token)).status, 404);
      const own = await call("GET", `/admin/drivers/${ownDriver.id}`, luna.token);
      assert.equal(own.status, 200);
      assert.equal(own.json.driver.municipality, "Luna");
      assert.deepEqual(own.json.ratings, { count: 0, average: null });
      assert.equal((await call("GET", `/admin/drivers/${otherDriver.id}`, province.token)).status, 200);

      // Approval: out of scope is 404 and changes nothing.
      for (const target of [otherDriver, noTownDriver]) {
        const res = await call("PATCH", `/admin/drivers/${target.id}/approval`, luna.token, { status: "approved" });
        assert.equal(res.status, 404);
        assert.equal((await t.profile(target.id)).approval_status, "pending");
      }
      const revokeOther = await call("PATCH", `/admin/drivers/${approvedOther.id}/approval`, luna.token, {
        status: "revoked",
        reason: "Testing an out-of-scope revoke",
      });
      assert.equal(revokeOther.status, 404);
      assert.equal((await t.profile(approvedOther.id)).approval_status, "approved");

      // I1: a real password hash must never reach a municipal admin. Since the
      // owner's 2026-12-17 ruling ("Allow map positions") the in-scope
      // driver's live position does (it used to be nulled).
      await t.db.execute(t.sql`update users set password_hash = 'scrypt$secret-hash' where id = ${ownDriver.id}`);
      await t.db.execute(t.sql`
        update driver_profiles set current_lat = 18.1, current_lon = 121.2, last_location_at = now() where user_id = ${ownDriver.id}`);
      const approve = await call("PATCH", `/admin/drivers/${ownDriver.id}/approval`, luna.token, { status: "approved" });
      assert.equal(approve.status, 200);
      assert.equal("passwordHash" in approve.json.user, false, "no password hash in the approval response");
      assert.equal(JSON.stringify(approve.json).includes("secret-hash"), false);
      assert.equal(approve.json.user.role, "driver");
      assert.deepEqual([approve.json.profile.currentLat, approve.json.profile.currentLon], [18.1, 121.2]);
      assert.equal("lastLocationAt" in approve.json.profile, false);
      assert.equal(approve.json.profile.municipality, "Luna");
      const after = await t.profile(ownDriver.id);
      assert.deepEqual([after.approval_status, after.role], ["approved", "driver"]);
      const approvalAudit = (await t.audits(ownDriver.id)).find((a) => a.action === "driver.application.approved");
      assert.equal(approvalAudit?.metadata.scope, "municipality:Luna");
      // A provincial revoke returns the position, still never the hash; then reinstate.
      const revoked = await call("PATCH", `/admin/drivers/${ownDriver.id}/approval`, province.token, {
        status: "revoked",
        reason: "Provincial check of the response",
      });
      assert.equal(revoked.status, 200);
      assert.equal(JSON.stringify(revoked.json).includes("secret-hash"), false);
      assert.deepEqual([revoked.json.profile.currentLat, revoked.json.profile.currentLon], [18.1, 121.2]);
      const revokeAudit = (await t.audits(ownDriver.id)).find((a) => a.action === "driver.access.revoked");
      assert.equal(revokeAudit?.metadata.scope, "province");
      assert.equal((await call("PATCH", `/admin/drivers/${ownDriver.id}/approval`, luna.token, { status: "approved" })).status, 200);

      // Live list (the fleet map): only Luna, now WITH positions (owner
      // ruling 2026-12-17); other towns and no-town drivers never appear.
      await t.db.execute(t.sql`
        update driver_profiles set current_lat = 18.4, current_lon = 121.5, last_location_at = now() where user_id = ${approvedOther.id}`);
      const approvedNoTown = await t.createDriver(null, "approved");
      await t.db.execute(t.sql`
        update driver_profiles set current_lat = 18.5, current_lon = 121.6, last_location_at = now() where user_id = ${approvedNoTown.id}`);
      const live = await call("GET", "/admin/drivers/live", luna.token);
      assert.equal(live.status, 200);
      assert.ok(live.json.drivers.every((d: any) => d.municipality === "Luna"));
      const ownLive = live.json.drivers.find((d: any) => d.userId === ownDriver.id);
      assert.deepEqual([ownLive?.lat, ownLive?.lon], [18.1, 121.2]);
      assert.ok(!live.json.drivers.some((d: any) => d.userId === approvedOther.id || d.userId === approvedNoTown.id));
      assert.ok(live.json.drivers.every((d: any) => d.activeTrip == null || d.activeTrip.dropoffAddress === null));
      // Query parameters can't widen the scope.
      const widened = await call("GET", "/admin/drivers/live?municipality=Pudtol&scope=province", luna.token);
      assert.equal(widened.status, 200);
      assert.ok(widened.json.drivers.every((d: any) => d.municipality === "Luna"));
      assert.ok(!widened.json.drivers.some((d: any) => d.userId === approvedOther.id || d.userId === approvedNoTown.id));
      // Province is unchanged: every driver with positions.
      const provinceLive = await call("GET", "/admin/drivers/live", province.token);
      const otherLive = provinceLive.json.drivers.find((d: any) => d.userId === approvedOther.id);
      assert.deepEqual([otherLive?.lat, otherLive?.lon], [18.4, 121.5]);
      assert.ok(provinceLive.json.drivers.some((d: any) => d.userId === approvedNoTown.id));

      // Views are audited; the polled list at most once per 10 minutes.
      await call("GET", "/admin/drivers/applications", luna.token);
      const { rows: listViews } = await t.db.execute<{ n: number }>(t.sql`
        select count(*)::int as n from audit_logs
        where actor_user_id = ${luna.id} and action = 'municipal_admin.viewed_drivers' and metadata->>'list' = 'applications'`);
      assert.equal(listViews[0]!.n, 1);
      const detailViews = (await t.audits(ownDriver.id)).filter((a) => a.action === "municipal_admin.viewed_driver");
      assert.equal(detailViews.length, 1);
      assert.equal(detailViews[0]!.metadata.municipality, "Luna");

      // Everything else stays provincial.
      assert.equal((await call("GET", "/auth/users", luna.token)).status, 403);
      assert.equal((await call("GET", "/admin/trackers", luna.token)).status, 403);
      // Other fleet-map position sources stay provincial (q16 report).
      assert.equal((await call("GET", "/admin/fleet-vehicles", luna.token)).status, 403);
      assert.equal((await call("GET", "/admin/tracker-alerts", luna.token)).status, 403);
      assert.equal((await call("GET", "/iot/fleet", luna.token)).status, 403);
      assert.equal((await call("GET", "/drivers/nearby?lat=18.1&lon=121.2", luna.token)).status, 403);
      assert.equal((await call("GET", "/drivers/nearby?lat=18.1&lon=121.2", province.token)).status, 403);
      assert.equal((await call("GET", "/admin/trips/1/chat", luna.token)).status, 403);
      assert.equal(
        (await call("PATCH", `/admin/drivers/${ownDriver.id}/municipality`, luna.token, { municipality: "Luna" })).status,
        403,
      );
      assert.equal(
        (await call("PATCH", `/admin/drivers/${ownDriver.id}/service-class`, luna.token, { serviceClass: "ctrike" })).status,
        403,
      );
    });
  } finally {
    await t.cleanup();
  }
});

test("municipality change racing municipal approval never approves out of scope (A13)", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createUser("municipal_admin", "Luna");
    const province = await t.createUser("admin");
    const drivers = await Promise.all(Array.from({ length: 6 },() => t.createDriver("Luna")));
    await withApi(async (call) => {
      const results = await Promise.all(
        drivers.map(async (driver, i) => {
          const move = () => call("PATCH", `/admin/drivers/${driver.id}/municipality`, province.token, { municipality: "Pudtol" });
          const approve = () => call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, { status: "approved" });
          // Alternate which request is sent first.
          const [a, b] = i % 2 === 0 ? await Promise.all([move(), approve()]) : (await Promise.all([approve(), move()])).reverse();
          return { driver, move: a!, approve: b! };
        }),
      );
      for (const { driver, move, approve } of results) {
        assert.equal(move.status, 200);
        const now = await t.profile(driver.id);
        assert.equal(now.municipality, "Pudtol");
        const log = await t.audits(driver.id);
        const moved = log.find((a) => a.action === "driver.municipality_changed")!;
        assert.deepEqual([moved.metadata.from, moved.metadata.to], ["Luna", "Pudtol"]);
        if (approve.status === 200) {
          // It was approved while still in Luna: the approval committed first.
          const approved = log.find((a) => a.action === "driver.application.approved")!;
          assert.ok(approved.id < moved.id, "approval committed before the move");
          assert.equal(now.approval_status, "approved");
        } else {
          assert.equal(approve.status, 404);
          assert.equal(now.approval_status, "pending");
          assert.ok(!log.some((a) => a.action === "driver.application.approved"));
        }
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("revoke (suspend) is refused while the driver has an open walk-up (A13)", { skip }, async () => {
  const t = await setup();
  try {
    const luna = await t.createUser("municipal_admin", "Luna");
    const driver = await t.createDriver("Luna", "approved");
    const { rows: [walkUp] } = await t.db.execute<{ id: number }>(t.sql`
      insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id)
      values (${driver.id}, 'etrike', 1, ${randomUUID()}) returning id`);
    try {
      await withApi(async (call) => {
        const body = { status: "revoked", reason: "Suspended pending a review" };
        const refused = await call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, body);
        assert.equal(refused.status, 409);
        assert.equal(refused.json.activeWalkUpId, walkUp!.id);
        assert.equal((await t.profile(driver.id)).approval_status, "approved");
        await t.db.execute(t.sql`update walk_up_trips set status = 'cancelled', ended_at = now() where id = ${walkUp!.id}`);
        const revoked = await call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, body);
        assert.equal(revoked.status, 200);
        // Reinstate (re-approve) works the same way.
        const reinstated = await call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, { status: "approved" });
        assert.equal(reinstated.status, 200);
        assert.equal((await t.profile(driver.id)).approval_status, "approved");
      });
    } finally {
      await t.db.execute(t.sql`delete from walk_up_trips where id = ${walkUp!.id}`);
    }
  } finally {
    await t.cleanup();
  }
});

test("revoke (suspend) is refused while the driver has an e-jeep run in progress (I2, rule 13)", { skip }, async () => {
  const t = await setup();
  const ids: { route?: number; vehicle?: number; service?: number; run?: number } = {};
  try {
    const luna = await t.createUser("municipal_admin", "Luna");
    const driver = await t.createDriver("Luna", "approved");
    await t.db.execute(t.sql`update driver_profiles set service_class = 'ejeep', vehicle_type = 'e-jeepney' where user_id = ${driver.id}`);
    const { rows: [route] } = await t.db.execute<{ id: number }>(t.sql`insert into loop_routes (name) values (${`muni ${t.run}`}) returning id`);
    ids.route = route!.id;
    const { rows: [vehicle] } = await t.db.execute<{ id: number }>(
      t.sql`insert into loop_vehicles (route_id, driver_id, status) values (${ids.route}, ${driver.id}, 'off_duty') returning id`,
    );
    ids.vehicle = vehicle!.id;
    const stops = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);
    const { rows: [service] } = await t.db.execute<{ id: number }>(t.sql`
      insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops)
      values (${`muni-${t.run}`}, ${`Muni ${t.run}`}, ${ids.vehicle}, 'EJ-1', ${stops}::jsonb, ${stops}::jsonb) returning id`);
    ids.service = service!.id;
    const { rows: [run] } = await t.db.execute<{ id: number }>(t.sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at,
                                   stops, status, started_at, driver_id)
      values (${ids.service}, ${ids.vehicle}, 'EJ-1', current_date, 'to_asc', now(), now() + interval '1 hour',
              ${stops}::jsonb, 'on_route', now(), ${driver.id})
      returning id`);
    ids.run = run!.id;
    await withApi(async (call) => {
      const body = { status: "revoked", reason: "Suspended pending a review" };
      const refused = await call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, body);
      assert.equal(refused.status, 409);
      assert.equal(refused.json.activeRunId, ids.run);
      const now = await t.profile(driver.id);
      assert.deepEqual([now.approval_status, now.role], ["approved", "driver"]);
      await t.db.execute(t.sql`update fixed_loop_runs set status = 'completed', ended_at = now() where id = ${ids.run}`);
      assert.equal((await call("PATCH", `/admin/drivers/${driver.id}/approval`, luna.token, body)).status, 200);
    });
  } finally {
    if (ids.run) await t.db.execute(t.sql`delete from fixed_loop_runs where id = ${ids.run}`);
    if (ids.service) await t.db.execute(t.sql`delete from fixed_loop_services where id = ${ids.service}`);
    if (ids.vehicle) await t.db.execute(t.sql`delete from loop_vehicles where id = ${ids.vehicle}`);
    if (ids.route) await t.db.execute(t.sql`delete from loop_routes where id = ${ids.route}`);
    await t.cleanup();
  }
});

test("a driver sets their municipality once; a retry is 200, a change is 409 (A12)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver(null, "approved");
    const applicant = await t.createDriver(null);
    await withApi(async (call) => {
      const both = await Promise.all([
        call("PATCH", "/drivers/me/municipality", driver.token, { municipality: "Flora" }),
        call("PATCH", "/drivers/me/municipality", driver.token, { municipality: "Flora" }),
      ]);
      assert.deepEqual(both.map((r) => r.status), [200, 200]);
      assert.equal(both[0]!.json.profile.municipality, "Flora");
      const change = await call("PATCH", "/drivers/me/municipality", driver.token, { municipality: "Luna" });
      assert.equal(change.status, 409);
      assert.deepEqual(change.json, {
        error: "Ask the MOVE Apayao office to change your municipality.",
        code: "MUNICIPALITY_LOCKED",
      });
      assert.equal((await t.profile(driver.id)).municipality, "Flora");

      // Racing two different towns: exactly one wins, the other is 409.
      const race = await Promise.all([
        call("PATCH", "/drivers/me/municipality", applicant.token, { municipality: "Conner" }),
        call("PATCH", "/drivers/me/municipality", applicant.token, { municipality: "Kabugao" }),
      ]);
      assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
      const winner = race.find((r) => r.status === 200)!.json.profile.municipality;
      assert.equal((await t.profile(applicant.id)).municipality, winner);

      assert.equal(
        (await call("PATCH", "/drivers/me/municipality", driver.token, { municipality: "Manila" })).status,
        400,
      );
    });
  } finally {
    await t.cleanup();
  }
});

test("a superadmin creates a municipal admin; the DB requires its municipality", { skip }, async () => {
  const t = await setup();
  try {
    const superadmin = await t.createUser("superadmin");
    const email = `muni-${t.run}-created@example.test`;
    t.emails.push(email);
    await withApi(async (call) => {
      const body = { fullName: "Luna Office", email, password: "A long municipal password" };
      assert.equal((await call("POST", "/auth/admins", superadmin.token, { ...body, role: "municipal_admin" })).status, 400);
      const created = await call("POST", "/auth/admins", superadmin.token, { ...body, role: "municipal_admin", municipality: "Luna" });
      assert.equal(created.status, 201);
      assert.deepEqual([created.json.user.role, created.json.user.municipality], ["municipal_admin", "Luna"]);
      const audit = await t.audits(created.json.user.id);
      assert.deepEqual(audit[0]!.metadata, { role: "municipal_admin", municipality: "Luna" });
    });
    // drizzle wraps the pg error; the constraint name is on its cause.
    const violates = (constraint: string) => (err: any) => (err?.cause ?? err)?.constraint === constraint;
    await assert.rejects(
      t.db.execute(t.sql`insert into users (email, role) values (${`muni-${t.run}-bad@example.test`}, 'municipal_admin')`),
      violates("users_municipal_admin_municipality_check"),
    );
    await assert.rejects(
      t.db.execute(t.sql`insert into users (email, role, municipality) values (${`muni-${t.run}-bad2@example.test`}, 'municipal_admin', 'Manila')`),
      violates("users_municipality_check"),
    );
  } finally {
    await t.cleanup();
  }
});

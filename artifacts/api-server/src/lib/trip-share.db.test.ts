import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

/**
 * Part 21 trip share links against a real Postgres with the migrated schema
 * (0022). Skipped unless TEST_DATABASE_URL points at a disposable database.
 * Every test removes the rows it created. No PostGIS is needed.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";
const SITE = "https://site.example.test";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  process.env.PUBLIC_SITE_ORIGIN = SITE;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  const createUser = async (role: string, name: string) => {
    const email = `share-${run}-${randomUUID().slice(0, 8)}@example.test`;
    const phone = `+63${Math.floor(1e9 + Math.random() * 9e9)}`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, full_name, phone) values (${email}, ${role}, ${name}, ${phone}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token, email, phone };
  };

  const createDriver = async () => {
    const user = await createUser("driver", "Juan Dela Cruz");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number,
                                   current_lat, current_lon, last_location_at)
      values (${user.id}, 'e-trike', 'etrike', 'approved', 'LIC', 'AB 1234', 18.25, 121.15, now() - interval '20 seconds')`);
    return user;
  };

  /** A trip in `status`, with the matching timestamps. */
  const createTrip = async (passengerId: string, driverId: string | null, status: string, extra: { endedMinutesAgo?: number } = {}) => {
    const ended = extra.endedMinutesAgo != null ? sql`now() - make_interval(mins => ${extra.endedMinutesAgo})` : null;
    const { rows: [trip] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, pickup_address, dropoff_lat, dropoff_lon, dropoff_address,
                         status, fare_amount, vehicle_class, pickup_code, matched_at, accepted_at, completed_at, cancelled_at)
      values (${passengerId}, ${driverId}, 18.2, 121.1, 'Luna Public Market', 18.3, 121.2, 'Pudtol Town Hall',
              ${status}, 120, ${driverId ? "etrike" : null}, '4321', now() - interval '10 minutes',
              ${driverId && status !== "requested" && status !== "matched" ? sql`now() - interval '9 minutes'` : null},
              ${status === "completed" ? ended : null}, ${status === "cancelled" ? ended : null})
      returning id`);
    return trip!.id;
  };

  const links = async (tripId: number) => {
    const { rows } = await db.execute<{ id: string; revoked: boolean; view_count: number; token_hash: string }>(
      sql`select id, revoked_at is not null as revoked, view_count, token_hash from trip_share_links where trip_id = ${tripId} order by created_at`,
    );
    return rows;
  };

  const audits = async (actorId: string, action: string) => {
    const { rows: [row] } = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from audit_logs where action = ${action} and actor_user_id = ${actorId}`,
    );
    return row!.n;
  };

  const cleanup = async () => {
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from trip_share_links where created_by in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from account_deletion_requests where user_id in (${ids})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from refresh_tokens where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, createUser, createDriver, createTrip, links, audits, cleanup };
}

type Result = { status: number; json: any; headers: Headers };
type Call = (method: string, path: string, token?: string, headers?: Record<string, string>) => Promise<Result>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

const tokenOf = (url: string) => url.slice(`${SITE}/t/`.length);
const ENDED = { error: "This trip link has ended." };

test("create, public read, rotate and stop: one live link, only allowed fields, audited", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Maria Santos");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "accepted");
    await withApi(async (call) => {
      const first = await call("POST", `/trips/${tripId}/share`, passenger.token);
      assert.equal(first.status, 201);
      assert.equal(first.headers.get("cache-control"), "no-store");
      assert.match(first.json.url, /^https:\/\/site\.example\.test\/t\/[A-Za-z0-9_-]{43}$/);
      const expiresIn = Date.parse(first.json.expiresAt) - Date.now();
      assert.ok(expiresIn > 5.9 * 3600_000 && expiresIn <= 6 * 3600_000, "6-hour cap while live");
      const token = tokenOf(first.json.url);

      const stored = await t.links(tripId);
      assert.equal(stored.length, 1);
      assert.notEqual(stored[0]!.token_hash, token, "only the hash is stored");

      const view = await call("GET", `/public/trip-share/${token}`);
      assert.equal(view.status, 200);
      assert.equal(view.headers.get("cache-control"), "no-store");
      assert.equal(view.json.status, "on_the_way");
      assert.equal(view.json.statusText, "Driver on the way");
      assert.equal(view.json.passengerFirstName, "Maria");
      assert.deepEqual(view.json.driver, { name: "Juan C.", vehicleClass: "etrike", vehicleClassLabel: "E-Trike", plate: "AB 1234" });
      assert.equal(view.json.vehicle.lat, 18.25);
      assert.ok(view.json.vehicle.ageSeconds >= 15 && view.json.vehicle.ageSeconds < 120);
      const text = JSON.stringify(view.json);
      for (const secret of [passenger.phone, passenger.email, passenger.id, driver.phone, driver.email, driver.id, "Santos", "Dela", "4321", token]) {
        assert.ok(!text.includes(secret), `leaked ${secret}`);
      }
      assert.ok(!/"(id|phone|email|fare|fareAmount|rating|avatarUrl|pickupCode)"/.test(text));

      const status = await call("GET", `/trips/${tripId}/share`, passenger.token);
      assert.deepEqual([status.status, status.json.active], [200, true]);

      // Rotate: the old link ends, the new one works; still one live link.
      const second = await call("POST", `/trips/${tripId}/share`, passenger.token);
      assert.equal(second.status, 201);
      assert.deepEqual((await call("GET", `/public/trip-share/${token}`)).json, ENDED);
      assert.equal((await call("GET", `/public/trip-share/${tokenOf(second.json.url)}`)).status, 200);
      assert.equal((await t.links(tripId)).filter((l) => !l.revoked).length, 1);

      // Stop sharing: 200, idempotent, and the link is gone.
      const stop = await call("DELETE", `/trips/${tripId}/share`, passenger.token);
      assert.deepEqual([stop.status, stop.json], [200, { active: false, expiresAt: null }]);
      assert.equal((await call("DELETE", `/trips/${tripId}/share`, passenger.token)).status, 200);
      const gone = await call("GET", `/public/trip-share/${tokenOf(second.json.url)}`);
      assert.deepEqual([gone.status, gone.json], [404, ENDED]);
      assert.equal((await call("GET", `/trips/${tripId}/share`, passenger.token)).json.active, false);

      assert.equal(await t.audits(passenger.id, "trip.share_created"), 2);
      assert.equal(await t.audits(passenger.id, "trip.share_revoked"), 1, "only a real revoke is audited");
    });
  } finally {
    await t.cleanup();
  }
});

test("two concurrent creates leave exactly one live link (A10)", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Ana Cruz");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "in_progress");
    await withApi(async (call) => {
      const results = await Promise.all([1, 2, 3].map(() => call("POST", `/trips/${tripId}/share`, passenger.token)));
      assert.deepEqual(results.map((r) => r.status), [201, 201, 201]);
      const rows = await t.links(tripId);
      assert.equal(rows.length, 3);
      assert.equal(rows.filter((l) => !l.revoked).length, 1);
      const live = await Promise.all(results.map((r) => call("GET", `/public/trip-share/${tokenOf(r.json.url)}`)));
      assert.equal(live.filter((r) => r.status === 200).length, 1, "exactly one of the three URLs works");
    });
  } finally {
    await t.cleanup();
  }
});

test("who and when: 409 before accept, 403 for others, 404 unknown trip, 400 bad id", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Lito Ramos");
    const other = await t.createUser("passenger", "Other Person");
    const driver = await t.createDriver();
    const matched = await t.createTrip(passenger.id, driver.id, "matched");
    await withApi(async (call) => {
      const early = await call("POST", `/trips/${matched}/share`, passenger.token);
      assert.deepEqual([early.status, early.json], [409, { error: "You can share a trip once a driver is on the way.", code: "TRIP_NOT_SHAREABLE" }]);
      await t.db.execute(t.sql`update trips set status = 'accepted', accepted_at = now() where id = ${matched}`);
      assert.equal((await call("POST", `/trips/${matched}/share`, other.token)).status, 403);
      assert.equal((await call("DELETE", `/trips/${matched}/share`, other.token)).status, 403);
      assert.equal((await call("GET", `/trips/${matched}/share`, other.token)).status, 403);
      assert.equal((await call("POST", `/trips/${matched}/share`, driver.token)).status, 403, "drivers never share");
      assert.equal((await call("POST", `/trips/999999999/share`, passenger.token)).status, 404);
      assert.equal((await call("POST", `/trips/abc/share`, passenger.token)).status, 400);
      assert.equal((await call("POST", `/trips/${matched}/share`)).status, 401);
      assert.equal(await t.audits(other.id, "trip.share_created"), 0);
      assert.equal((await t.links(matched)).length, 0);
    });
  } finally {
    await t.cleanup();
  }
});

test("expiry from the trip row: 30 min after the end, no position once ended", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Rosa Lim");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "in_progress");
    await withApi(async (call) => {
      const created = await call("POST", `/trips/${tripId}/share`, passenger.token);
      const token = tokenOf(created.json.url);
      assert.ok((await call("GET", `/public/trip-share/${token}`)).json.vehicle);

      await t.db.execute(t.sql`update trips set status = 'completed', completed_at = now() - interval '10 minutes' where id = ${tripId}`);
      const recent = await call("GET", `/public/trip-share/${token}`);
      assert.equal(recent.status, 200);
      assert.deepEqual([recent.json.status, recent.json.ended, recent.json.vehicle], ["completed", true, null]);
      assert.equal(recent.json.driver.name, "Juan C.");

      await t.db.execute(t.sql`update trips set completed_at = now() - interval '31 minutes' where id = ${tripId}`);
      assert.deepEqual(await call("GET", `/public/trip-share/${token}`).then((r) => [r.status, r.json]), [404, ENDED]);
      // A finished trip can't be shared again.
      assert.equal((await call("POST", `/trips/${tripId}/share`, passenger.token)).status, 409);

      // The 6-hour cap: a link made long ago on a still-running trip.
      const live = await t.createTrip((await t.createUser("passenger", "Cap Test")).id, (await t.createDriver()).id, "in_progress");
      const p2 = (await t.db.execute<{ passenger_id: string }>(t.sql`select passenger_id from trips where id = ${live}`)).rows[0]!.passenger_id;
      const { signAccessToken } = await import("./tokens");
      const p2Token = await signAccessToken({ sub: p2, email: "x@example.test", role: "passenger" });
      const capped = await call("POST", `/trips/${live}/share`, p2Token);
      await t.db.execute(t.sql`update trip_share_links set created_at = now() - interval '6 hours 1 minute', expires_at = now() - interval '1 minute' where trip_id = ${live}`);
      assert.equal((await call("GET", `/public/trip-share/${tokenOf(capped.json.url)}`)).status, 404);
    });
  } finally {
    await t.cleanup();
  }
});

test("unknown, malformed, revoked and expired all give the same 404; views count once a minute", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Ben Tan");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "arrived");
    await withApi(async (call) => {
      const created = await call("POST", `/trips/${tripId}/share`, passenger.token);
      const token = tokenOf(created.json.url);
      for (const path of [`/public/trip-share/${"A".repeat(43)}`, "/public/trip-share/short", `/public/trip-share/${token}x`]) {
        const res = await call("GET", path);
        assert.deepEqual([res.status, res.json], [404, ENDED], path);
      }
      await call("GET", `/public/trip-share/${token}`);
      await call("GET", `/public/trip-share/${token}`);
      await call("GET", `/public/trip-share/${token}`);
      assert.equal((await t.links(tripId))[0]!.view_count, 1, "viewer-minutes, not views");
      await t.db.execute(t.sql`update trip_share_links set last_viewed_at = now() - interval '2 minutes' where trip_id = ${tripId}`);
      await call("GET", `/public/trip-share/${token}`);
      assert.equal((await t.links(tripId))[0]!.view_count, 2);
    });
  } finally {
    await t.cleanup();
  }
});

test("headers on every public answer, 429 included (M2); an untimed fix has unknown age (M3)", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Hedy Lamarr");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "accepted");
    await withApi(async (call) => {
      const token = tokenOf((await call("POST", `/trips/${tripId}/share`, passenger.token)).json.url);
      await t.db.execute(t.sql`update driver_profiles set last_location_at = null where user_id = ${driver.id}`);
      const untimed = await call("GET", `/public/trip-share/${token}`);
      assert.equal(untimed.status, 200);
      assert.equal(untimed.json.vehicle.lat, 18.25);
      assert.equal(untimed.json.vehicle.ageSeconds, null, "unknown age, never shown as fresh");

      const headersOf = (r: Result) => [r.headers.get("cache-control"), r.headers.get("x-robots-tag")];
      assert.deepEqual(headersOf(untimed), ["no-store", "noindex, nofollow"]);
      const unknown = await call("GET", `/public/trip-share/${"B".repeat(43)}`);
      assert.deepEqual([unknown.status, ...headersOf(unknown)], [404, "no-store", "noindex, nofollow"]);

      // 120 a minute per IP and token: the 121st on one token is a 429 with both headers.
      const flood = "C".repeat(43);
      let last: Result | undefined;
      for (let i = 0; i < 121; i++) last = await call("GET", `/public/trip-share/${flood}`);
      assert.equal(last!.status, 429);
      assert.deepEqual(headersOf(last!), ["no-store", "noindex, nofollow"]);
    });
  } finally {
    await t.cleanup();
  }
});

test("CORS: only PUBLIC_SITE_ORIGIN may read the public share, without credentials", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Cora Diaz");
    const driver = await t.createDriver();
    const tripId = await t.createTrip(passenger.id, driver.id, "accepted");
    await withApi(async (call) => {
      const token = tokenOf((await call("POST", `/trips/${tripId}/share`, passenger.token)).json.url);
      const allowed = await call("GET", `/public/trip-share/${token}`, undefined, { origin: SITE });
      assert.equal(allowed.headers.get("access-control-allow-origin"), SITE);
      assert.equal(allowed.headers.get("access-control-allow-credentials"), null);
      const other = await call("GET", `/public/trip-share/${token}`, undefined, { origin: "https://evil.example" });
      assert.equal(other.headers.get("access-control-allow-origin"), null);
      // The website origin gets nothing from the authenticated API.
      const app = await call("GET", `/trips/${tripId}/share`, passenger.token, { origin: SITE });
      assert.equal(app.headers.get("access-control-allow-origin"), null);
    });
  } finally {
    await t.cleanup();
  }
});

test("account deletion deletes the passenger's share links (rule 23)", { skip }, async () => {
  const t = await setup();
  try {
    const passenger = await t.createUser("passenger", "Del Ete");
    const driver = await t.createDriver();
    const admin = await t.createUser("admin", "Admin User");
    const tripId = await t.createTrip(passenger.id, driver.id, "in_progress");
    await withApi(async (call) => {
      const token = tokenOf((await call("POST", `/trips/${tripId}/share`, passenger.token)).json.url);
      await t.db.execute(t.sql`update trips set status = 'completed', completed_at = now() - interval '1 minute' where id = ${tripId}`);
      assert.equal((await call("GET", `/public/trip-share/${token}`)).status, 200, "still live for 30 min");
      const { rows: [request] } = await t.db.execute<{ id: string }>(
        t.sql`insert into account_deletion_requests (user_id) values (${passenger.id}) returning id`,
      );
      const done = await completeDeletion(admin.token, request!.id);
      assert.equal(done.status, 200, JSON.stringify(done.json));
      assert.equal((await t.links(tripId)).length, 0);
      assert.deepEqual((await call("GET", `/public/trip-share/${token}`)).json, ENDED);
    });
  } finally {
    await t.cleanup();
  }
});

/** PATCH the deletion request as an admin (the Call helper sends no body). */
async function completeDeletion(adminToken: string, requestId: string) {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/account-deletion/requests/${requestId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        action: "complete",
        confirmDeletion: true,
        retentionReason: "Completed trip records kept for the transport audit period.",
        retentionUntil: new Date(Date.now() + 365 * 86_400_000).toISOString(),
      }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  } finally {
    server.close();
  }
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { afterEach, beforeEach } from "node:test";
import { CreateEtrikeWaitResponse, GetEtrikeRouteResponse, GetMyEtrikeRouteResponse } from "@workspace/api-zod";
import type { EtrikeProgress } from "./etrike";
import { builtLine } from "./road-line";

/**
 * Release 2, contract 4.7: "I'm waiting" at a point on the e-trike's road,
 * against a real Postgres and the real routes. The route is the out-and-back
 * A-B-C-D-C'-B' of etrike.test.ts with its road line, inserted with SQL (no
 * Google call). Each test has a fresh in-memory live store and removes its rows.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Metres per degree of latitude on the haversine sphere (trail-distance.ts). */
const M_PER_DEG_LAT = (6_371_000 * Math.PI) / 180;
/** A place on the road north from A, this many metres on; one stretch between stops is 1112 m. */
const up = (metres: number, eastM = 0) =>
  ({ lat: 18 + metres / M_PER_DEG_LAT, lon: 121 + eastM / (M_PER_DEG_LAT * Math.cos((18 * Math.PI) / 180)) });
const [A, B, C, D] = [0, 1, 2, 3].map((i) => ({ lat: 18 + i * 0.01, lon: 121 })) as [Point, Point, Point, Point];
type Point = { lat: number; lon: number };
const STOPS = [
  { name: "A", ...A, isEnd: true, leg: 120 }, { name: "B", ...B, isEnd: false, leg: 120 }, { name: "C", ...C, isEnd: false, leg: 180 },
  { name: "D", ...D, isEnd: true, leg: 180 }, { name: "C'", ...C, lon: 121.0003, isEnd: false, leg: 120 }, { name: "B'", ...B, lon: 121.0003, isEnd: false, leg: 120 },
];
const ROAD = builtLine([A, D, A])!.polyline;
/** Halfway between B and C. */
const SPOT = up(1668);
const EJEEP = { "x-move-app": "ejeep-driver" };

/** The live-state module; its import pulls in @workspace/db, so DATABASE_URL is set first. */
async function live() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  return import("./etrike-live");
}
beforeEach(async () => {
  if (skip) return;
  const { memoryEtrikeLiveStore, setEtrikeLiveStoreForTests } = await live();
  setEtrikeLiveStoreForTests(memoryEtrikeLiveStore());
});
afterEach(async () => {
  if (!skip) (await live()).setEtrikeLiveStoreForTests(null);
});

type Account = { id: string; token: string };

async function setup(polyline: string | null) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql: dsql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { noteEtrikePosition } = await import("./etrike-position");
  const { getEtrikeLiveStore } = await live();
  const { default: app } = await import("../app");

  const sql = async <T = any>(strings: TemplateStringsArray, ...values: unknown[]) => (await db.execute(dsql(strings, ...values))).rows as T[];
  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const createUser = async (role: "passenger" | "driver" | "admin"): Promise<Account> => {
    const email = `spot-${run}-${userIds.length}@example.test`;
    const [row] = await sql<{ id: string }>`insert into users (email, role, full_name) values (${email}, ${role}, ${`Secret Name ${run}`}) returning id`;
    userIds.push(row!.id);
    return { id: row!.id, token: await signAccessToken({ sub: row!.id, email, role }) };
  };
  const [route] = await sql<{ id: number }>`
    insert into loop_routes (name, service, stops_version, route_polyline) values (${`Spots ${run}`}, 'etrike', 7, ${polyline}) returning id`;
  const routeId = route!.id;
  const ids: number[] = [];
  for (const [i, s] of STOPS.entries()) {
    const [row] = await sql<{ id: number }>`
      insert into loop_stops (route_id, name, sequence, lat, lon, is_end, leg_seconds_to_next, leg_meters_to_next)
      values (${routeId}, ${s.name}, ${i + 1}, ${s.lat}, ${s.lon}, ${s.isEnd}, ${s.leg}, ${s.leg * 5}) returning id`;
    ids.push(row!.id);
  }
  const [a, b, c, d, c2, b2] = ids as [number, number, number, number, number, number];

  /** An e-trike driver of the route, on shift. */
  const createDriver = async () => {
    const user = await createUser("driver");
    await sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number, is_on_shift)
      values (${user.id}, 'e-trike', 'etrike', 'approved', 'Luna', 'LIC', 'ET-1', true)`;
    await sql`insert into loop_vehicles (route_id, driver_id) values (${routeId}, ${user.id})`;
    return user;
  };

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const api = async (method: string, path: string, user: Account, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method, headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  /** A new passenger who says "I'm waiting" there. */
  const waitAt = async (place: { spot: object } | { stopId: number }) => {
    const user = await createUser("passenger");
    const answer = await api("POST", "/etrike/waits", user, { routeId, clientRequestId: randomUUID(), ...place });
    return { user, ...answer, id: answer.json.wait?.id as number };
  };

  const cleanup = async () => {
    server.close();
    const users = dsql.join(userIds.map((id) => dsql`${id}`), dsql`, `);
    await db.execute(dsql`delete from etrike_waits where route_id = ${routeId}`);
    await db.execute(dsql`delete from etrike_duty_sessions where route_id = ${routeId}`);
    await db.execute(dsql`delete from loop_vehicles where route_id = ${routeId}`);
    await db.execute(dsql`delete from loop_stops where route_id = ${routeId}`);
    await db.execute(dsql`delete from loop_routes where id = ${routeId}`);
    if (userIds.length) {
      await db.execute(dsql`delete from audit_logs where actor_user_id in (${users})`);
      await db.execute(dsql`delete from driver_profiles where user_id in (${users})`);
      await db.execute(dsql`delete from users where id in (${users})`);
    }
  };

  return {
    sql, routeId, stops: { a, b, c, d, c2, b2 }, api, waitAt, createUser, createDriver, cleanup, store: getEtrikeLiveStore(),
    status: async (id: number): Promise<string> => (await sql`select status from etrike_waits where id = ${id}`)[0].status,
    /** The driver's phone is here now, or was a moment ago. */
    drive: (driver: Account, at: Point, secondsAgo = 0) => noteEtrikePosition(driver.id, at, new Date(Date.now() - secondsAgo * 1000)),
    waitingSince: (id: number, secondsAgo: number) => sql`update etrike_waits set created_at = now() - make_interval(secs => ${secondsAgo}) where id = ${id}`,
    /** The driver has already reached this stop, a while ago. */
    reached: (driver: Account, lastStopId: number, secondsAgo = 0, more: Pick<EtrikeProgress, "unsure" | "openWay"> = {}) =>
      getEtrikeLiveStore().setProgress(driver.id, { routeId, stopsVersion: 7, lastStopId, lastStopAtMs: Date.now() - secondsAgo * 1000, ...more }),
  };
}
type Spots = Awaited<ReturnType<typeof setup>>;

async function withRoute(fn: (t: Spots) => Promise<void>, polyline: string | null = ROAD) {
  const t = await setup(polyline);
  try { await fn(t); } finally { await t.cleanup(); }
}

const refused = (answer: { status: number; json: any }, code: string) => assert.deepEqual([answer.status, answer.json.code], [409, code], JSON.stringify(answer.json));

test("a spot is stored on the road under the next stop, and a replay is the same wait", { skip }, async () => {
  await withRoute(async (t) => {
    const user = await t.createUser("passenger");
    const body = { routeId: t.routeId, clientRequestId: randomUUID(), spot: { ...up(1668, 50), nextStopId: t.stops.c } };
    const created = await t.api("POST", "/etrike/waits", user, body);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.doesNotThrow(() => CreateEtrikeWaitResponse.parse(created.json));
    const { wait } = created.json;
    assert.deepEqual([wait.stopId, wait.status, wait.spot.label], [t.stops.c, "waiting", "Between B and C"]);
    assert.deepEqual([wait.spot.lat.toFixed(5), wait.spot.lon.toFixed(5)], [SPOT.lat.toFixed(5), "121.00000"], "on the road, 50 m from where they tapped");
    const [row] = await t.sql`select spot_lat, spot_lon, spot_measure_m from etrike_waits where id = ${wait.id}`;
    assert.deepEqual([row.spot_lat, row.spot_lon, Math.round(row.spot_measure_m)], [wait.spot.lat, wait.spot.lon, 1668]);

    const again = await t.api("POST", "/etrike/waits", user, body);
    assert.deepEqual([again.status, again.json], [200, { wait }]);
    const second = await t.api("POST", "/etrike/waits", user, { ...body, clientRequestId: randomUUID() });
    refused(second, "ALREADY_WAITING");
    assert.deepEqual(second.json.wait, wait);
    assert.deepEqual((await t.api("GET", "/etrike/waits/current", user)).json, { wait });
    const cancelled = await t.api("POST", `/etrike/waits/${wait.id}/cancel`, user);
    assert.deepEqual([cancelled.json.wait.status, cancelled.json.wait.spot], ["cancelled", wait.spot]);
  });
});

test("two taps of the same request at the same moment give one wait", { skip }, async () => {
  await withRoute(async (t) => {
    const user = await t.createUser("passenger");
    const body = { routeId: t.routeId, clientRequestId: randomUUID(), spot: { ...SPOT, nextStopId: t.stops.c } };
    const answers = await Promise.all([1, 2, 3].map(() => t.api("POST", "/etrike/waits", user, body)));
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 200, 201]);
    assert.equal(new Set(answers.map((a) => a.json.wait.id)).size, 1);
  });
});

test("after the last stop comes stop 1; where the road is driven both ways the passenger says which", { skip }, async () => {
  await withRoute(async (t) => {
    const asked = await t.waitAt({ spot: SPOT });
    refused(asked, "DIRECTION_NEEDED");
    assert.deepEqual(asked.json.options, [{ nextStopId: t.stops.c, directionLabel: "towards D" }, { nextStopId: t.stops.b2, directionLabel: "towards A" }]);
    // A stop that is not one of the two is no answer.
    refused(await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.d } }), "DIRECTION_NEEDED");
    const back = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } });
    assert.deepEqual([back.json.wait.stopId, back.json.wait.spot.label], [t.stops.b2, "Between C' and B'"]);
    const home = await t.waitAt({ spot: { ...up(500), nextStopId: t.stops.a } });
    assert.deepEqual([home.json.wait.stopId, home.json.wait.spot.label], [t.stops.a, "Between B' and A"]);
    // At the turn there is one way only; what the phone thought is the next stop does not matter.
    const turn = await t.waitAt({ spot: { ...up(3330), nextStopId: t.stops.c2 } });
    assert.equal(turn.json.wait.stopId, t.stops.d);
  });
});

test("refusals: too far with the nearest point, no road line, both or neither, another route's rules", { skip }, async () => {
  await withRoute(async (t) => {
    const far = await t.waitAt({ spot: up(1668, 101) });
    refused(far, "TOO_FAR_FROM_ROUTE");
    assert.equal(far.json.error, "We moved the dot onto the route. Check it.");
    assert.equal(Math.round(far.json.nearest.distanceM), 101);
    assert.equal((await t.waitAt({ spot: { lat: far.json.nearest.lat, lon: far.json.nearest.lon, nextStopId: t.stops.c } })).status, 201);
    assert.equal((await t.waitAt({ spot: { ...up(1668, 99), nextStopId: t.stops.c } })).status, 201);

    const both = await t.waitAt({ spot: SPOT, stopId: t.stops.c });
    assert.deepEqual([both.status, typeof both.json.error], [400, "string"]);
    assert.equal((await t.api("POST", "/etrike/waits", both.user, { routeId: t.routeId, clientRequestId: randomUUID() })).status, 400);
    assert.equal((await t.api("POST", "/etrike/waits", both.user, { routeId: 2_000_000_000, clientRequestId: randomUUID(), spot: SPOT })).status, 404);
  });
  await withRoute(async (t) => {
    const none = await t.waitAt({ spot: SPOT });
    refused(none, "NO_ROAD_LINE");
    assert.equal(none.json.error, "Pick-up along the road is not ready yet. Choose a stop.");
    // The body of an installed app.
    const old = await t.waitAt({ stopId: t.stops.c });
    assert.deepEqual([old.status, old.json.wait.stopId, old.json.wait.spot], [201, t.stops.c, null]);
  }, null);
});

test("passing the spot serves it: not the stop before, not from far, not a Full e-trike", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const wait = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    const atNext = await t.waitAt({ stopId: t.stops.c });
    await t.reached(driver, t.stops.a, 60);
    assert.deepEqual(await t.drive(driver, B), { reachedStopId: t.stops.b, served: 0 });
    assert.deepEqual(await t.drive(driver, up(1600)), { reachedStopId: null, served: 0 }); // 68 m before it
    await t.store.setFull(driver.id, true);
    assert.deepEqual(await t.drive(driver, up(1640)), { reachedStopId: null, served: 0 });
    await t.store.setFull(driver.id, false);
    assert.deepEqual(await t.drive(driver, up(1650)), { reachedStopId: null, served: 1 });
    const [row] = await t.sql`select status, ended_reason, served_by_driver_id from etrike_waits where id = ${wait.id}`;
    assert.deepEqual(row, { status: "served", ended_reason: "served", served_by_driver_id: driver.id });
    // The person at the stop itself still waits.
    assert.equal(await t.status(atNext.id), "waiting");
    assert.deepEqual(await t.drive(driver, C), { reachedStopId: t.stops.c, served: 1 });
    const mine = (await t.api("GET", "/etrike/waits/current", wait.user)).json.wait;
    assert.deepEqual([mine.status, mine.spot.label], ["served", "Between B and C"]);
  });
});

test("an e-trike going the other way on the same road passes the spot without serving it", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const out = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    const back = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } });
    await t.reached(driver, t.stops.c2);
    assert.deepEqual(await t.drive(driver, SPOT), { reachedStopId: null, served: 1 });
    assert.deepEqual([await t.status(out.id), await t.status(back.id)], ["waiting", "served"]);
  });
});

test("an e-trike that starts among the stops of both ways serves no spot before its next stop", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const near = await t.waitAt({ spot: { ...up(1150), nextStopId: t.stops.c } });
    await t.waitingSince(near.id, 5);
    // It may be at B or at B'.
    assert.deepEqual(await t.drive(driver, B), { reachedStopId: t.stops.b, served: 0 });
    assert.deepEqual(await t.drive(driver, up(1140)), { reachedStopId: null, served: 0 });
    assert.equal(await t.status(near.id), "waiting");
    // At C it is known: it came past them.
    assert.deepEqual(await t.drive(driver, C), { reachedStopId: t.stops.c, served: 1 });
    const next = await t.waitAt({ spot: { ...up(2260), nextStopId: t.stops.d } });
    assert.deepEqual(await t.drive(driver, up(2270)), { reachedStopId: null, served: 1 });
    assert.equal(await t.status(next.id), "served");
  });
});

test("a new start of duty among the stops of both ways: after 100 to 160 m it shows which way, and who waits at the start is served", { skip }, async () => {
  for (const home of [true, false]) {
    await withRoute(async (t) => {
      const driver = await t.createDriver();
      const [atC, atC2] = [await t.waitAt({ stopId: t.stops.c }), await t.waitAt({ stopId: t.stops.c2 })];
      const ahead = await t.waitAt({ spot: home ? { ...up(1900), nextStopId: t.stops.b2 } : { ...up(2560), nextStopId: t.stops.d } });
      const other = await t.waitAt({ spot: home ? { ...up(1900), nextStopId: t.stops.c } : { ...up(2560), nextStopId: t.stops.c2 } });
      // Just before the stop on the way that they take, and on the other way.
      const [before, beforeOther] = [
        await t.waitAt({ spot: home ? { ...up(2255), nextStopId: t.stops.c2 } : { ...up(2190), nextStopId: t.stops.c } }),
        await t.waitAt({ spot: home ? { ...up(2190), nextStopId: t.stops.c } : { ...up(2255), nextStopId: t.stops.c2 } }),
      ];
      for (const { id } of [atC, atC2, ahead, other, before, beforeOther]) await t.waitingSince(id, 300);
      // Driving out, they may still be coming to C' until they are 160 m from it.
      const way = home ? [2220, 2115, 2085] : [2230, 2400, 2430];
      assert.deepEqual(await t.drive(driver, up(way[0]!), 60), { reachedStopId: t.stops.c, served: 0 });
      assert.deepEqual(await t.drive(driver, up(way[1]!), 45), { reachedStopId: null, served: 0 });
      assert.deepEqual(await t.drive(driver, up(way[2]!), 40), { reachedStopId: null, served: 2 });
      assert.deepEqual([await t.status(atC.id), await t.status(atC2.id)], home ? ["waiting", "served"] : ["served", "waiting"]);
      assert.deepEqual([await t.status(before.id), await t.status(beforeOther.id)], ["served", "waiting"]);
      assert.deepEqual(await t.drive(driver, up(home ? 1910 : 2550), 25), { reachedStopId: null, served: 1 });
      assert.deepEqual([await t.status(ahead.id), await t.status(other.id)], ["served", "waiting"]);
      assert.deepEqual(await t.drive(driver, home ? B : D), { reachedStopId: home ? t.stops.b2 : t.stops.d, served: 0 });
    });
  }
});

test("a new start of duty in the middle of the way back: nobody behind the start is told, and everyone ahead is", { skip }, async () => {
  await withRoute(async (t) => {
    // C' lies between C and D: at C, no other stop is near.
    await t.sql`update loop_stops set lat = ${up(2800).lat} where id = ${t.stops.c2}`;
    const driver = await t.createDriver();
    const behind = await t.waitAt({ spot: { ...up(2600), nextStopId: t.stops.b2 } });
    const atC2 = await t.waitAt({ stopId: t.stops.c2 });
    const atStart = await t.waitAt({ spot: { ...up(2230), nextStopId: t.stops.b2 } });
    const ahead = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } });
    const atB2 = await t.waitAt({ stopId: t.stops.b2 });
    const people = [behind, atC2, atStart, ahead, atB2];
    for (const { id } of people) await t.waitingSince(id, 300);
    assert.deepEqual(await t.drive(driver, C, 60), { reachedStopId: t.stops.c, served: 0 });
    assert.deepEqual(await t.drive(driver, up(2110), 45), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, up(2080), 40), { reachedStopId: null, served: 1 });
    // No signal at the one ahead.
    assert.deepEqual(await t.drive(driver, up(1900), 25), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, B), { reachedStopId: t.stops.b2, served: 2 });
    assert.deepEqual(await Promise.all(people.map(({ id }) => t.status(id))), ["waiting", "waiting", "served", "served", "served"]);
  });
});

test("a new start of duty just before the stop, then a stand at it: who begins to wait meanwhile is told at the stop, but not behind the e-trike", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    // 50 m behind the first place, and 94 m before C.
    const behind = { spot: { ...up(2130), nextStopId: t.stops.c } };
    const [early, late, atStop] = [await t.waitAt(behind), await t.waitAt(behind), await t.waitAt({ stopId: t.stops.c })];
    await t.waitingSince(early.id, 300);
    for (const { id } of [late, atStop]) await t.waitingSince(id, 60);
    assert.deepEqual(await t.drive(driver, up(2180), 100), { reachedStopId: t.stops.c, served: 0 });
    for (const secondsAgo of [90, 75, 45, 30]) assert.deepEqual(await t.drive(driver, C, secondsAgo), { reachedStopId: null, served: 0 }, `${secondsAgo} s ago`);
    assert.deepEqual(await t.drive(driver, up(2400), 15), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, up(2430), 10), { reachedStopId: null, served: 2 });
    assert.deepEqual(await Promise.all([early, late, atStop].map(({ id }) => t.status(id))), ["served", "waiting", "served"]);
  });
});

test("the next stop serves a spot only when the e-trike has passed it while they waited", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    // No signal between B and C: the e-trike was not yet at B when this one began to wait.
    const lost = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    await t.sql`update etrike_waits set created_at = now() - interval '5 minutes' where id = ${lost.id}`;
    await t.reached(driver, t.stops.b, 60);
    // This one saw it drive away.
    const missed = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    // And this one stands a few steps before the stop.
    const close = await t.waitAt({ spot: { ...up(2190), nextStopId: t.stops.c } });
    assert.deepEqual(await t.drive(driver, C), { reachedStopId: t.stops.c, served: 2 });
    assert.deepEqual([await t.status(lost.id), await t.status(missed.id), await t.status(close.id)], ["served", "waiting", "served"]);
    // The next one takes them.
    const other = await t.createDriver();
    await t.reached(other, t.stops.b);
    assert.deepEqual(await t.drive(other, SPOT), { reachedStopId: null, served: 1 });
    assert.equal(await t.status(missed.id), "served");
  });
});

test("no signal at the spot: seen before it and then past it, the e-trike has served who was waiting", { skip }, async () => {
  await withRoute(async (t) => {
    // Everyone began to wait after the e-trike had left B.
    const people = async (since: number) => {
      const [ahead, behind, back] = [await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } }), await t.waitAt({ spot: { ...up(1200), nextStopId: t.stops.c } }), await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } })];
      for (const { id } of [ahead, behind, back]) await t.waitingSince(id, since);
      const unseen = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
      return { all: [ahead, behind, back, unseen], left: async () => Promise.all([ahead, behind, back, unseen].map(({ id }) => t.status(id))) };
    };
    for (const [place, reachedStopId] of [[up(1900), null], [C, t.stops.c], [D, t.stops.d]] as const) {
      const driver = await t.createDriver();
      await t.reached(driver, t.stops.b, 90);
      const { all, left } = await people(60);
      assert.deepEqual(await t.drive(driver, up(1320), 30), { reachedStopId: null, served: 0 });
      assert.deepEqual(await t.drive(driver, place), { reachedStopId, served: 1 }, `next seen at ${place.lat}`);
      // It was past the second one already, goes the other way for the third, and the last one began while nobody saw it.
      assert.deepEqual(await left(), ["served", "waiting", "waiting", "waiting"]);
      for (const { id, user } of all) await t.api("POST", `/etrike/waits/${id}/cancel`, user);
    }
  });
});

test("an e-trike that turned half-way serves who it was near, not everyone before the stop across the road", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const atStop = await t.waitAt({ stopId: t.stops.c2 });
    // They all began to wait before the e-trike left C; it turns 600 m after it, and D is 500 m further.
    const near = await t.waitAt({ spot: { ...up(2400), nextStopId: t.stops.c2 } });
    const beyond = await t.waitAt({ spot: { ...up(3100), nextStopId: t.stops.c2 } });
    const beforeD = await t.waitAt({ spot: { ...up(3000), nextStopId: t.stops.d } });
    for (const { id } of [atStop, near, beyond, beforeD]) await t.waitingSince(id, 300);
    await t.reached(driver, t.stops.c, 80);
    // On the way to D it may pass someone who waits for the way back.
    for (const [metres, secondsAgo] of [[2400, 50], [2800, 40], [2650, 30], [2500, 20]] as const) {
      assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 }, `${metres} m`);
    }
    // Two positions 100 m back: from here on it is on the way back.
    assert.deepEqual(await t.drive(driver, up(2400), 10), { reachedStopId: null, served: 1 });
    assert.deepEqual(await t.drive(driver, C), { reachedStopId: t.stops.c2, served: 1 });
    assert.deepEqual(await Promise.all([atStop, near, beyond, beforeD].map(({ id }) => t.status(id))), ["served", "served", "waiting", "waiting"]);
  });
});

test("back behind C, turned or not: who waits after the stop across the road is served, and D still counts", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const atStop = await t.waitAt({ stopId: t.stops.c2 });
    const after = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } });
    for (const { id } of [atStop, after]) await t.waitingSince(id, 300);
    await t.reached(driver, t.stops.c, 80);
    // 100 m after C it goes back: too soon to know at the stop across the road whether it turned.
    for (const [metres, secondsAgo] of [[2320, 55], [2200, 50], [2050, 45], [1850, 40]] as const) {
      assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 }, `${metres} m`);
    }
    assert.deepEqual(await t.drive(driver, SPOT, 35), { reachedStopId: null, served: 1 });
    // It had not turned: the people across the road wait on.
    assert.deepEqual(await t.drive(driver, C, 25), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, D), { reachedStopId: t.stops.d, served: 0 });
    assert.deepEqual([await t.status(atStop.id), await t.status(after.id)], ["waiting", "served"]);
  });
});

test("back to C itself for someone, and then on: that looks like the way back, but who waits before D and at D is served", { skip }, async () => {
  for (const hasSignal of [true, false]) {
    await withRoute(async (t) => {
      const driver = await t.createDriver();
      const beforeD = await t.waitAt({ spot: { ...up(2900), nextStopId: t.stops.d } });
      const later = await t.waitAt({ spot: { ...up(2700), nextStopId: t.stops.d } });
      const atD = await t.waitAt({ stopId: t.stops.d });
      for (const { id } of [beforeD, atD]) await t.waitingSince(id, 300);
      await t.waitingSince(later.id, 30);
      await t.reached(driver, t.stops.c, 100);
      for (const [metres, secondsAgo] of [[2424, 90], [2424, 80], [2310, 70]] as const) {
        assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 }, `${metres} m`);
      }
      assert.deepEqual(await t.drive(driver, C, 60), { reachedStopId: t.stops.c2, served: 0 });
      if (hasSignal) {
        for (const [metres, secondsAgo] of [[2380, 52], [2430, 46]] as const) {
          assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 }, `${metres} m`);
        }
        assert.deepEqual(await t.drive(driver, up(2920), 25), { reachedStopId: null, served: 1 }, "near who waits before D");
      }
      assert.deepEqual(await t.drive(driver, D), { reachedStopId: t.stops.d, served: hasSignal ? 1 : 2 });
      // Who began to wait when the e-trike was on its way may have seen it drive away.
      assert.deepEqual(await Promise.all([beforeD, atD, later].map(({ id }) => t.status(id))), ["served", "served", "waiting"]);
    });
  }
});

test("back to C for someone, and then on: who waited there then is served when that shows, and who came later waits on", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    /** At C, 60 m and 120 m after it, since the e-trike was last seen before that. */
    const people = async (secondsAgo: number) => {
      const waits = [await t.waitAt({ stopId: t.stops.c }), await t.waitAt({ spot: { ...up(2270), nextStopId: t.stops.d } }),
        await t.waitAt({ spot: { ...up(2340), nextStopId: t.stops.d } })];
      for (const { id } of waits) await t.waitingSince(id, secondsAgo);
      return () => Promise.all(waits.map(({ id }) => t.status(id)));
    };
    await t.reached(driver, t.stops.c, 120);
    for (const [metres, secondsAgo] of [[2424, 90], [2524, 80], [2424, 60], [2310, 50]] as const) await t.drive(driver, up(metres), secondsAgo);
    const inTime = await people(47);
    // It stands a few metres before the stop, so not on the road to D yet.
    assert.deepEqual(await t.drive(driver, up(2210), 45), { reachedStopId: t.stops.c2, served: 0 });
    assert.deepEqual(await t.drive(driver, up(2210), 40), { reachedStopId: null, served: 0 });
    const late = await people(35);
    assert.deepEqual(await t.drive(driver, up(2370), 25), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, up(2430), 20), { reachedStopId: null, served: 3 });
    assert.deepEqual([await inTime(), await late()], [["served", "served", "served"], ["waiting", "waiting", "waiting"]]);
  });
});

test("back to C with a Full e-trike: who waits before D is served only when it had a place there", { skip }, async () => {
  for (const [offAtC, onAgain] of [[true, false], [true, true], [false, false]] as const) {
    await withRoute(async (t) => {
      const driver = await t.createDriver();
      const atC = await t.waitAt({ stopId: t.stops.c });
      const beforeD = await t.waitAt({ spot: { ...up(2330), nextStopId: t.stops.d } });
      const atD = await t.waitAt({ stopId: t.stops.d });
      for (const { id } of [atC, beforeD, atD]) await t.waitingSince(id, 300);
      await t.reached(driver, t.stops.c, 120);
      await t.store.setFull(driver.id, true);
      for (const [metres, secondsAgo] of [[2424, 90], [2524, 80], [2424, 60], [2310, 50]] as const) await t.drive(driver, up(metres), secondsAgo);
      assert.deepEqual(await t.drive(driver, C, 45), { reachedStopId: t.stops.c2, served: 0 });
      // Someone gets off at C, or only after the person who waits 100 m further on.
      if (offAtC) await t.store.setFull(driver.id, false);
      await t.drive(driver, C, 40);
      // The next one gets on, and it is Full again.
      if (onAgain) await t.store.setFull(driver.id, true);
      await t.drive(driver, up(2370), 25);
      await t.store.setFull(driver.id, onAgain);
      await t.drive(driver, up(2430), 20);
      await t.store.setFull(driver.id, false);
      assert.deepEqual(await t.drive(driver, D), { reachedStopId: t.stops.d, served: 1 });
      const statuses = await Promise.all([atC, beforeD, atD].map(({ id }) => t.status(id)));
      assert.deepEqual(statuses, [offAtC ? "served" : "waiting", offAtC && !onAgain ? "served" : "waiting", "served"], `off at C ${offAtC}, on again ${onAgain}`);
    });
  }
});

test("on the way back nobody who waits before the turning stop is told, also while the e-trike stands across the road", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const openWay = { lastStopId: t.stops.c, lastStopAtMs: Date.now() - 200_000, leftM: { least: 1112, most: 1112 }, farthestM: 1112 };
    await t.reached(driver, t.stops.c2, 60, { openWay });
    const beforeD = await t.waitAt({ spot: { ...up(2264), nextStopId: t.stops.d } });
    await t.waitingSince(beforeD.id, 50);
    for (const [metres, secondsAgo] of [[2224, 40], [2226, 35], [2221, 30], [2228, 25], [2230, 20], [2190, 15], [2100, 5]] as const) {
      assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 }, `${metres} m`);
    }
    assert.equal(await t.status(beforeD.id), "waiting");
  });
});

test("an older position after a newer one changes no notes, also while the e-trike is Full", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    await t.reached(driver, t.stops.c, 80);
    await t.store.setFull(driver.id, true);
    for (const [metres, secondsAgo] of [[2700, 20], [2800, 10]] as const) await t.drive(driver, up(metres), secondsAgo);
    const before = await t.store.getProgress(driver.id);
    assert.ok(before?.newestAtMs && before.wayBack?.nearestM);
    for (const [metres, secondsAgo] of [[2400, 50], [2300, 40]] as const) {
      assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 });
    }
    assert.deepEqual(await t.store.getProgress(driver.id), before);
  });
});

test("a Full e-trike drives past a spot and has a place again before the next stop: they still wait", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const wait = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    const further = await t.waitAt({ spot: { ...up(2100), nextStopId: t.stops.c } });
    for (const { id } of [wait, further]) await t.waitingSince(id, 300);
    await t.reached(driver, t.stops.b, 90);
    await t.store.setFull(driver.id, true);
    for (const [metres, secondsAgo] of [[1500, 40], [1670, 30]] as const) {
      assert.deepEqual(await t.drive(driver, up(metres), secondsAgo), { reachedStopId: null, served: 0 });
    }
    // Someone gets off here.
    await t.store.setFull(driver.id, false);
    assert.deepEqual(await t.drive(driver, up(1850), 20), { reachedStopId: null, served: 0 });
    assert.deepEqual(await t.drive(driver, C), { reachedStopId: t.stops.c, served: 1 });
    assert.deepEqual([await t.status(wait.id), await t.status(further.id)], ["waiting", "served"]);
  });
});

test("two e-trikes at the spot at once: one of them serves it", { skip }, async () => {
  await withRoute(async (t) => {
    const drivers = [await t.createDriver(), await t.createDriver()];
    await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    for (const driver of drivers) await t.reached(driver, t.stops.b);
    const answers = await Promise.all(drivers.map((driver) => t.drive(driver, SPOT)));
    assert.equal(answers[0]!.served + answers[1]!.served, 1);
  });
});

test("the driver sees the spots without who it is, and the stop's number still includes them", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const spot = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    const back = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.b2 } });
    await t.waitAt({ stopId: t.stops.c });
    const gone = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    await t.api("POST", `/etrike/waits/${gone.id}/cancel`, gone.user);

    const { status, json } = await t.api("GET", "/drivers/me/etrike-route", driver, undefined, EJEEP);
    assert.equal(status, 200);
    assert.doesNotThrow(() => GetMyEtrikeRouteResponse.parse(json));
    const { assignment } = json;
    assert.equal(assignment.stopsVersion, 7);
    assert.deepEqual(assignment.spotWaits, [
      { id: spot.id, lat: spot.json.wait.spot.lat, lon: spot.json.wait.spot.lon, nextStopId: t.stops.c, label: "Between B and C" },
      { id: back.id, lat: back.json.wait.spot.lat, lon: back.json.wait.spot.lon, nextStopId: t.stops.b2, label: "Between C' and B'" },
    ]);
    const counts = assignment.stops.map((s: any) => [s.name, s.waitingCount, s.spotWaitingCount]);
    assert.deepEqual(counts, [["A", 0, 0], ["B", 0, 0], ["C", 2, 1], ["D", 0, 0], ["C'", 0, 0], ["B'", 1, 1]]);
    const text = JSON.stringify(json);
    for (const secret of [spot.user.id, back.user.id, "@example.test", "Secret Name"]) assert.ok(!text.includes(secret), secret);
  });
});

test("the passenger's route: how long until an e-trike is at my spot", { skip }, async () => {
  await withRoute(async (t) => {
    const driver = await t.createDriver();
    const at = (place: Point) => t.sql`update driver_profiles set current_lat = ${place.lat}, current_lon = ${place.lon}, last_location_at = now() where user_id = ${driver.id}`;
    const detail = async (user: Account) => {
      const { json } = await t.api("GET", `/etrike/routes/${t.routeId}`, user);
      assert.doesNotThrow(() => GetEtrikeRouteResponse.parse(json));
      return json;
    };
    const mySpot = async (user: Account) => (await detail(user)).vehicles[0].etaToMySpotSeconds;
    const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 3, `${actual}, not ${expected}`);

    const { user, json } = await t.waitAt({ spot: { ...SPOT, nextStopId: t.stops.c } });
    await at(A);
    assert.equal(await mySpot(user), null, "starting soon");
    await t.reached(driver, t.stops.a);
    const seen = await detail(user);
    assert.deepEqual(seen.myWait, json.wait);
    assert.deepEqual(seen.stops.map((s: any) => [s.waitingCount, s.spotWaitingCount])[2], [1, 1]);
    close(seen.vehicles[0].etaToMySpotSeconds, 180);
    close(seen.vehicles[0].etas.find((e: any) => e.stopId === t.stops.c).etaSeconds, 240);
    // Past me on this leg: it comes again after a whole loop.
    await t.reached(driver, t.stops.b, 90);
    await at(up(1900));
    close(await mySpot(user), 810);

    // At a stop, and for someone who is not waiting, there is no spot.
    const stop = await t.waitAt({ stopId: t.stops.c });
    assert.equal(await mySpot(stop.user), null);
    assert.equal(await mySpot(await t.createUser("passenger")), null);
    await t.api("POST", `/etrike/waits/${json.wait.id}/cancel`, user);
    assert.equal(await mySpot(user), null);
  });
});

test("the stops are saved again while someone waits at a spot: it stays with its stop, or ends with it", { skip }, async () => {
  const keys = ["GOOGLE_MAPS_SERVER_API_KEY", "GOOGLE_PLACES_API_KEY", "OSRM_URL"];
  const saved = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  try {
    await withRoute(async (t) => {
      const { replaceEtrikeStops } = await import("./etrike-routes-db");
      const admin = await t.createUser("admin");
      const { b, c, d, c2, b2 } = t.stops;
      const [stays, ends] = [await t.waitAt({ spot: { ...SPOT, nextStopId: c } }), await t.waitAt({ spot: { ...SPOT, nextStopId: b2 } })];
      const all = [{ id: t.stops.a, i: 0 }, { id: b, i: 1 }, { id: c, i: 2 }, { id: d, i: 3 }, { id: c2, i: 4 }];
      const route = await replaceEtrikeStops(admin.id, t.routeId, {
        expectedVersion: 7, stops: all.map(({ id, i }) => ({ id, name: i === 1 ? "New B" : STOPS[i]!.name, lat: STOPS[i]!.lat, lon: STOPS[i]!.lon, isEnd: STOPS[i]!.isEnd })),
      });
      assert.deepEqual(route.stops.map((s) => [s.waitingCount, s.spotWaitingCount]), [[0, 0], [0, 0], [1, 1], [0, 0], [0, 0]]);
      const mine = async (user: Account) => (await t.api("GET", "/etrike/waits/current", user)).json.wait;
      const [kept, ended] = [await mine(stays.user), await mine(ends.user)];
      assert.deepEqual([kept.status, kept.spot.label], ["waiting", "Between New B and C"]);
      assert.deepEqual([ended.status, ended.endedReason, ended.spot.label], ["cancelled", "stop_retired", "On the route"]);
      // Without the road service there is no line: no time to the spot, and no new spots, but nothing breaks.
      const driver = await t.createDriver();
      await t.sql`update driver_profiles set current_lat = 18, current_lon = 121, last_location_at = now() where user_id = ${driver.id}`;
      await t.store.setProgress(driver.id, { routeId: t.routeId, stopsVersion: 8, lastStopId: b, lastStopAtMs: Date.now() });
      const { json } = await t.api("GET", `/etrike/routes/${t.routeId}`, stays.user);
      assert.deepEqual([json.polyline, json.vehicles[0].etaToMySpotSeconds], [null, null]);
      refused(await t.waitAt({ spot: SPOT }), "NO_ROAD_LINE");
      assert.deepEqual(await t.drive(driver, SPOT), { reachedStopId: null, served: 1 });
    });
  } finally {
    keys.forEach((key, i) => { if (saved[i] !== undefined) process.env[key] = saved[i]; });
  }
});

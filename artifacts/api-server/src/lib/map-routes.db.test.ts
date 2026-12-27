import assert from "node:assert/strict";
import test from "node:test";
import { GetMapRoutesResponse } from "@workspace/api-zod";
import { ejeepTestSkip as skip, withEjeep, type Account, type Ejeep } from "./ejeep-test-kit";
import { ALL_STOPS, polylineOf } from "./fixtures/saved-loop";
import { ETRIKE_ROAD, ETRIKE_STOPS, mapEtrikes, rawGet } from "./map-test-kit";
import { decodeLine } from "./road-line";

/**
 * GET /map/routes (release 2, contract 4.2) against a real Postgres and the
 * real server. Skipped unless TEST_DATABASE_URL and REDIS_URL are set.
 */

async function ask(t: Ejeep, user: Account, headers: Record<string, string> = {}) {
  const answer = await rawGet(`${t.base}/map/routes`, user, headers);
  const json = answer.body ? JSON.parse(answer.body) : null;
  // The zod schema drops what the contract does not name, so this also proves that nothing more is sent.
  if (answer.status === 200) assert.deepEqual(GetMapRoutesResponse.parse(json), json);
  return { ...answer, json, etag: answer.headers.etag! };
}

/** One entry for each stop, none of them off the line or backwards. */
function assertLaid(line: { polyline: string; lengthM: number; stopMeasuresM: number[]; stopPinned: boolean[] }, stops: unknown[]) {
  assert.deepEqual([line.stopMeasuresM.length, line.stopPinned.length], [stops.length, stops.length]);
  assert.ok(Math.abs(decodeLine(line.polyline)!.lengthM - line.lengthM) < 1);
  assert.deepEqual(line.stopMeasuresM, [...line.stopMeasuresM].sort((a, b) => a - b));
  assert.ok(line.stopMeasuresM[0]! >= 0 && line.stopMeasuresM.at(-1)! <= line.lengthM);
}

test("map routes: passengers and drivers get them; admins and visitors do not", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    for (const user of [await t.passenger(), t.driver]) {
      const answer = await ask(t, user);
      assert.equal(answer.status, 200, answer.body);
      assert.equal(answer.headers["cache-control"], "private, max-age=300");
      assert.equal(answer.etag, `"${answer.json.version}"`);
      assert.deepEqual([answer.json.hopRadiusM, answer.json.attribution], [100, "© OpenStreetMap contributors"]);
    }
    for (const role of ["admin", "superadmin", "developer"]) {
      const refused = await ask(t, await t.createUser(role));
      assert.equal(refused.status, 403, role);
      assert.doesNotMatch(refused.headers["cache-control"] ?? "", /max-age/, "a refusal is not kept");
    }
    assert.equal((await rawGet(`${t.base}/map/routes`, null)).status, 401);
  });
});

test("map routes: both e-jeep roads, with 4 stops unpinned and with every stop pinned", { skip }, async (ctx) => {
  for (const pinned of [undefined, ALL_STOPS]) {
    await withEjeep(ctx, { pinned }, async (t) => {
      const { json: { ejeep } } = await ask(t, await t.passenger());
      assert.deepEqual([ejeep.serviceId, ejeep.unitLabel], [t.serviceId, "EJ-1"]);
      assert.deepEqual(ejeep.directions.map((d: any) => d.direction), ["to_asc", "to_pudtol"]);
      const lists = [t.stops.outboundStops, t.stops.returnStops];
      ejeep.directions.forEach((direction: any, i: number) => {
        assert.deepEqual(direction.stops, lists[i]!.map((s) => ({ key: s.key, name: s.name, lat: s.lat ?? null, lon: s.lon ?? null })));
        assertLaid(direction.line, direction.stops);
        assert.deepEqual(direction.line.stopPinned, lists[i]!.map((s) => s.lat != null));
        assert.equal(direction.noLineReason, null);
      });
      assert.notEqual(ejeep.directions[0].line.polyline, ejeep.directions[1].line.polyline);
    });
  }
});

test("map routes: an e-jeep road is hidden until it is confirmed, and then the ETag changes", { skip }, async (ctx) => {
  await withEjeep(ctx, { confirmed: false }, async (t) => {
    const [user, admin] = [await t.passenger(), await t.createUser("admin")];
    const { rows: [loop] } = await t.db.execute<{ id: number }>(
      t.sql`insert into loop_routes (name, route_polyline) values (${`Saved loop ${t.serviceId}`}, ${t.loop.polyline}) returning id`);
    try {
      const { json: { service } } = await t.call("POST", "/admin/fixed-loop/service/road-line/from-saved-loop", admin);
      const { outbound, return: back } = service.roadLines;
      assert.deepEqual([outbound.status, back.status], ["needs_check", "needs_check"]);

      const hidden = await ask(t, user);
      assert.deepEqual(hidden.json.ejeep.directions.map((d: any) => [d.line, d.noLineReason]), [[null, "not_ready"], [null, "not_ready"]]);
      for (const polyline of [outbound.polyline, back.polyline, t.loop.polyline]) {
        assert.ok(!hidden.body.includes(JSON.stringify(polyline)), "the road is nowhere in the answer");
      }
      assert.ok(!hidden.body.includes("Saved loop"), "the saved loop is not a route to show");

      const same = await ask(t, user, { "if-none-match": hidden.etag });
      assert.deepEqual([same.status, same.body, same.etag], [304, "", hidden.etag]);

      const confirm = await t.call("POST", "/admin/fixed-loop/service/road-line/confirm", admin, { direction: "outbound", builtAt: outbound.builtAt });
      assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
      const shown = await ask(t, user, { "if-none-match": hidden.etag });
      assert.equal(shown.status, 200, "the phone's copy is out of date");
      assert.notEqual(shown.etag, hidden.etag);
      assert.notEqual(shown.json.version, hidden.json.version);
      const [toAsc, toPudtol] = shown.json.ejeep.directions;
      assert.deepEqual([toAsc.line.polyline, toAsc.noLineReason], [outbound.polyline, null]);
      assert.deepEqual([toPudtol.line, toPudtol.noLineReason], [null, "not_ready"], "one direction each");
      assert.equal((await ask(t, user, { "if-none-match": shown.etag })).status, 304);
    } finally {
      await t.db.execute(t.sql`delete from loop_routes where id = ${loop!.id}`);
    }
  });
});

test("map routes: e-trike routes with their stops; a straight-line guess is never sent as a road", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const etrikes = mapEtrikes(t);
    try {
      const good = await etrikes.route("Good");
      const guess = await etrikes.route("Guess", { source: "haversine_fallback", polyline: polylineOf(ETRIKE_STOPS) });
      const none = await etrikes.route("None", { polyline: null, source: null });
      const elsewhere = await etrikes.route("Elsewhere", { polyline: t.loop.polyline });
      const off = await etrikes.route("Off", { active: false });
      const answer = await ask(t, await t.passenger());
      const found = (id: number) => answer.json.etrikeRoutes.find((r: any) => r.id === id);

      const route = found(good.id);
      assert.deepEqual([route.name, route.fare, route.municipality, route.stopsVersion], [good.name, 15, "Luna", 7]);
      assert.deepEqual(route.stops.map((s: any) => [s.id, s.name, s.sequence, s.isEnd, s.directionLabel]), [
        [good.stopIds[0], "Market", 1, true, "towards Plaza"],
        [good.stopIds[1], "School", 2, false, "towards Plaza"],
        [good.stopIds[2], "Plaza", 3, true, "towards Market"],
      ]);
      assert.equal(route.line.polyline, ETRIKE_ROAD);
      assertLaid(route.line, route.stops);
      assert.ok(route.line.lengthM - route.line.stopMeasuresM[2] > 1500, "the road goes on from the last stop back to the first");
      for (const { id } of [guess, none, elsewhere]) {
        assert.equal(found(id).line, null);
        assert.equal(found(id).stops.length, 3);
      }
      assert.equal(found(off.id), undefined);
    } finally {
      await etrikes.cleanup();
    }
  });
});

test("map routes: no vehicle, driver, plate or position, and moving vehicles do not change the ETag", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const etrikes = mapEtrikes(t);
    try {
      const user = await t.passenger();
      const { id } = await etrikes.route("Busy");
      const before = await ask(t, user);
      const driver = await etrikes.driver(id, "ET-SECRET", { at: { lat: 17.104321, lon: 121.604321 } });
      await t.db.execute(t.sql`update driver_profiles set is_on_shift = true where user_id = ${t.driver.id}`);
      await t.vehicleAt({ lat: 17.412345, lon: 121.212345 });
      await t.trip({ status: "on_route", current: 1 });
      const after = await ask(t, user);
      assert.equal(after.etag, before.etag);
      for (const secret of ["PLATE", "ET-SECRET", t.driver.id, driver.id, "17.412345", "17.104321", "Rider"]) assert.ok(!after.body.includes(secret), secret);
      assert.doesNotMatch(after.body, /"[^"]*(driver|vehicle|plate|captured)[^"]*":/i);
    } finally {
      await etrikes.cleanup();
    }
  });
});

test("map routes: with the e-jeep service switched off only the e-trikes are left", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    const { status, json } = await ask(t, await t.passenger());
    assert.deepEqual([status, json.ejeep], [200, null]);
    assert.ok(Array.isArray(json.etrikeRoutes));
  });
});

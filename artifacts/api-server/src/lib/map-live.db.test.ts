import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { GetMapCtrikeResponse, GetMapLiveResponse } from "@workspace/api-zod";
import { ejeepTestSkip as skip, withEjeep, type Ejeep } from "./ejeep-test-kit";
import { mapCtrikes, mapEtrikes, rawGet } from "./map-test-kit";

/**
 * GET /map/live and /map/live/c-trikes/{driverId} (release 2, contract 4.3)
 * against a real Postgres and the real server. Skipped unless
 * TEST_DATABASE_URL and REDIS_URL are set. Other test files may have vehicles
 * online at the same time, so each test looks for its own.
 */

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const { memoryEtrikeLiveStore, setEtrikeLiveStoreForTests } = await import("./etrike-live");
  setEtrikeLiveStoreForTests(memoryEtrikeLiveStore());
});
after(async () => {
  if (!skip) (await import("./etrike-live")).setEtrikeLiveStoreForTests(null);
});

type Live = Awaited<ReturnType<typeof import("./map-live").buildMapLive>>;

/** What the apps get, checked: nothing the contract does not name, and the counts are the pins. */
function checked(live: unknown): Live {
  const json = JSON.parse(JSON.stringify(live));
  assert.deepEqual(JSON.parse(JSON.stringify(GetMapLiveResponse.parse(json))), json);
  for (const part of ["ejeep", "etrikes", "ctrikes"]) assert.equal(json[part].online, json[part].vehicles.length, part);
  return json;
}
/** Built now, not shared with an earlier call. */
async function live(...args: Parameters<typeof import("./map-live").buildMapLive>) {
  return checked(await (await import("./map-live")).buildMapLive(...args));
}

async function withVehicles(ctx: { skip: (why: string) => void }, fn: (t: Ejeep & { etrikes: ReturnType<typeof mapEtrikes>; ctrikes: ReturnType<typeof mapCtrikes>; onShift: (on?: boolean) => Promise<unknown> }) => Promise<void>) {
  await withEjeep(ctx, {}, async (t) => {
    const [etrikes, ctrikes] = [mapEtrikes(t), mapCtrikes(t)];
    const onShift = (on = true) => t.db.execute(t.sql`update driver_profiles set is_on_shift = ${on} where user_id = ${t.driver.id}`);
    try { await fn({ ...t, etrikes, ctrikes, onShift }); } finally {
      await ctrikes.cleanup();
      await etrikes.cleanup();
    }
  });
}

test("live map: all three services for a passenger, with nothing private in it", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    await t.onShift();
    await t.vehicleAt(t.at(0, 500));
    const runId = await t.trip({ status: "on_route", current: 0 });
    const route = await t.etrikes.route("Town");
    const etrike = await t.etrikes.driver(route.id, "ET-7");
    const ctrike = await t.ctrikes.driver("Juan Miguel Dela Cruz");
    await t.db.execute(t.sql`update users set phone = '+63917' || left(id::text, 8), avatar_url = 'data:image/png;base64,PHOTO' where id in (${t.driver.id}, ${etrike.id}, ${ctrike.id})`);

    // Phones that ask at the same moment all get one answer.
    const answers = await Promise.all((await t.passengers(3)).map((passenger) => rawGet(`${t.base}/map/live`, passenger)));
    const answer = answers[0]!;
    assert.deepEqual(answers.map(({ body }) => body), Array(3).fill(answer.body));
    assert.equal(answer.status, 200, answer.body);
    assert.equal(answer.headers["cache-control"], "no-store");
    const json = checked(JSON.parse(answer.body));
    assert.deepEqual([json.staleAfterSeconds, json.unavailable], [180, []]);

    assert.equal(json.ejeep.online, 1);
    const { capturedAt, ...jeep } = json.ejeep.vehicles[0]!;
    assert.deepEqual(jeep, {
      id: (await t.run(runId)).vehicle_id, unitLabel: "EJ-1", ...t.at(0, 500), runId, direction: "to_asc", status: "on_route",
      nextStopName: "Dagupan Gym", placesFree: 29, capacity: 29,
    });
    assert.ok(Date.now() - Date.parse(String(capturedAt)) < 60_000);
    const trike = json.etrikes.vehicles.find((v) => v.id === etrike.vehicleId)!;
    assert.deepEqual([trike.routeId, trike.routeName, trike.plateNumber, trike.full, trike.directionLabel], [route.id, route.name, "ET-7", false, null]);
    const mine = json.ctrikes.vehicles.find((v) => v.driverId === ctrike.id)!;
    assert.deepEqual([mine.firstName, mine.plateNumber, mine.vehicleColor, mine.rating, mine.isNewDriver, mine.lat, mine.lon],
      ["Juan", ctrike.plate, "Red", 4.5, false, ctrike.at.lat, ctrike.at.lon]);

    for (const secret of ["Dela Cruz", "Miguel", "Rider", "PHOTO", "+63917", "@example.test", "PLATE", t.driver.id, etrike.id]) {
      assert.ok(!answer.body.includes(secret), secret);
    }
  });
});

test("live map: only for passengers", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const paths = ["/map/live", `/map/live/c-trikes/${randomUUID()}`];
    for (const path of paths) {
      for (const user of [t.driver, await t.createUser("admin"), await t.createUser("superadmin")]) {
        const refused = await rawGet(`${t.base}${path}`, user);
        assert.deepEqual([refused.status, refused.headers["cache-control"]], [403, "no-store"], path);
      }
      assert.equal((await rawGet(`${t.base}${path}`, null)).status, 401);
    }
  });
});

test("live map: a position 3 minutes old, or a driver off shift, is not online", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { id: routeId } = await t.etrikes.route("Town");
    const { id: closedId } = await t.etrikes.route("Closed", { active: false });
    const [fresh, old, offShift, closed] = [
      await t.etrikes.driver(routeId, "ET-1", { secondsAgo: 170 }), await t.etrikes.driver(routeId, "ET-2", { secondsAgo: 181 }),
      await t.etrikes.driver(routeId, "ET-3", { onShift: false }), await t.etrikes.driver(closedId, "ET-4"),
    ];
    const [freshC, oldC] = [await t.ctrikes.driver("New Fix", { secondsAgo: 170 }), await t.ctrikes.driver("Old Fix", { secondsAgo: 181 })];
    await t.onShift();
    await t.vehicleAt(t.at(0, 0), 170);
    const now = await live();
    assert.equal(now.ejeep.online, 1);
    const etrikes = now.etrikes.vehicles.map((v) => v.id);
    assert.deepEqual([fresh, old, offShift, closed].map((d) => etrikes.includes(d.vehicleId)), [true, false, false, false]);
    const ctrikes = now.ctrikes.vehicles.map((v) => v.driverId);
    assert.deepEqual([freshC, oldC].map((d) => ctrikes.includes(d.id)), [true, false]);

    await t.vehicleAt(t.at(0, 0), 181);
    assert.equal((await live()).ejeep.online, 0);
    await t.vehicleAt(t.at(0, 0));
    await t.onShift(false);
    assert.equal((await live()).ejeep.online, 0);
    await t.onShift();
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    const off = await live();
    assert.deepEqual([off.ejeep.online, off.nextEjeepDeparture, off.unavailable], [0, null, []]);
  });
});

test("live map: a c-trike that cannot be booked now is not online", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { db, sql, ctrikes } = t;
    const free = await ctrikes.driver("Free One");
    const shown = async (id: string) => (await live()).ctrikes.vehicles.some((v) => v.driverId === id);
    assert.equal(await shown(free.id), true);
    const away: Record<string, (id: string) => Promise<unknown>> = {
      "on a trip": async (id) => db.execute(sql`
        insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status, accepted_at)
        values (${(await t.passenger()).id}, ${id}, 17.1, 121.9, 17.2, 121.9, 'accepted', now())`),
      "with walk-up passengers": (id) => db.execute(sql`
        insert into walk_up_trips (driver_id, service_class, passenger_count, client_request_id) values (${id}, 'ctrike', 1, ${randomUUID()})`),
      "not available": (id) => db.execute(sql`update driver_profiles set is_available = false where user_id = ${id}`),
      "off shift": (id) => db.execute(sql`update driver_profiles set is_on_shift = false, is_available = false where user_id = ${id}`),
      "not approved": (id) => db.execute(sql`update driver_profiles set approval_status = 'revoked' where user_id = ${id}`),
      "without a subscription": (id) => db.execute(sql`update subscriptions set expires_at = now() - interval '1 minute' where user_id = ${id}`),
      "with a closed account": (id) => db.execute(sql`update users set is_active = false where id = ${id}`),
    };
    for (const [why, leave] of Object.entries(away)) {
      const driver = await ctrikes.driver("Busy Person");
      assert.equal(await shown(driver.id), true, why);
      await leave(driver.id);
      assert.equal(await shown(driver.id), false, why);
      const one = await t.call("GET", `/map/live/c-trikes/${driver.id}`, await t.passenger());
      assert.deepEqual([one.status, one.json], [404, { error: "This ride is no longer online.", code: "NOT_ONLINE" }], why);
    }
  });
});

test("live map: the e-jeep between trips, boarding and on the road, with its free places", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    await t.onShift();
    await t.vehicleAt(t.at(0, 0));
    const jeep = async () => {
      const { runId, direction, status, nextStopName, placesFree } = (await live()).ejeep.vehicles[0]!;
      return [runId, direction, status, nextStopName, placesFree];
    };
    assert.deepEqual(await jeep(), [null, null, "between_trips", null, null]);

    const runId = await t.trip({ status: "boarding", departsInMin: 10 });
    const booked = await t.book(await t.passenger(), runId, { people: 3 });
    assert.equal(booked.status, 201, JSON.stringify(booked.json));
    assert.deepEqual(await jeep(), [runId, "to_asc", "boarding", "Dagupan Gym", 26]);

    await t.db.execute(t.sql`update fixed_loop_runs set status = 'on_route', started_at = now(), driver_id = ${t.driver.id} where id = ${runId}`);
    const hop = await t.call("POST", `/fixed-loop/runs/${runId}/hops`, t.driver, { tapId: randomUUID(), kind: "on" }, { "x-move-app": "ejeep-driver" });
    assert.equal(hop.status, 200, JSON.stringify(hop.json));
    // The Capitol has a pin and is behind; the three stops before it have none.
    await t.vehicleAt(t.at(7900, 5030));
    assert.deepEqual(await jeep(), [runId, "to_asc", "on_route", "Apayao State College", hop.json.load.placesFree]);

    const back = await t.trip({ status: "on_route", direction: "to_pudtol", current: 3 });
    assert.deepEqual(await jeep(), [back, "to_pudtol", "on_route", null, 29], "at the last stop nothing comes next");
  });
});

test("live map: a trip of yesterday that the driver forgot to end is not running today", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { addDays, manilaDate } = await import("./manila-time");
    await t.onShift();
    await t.vehicleAt(t.at(0, 500));
    const passenger = await t.passenger();
    for (const status of ["on_route", "boarding"]) {
      const runId = await t.trip({ status });
      assert.equal((await live()).ejeep.vehicles[0]!.runId, runId);
      await t.db.execute(t.sql`update fixed_loop_runs set service_date = ${addDays(manilaDate(), -1)} where id = ${runId}`);
      const refused = await t.book(passenger, runId);
      assert.deepEqual([refused.status, refused.json.code], [409, "PICKUP_CLOSED"], "nobody can get on that trip");
      const { ejeep, nextEjeepDeparture } = await live();
      const { runId: shown, direction, status: state, nextStopName, placesFree } = ejeep.vehicles[0]!;
      assert.deepEqual([shown, direction, state, nextStopName, placesFree], [null, null, "between_trips", null, null]);
      assert.ok(nextEjeepDeparture, "the app books the next trip instead");
    }
  });
});

test("live map: an e-trike says which way it goes only when that is sure, and when it is full", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { getEtrikeLiveStore } = await import("./etrike-live");
    const store = getEtrikeLiveStore();
    const route = await t.etrikes.route("Town");
    const driver = await t.etrikes.driver(route.id, "ET-1");
    const shown = async () => {
      const { full, directionLabel } = (await live()).etrikes.vehicles.find((v) => v.id === driver.vehicleId)!;
      return [full, directionLabel];
    };
    assert.deepEqual(await shown(), [false, null]);
    const progress = { routeId: route.id, stopsVersion: 7, lastStopId: route.stopIds[1]!, lastStopAtMs: Date.now() };
    await store.setProgress(driver.id, progress);
    await store.setFull(driver.id, true);
    assert.deepEqual(await shown(), [true, "towards Plaza"]);
    await store.setProgress(driver.id, { ...progress, lastStopId: route.stopIds[2]! });
    assert.deepEqual(await shown(), [true, "towards Market"]);
    for (const other of [{ unsure: true as const }, { stopsVersion: 6 }, { routeId: route.id + 1 }, { lastStopAtMs: Date.now() - 11 * 60_000 }, { lastStopId: null }]) {
      await store.setProgress(driver.id, { ...progress, ...other });
      assert.deepEqual(await shown(), [true, null], JSON.stringify(other));
    }
  });
});

test("live map: the next departure is the first one that still takes bookings, after the last trip tomorrow's 6:00 AM", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { nextDeparture } = await import("./map-live");
    const { loadService } = await import("./fixed-loop");
    const { addDays, manilaDate } = await import("./manila-time");
    const { service } = (await loadService())!;
    const today = manilaDate();
    const next = async (time: string) => {
      const run = await nextDeparture(service, new Date(`${today}T${time}+08:00`));
      return run && [run.departureAt, run.direction, run.fromStopName, run.toStopName];
    };
    const iso = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`).toISOString();
    const market = "Pudtol Public Market";
    const asc = "Apayao State College";
    assert.deepEqual(await next("05:00:00"), [iso(today, "06:00"), "to_pudtol", asc, market]);
    assert.deepEqual(await next("06:20:00"), [iso(today, "06:00"), "to_pudtol", asc, market], "late, but it can still leave");
    assert.deepEqual(await next("06:20:01"), [iso(today, "06:30"), "to_asc", market, asc], "over 20 minutes late: not coming any more");
    assert.deepEqual(await next("18:50:00"), [iso(today, "18:30"), "to_asc", market, asc]);
    assert.deepEqual(await next("18:50:01"), [iso(addDays(today, 1), "06:00"), "to_pudtol", asc, market]);

    const at = async (time: string, status: string) => t.db.execute(t.sql`
      update fixed_loop_runs set status = ${status} where service_id = ${t.serviceId} and departure_at = ${iso(today, time)}`);
    await at("06:00", "on_route");
    assert.equal((await next("06:10:00"))![0], iso(today, "06:30"), "the 6:00 AM trip has left");
    await at("06:30", "cancelled");
    assert.equal((await next("06:10:00"))![0], iso(today, "07:00"));
    await at("06:00", "completed");
    await at("07:00", "boarding");
    assert.equal((await next("06:10:00"))![0], iso(today, "07:00"), "people can still get on");
    assert.equal((await next("07:25:00"))![0], iso(today, "07:00"), "also when it is late: it is boarding");
    assert.ok((await live()).nextEjeepDeparture, "the answer has it too");
  });
});

test("live map: the next departure is the first trip in the booking list that can be booked, a late one too", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const passenger = await t.passenger();
    // Only these trips today, so that the hour of the test does not matter.
    await t.call("GET", "/fixed-loop/runs", passenger);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'cancelled' where service_id = ${t.serviceId}`);
    const gone = await t.trip({ departsInMin: -21 });
    const late = await t.trip({ departsInMin: -19 });
    const soon = await t.trip({ departsInMin: 30 });
    const agree = async (runId: number) => {
      const { runs } = (await t.call("GET", "/fixed-loop/runs", passenger)).json;
      assert.equal(runs.find((run: any) => run.pickupOpen).id, runId);
      assert.equal((await live()).nextEjeepDeparture!.runId, runId);
    };
    await agree(late);
    assert.equal((await t.book(passenger, gone)).json.code, "PICKUP_CLOSED");
    assert.equal((await t.book(passenger, late)).status, 201);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'cancelled' where id = ${late}`);
    await agree(soon);
  });
});

test("live map: when one part cannot be read the others still answer", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const { MAP_PARTS } = await import("./map-live");
    await t.onShift();
    await t.vehicleAt(t.at(0, 0));
    const etrike = await t.etrikes.driver((await t.etrikes.route("Town")).id, "ET-1");
    const ctrike = await t.ctrikes.driver("Ana Reyes");
    const broken = async () => { throw new Error("connection lost"); };
    const found = (answer: Live) => [
      answer.ejeep.online === 1 && answer.nextEjeepDeparture !== null,
      answer.etrikes.vehicles.some((v) => v.id === etrike.vehicleId),
      answer.ctrikes.vehicles.some((v) => v.driverId === ctrike.id),
    ];
    assert.deepEqual(found(await live()), [true, true, true]);
    for (const [i, name] of (["ejeep", "etrikes", "ctrikes"] as const).entries()) {
      const answer = await live({ ...MAP_PARTS, [name]: broken });
      assert.deepEqual(answer.unavailable, [name]);
      assert.equal(answer[name].online, 0);
      assert.deepEqual(found(answer), [0, 1, 2].map((n) => n !== i));
    }
    const nothing = await live({ ejeep: broken, etrikes: broken, ctrikes: broken });
    assert.deepEqual([nothing.unavailable, nothing.nextEjeepDeparture], [["ejeep", "etrikes", "ctrikes"], null]);
  });
});

test("one c-trike: with its photo and vehicle, by first name only", { skip }, async (ctx) => {
  await withVehicles(ctx, async (t) => {
    const user = await t.passenger();
    const driver = await t.ctrikes.driver("Juan Miguel Dela Cruz", { totalTrips: 0 });
    await t.db.execute(t.sql`update users set phone = '+63917' || left(id::text, 8), avatar_url = 'data:image/png;base64,PHOTO' where id = ${driver.id}`);
    const answer = await rawGet(`${t.base}/map/live/c-trikes/${driver.id}`, user);
    assert.deepEqual([answer.status, answer.headers["cache-control"]], [200, "no-store"], answer.body);
    const json = JSON.parse(answer.body);
    assert.deepEqual(JSON.parse(JSON.stringify(GetMapCtrikeResponse.parse(json))), json, "nothing the contract does not name");
    const { capturedAt, ...rest } = json.driver;
    assert.ok(Date.now() - Date.parse(capturedAt) < 60_000);
    assert.deepEqual(rest, {
      driverId: driver.id, firstName: "Juan", avatarUrl: "data:image/png;base64,PHOTO", plateNumber: driver.plate, vehicleType: "c-trike",
      vehicleColor: "Red", rating: 4.5, isNewDriver: true, ...driver.at,
    });
    assert.equal((await t.call("GET", "/map/live/c-trikes/7", user)).status, 400);
    assert.equal((await t.call("GET", `/map/live/c-trikes/${randomUUID()}`, user)).status, 404);
    // The LGU's vehicles are not here, whoever asks for them.
    const etrike = await t.etrikes.driver((await t.etrikes.route("Town")).id, "ET-1");
    for (const id of [t.driver.id, etrike.id]) assert.equal((await t.call("GET", `/map/live/c-trikes/${id}`, user)).status, 404);
  });
});

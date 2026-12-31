import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { callerAddress, ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { dailyDepartures } from "./fixed-loop-schedule";
import { addDays, manilaDate } from "./manila-time";
import { watchPushes } from "./push-test-kit";

/** One day of the e-jeep as the office sees it, against a real Postgres and the real routes. */

const stop = (index: number) => ({ kind: "stop", index });
const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer)); return answer.json; };
const day = (offset: number) => addDays(manilaDate(), offset);

async function setUp(t: Ejeep) {
  const admin = await t.createUser("admin");
  const phones = await watchPushes();
  const look = async (date?: string, user = admin) => ok(await t.call("GET", `/admin/fixed-loop/day${date ? `?date=${date}` : ""}`, user));
  return {
    admin, phones, look,
    /** One trip of a day, without what is the same everywhere. */
    see: async (run: number, date?: string) => {
      const { runs, open } = await look(date);
      const { id, serviceDate, direction, departureAt, arrivalAt, ...rest } = [...runs, ...open].find((trip: { id: number }) => trip.id === run);
      return rest;
    },
    cancel: async (run: number, reason = "broken") => ok(await t.call("POST", "/admin/fixed-loop/cancel", admin, { runIds: [run], reason })),
    book: async (run: number, user: Account, people = 1, from = 0, to = 3): Promise<number> =>
      ok(await t.book(user, run, { pickup: stop(from), dropoff: stop(to), people })).reservation.id,
    board: async (id: number) => ok(await t.call("POST", `/fixed-loop/reservations/${id}/check-in`, t.driver, { action: "board" })),
    hop: async (run: number, kind = "on") => ok(await t.call("POST", `/fixed-loop/runs/${run}/hops`, t.driver, { tapId: randomUUID(), kind })),
    bookedAgo: (id: number, minutes: number) => t.db.execute(t.sql`update fixed_loop_reservations set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`),
    set: (run: number, values: ReturnType<Ejeep["sql"]>) => t.db.execute(t.sql`update fixed_loop_runs set ${values} where id = ${run}`),
    onDuty: (on: boolean, since: string | null = null) => t.db.execute(t.sql`update driver_profiles set is_on_shift = ${on}, shift_started_at = ${since} where user_id = ${t.driver.id}`),
    count: async (date: string) => (await t.rows(t.sql`select count(*)::int as n from fixed_loop_runs where service_id = ${t.serviceId} and service_date = ${date}`))[0].n as number,
  };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;
const withOffice = (ctx: { skip: (why: string) => void }, fn: (t: Ejeep, o: SetUp) => Promise<void>) =>
  withEjeep(ctx, {}, async (t) => {
    const o = await setUp(t);
    try { await fn(t, o); } finally { o.phones.stop(); }
  });

const NOTHING = {
  startedAt: null, endedAt: null, booked: 0, tooLate: 0, onBoard: 0, waiting: 0, carried: 0, lost: 0, free: 29, cancelReason: null, cancelledBy: null,
  left: true, canCancel: true, canEnd: false, comeBack: null, toCall: [], distanceKm: null, distanceSource: null,
};

test("each trip of the day: how many people, what it is, and what the office can do with it", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { see, cancel, book, bookedAgo, board, hop, set }) => {
    const [ana, ben, cora, dan] = await t.passengers(4) as [Account, Account, Account, Account];
    const planned = await t.trip({ departsInMin: 60 });
    assert.deepEqual(await see(planned), { ...NOTHING, state: "planned" });
    const [anas, bens] = [await book(planned, ana, 4, 0, 1), await book(planned, ben, 2, 1, 3)];
    const gaveUp = await book(planned, cora, 5);
    ok(await t.call("POST", `/fixed-loop/reservations/${gaveUp}/cancel`, cora, {}));
    // Ben's two sit where Ana's four sat before: four places are taken on some stretch.
    assert.deepEqual(await see(planned), { ...NOTHING, state: "planned", booked: 6, waiting: 6, free: 25 });

    // 20 minutes late: nobody can book it any more. The office still can cancel it.
    await set(planned, t.sql`departure_at = now() - interval '19 minutes'`);
    assert.equal((await see(planned)).state, "planned");
    await set(planned, t.sql`departure_at = now() - interval '21 minutes'`);
    assert.deepEqual(await see(planned), { ...NOTHING, state: "not_left", booked: 6, waiting: 6, free: 25 });
    // An hour late. A message about a cancel still helps whoever booked it in the last hour.
    await set(planned, t.sql`departure_at = now() - interval '61 minutes'`);
    assert.deepEqual(await see(planned), { ...NOTHING, state: "not_left", booked: 6, waiting: 6, free: 25, left: false });
    await bookedAgo(anas, 62);
    await bookedAgo(bens, 58);
    assert.equal((await see(planned)).tooLate, 4);
    await bookedAgo(bens, 62);
    assert.equal((await see(planned)).tooLate, 6);

    const getting = await t.trip({ status: "boarding", departsInMin: 5 });
    await book(getting, ana, 2);
    await board(await book(getting, ben, 3));
    await hop(getting);
    assert.deepEqual(await see(getting), { ...NOTHING, state: "boarding", booked: 5, onBoard: 4, waiting: 2, carried: 4, free: 23 });

    await set(getting, t.sql`status = 'on_route', started_at = now() - interval '3 minutes', driver_id = ${t.driver.id}`);
    await hop(getting, "off");
    const road = await see(getting);
    assert.equal(road.startedAt, new Date((await t.run(getting)).started_at).toISOString());
    assert.deepEqual({ ...road, startedAt: null }, { ...NOTHING, state: "on_route", booked: 5, onBoard: 3, waiting: 2, carried: 4, free: null, left: false, canCancel: false, canEnd: true });

    // Broken down: two wait in vain. Dan has no phone for messages.
    await book(planned, dan).catch(() => undefined);
    await t.db.execute(t.sql`update users set full_name = 'Ana Tumbali', phone = '09170001203' where id = ${ana.id}`);
    ok(await t.call("POST", `/admin/fixed-loop/runs/${getting}/end`, (await t.createUser("admin")), { how: "cannot_go_on", reason: "broken" }));
    // How far it drove is measured after the answer.
    const { startedAt: _s, distanceSource: _d, endedAt, ...ended } = await see(getting);
    assert.ok(Math.abs(Date.parse(endedAt) - Date.now()) < 60_000);
    assert.deepEqual({ ...ended, startedAt: null, endedAt: null, distanceSource: null }, {
      ...NOTHING, state: "ended_early", carried: 4, lost: 2, free: null, cancelReason: "broken", cancelledBy: "office", left: false, canCancel: false,
      toCall: [{ runId: getting, direction: "to_asc", departureAt: new Date((await t.run(getting)).departure_at).toISOString(), name: "Ana Tumbali", phone: "09170001203", people: 2, stop: t.stops.outboundStops[0]!.name }],
    });

    await set(planned, t.sql`departure_at = now() + interval '40 minutes'`);
    await cancel(planned, "weather");
    const gone = await see(planned);
    assert.deepEqual({ ...gone, endedAt: null, toCall: gone.toCall.length }, {
      ...NOTHING, state: "cancelled", lost: 6, free: null, cancelReason: "weather", cancelledBy: "office", left: false, canCancel: false, comeBack: "same_places", toCall: 2,
    });
    // An hour after its time nobody stands at the stop any more, and it can't come back.
    await set(planned, t.sql`departure_at = now() - interval '61 minutes'`);
    const past = await see(planned);
    assert.deepEqual([past.toCall, past.comeBack, past.lost, past.tooLate], [[], null, 6, 0]);
    // But who booked it just before the cancel does.
    await bookedAgo(bens, 58);
    assert.deepEqual((await see(planned)).toCall.map(({ people }: { people: number }) => people), [2]);

    const done = await t.trip({ status: "completed", departsInMin: -90 });
    await set(done, t.sql`ended_at = now(), distance_km = 14.2, distance_source = 'gps'`);
    const { startedAt: _t, endedAt: _e, ...finished } = await see(done);
    assert.deepEqual({ ...finished, startedAt: null, endedAt: null }, { ...NOTHING, state: "completed", free: null, left: false, canCancel: false, distanceKm: 14.2, distanceSource: "gps" });
  });
});

test("who gave the ride up, or lost it the first time, is not counted twice", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, see, cancel, book, set }) => {
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    const run = await t.trip({ departsInMin: 90 });
    await book(run, ana, 2);
    await book(run, ben, 1);
    await cancel(run);
    // 20 minutes later it comes back. Only Ana books again.
    await t.db.execute(t.sql`update fixed_loop_places set released_at = released_at - interval '20 minutes' where run_id = ${run}`);
    await t.db.execute(t.sql`update fixed_loop_reservations set run_cancelled_at = run_cancelled_at - interval '20 minutes' where run_id = ${run}`);
    await set(run, t.sql`ended_at = ended_at - interval '20 minutes'`);
    assert.deepEqual([(await see(run)).comeBack, (await see(run)).lost], ["book_again", 3]);
    ok(await t.call("POST", "/admin/fixed-loop/restore", admin, { runIds: [run] }));
    await book(run, ana, 2);
    assert.deepEqual([(await see(run)).booked, (await see(run)).lost], [2, 0]);
    await cancel(run);
    assert.deepEqual([(await see(run)).booked, (await see(run)).lost, (await see(run)).toCall.map(({ people }: { people: number }) => people)], [0, 2, [2]]);
  });
});

test("which days: today by the server's clock, six days ahead, and every past day only to read", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, look, count }) => {
    const today = await look();
    assert.deepEqual([today.date, today.today, today.lastDay, today.enabled], [day(0), day(0), day(6), true]);
    assert.ok(Math.abs(Date.parse(today.now) - Date.now()) < 60_000);
    assert.deepEqual(today.runs.map(({ departureAt }: { departureAt: string }) => departureAt), dailyDepartures(day(0)).map(({ departureAt }) => departureAt.toISOString()));
    assert.deepEqual([today.runs[0].direction, today.runs[1].direction, today.runs[0].serviceDate], ["to_pudtol", "to_asc", day(0)]);
    const last = await look(day(6));
    assert.deepEqual([last.date, last.today, last.runs.length, last.runs.every(({ state }: { state: string }) => state === "planned")], [day(6), day(0), 16, true]);
    for (const wrong of [day(7), "2026-02-30", "tomorrow", ""]) {
      const { status } = await t.call("GET", `/admin/fixed-loop/day?date=${wrong}`, admin);
      assert.equal(status, wrong === "" ? 200 : 400, wrong);
    }
    const past = await t.trip({ status: "completed", departsInMin: -24 * 60, serviceDate: day(-1) });
    assert.deepEqual((await look(day(-1))).runs.map(({ id }: { id: number }) => id), [past]);
    assert.deepEqual((await look("2026-01-05")).runs, []);
    assert.deepEqual([await count(day(-1)), await count("2026-01-05")], [1, 0], "nothing is made");

    // Switched off: no trips are made for new days, and nothing comes back.
    ok(await t.call("PUT", "/admin/fixed-loop/enabled", admin, { enabled: false, reason: "no_driver" }));
    const off = await look(day(3));
    assert.deepEqual([off.enabled, off.runs, await count(day(3))], [false, [], 0]);
    assert.deepEqual((await look(day(6))).runs.map(({ state, cancelledBy, comeBack, canCancel }: Record<string, unknown>) => [state, cancelledBy, comeBack, canCancel]), Array(16).fill(["cancelled", "switch", null, false]));
  });
});

test("the driver, where they are, and who booked the coming trips", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { look, book, bookedAgo, onDuty, cancel }) => {
    await t.db.execute(t.sql`update users set full_name = 'Benjie Orbino', phone = '09170001107' where id = ${t.driver.id}`);
    await t.vehicleAt(t.at(500, 1000), 70);
    const off = await look();
    assert.deepEqual([off.driver, off.place, off.coming], [
      { id: t.driver.id, name: "Benjie Orbino", phone: "09170001107", onDutySince: null, problem: null }, null, { people: 0, tooLate: 0, first: null },
    ]);
    const since = new Date(Date.now() - 3_600_000).toISOString();
    await onDuty(true, since);
    const on = await look(day(2));
    assert.equal(on.driver.onDutySince, since);
    assert.ok(Math.abs(Date.parse(on.place.at) - (Date.now() - 70_000)) < 30_000);
    assert.ok(on.place.near === null || typeof on.place.near.name === "string");
    for (const [change, problem] of [
      [t.sql`update driver_profiles set service_class = 'ctrike' where user_id = ${t.driver.id}`, "other_vehicle"],
      [t.sql`update driver_profiles set approval_status = 'revoked' where user_id = ${t.driver.id}`, "not_approved"],
      [t.sql`update users set is_active = false where id = ${t.driver.id}`, "account_off"],
    ] as const) {
      await t.db.execute(change);
      assert.equal((await look()).driver.problem, problem);
    }
    await t.db.execute(t.sql`update users set is_active = true where id = ${t.driver.id}`);
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'approved', service_class = 'ejeep' where user_id = ${t.driver.id}`);

    const [late, soon, far, taken] = [await t.trip({ departsInMin: 50 }), await t.trip({ departsInMin: 55 }), await t.trip({ departsInMin: 48 * 60, serviceDate: day(2) }), await t.trip({ departsInMin: 58 })];
    const users = await t.passengers(4) as [Account, Account, Account, Account];
    const lates = await book(late, users[0], 6);
    await book(soon, users[1], 2);
    await book(far, users[2], 3);
    await book(taken, users[3], 9);
    await cancel(taken);
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '61 minutes' where id = ${late}`);
    const first = await t.run(soon);
    const firstOf = (run: { departure_at: string }) => ({ serviceDate: day(0), direction: "to_asc", departureAt: new Date(run.departure_at).toISOString() });
    // The switch cancels the trip that should have left an hour ago too. Who booked it a moment ago waits for it.
    assert.deepEqual((await look(day(1))).coming, { people: 11, tooLate: 0, first: firstOf(await t.run(late)) });
    await bookedAgo(lates, 62);
    assert.deepEqual((await look(day(1))).coming, { people: 5, tooLate: 6, first: firstOf(first) });
    // One of an earlier day that never left is not cancelled by the switch. One that people were getting on is.
    await t.db.execute(t.sql`update fixed_loop_runs set service_date = ${day(-1)}, departure_at = departure_at - interval '1 day' where id = ${late}`);
    assert.deepEqual([(await look()).coming.people, (await look()).coming.tooLate], [5, 0]);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'boarding' where id = ${late}`);
    assert.deepEqual([(await look()).coming.people, (await look()).coming.tooLate], [5, 6]);
  });
});

test("what is wrong stands on every day of the page, and in the list of what waits", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, look, book, onDuty, set }) => {
    const waits = async (user = admin) => ok(await t.call("GET", "/admin/waits", user));
    assert.deepEqual([(await look()).problems, (await waits()).ejeep], [[], { problems: [] }]);
    const user = await t.passenger();
    // From Apayao State College: that stop has its place on the map here.
    const run = await t.trip({ departsInMin: 25, direction: "to_pudtol" });
    await book(run, user, 6);
    const kinds = async (date?: string) => (await look(date)).problems.map(({ kind, runId, people }: Record<string, unknown>) => [kind, runId, people]);
    assert.deepEqual(await kinds(), [["not_on_duty", run, 6]]);
    await onDuty(true, new Date().toISOString());
    assert.deepEqual(await kinds(), []);
    await set(run, t.sql`departure_at = now() - interval '12 minutes'`);
    assert.deepEqual(await kinds(day(3)), [["not_left", run, 6]]);
    // At the first stop, seen just now; and then only an old place.
    const first = t.stops.returnStops[0]!;
    const spot = { lat: first.lat! + 0.005, lon: first.lon! };
    const isThere = async () => (await look()).problems[0].atFirstStop;
    await t.vehicleAt(spot);
    assert.equal(await isThere(), true);
    await t.vehicleAt(spot, 240);
    assert.equal(await isThere(), false);
    await t.vehicleAt({ ...spot, lat: first.lat! + 0.02 });
    assert.equal(await isThere(), false);

    // A trip that nobody ended stands under "rides" in the other list.
    const open = await t.trip({ status: "on_route", departsInMin: -200 });
    await set(open, t.sql`started_at = now() - interval '195 minutes'`);
    assert.deepEqual(await kinds(), [["trip_open", open, 0], ["not_left", run, 6]]);
    const { ejeep, rides } = await waits();
    assert.deepEqual([ejeep.problems.map(({ kind, runId }: Record<string, unknown>) => [kind, runId]), rides.oldest.kind], [[["not_left", run]], "ejeep"]);
    // Yesterday's is there too, also on a page of another day.
    await set(open, t.sql`service_date = ${day(-1)}, departure_at = departure_at - interval '1 day', arrival_at = arrival_at - interval '1 day', started_at = started_at - interval '1 day'`);
    const other = await look(day(1));
    assert.deepEqual([other.open.map(({ id, canEnd }: Record<string, unknown>) => [id, canEnd]), other.problems[0].kind], [[[open, true]], "trip_open"]);
    assert.deepEqual((await look(day(-1))).open, [], "there it stands in the list of the day");

    await t.db.execute(t.sql`update driver_profiles set approval_status = 'revoked' where user_id = ${t.driver.id}`);
    assert.deepEqual((await waits()).ejeep.problems.map(({ kind }: { kind: string }) => kind), ["nobody_may_drive"]);
    assert.equal("ejeep" in (await waits(await t.createUser("municipal_admin"))), false, "not for a town");
  });
});

test("only for the province, and never stored on the way", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin }) => {
    for (const role of ["passenger", "municipal_admin", "driver_applicant"]) assert.equal((await t.call("GET", "/admin/fixed-loop/day", await t.createUser(role))).status, 403);
    assert.equal((await t.call("GET", "/admin/fixed-loop/day", t.driver)).status, 403);
    for (const path of ["day", "drivers"]) {
      const res = await fetch(`${t.base}/admin/fixed-loop/${path}`, { headers: { ...callerAddress, authorization: `Bearer ${admin.token}` } });
      assert.deepEqual([res.status, res.headers.get("cache-control")], [200, "no-store"]);
    }
  });
});

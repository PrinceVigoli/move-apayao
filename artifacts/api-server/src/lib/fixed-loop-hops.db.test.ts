import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { GetFixedLoopManifestResponse, RecordFixedLoopHopResponse } from "@workspace/api-zod";
import { passengersForReservations } from "./earnings";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { ALL_STOPS } from "./fixtures/saved-loop";
import { addDays, manilaDate } from "./manila-time";

/**
 * Release 2, contract 4.6: "+ 1 hopped on" and "− 1 got off", against a real
 * Postgres and the real routes. Taps come from a phone with a weak signal: sent
 * twice, late, out of order, from two phones, or after the trip ended.
 */

const stop = (index: number) => ({ kind: "stop", index });
const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer.json)); return answer.json; };
const refused = (answer: Answer, code: string, error?: string) => {
  assert.deepEqual([answer.status, answer.json.code], [409, code], JSON.stringify(answer.json));
  if (error) assert.equal(answer.json.error, error);
};
const place = (answer: Answer) => { const { type, number } = ok(answer).place; return `${type} ${number}`; };
const count = (answers: Answer[], kind: string) => answers.filter((a) => `${a.status}${a.json?.code ? ` ${a.json.code}` : ""}` === kind).length;
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

/** The driver's two buttons and what goes with them. */
function buttons(t: Ejeep) {
  const hop = (run: number, kind: string, more: object = {}, user: Account = t.driver) =>
    t.call("POST", `/fixed-loop/runs/${run}/hops`, user, { tapId: randomUUID(), kind, ...more });
  const booking = async (run: number, from: number, to: number, people = 1, user?: Account): Promise<number> =>
    ok(await t.book(user ?? await t.passenger(), run, { pickup: stop(from), dropoff: stop(to), people })).reservation.id;
  const checkIn = (id: number, action: string) => t.call("POST", `/fixed-loop/reservations/${id}/check-in`, t.driver, { action });
  /** The same without HTTP: all test files share one limit of requests per minute. */
  const tap = async (run: number, kind: "on" | "off"): Promise<Answer> => {
    const { recordHop } = await import("./fixed-loop-hops");
    return recordHop(run, t.driver.id, { tapId: randomUUID(), kind }).then(
      (json) => ({ status: 200, json }), ({ status, code, message }) => ({ status, json: { code, error: message } }));
  };
  return {
    on: (run: number, more: object = {}) => hop(run, "on", more),
    off: (run: number, more: object = {}) => hop(run, "off", more),
    hop, tap, booking, checkIn,
    /** `count` people hop on, one after the other. */
    fill: async (run: number, count: number) => { for (let i = 0; i < count; i++) ok(await tap(run, "on")); },
    board: async (id: number) => ok(await checkIn(id, "board")).reservation,
    control: (run: number, action: string, more: object = {}) => t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action, ...more }),
    moveTo: (run: number, index: number) => t.db.execute(t.sql`update fixed_loop_runs set status = 'on_route', current_stop_index = ${index} where id = ${run}`),
    manifest: async (run: number, view = "") => ok(await t.call("GET", `/fixed-loop/runs/${run}/manifest${view}`, t.driver)),
  };
}
const short = (load: any) => [load.onBoard, load.placesFree, load.carried];
/** No number is held twice for one stretch, whatever happened. */
async function eachPlaceOnce(t: Ejeep, run: number) {
  const twice = await t.rows(t.sql`select place_type, place_number, segment from fixed_loop_places where run_id = ${run} and released_at is null group by 1, 2, 3 having count(*) > 1`);
  assert.deepEqual(twice, []);
}

test("one tap, one person: 19 seats, then 10 standing, then FULL, wherever the e-jeep is", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, tap, manifest } = buttons(t);
    // Boarding, without any position of the e-jeep.
    const run = await t.trip({ status: "boarding" });
    const first = await on(run);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.deepEqual(RecordFixedLoopHopResponse.strict().parse(first.json), first.json, "the answer is the one in the API spec");
    assert.deepEqual([first.json.kind, first.json.replayed, first.json.place], ["on", false, { type: "seated", number: 1 }]);
    assert.deepEqual(first.json.load, { onBoard: 1, seated: 1, standing: 0, booked: 0, capacity: 29, placesFree: 28, full: false, carried: 1 });

    // A normal walk-in for every report and for the installed app.
    const row = await t.reservation(first.json.reservationId);
    assert.deepEqual(
      [row.source, row.status, row.passenger_id, row.booked_by_id, row.pickup_index, row.dropoff_index, row.pickup_kind, row.dropoff_kind, row.boarded_stop_index],
      ["walk_in", "boarded", null, t.driver.id, 0, 4, "stop", "tell_driver", 0]);
    assert.ok(Math.abs(new Date(row.boarded_at).getTime() - Date.now()) < 60_000);
    assert.deepEqual(await t.held(row.id), ["seated 1: 0,1,2,3"]);
    const [ticket] = (await manifest(run)).reservations;
    assert.deepEqual([ticket.passengerName, ticket.seats, ticket.dropoffName, ticket.canCancel], ["Walk-in", [1], "Anywhere (passenger tells the driver)", false]);

    // Far away from the road: the position is never looked at.
    await t.vehicleAt({ lat: 14.6, lon: 121 });
    for (let n = 2; n <= 29; n++) {
      const answer = n % 9 === 1 ? await on(run) : await tap(run, "on");
      assert.equal(place(answer), n <= 19 ? `seated ${n}` : `standing ${n - 19}`);
      assert.deepEqual(short(answer.json.load), [n, 29 - n, n]);
    }
    refused(await on(run), "FULL", "No place left. 1 person was not counted.");
    const { load } = await manifest(run);
    assert.deepEqual(load, { onBoard: 29, seated: 19, standing: 10, booked: 0, capacity: 29, placesFree: 0, full: true, carried: 29 });
    assert.equal((await t.reservationsOf(run)).length, 29, "the refused tap left nothing");
    assert.equal((await t.rows(t.sql`select id from fixed_loop_taps where run_id = ${run}`)).length, 29);

    // Someone gets off, and the place is there again.
    assert.equal(place(await off(run)), "standing 10");
    assert.equal(place(await on(run)), "standing 10");
    refused(await on(run), "FULL");
    assert.equal((await manifest(run)).load.carried, 30);
  });
});

test("many taps at the same moment: each has its own place, and the e-jeep is never overfull", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, fill, booking, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route", current: 1 });
    const ten = await Promise.all(times(10, () => on(run)));
    assert.deepEqual(ten.map(place).sort(), times(10, (i) => `seated ${i + 1}`).sort());
    assert.deepEqual(ten.map((a) => a.json.load.onBoard).sort((a, b) => a - b), times(10, (i) => i + 1), "each answer counts itself");
    assert.equal(new Set(ten.map((a) => a.json.reservationId)).size, 10);

    // 10 more for the last 7 places, while two passengers book too.
    await fill(run, 12);
    const people = await t.passengers(2);
    const [booked, more] = await Promise.all([
      Promise.all(people.map((p) => t.book(p, run, { pickup: stop(2), dropoff: stop(4), people: 3 }))),
      Promise.all(times(10, () => on(run))),
    ]);
    const { load } = await manifest(run);
    assert.deepEqual([count(more, "200"), count(more, "409 FULL")], [7, 3], "a place booked only from the next stop is free until then");
    assert.equal(load.onBoard, 29);
    assert.equal(load.booked, 3 * count(booked, "201"));
    await eachPlaceOnce(t, run);

    // On and off together: the total is right whatever comes first.
    const next = await t.trip({ status: "on_route" });
    await fill(next, 5);
    const mixed = await Promise.all([...times(6, () => on(next)), ...times(4, () => off(next))]);
    assert.equal(count(mixed, "200"), 10, JSON.stringify(mixed.map((a) => a.json)));
    assert.deepEqual(short((await manifest(next)).load), [7, 22, 11]);
    await eachPlaceOnce(t, next);
    // More taps than people.
    const outs = await Promise.all(times(10, () => off(next)));
    assert.deepEqual([count(outs, "200"), count(outs, "409 NOBODY_ON_BOARD")], [7, 3]);
    assert.equal(new Set(outs.filter((a) => a.status === 200).map((a) => a.json.reservationId)).size, 7);
    refused(await off(next), "NOBODY_ON_BOARD", "Nobody is on board.");
    assert.deepEqual(short((await manifest(next)).load), [0, 29, 11]);
    await booking(next, 2, 4);
    refused(await off(next), "NOBODY_ON_BOARD");
  });
});

test("the same tap again: one person, the same answer, also after the trip has ended", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, control, hop, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const tapId = randomUUID();
    // The phone did not get an answer and sends it again, five times at once.
    const same = await Promise.all(times(5, () => on(run, { tapId })));
    assert.equal(count(same, "200"), 5);
    assert.equal(same.filter((a) => !a.json.replayed).length, 1);
    assert.equal(new Set(same.map((a) => a.json.reservationId)).size, 1);
    assert.equal((await t.reservationsOf(run)).length, 1);
    // Every phone hears of it once.
    assert.equal(t.published.length, 1, t.published.join());

    ok(await on(run));
    const offTap = randomUUID();
    const outs = await Promise.all(times(3, () => off(run, { tapId: offTap })));
    assert.deepEqual(outs.map(place), times(3, () => "seated 2"));
    // The old answer with the count of now.
    const again = await on(run, { tapId });
    assert.deepEqual([again.json.replayed, place(again), again.json.reservationId], [true, "seated 1", same[0]!.json.reservationId]);
    assert.deepEqual(short(again.json.load), [1, 28, 2]);

    // The same id on another trip is another person: the phone makes it unique for its own trip only.
    ok(await control(run, "finish", { confirmAlighted: true }));
    const next = await t.trip({ status: "boarding" });
    const other = await on(next, { tapId });
    assert.deepEqual([other.status, other.json.replayed], [200, false], JSON.stringify(other.json));
    assert.notEqual(other.json.reservationId, same[0]!.json.reservationId);

    // Counted before the trip ended, and the phone only now gets the answer.
    const late = await on(run, { tapId });
    assert.deepEqual([late.status, late.json.replayed, late.json.load.onBoard, late.json.load.carried], [200, true, 0, 2]);
    assert.equal((await off(run, { tapId: offTap })).json.replayed, true);
    // A new tap for that trip is too late, and says so.
    for (const answer of [await on(run), await off(run)]) refused(answer, "RUN_NOT_ACTIVE", "This trip is not running.");
    for (const status of ["scheduled", "cancelled"]) refused(await on(await t.trip({ status, departsInMin: 200 })), "RUN_NOT_ACTIVE");
    assert.deepEqual(short((await manifest(run)).load), [0, 29, 2]);

    for (const bad of [{ tapId: "short" }, { kind: "maybe" }, { reservationId: 3_000_000_000 }, { tapId: undefined }]) {
      assert.equal((await hop(next, "on", bad)).status, 400, JSON.stringify(bad));
    }
    // An old server answers 404 without a code; the app keeps the tap then.
    const missing = await on(2_000_000_000);
    assert.deepEqual([missing.status, missing.json.code], [404, "RUN_NOT_FOUND"]);
  });
});

test("the trip ends while taps arrive: every answered person has arrived, every refused one left nothing", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, fill, control, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route", current: 3 });
    await fill(run, 4);
    const [ended, ...taps] = await Promise.all([
      control(run, "finish", { confirmAlighted: true }), ...times(8, () => on(run)), ...times(3, () => off(run)),
    ]);
    assert.equal(ended.status, 200);
    assert.equal(count(taps, "200") + count(taps, "409 RUN_NOT_ACTIVE"), 11, JSON.stringify(taps.map((a) => a.json)));
    const rows = await t.reservationsOf(run);
    const counted = 4 + taps.filter((a) => a.status === 200 && a.json.kind === "on").length;
    assert.deepEqual([rows.length, new Set(rows.map((r) => r.status))], [counted, new Set(["completed"])]);
    const { load } = await manifest(run);
    assert.deepEqual([load.onBoard, load.booked, load.carried], [0, 0, counted]);
    assert.equal((await t.rows(t.sql`select id from fixed_loop_places where run_id = ${run} and released_at is null`)).length, 0);

    // The last "Arrived" ends the trip in the same way.
    const next = await t.trip({ status: "on_route", current: 3 });
    ok(await on(next));
    await Promise.all([control(next, "next_stop", { expectedStopIndex: 3, keepBoarded: true }), ...times(4, () => on(next))]);
    assert.ok((await t.reservationsOf(next)).every((r) => r.status === "completed"));
  });
});

for (const [name, road] of Object.entries({
  "four stops without a pin": {}, "every stop has a pin": { pinned: ALL_STOPS }, "no road line": { confirmed: false },
})) test(`taps that arrive late or out of order use the stop of now, and the total stays right (${name})`, { skip }, async (ctx) => {
  await withEjeep(ctx, road, async (t) => {
    const { on, off, moveTo, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const early = ok(await on(run)).reservationId;
    // Tapped before stop 2, sent after it.
    await moveTo(run, 2);
    const late = await on(run);
    assert.equal(place(late), "seated 2");
    assert.deepEqual(await t.held(late.json.reservationId), ["seated 2: 2,3"]);
    assert.deepEqual([(await t.reservation(late.json.reservationId)).pickup_index, (await t.reservation(late.json.reservationId)).boarded_stop_index], [2, 2]);
    // Tapped on, off, on; arrived off, on, on.
    ok(await off(run)); ok(await on(run)); ok(await on(run));
    assert.deepEqual(short((await manifest(run)).load), [3, 26, 4]);
    const [tap] = await t.rows(t.sql`select * from fixed_loop_taps where run_id = ${run} and kind = 'off'`);
    assert.deepEqual([tap.actor_id, tap.reservation_id, tap.place_type, tap.place_number, tap.stop_index], [t.driver.id, late.json.reservationId, "seated", 2, 2]);
    // The report shows where they really got off: at the end of the stretch they were on.
    const gone = await t.reservation(late.json.reservationId);
    assert.deepEqual([gone.status, gone.pickup_index, gone.dropoff_index, gone.driver_name_snapshot === null], ["completed", 2, 3, false]);
    assert.equal((await t.reservation(early)).status, "boarded");
  });
});

test("two phones: the driver and the office count the same trip; nobody else may", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { hop, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const office = await t.createUser("admin");
    const answers = await Promise.all(times(12, (i) => hop(run, "on", {}, i % 2 ? office : t.driver)));
    assert.equal(count(answers, "200"), 12);
    assert.equal(new Set(answers.map(place)).size, 12);
    assert.equal((await manifest(run)).load.onBoard, 12);
    // The same tap from both: one person.
    const tapId = randomUUID();
    const same = await Promise.all([hop(run, "on", { tapId }), hop(run, "on", { tapId }, office)]);
    assert.deepEqual(same.map((a) => a.json.replayed).sort(), [false, true]);
    assert.equal((await manifest(run)).load.onBoard, 13);
    for (const user of [await t.passenger(), await t.createUser("driver")]) {
      assert.equal((await hop(run, "on", {}, user)).status, 403);
    }
  });
});

test("booked places: kept from here, lent until their stop, never given while somebody sits there", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, tap, fill, booking, board, moveTo, manifest } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const [here, ahead] = [await booking(run, 0, 4), await booking(run, 2, 4, 10)];
    assert.deepEqual([await t.held(here), (await t.held(ahead)).length], [["seated 1: 0,1,2,3"], 10]);
    // Seat 1 is Ana's from here. Seats 1 to 10 are booked from stop 2 as well, so the free ones come first.
    assert.equal(place(await on(run)), "seated 12");
    assert.deepEqual((await manifest(run)).load, { onBoard: 1, seated: 1, standing: 0, booked: 11, capacity: 29, placesFree: 27, full: false, carried: 1 });
    await fill(run, 17);
    // Only the 10 places booked from stop 2 are left, and they are lent until there.
    const lent = await on(run);
    assert.deepEqual([place(lent), await t.held(lent.json.reservationId)], ["seated 2", ["seated 2: 0,1"]]);
    await fill(run, 9);
    refused(await on(run), "FULL");
    const full = (await manifest(run)).load;
    assert.deepEqual([full.onBoard, full.booked, full.placesFree, full.full], [28, 11, 0, true], "one place is kept for Ana");
    // She gets on. At stop 2 the group finds its seats taken; all of them are counted.
    assert.deepEqual((await board(here)).seats, [1]);
    await moveTo(run, 2);
    assert.equal((await manifest(run)).load.onBoard, 29);
    ok(await off(run));
    await board(ahead);
    const over = (await manifest(run)).load;
    assert.deepEqual([over.onBoard, over.placesFree, over.full, over.carried], [38, 0, true, 39]);
    refused(await on(run), "FULL");
    // Down to 28 people: one place is free again.
    for (let i = 0; i < 9; i++) { ok(await tap(run, "off")); refused(await tap(run, "on"), "FULL"); }
    ok(await off(run));
    assert.deepEqual(short((await manifest(run)).load), [28, 1, 39]);
    ok(await on(run));
    await eachPlaceOnce(t, run);
  });
});

test("someone past their own drop-off, and someone who hops on: two people, two places", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, booking, board, control, manifest } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const rider = await booking(run, 0, 1);
    await board(rider);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'on_route' where id = ${run}`);
    for (const expectedStopIndex of [0, 1]) ok(await control(run, "next_stop", { expectedStopIndex, keepBoarded: true }));
    assert.deepEqual(await t.held(rider), ["seated 1: 0"]);
    assert.deepEqual(short((await manifest(run)).load), [1, 28, 1]);
    const hop = await on(run);
    assert.deepEqual([place(hop), short(hop.json.load)], ["seated 2", [2, 27, 2]]);
    // The one who is due gets off first.
    assert.equal(ok(await off(run)).reservationId, rider);
    assert.equal((await t.reservation(rider)).dropoff_index, 1, "a booked stop stays as it was booked");
    assert.equal(place(await on(run)), "seated 1", "now the seat is free");
  });
});

test("− 1 got off: a group leaves one by one, a named person at once; the ticket shows who is left", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, booking, board, checkIn, manifest } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const user = await t.passenger();
    const group = await booking(run, 0, 1, 3, user);
    const [far, waiting] = [await booking(run, 0, 4), await booking(run, 0, 4)];
    await board(group); await board(far);
    ok(await on(run));
    const ticket = async () => ok(await t.call("GET", `/fixed-loop/reservations/${group}`, user)).reservation;
    const seen: any[] = [];
    for (let i = 0; i < 3; i++) {
      const answer = ok(await off(run));
      assert.equal(answer.reservationId, group, "their stop is the next one");
      const { status, seats } = await ticket();
      seen.push([answer.place.number, status, seats, (await t.held(group)).length]);
    }
    assert.deepEqual(seen, [[3, "boarded", [1, 2], 2], [2, "boarded", [1], 1], [1, "completed", [1, 2, 3], 0]], "a finished ride shows all places again");
    // Done is done: the booking card tapped again changes nothing.
    assert.equal(ok(await checkIn(group, "board")).reservation.status, "completed");

    // Named in Details. Anybody not on board is refused, and nothing is counted.
    const before = (await manifest(run)).load;
    for (const reservationId of [group, waiting, 2_000_000_000]) refused(await off(run, { reservationId }), "NOBODY_ON_BOARD", "This passenger is not on board.");
    assert.deepEqual((await manifest(run)).load, before);
    assert.equal(ok(await off(run, { reservationId: far })).reservationId, far);
    assert.equal((await t.reservation(far)).status, "completed");
    // Another trip's passenger.
    const next = await t.trip({ status: "boarding", departsInMin: 90 });
    ok(await on(next));
    refused(await off(next, { reservationId: far }), "NOBODY_ON_BOARD");
  });
});

test("a passenger who tells the driver, on board before the booked stop, gets off at once: no 500", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { off, board, moveTo } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const id = ok(await t.book(await t.passenger(), run, { pickup: stop(3) })).reservation.id;
    await board(id);
    await moveTo(run, 1);
    assert.equal(ok(await off(run)).reservationId, id);
    const row = await t.reservation(id);
    assert.deepEqual([row.status, row.pickup_index, row.dropoff_index], ["completed", 3, 4]);
    assert.deepEqual(await t.held(id), []);
  });
});

test("the manifest: the count for everyone, a short list for the driver app, and the old list as it was", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, off, booking, board, checkIn, control, manifest } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const [gone, missed, waiting] = [await booking(run, 1, 2, 2), await booking(run, 1, 4), await booking(run, 1, 4)];
    await board(gone);
    ok(await checkIn(missed, "no_show"));
    for (let i = 0; i < 3; i++) ok(await on(run));
    ok(await off(run)); ok(await off(run));
    // The installed app records someone by seat; the new button takes them off.
    const old = ok(await t.call("POST", `/fixed-loop/runs/${run}/walk-ins`, t.driver, { requestId: randomUUID(), dropoffIndex: 1, seats: [15], standing: [] })).reservation;
    assert.equal(ok(await off(run)).reservationId, old.id, "their stop is the next one");
    ok(await off(run, { reservationId: gone }));

    const full = await manifest(run);
    assert.doesNotThrow(() => GetFixedLoopManifestResponse.parse(full));
    assert.equal(full.reservations.length, 7, "without the parameter everyone is listed");
    const list = await manifest(run, "?view=driver");
    assert.deepEqual(list.reservations.map((r: any) => [r.source, r.status]).sort(), [["app", "boarded"], ["app", "confirmed"], ["app", "no_show"], ["walk_in", "boarded"]]);
    assert.deepEqual(list.reservations.find((r: any) => r.id === gone).seats.length, 1);
    assert.deepEqual(list.load, full.load);
    assert.deepEqual(list.load, { onBoard: 2, seated: 2, standing: 0, booked: 1, capacity: 29, placesFree: 27, full: false, carried: 6 });
    // What the installed app adds up is the same number.
    const added = full.reservations.filter((r: any) => r.status === "boarded").reduce((n: number, r: any) => n + r.seats.length + r.standing.length, 0);
    assert.equal(added, full.load.onBoard);

    // At the end the reports count as many people as the driver's screen.
    ok(await control(run, "finish", { confirmAlighted: true }));
    const { load } = await manifest(run);
    const rows = await t.rows(t.sql`select p.reservation_id as "reservationId", p.place_type as "placeType", p.place_number as "placeNumber"
      from fixed_loop_places p join fixed_loop_reservations r on r.id = p.reservation_id where r.run_id = ${run} and r.status = 'completed'`);
    assert.deepEqual([load.onBoard, load.booked, load.carried, passengersForReservations(rows as any)], [0, 0, 6, 6]);
    assert.equal((await t.reservation(waiting)).no_show_source, "run_end");
  });
});

test("a driver reads the passengers of a finished trip until the day after it; the passenger and the office always can", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { booking } = buttons(t);
    const passenger = await t.passenger();
    const run = await t.trip({ status: "boarding" });
    const ticket = await booking(run, 1, 4, 1, passenger);
    const admin = await t.createUser("admin");
    const get = (path: string, user: Account) => t.call("GET", path, user);
    const manifest = `/fixed-loop/runs/${run}/manifest`;
    const one = `/fixed-loop/reservations/${ticket}`;
    const on = (daysAgo: number, status: string) => t.db.execute(t.sql`update fixed_loop_runs
      set service_date = ${addDays(manilaDate(), -daysAgo)}, status = ${status} where id = ${run}`);

    // Today and yesterday, and an older trip that nobody ended: it can still be ended.
    for (const [daysAgo, status] of [[0, "scheduled"], [0, "completed"], [1, "completed"], [1, "cancelled"], [2, "boarding"], [2, "on_route"]] as const) {
      await on(daysAgo, status);
      for (const path of [manifest, `${manifest}?view=driver`, one]) {
        assert.equal((await get(path, t.driver)).status, 200, `${status}, ${daysAgo} days ago: ${path}`);
      }
    }
    // "scheduled": it never left, so nobody can end it either.
    for (const status of ["completed", "cancelled", "scheduled"]) {
      await on(2, status);
      for (const path of [manifest, `${manifest}?view=driver`, one]) {
        const refusal = await get(path, t.driver);
        assert.deepEqual([refusal.status, refusal.json], [403, {
          error: "This trip is over. You can see its passengers only on the day of the trip and the day after.", code: "RUN_TOO_OLD",
        }], `${status}: ${path}`);
      }
      // Another driver learns nothing about the trip, not even that it is old.
      assert.equal((await get(manifest, await t.createUser("driver"))).json.code, undefined);
      assert.equal(ok(await get(one, passenger)).reservation.id, ticket, "their own ticket");
      assert.equal(ok(await get(one, admin)).reservation.id, ticket);
      assert.equal(ok(await get(manifest, admin)).reservations.length, 1);
    }
    // A late "board" for somebody who is on board already still gets its yes, but no longer the points on the map.
    const late = async (daysAgo: number) => {
      await on(daysAgo, "completed");
      const { pickup, dropoff } = ok(await t.call("POST", `${one}/check-in`, t.driver, { action: "board" })).reservation;
      return [pickup, dropoff].flatMap(({ lat, lon }) => [lat, lon]).every((n) => n === null);
    };
    await t.db.execute(t.sql`update fixed_loop_reservations set status = 'completed', boarded_at = now(), boarded_stop_index = 1 where id = ${ticket}`);
    assert.deepEqual([await late(1), await late(2)], [false, true]);
    // A driver's own booking as a passenger is theirs.
    await t.db.execute(t.sql`update fixed_loop_reservations set passenger_id = ${t.driver.id} where id = ${ticket}`);
    assert.equal(ok(await get(one, t.driver)).reservation.id, ticket);
  });
});

test("an \"Arrived\" whose answer got lost is a yes when it comes again, also days after the trip ended", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { control, moveTo } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    await moveTo(run, 3);
    const arrive = (expectedStopIndex?: number) => control(run, "next_stop", { expectedStopIndex });
    assert.equal(ok(await arrive(3)).run.status, "completed");
    const saved = async () => (await t.rows(t.sql`select ended_at, distance_km, current_stop_index from fixed_loop_runs where id = ${run}`))[0];
    const before = await saved();
    await t.db.execute(t.sql`update fixed_loop_runs set service_date = ${addDays(manilaDate(), -3)} where id = ${run}`);
    for (const index of [3, 0]) assert.equal(ok(await arrive(index)).run.status, "completed", `from stop ${index}`);
    assert.deepEqual(await saved(), before, "nothing is worked out again");
    // An arrival that nobody saved, or one that does not say from where, is still refused.
    for (const index of [4, undefined]) assert.equal((await arrive(index)).status, 409, String(index));
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'cancelled' where id = ${run}`);
    assert.equal((await arrive(3)).status, 409, "cancelled");
  });
});

test("the last place: someone hops on while the passenger who was \"Not here\" comes after all", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, fill, booking, checkIn, moveTo, manifest } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const missed = await booking(run, 0, 4);
    await moveTo(run, 1);
    await fill(run, 28);
    refused(await on(run), "FULL");
    // "Not here" frees the last place. Ana comes after all, while somebody hops on.
    ok(await checkIn(missed, "no_show"));
    const [ana, hop] = await Promise.all([checkIn(missed, "board"), on(run)]);
    assert.deepEqual([ana.status, hop.status].sort(), [200, 409], JSON.stringify([ana.json, hop.json]));
    refused([ana, hop].find((a) => a.status === 409)!, "FULL");
    assert.equal((await manifest(run)).load.onBoard, 29);
    await eachPlaceOnce(t, run);
  });
});

test("taps have their own limit, 120 a minute, so a saved list of them gets through", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { on, hop } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    ok(await on(run));
    const { getRedis } = await import("./redis");
    // 118 more in the same minute.
    assert.equal(await getRedis().incrby(`move-apayao:rate-limit:hop-tap:${t.driver.id}`, 118), 119);
    assert.equal((await on(run)).status, 200);
    const answer = await on(run);
    assert.deepEqual([answer.status, answer.json], [429, { error: "Too many taps at once. Try again in a minute." }]);
    // The office has its own count.
    assert.equal((await hop(run, "on", {}, await t.createUser("admin"))).status, 200);
  });
});

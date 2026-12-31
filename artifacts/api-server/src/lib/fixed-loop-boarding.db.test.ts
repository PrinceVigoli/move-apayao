import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { ALL_STOPS } from "./fixtures/saved-loop";
import { manilaWords } from "./manila-time";
import { byPhone, watchPushes } from "./push-test-kit";

/** Release 2, contract 4.5: booked riders get on at any stop, and the driver moves and ends the trip, against a real Postgres and the real routes. */

const stop = (index: number) => ({ kind: "stop", index });
const refused = (answer: Answer, code: string | undefined, error?: string | RegExp) => {
  assert.deepEqual([answer.status, answer.json.code], [409, code], JSON.stringify(answer.json));
  if (error instanceof RegExp) assert.match(answer.json.error, error);
  else if (error) assert.equal(answer.json.error, error);
};
const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer.json)); return answer.json.reservation ?? answer.json.run; };

/** The driver's buttons, and a booking between two stops. */
function buttons(t: Ejeep) {
  const beforeLeaving = async (run: number, book: () => Promise<Answer>): Promise<number> => {
    const { status, current_stop_index: index } = await t.run(run);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'boarding', current_stop_index = 0 where id = ${run}`);
    const { id } = ok(await book());
    await t.db.execute(t.sql`update fixed_loop_runs set status = ${status}, current_stop_index = ${index} where id = ${run}`);
    return id;
  };
  const checkIn = (id: number, action: string, user: Account = t.driver) => t.call("POST", `/fixed-loop/reservations/${id}/check-in`, user, { action });
  return {
    board: (id: number) => checkIn(id, "board"),
    notHere: (id: number) => checkIn(id, "no_show"),
    checkIn,
    control: (run: number, action: string, more: object = {}) => t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action, ...more }),
    arrive: (run: number, expectedStopIndex: number, more: object = {}) => t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action: "next_stop", expectedStopIndex, ...more }),
    /** Moves the trip without anybody getting on or off. */
    moveTo: (run: number, index: number) => t.db.execute(t.sql`update fixed_loop_runs set current_stop_index = ${index} where id = ${run}`),
    /** A booking made before the trip left (a running trip takes none at a stop it has reached). */
    booking: async (run: number, from: number, to: number, people = 1, user?: Account): Promise<number> => {
      const passenger = user ?? await t.passenger();
      return beforeLeaving(run, () => t.book(passenger, run, { pickup: stop(from), dropoff: stop(to), people }));
    },
    /** The same in the installed app, where the passenger chooses the places. */
    chosen: async (run: number, from: number, to: number, places: { seats: number[]; standing: number[] }): Promise<number> => {
      const passenger = await t.passenger();
      return beforeLeaving(run, () => t.call("POST", "/fixed-loop/reservations", passenger, { runId: run, requestId: randomUUID(), pickupIndex: from, dropoffIndex: to, ...places }));
    },
  };
}
const audits = async (t: Ejeep, reservationId: number) =>
  (await t.rows(t.sql`select action from audit_logs where metadata->>'reservationId' = ${String(reservationId)} order by id`)).map((row) => row.action);

test("getting on early or late keeps one place number, whatever is taken", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, booking, moveTo } = buttons(t);
    const run = await t.trip({ status: "boarding" });
    const first = await booking(run, 0, 1);
    const early = await booking(run, 1, 4);
    const group = await booking(run, 2, 3, 2);
    assert.deepEqual([await t.held(first), await t.held(early), await t.held(group)], [["seated 1: 0"], ["seated 1: 1,2,3"], ["seated 2: 2", "seated 3: 2"]]);

    // Early: the stretches before are added when the number is free there.
    const ticket = ok(await board(group));
    assert.deepEqual([ticket.status, ticket.seats, ticket.canCancel], ["boarded", [2, 3], false]);
    assert.ok(Math.abs(Date.parse(ticket.boardedAt) - Date.now()) < 60_000);
    assert.deepEqual(await t.held(group), ["seated 2: 0,1,2", "seated 3: 0,1,2"]);
    assert.deepEqual([(await t.reservation(group)).boarded_stop_index, (await t.reservation(group)).pickup_index], [0, 2], "the booked stop stays");
    // Seat 1 belongs to someone else on the first stretch: on board all the same, with the same number.
    assert.deepEqual(ok(await board(early)).seats, [1]);
    assert.deepEqual(await t.held(early), ["seated 1: 1,2,3"]);

    // Someone without a booking is on board from the start.
    const walkIn = ok(await t.call("POST", `/fixed-loop/runs/${run}/walk-ins`, t.driver, { requestId: randomUUID(), dropoffIndex: 1, seats: [], standing: [1] }));
    assert.ok(Math.abs(Date.parse(walkIn.boardedAt) - Date.now()) < 60_000);
    assert.equal((await t.reservation(walkIn.id)).boarded_stop_index, 0);

    // Late: on route at stop 2.
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'on_route' where id = ${run}`);
    const late = await booking(run, 1, 3);
    await moveTo(run, 2);
    ok(await board(late));
    assert.deepEqual(await t.held(late), ["seated 4: 1,2"]);
    // After their own drop-off stop they still take a place for the stretch they ride.
    ok(await board(first));
    assert.deepEqual(await t.held(first), ["seated 1: 0"], "seat 1 is taken on this stretch: no second number, no refusal");
    assert.equal((await t.reservation(first)).status, "boarded");
  });
});

test("getting on after the own drop-off stop takes a place, also at the last stop but one", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, arrive, moveTo } = buttons(t);
    const run = await t.trip();
    // Booked in the installed app, which picks the place itself.
    const late = ok(await t.call("POST", "/fixed-loop/reservations", await t.passenger(), {
      runId: run, requestId: randomUUID(), pickupIndex: 0, dropoffIndex: 1, seats: [], standing: [7],
    }));
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'on_route' where id = ${run}`);
    await moveTo(run, 3);
    ok(await board(late.id));
    assert.deepEqual(await t.held(late.id), ["standing 7: 0,3"]);
    // The last arrival ends the ride.
    assert.equal(ok(await arrive(run, 3)).status, "completed");
    assert.equal((await t.reservation(late.id)).status, "completed");
  });
});

test("a tap sent again, by one phone or two at once, answers 200 and counts once", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, notHere, checkIn, control, booking } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const a = await booking(run, 0, 4);
    const b = await booking(run, 0, 4);
    const boards = await Promise.all(Array.from({ length: 5 }, () => board(a)));
    assert.deepEqual(boards.map((x) => [x.status, x.json.reservation.status]), Array(5).fill([200, "boarded"]));
    assert.equal(new Set(boards.map((x) => x.json.reservation.boardedAt)).size, 1);
    const misses = await Promise.all(Array.from({ length: 5 }, () => notHere(b)));
    assert.deepEqual(misses.map((x) => [x.status, x.json.reservation.status, x.json.reservation.noShowSource]), Array(5).fill([200, "no_show", "driver"]));
    assert.deepEqual([await audits(t, a), await audits(t, b)], [["fixed_loop.reserved", "fixed_loop.boarded"], ["fixed_loop.reserved", "fixed_loop.no_show"]]);

    // "Not here" for someone on board is refused; the way back is "got off".
    refused(await notHere(a), undefined);
    // Both buttons at the same moment: the last one that was allowed holds, and the places agree with it.
    const c = await booking(run, 0, 4);
    const both = await Promise.all([board(c), notHere(c)]);
    assert.equal(both[0].status, 200);
    assert.deepEqual([(await t.reservation(c)).status, (await t.held(c)).length], ["boarded", 1]);

    // The passenger cancels while the driver taps "Hopped on": one of them wins.
    const user = await t.passenger();
    const d = await booking(run, 0, 4, 1, user);
    const [cancelled, boarded] = await Promise.all([t.call("POST", `/fixed-loop/reservations/${d}/cancel`, user, {}), board(d)]);
    assert.deepEqual([cancelled.status, boarded.status].sort(), [200, 409]);
    assert.deepEqual([(await t.reservation(d)).status, (await t.held(d)).length], cancelled.status === 200 ? ["cancelled", 0] : ["boarded", 1]);

    // A tap that arrives after the trip has ended.
    const missed = await booking(run, 0, 4);
    ok(await control(run, "finish", { confirmAlighted: true }));
    assert.equal(ok(await board(a)).status, "completed", "was on board: a repeat");
    assert.equal(ok(await notHere(b)).status, "no_show");
    assert.equal(ok(await notHere(missed)).noShowSource, "run_end", "the end of the trip said so already");
    refused(await board(missed), undefined);
    assert.equal((await t.reservation(missed)).status, "no_show");

    const [stranger] = await t.passengers(1);
    assert.equal((await checkIn(a, "board", stranger)).status, 403);
    assert.equal((await checkIn(a, "undo")).status, 400);
  });
});

test("\"Not here\": at any stop once the trip has left, never before", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { notHere, control, booking } = buttons(t);
    const run = await t.trip({ status: "boarding", departsInMin: -1 });
    const [here, ahead] = [await booking(run, 0, 2), await booking(run, 3, 4)];
    refused(await notHere(here), undefined);
    assert.equal((await t.reservation(here)).status, "confirmed");
    ok(await control(run, "start"));
    for (const id of [here, ahead]) {
      const ticket = ok(await notHere(id));
      assert.deepEqual([ticket.status, ticket.noShowSource, ticket.canCancel], ["no_show", "driver", false]);
      assert.deepEqual(await t.held(id), []);
    }
  });
});

test("\"Hopped on\" after \"Not here\": the old place when it is free, else another, else FULL", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, notHere, booking, moveTo } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const a = await booking(run, 0, 4);
    ok(await notHere(a));
    const back = ok(await board(a));
    assert.deepEqual([back.status, back.seats, back.noShowSource], ["boarded", [1], null]);
    assert.deepEqual(await t.held(a), ["seated 1: 0,1,2,3"]);

    // Two people; one of their seats was given away meanwhile.
    const pair = await booking(run, 0, 4, 2);
    ok(await notHere(pair));
    await booking(run, 0, 4);
    const ticket = ok(await board(pair));
    assert.deepEqual([ticket.seats, await t.held(pair)], [[3, 4], ["seated 3: 0,1,2,3", "seated 4: 0,1,2,3"]]);

    // Full: nothing changes, and nobody gets on without a place.
    const missed = [await booking(run, 0, 4), await booking(run, 0, 4)];
    for (const id of missed) ok(await notHere(id));
    // Seats 1 to 4 are taken.
    const fill = [await booking(run, 0, 4, 10), await booking(run, 0, 4, 10), await booking(run, 0, 4, 5)];
    refused(await board(missed[0]!), "FULL", "No place left. 1 person was not counted.");
    assert.deepEqual([(await t.reservation(missed[0]!)).status, await t.held(missed[0]!)], ["no_show", []]);
    // One place comes free, and two riders want it at the same moment.
    await t.db.execute(t.sql`update fixed_loop_places set released_at = now() where reservation_id = ${fill[2]} and place_type = 'standing' and place_number = 10`);
    const race = await Promise.all(missed.map(board));
    assert.deepEqual(race.map((x) => `${x.status} ${x.json.code ?? ""}`).sort(), ["200 ", "409 FULL"]);
    assert.deepEqual(race.find((x) => x.status === 200)!.json.reservation.standing, [10]);

    // After their own drop-off stop they still need a place for the stretch they ride.
    const next = await t.trip({ status: "on_route" });
    const short = await booking(next, 0, 1);
    ok(await notHere(short));
    await moveTo(next, 3);
    ok(await board(short));
    assert.deepEqual(await t.held(short), ["seated 1: 3"]);
    assert.equal((await t.reservation(short)).boarded_stop_index, 3);
  });
});

test("\"Hopped on\" after \"Not here\" when the passenger has booked again: ALREADY_BOOKED, never a 500", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, notHere, booking } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const user = await t.passenger();
    const first = await booking(run, 0, 4, 1, user);
    ok(await notHere(first));
    // Now from a stop ahead, on the running trip.
    const second = ok(await t.book(user, run, { pickup: stop(2) })).id;
    refused(await board(first), "ALREADY_BOOKED", "This passenger already has another place on this trip.");
    ok(await board(second));
    refused(await board(first), "ALREADY_BOOKED");
    assert.deepEqual([(await t.reservation(first)).status, await t.held(first)], ["no_show", []]);

    // Cancelled again: the first booking can be used.
    const other = await t.passenger();
    const one = await booking(run, 0, 4, 1, other);
    ok(await notHere(one));
    ok(await t.call("POST", `/fixed-loop/reservations/${await booking(run, 2, 4, 1, other)}/cancel`, other, {}));
    ok(await board(one));
  });
});

test("\"Arrived\" from the installed app (no keepBoarded): refused until everyone booked up to this stop is marked, then the due riders get off", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, notHere, arrive, booking, moveTo } = buttons(t);
    const states = async (ids: number[]) => Promise.all(ids.map(async (id) => (await t.reservation(id)).status));
    const unmarked = "Confirm boarding or no-show for passengers at this stop before advancing.";

    const run = await t.trip({ status: "on_route" });
    const due = [await booking(run, 0, 1), await booking(run, 0, 2), await booking(run, 0, 1), await booking(run, 1, 3)];
    ok(await board(due[0]!)); ok(await board(due[1]!));
    // The third one has no answer yet: the e-jeep stays, and nobody is taken off.
    for (const more of [{}, { keepBoarded: false }]) refused(await arrive(run, 0, more), undefined, unmarked);
    assert.deepEqual([(await t.run(run)).current_stop_index, await states(due)], [0, ["boarded", "boarded", "confirmed", "confirmed"]]);
    assert.deepEqual(await t.held(due[0]!), ["seated 1: 0"]);
    ok(await board(due[2]!));
    // The fourth one waits at the next stop, so they hold up nothing here.
    assert.equal(ok(await arrive(run, 0)).currentStopIndex, 1);
    assert.deepEqual(await states(due), ["completed", "boarded", "completed", "confirmed"]);
    assert.deepEqual([await t.held(due[0]!), await t.held(due[1]!)], [[], ["seated 2: 0,1"]]);
    refused(await arrive(run, 1), undefined, unmarked);
    ok(await notHere(due[3]!));
    // Two phones tap for the same stop: one step.
    const twice = await Promise.all([arrive(run, 1), arrive(run, 1)]);
    assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409]);
    assert.equal((await t.run(run)).current_stop_index, 2);
    refused(await arrive(run, 1), undefined, /current stop changed/);

    // Before the last stop too. That arrival ends the trip, and who is on board without an answer would end as "no show".
    const [here, earlier] = [await booking(run, 3, 4), await booking(run, 0, 4)];
    await moveTo(run, 3);
    ok(await board(here));
    refused(await arrive(run, 3), undefined, unmarked);
    assert.deepEqual([(await t.run(run)).status, await states([here, earlier])], ["on_route", ["boarded", "confirmed"]]);
    ok(await board(earlier));
    assert.equal(ok(await arrive(run, 3)).status, "completed");
    assert.deepEqual(await states([here, earlier]), ["completed", "completed"]);
  });
});

test("\"Arrived\" from the new app (keepBoarded) is not held up by unanswered bookings, and the due riders stay", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, notHere, arrive, booking, chosen } = buttons(t);
    const states = async (ids: number[]) => Promise.all(ids.map(async (id) => (await t.reservation(id)).status));

    // Each person is counted off by a tap, so nobody is taken off at the stop.
    const run = await t.trip({ status: "on_route" });
    const kept = [await booking(run, 0, 1), await booking(run, 0, 4)];
    for (const id of kept) ok(await board(id));
    const unanswered = await booking(run, 0, 3);
    for (const index of [0, 1, 2]) ok(await arrive(run, index, { keepBoarded: true }));
    assert.deepEqual(await states([...kept, unanswered]), ["boarded", "boarded", "confirmed"]);
    // The first rider is still in seat 1, past their own drop-off. It was booked from stop 2 in the installed app, but after "Not here" nobody gets that number.
    const again = await chosen(run, 2, 3, { seats: [1], standing: [] });
    assert.deepEqual(await t.held(again), ["seated 1: 2"]);
    ok(await notHere(again));
    assert.deepEqual(ok(await board(again)).seats, [3]);
    // The last stop ends the trip for everyone.
    const ended = ok(await arrive(run, 3, { keepBoarded: true }));
    assert.deepEqual([ended.status, ended.currentStopIndex, ended.pickupOpen], ["completed", 4, false]);
    assert.deepEqual(await states([...kept, unanswered]), ["completed", "completed", "no_show"]);
    assert.equal((await t.reservation(unanswered)).no_show_source, "run_end");
    const open = await t.rows(t.sql`select id from fixed_loop_places where run_id = ${run} and released_at is null`);
    assert.equal(open.length, 0);
  });
});

test("a booking on a running trip gets the seat of someone who is still on board only when no other is left", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, arrive, booking } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    // Two people to stop 1. The e-jeep is there, and the driver has not counted them off yet.
    const due = await booking(run, 0, 1, 2);
    ok(await board(due));
    ok(await arrive(run, 0, { keepBoarded: true }));
    assert.equal((await t.reservation(due)).status, "boarded");
    const seats = async (people: number) => {
      const ticket = ok(await t.book(await t.passenger(), run, { pickup: stop(2), people }));
      return [ticket.seats, ticket.standing];
    };
    assert.deepEqual(await seats(1), [[3], []]);
    assert.deepEqual(await seats(10), [[4, 5, 6, 7, 8, 9, 10, 11, 12, 13], []]);
    // They get off before stop 2, so their seats are not lost.
    assert.deepEqual(await seats(10), [[1, 2, 14, 15, 16, 17, 18, 19], [1, 2]]);
    assert.deepEqual(await seats(8), [[], [3, 4, 5, 6, 7, 8, 9, 10]]);
    refused(await t.book(await t.passenger(), run, { pickup: stop(2) }), "FULL", "The e-jeep is full.");
  });
});

test("\"End this trip\" from stop 2: asks when people are on board, ends once, and the next trip can open", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, control, booking } = buttons(t);
    const run = await t.trip({ status: "on_route", current: 2 });
    const user = await t.passenger();
    const aboard = await booking(run, 3, 4);
    const missed = await booking(run, 3, 4, 1, user);
    ok(await board(aboard));
    refused(await control(run, "finish"), undefined, /on board/);
    refused(await control(run, "finish", { confirmAlighted: false }), undefined);
    assert.deepEqual([(await t.run(run)).status, (await t.reservation(aboard)).status], ["on_route", "boarded"]);

    const both = await Promise.all([control(run, "finish", { confirmAlighted: true }), control(run, "finish", { confirmAlighted: true })]);
    assert.deepEqual(both.map((x) => [x.status, x.json.run.status, x.json.run.currentStopIndex]), Array(2).fill([200, "completed", 4]));
    const row = await t.run(run);
    assert.ok(row.ended_at);
    assert.equal((await t.reservation(aboard)).status, "completed");
    const [ends] = await t.rows(t.sql`select count(*)::int as n from audit_logs where action = 'fixed_loop.completed' and metadata->>'runId' = ${String(run)}`);
    assert.equal(ends!.n, 1);
    assert.equal(ok(await control(run, "finish")).status, "completed", "a late repeat");
    assert.deepEqual((await t.run(run)).ended_at, row.ended_at);
    const [vehicle] = await t.rows(t.sql`select status from loop_vehicles where driver_id = ${t.driver.id}`);
    assert.equal(vehicle!.status, "idle");

    const ticket = ok(await t.call("GET", `/fixed-loop/reservations/${missed}`, user));
    assert.deepEqual([ticket.status, ticket.noShowSource, ticket.canCancel], ["no_show", "run_end", false]);
    refused(await t.book(user, run), "PICKUP_CLOSED");

    const next = await t.trip({ departsInMin: 10 });
    refused(await control(next, "finish"), undefined, /not left yet/);
    ok(await control(next, "boarding"));
    refused(await control(next, "finish"), undefined, /not left yet/);
    refused(await control(await t.trip({ status: "cancelled" }), "finish"), undefined);

    // The office switched the service off meanwhile: the driver can still end the trip.
    const last = await t.trip({ status: "on_route" });
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    ok(await control(last, "finish"));
  });
});

test("the driver cancels the trip: the push of each passenger opens their own ticket", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { control, booking } = buttons(t);
    const phones = await watchPushes();
    try {
      const run = await t.trip({ status: "boarding" });
      const [ana, ben, eva] = await t.passengers(3) as [Account, Account, Account];
      const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id) };
      await phones.phoneOf(eva.id);
      const giveUp = async (user: Account, id: number) => ok(await t.call("POST", `/fixed-loop/reservations/${id}/cancel`, user, {}));
      // Ana cancelled once and booked again: hers is the second ticket. Eva is not coming any more.
      await giveUp(ana, await booking(run, 0, 4, 1, ana));
      const tickets = { ana: await booking(run, 0, 4, 1, ana), ben: await booking(run, 1, 3, 2, ben) };
      await giveUp(eva, await booking(run, 0, 4, 1, eva));

      const { clock } = manilaWords(new Date((await t.run(run)).departure_at));
      ok(await control(run, "cancel"));
      const push = (to: string, reservationId: number) => ({ to, title: "E-jeep trip cancelled",
        // The driver's app asks for no reason.
        body: `The ${clock} e-jeep to Luna does not come. No more e-jeep trips today.`, data: { type: "fixed_loop_cancelled", runId: run, reservationId } });
      assert.deepEqual((await phones.next(2)).map(({ to, title, body, data }) => ({ to, title, body, data })),
        [push(phone.ana, tickets.ana), push(phone.ben, tickets.ben)].sort(byPhone));
      // The same tap once more tells nobody again.
      ok(await control(run, "cancel"));
      assert.deepEqual(await phones.next(0), []);
    } finally {
      phones.stop();
    }
  });
});

test("the trip ends while a passenger books and the driver taps: every rider has one answer, no place stays held", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const { board, control, booking } = buttons(t);
    const run = await t.trip({ status: "on_route" });
    const waiting = [await booking(run, 0, 4), await booking(run, 0, 4), await booking(run, 0, 4)];
    const bookers = await t.passengers(3);
    const [end, ...others] = await Promise.all([
      control(run, "finish", { confirmAlighted: true }), ...waiting.map(board), ...bookers.map((user) => t.book(user, run, { pickup: stop(2) })),
    ]);
    assert.equal(end.status, 200);
    for (const answer of others) assert.ok([200, 201, 409].includes(answer.status), JSON.stringify(answer));
    for (const row of await t.reservationsOf(run)) {
      assert.ok(row.status === "completed" ? row.boarded_at : row.status === "no_show" && row.no_show_source === "run_end", JSON.stringify(row));
      assert.deepEqual(await t.held(row.id), []);
    }
  });
});

test("a shared pin stays until the passenger is on board, also after their stop was passed", { skip }, async (ctx) => {
  await withEjeep(ctx, { pinned: ALL_STOPS }, async (t) => {
    const { board, moveTo } = buttons(t);
    const run = await t.trip({ status: "on_route", departsInMin: -5 });
    const user = await t.passenger();
    const id = ok(await t.book(user, run, { pickup: { kind: "spot", ...t.at(0, 500) } })).id;
    const share = () => t.call("POST", `/fixed-loop/reservations/${id}/location-sharing`, user, { ...t.at(5, 510), accuracyM: 8, capturedAt: new Date().toISOString() });
    const seen = async () => (await t.call("GET", `/fixed-loop/runs/${run}/passenger-locations`, t.driver)).json.passengers;
    assert.equal((await share()).status, 201);
    await moveTo(run, 2);
    const [pin] = await seen();
    assert.deepEqual([pin.reservationId, pin.pickupName], [id, "Between Pudtol Public Market and Dagupan Gym"]);
    assert.equal((await share()).status, 201, "and can be shared again");
    ok(await board(id));
    assert.deepEqual(await seen(), []);
    const late = await share();
    assert.deepEqual([late.status, late.json.error], [409, "Location sharing is available from one hour before departure until you are on board."]);
  });
});

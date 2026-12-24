import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Answer } from "./ejeep-test-kit";
import { ALL_STOPS, type Place } from "./fixtures/saved-loop";

/** Release 2, contract 4.4: booking the e-jeep by a point on its road, against a real Postgres and the real routes. */

const spot = (place: Place) => ({ kind: "spot", ...place });
const stop = (index: number, key?: string) => ({ kind: "stop", index, ...(key ? { key } : {}) });
const tell = { kind: "tell_driver" };
const refused = (answer: Answer, code: string) => assert.deepEqual([answer.status, answer.json.code], [409, code], JSON.stringify(answer.json));
const booked = (answer: Answer) => { assert.equal(answer.status, 201, JSON.stringify(answer.json)); return answer.json.reservation; };
const count = (answers: Answer[], kind: string) => answers.filter((a) => `${a.status}${a.json.code ? ` ${a.json.code}` : ""}` === kind).length;

test("a point on the road: the server picks the places, and the same request gives the same booking", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const run = await t.trip();
    const [one, group] = await t.passengers(2);
    const body = { requestId: randomUUID(), pickup: spot(t.at(60, 500)), dropoff: tell };
    const ticket = booked(await t.book(one!, run, body));
    assert.deepEqual([ticket.seats, ticket.standing, ticket.status, ticket.canCancel, ticket.boardedAt, ticket.noShowSource], [[1], [], "confirmed", true, null, null]);
    assert.deepEqual([ticket.run.pickupOpen, ticket.run.hasRoadLine], [true, true]);
    // Installed apps show pickupName; the 3 stops before the Capitol have no pin.
    assert.deepEqual([ticket.pickupName, ticket.dropoffName], ["Before Apayao Provincial Capitol", "Anywhere (passenger tells the driver)"]);
    assert.deepEqual([ticket.pickup.kind, ticket.pickup.label, ticket.pickup.segment], ["spot", ticket.pickupName, 0]);
    assert.deepEqual(ticket.dropoff, { kind: "tell_driver", lat: null, lon: null, label: ticket.dropoffName, segment: null });

    // The database keeps the point on the road, not the one that was sent.
    const row = await t.reservation(ticket.id);
    assert.deepEqual([row.pickup_index, row.dropoff_index, row.pickup_kind, row.dropoff_kind, row.dropoff_lat], [0, 4, "spot", "tell_driver", null]);
    assert.ok(Math.abs(row.pickup_lon - t.at(0, 500).lon) < 2e-5 && Math.abs(row.pickup_measure_m - 500) < 2, JSON.stringify(row));
    assert.deepEqual([ticket.pickup.lat, ticket.pickup.lon], [row.pickup_lat, row.pickup_lon]);
    assert.deepEqual(await t.held(ticket.id), ["seated 1: 0,1,2,3"]);
    assert.ok(t.published.length === 1 && t.published[0]!.includes(String(run)), t.published.join());

    const again = await t.book(one!, run, body);
    assert.deepEqual([again.status, again.json.reservation], [200, ticket]);
    // The same request id for something else is not a replay.
    for (const other of [{ people: 2 }, { pickup: spot(t.at(0, 900)) }, { pickup: stop(0) }, { dropoff: stop(4) }]) {
      const mixed = await t.book(one!, run, { ...body, ...other });
      assert.deepEqual([mixed.status, mixed.json.error], [409, "This request was already used for a different reservation."]);
    }
    assert.equal((await t.reservationsOf(run)).length, 1);
    assert.deepEqual(booked(await t.book(group!, run, { people: 3, pickup: spot(t.at(0, 700)), dropoff: spot(t.at(7700, 5100)) })).seats, [2, 3, 4]);

    // The driver sees the same words.
    const manifest = await t.call("GET", `/fixed-loop/runs/${run}/manifest`, t.driver);
    assert.deepEqual(manifest.json.reservations.map((r: any) => [r.pickupName, r.dropoffName]), [
      ["Before Apayao Provincial Capitol", "Anywhere (passenger tells the driver)"],
      ["Before Apayao Provincial Capitol", "Between Apayao Provincial Capitol and Apayao State College"],
    ]);

    assert.equal((await t.book(t.driver, run)).status, 403);
    const [stranger] = await t.passengers(1);
    assert.equal((await t.book(stranger!, 2_000_000_000)).status, 404);
    for (const bad of [{ pickup: tell }, { people: 11 }, { pickup: { kind: "spot", lat: 18 } }, { dropoff: stop(9) }]) {
      assert.equal((await t.book(stranger!, run, bad)).status, 400, JSON.stringify(bad));
    }
  });
});

test("99 m from the road books; 101 m is refused with the nearest point, and that point books", { skip }, async (ctx) => {
  await withEjeep(ctx, { pinned: ALL_STOPS }, async (t) => {
    const run = await t.trip();
    const [near, far] = await t.passengers(2);
    assert.deepEqual(booked(await t.book(near!, run, { pickup: spot(t.at(99, 500)) })).pickup.label, "Between Pudtol Public Market and Dagupan Gym");
    const answer = await t.book(far!, run, { pickup: spot(t.at(101.5, 500)) });
    refused(answer, "TOO_FAR_FROM_ROUTE");
    assert.equal(answer.json.error, "We moved the dot onto the route. Check it.");
    const { lat, lon, distanceM } = answer.json.nearest;
    assert.ok(Math.abs(distanceM - 101.5) < 1);
    assert.equal((await t.reservationsOf(run)).length, 1);
    booked(await t.book(far!, run, { pickup: spot({ lat, lon }) }));

    // The way back takes the highway, not the road of the way out.
    const back = await t.trip({ direction: "to_pudtol" });
    const ticket = booked(await t.book(near!, back, { pickup: spot(t.at(8000, 4000)), dropoff: spot(t.at(0, 1500)) }));
    assert.deepEqual([ticket.pickupName, ticket.dropoffName], ["Between Apayao State College and Tumog NHS", "Between Tumog NHS and Dagupan Gym"]);
    assert.deepEqual(await t.held(ticket.id), ["seated 1: 0,1"]);
    refused(await t.book(far!, back, { pickup: spot(t.at(3000, 5500)) }), "TOO_FAR_FROM_ROUTE");
    refused(await t.book(far!, back, { pickup: spot(t.at(0, 500)), dropoff: spot(t.at(8000, 4000)) }), "WRONG_WAY");
  });
});

test("many phones at once: never more than the places, never one place twice", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const run = await t.trip();
    const groups = await t.passengers(12);
    const answers = await Promise.all(groups.map((p, i) => t.book(p, run, { people: 3, pickup: spot(t.at(0, 200 + i * 10)) })));
    assert.deepEqual([count(answers, "201"), count(answers, "409 FULL")], [9, 3], JSON.stringify(answers.map((a) => a.json.code)));
    const late = await t.passengers(3);
    const last = await Promise.all(late.map((p) => t.book(p, run)));
    assert.deepEqual([count(last, "201"), count(last, "409 FULL")], [2, 1]);
    const taken = await t.rows(t.sql`select place_type, place_number, segment, count(*)::int as n from fixed_loop_places where run_id = ${run} and released_at is null group by 1, 2, 3`);
    assert.equal(taken.length, 29 * 4);
    assert.ok(taken.every((p) => p.n === 1));

    // One phone sending the same request five times, and one passenger with two phones.
    const other = await t.trip({ departsInMin: 120 });
    const [weak, two] = await t.passengers(2);
    const body = { requestId: randomUUID(), pickup: spot(t.at(0, 500)) };
    const same = await Promise.all(Array.from({ length: 5 }, () => t.book(weak!, other, body)));
    assert.deepEqual([count(same, "201"), count(same, "200")], [1, 4]);
    assert.equal(new Set(same.map((a) => a.json.reservation.id)).size, 1);
    const twice = await Promise.all([t.book(two!, other), t.book(two!, other, { pickup: spot(t.at(0, 500)) })]);
    assert.deepEqual([count(twice, "201"), count(twice, "409 ALREADY_BOOKED")], [1, 1]);
    assert.equal(twice.find((a) => a.status === 409)!.json.error, "You already have a place on this trip.");
    assert.equal((await t.reservationsOf(other)).length, 2);
  });
});

test("a running trip: ahead of the e-jeep books, behind does not; a raised pickup index never gives a 500", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    // Reached Luna NHS by the driver's taps. Stops without a pin are guessed too far on.
    const run = await t.trip({ status: "on_route", current: 2, departsInMin: -20 });
    const people = await t.passengers(8);
    await t.vehicleAt(t.at(1000, 5010));
    refused(await t.book(people[0]!, run, { pickup: spot(t.at(0, 500)) }), "ALREADY_PASSED");
    refused(await t.book(people[0]!, run, { pickup: stop(2) }), "ALREADY_PASSED");
    refused(await t.book(people[0]!, run, { pickup: spot(t.at(1800, 5200)), dropoff: stop(2) }), "WRONG_WAY");
    refused(await t.book(people[0]!, run, { pickup: spot(t.at(3000, 5500)), dropoff: spot(t.at(1800, 5200)) }), "WRONG_WAY");
    const ticket = booked(await t.book(people[0]!, run, { pickup: spot(t.at(1800, 5200)), dropoff: spot(t.at(2600, 5400)) }));
    const row = await t.reservation(ticket.id);
    assert.deepEqual([row.pickup_index, row.dropoff_index], [2, 3]);
    assert.deepEqual(await t.held(ticket.id), ["seated 1: 2"]);
    assert.deepEqual(booked(await t.book(people[1]!, run, { pickup: stop(3), dropoff: stop(4) })).seats, [1], "the seat is free again on the last stretch");

    // A position from a minute ago, or 300 m off the road, says nothing. No pinned stop is reached yet, so nothing is behind.
    await t.vehicleAt(t.at(1000, 5010), 61);
    booked(await t.book(people[2]!, run, { pickup: spot(t.at(0, 500)) }));
    await t.vehicleAt(t.at(300, 1500));
    booked(await t.book(people[3]!, run, { pickup: spot(t.at(0, 500)) }));
    // Past the Capitol, which has a pin.
    await t.vehicleAt(t.at(7700, 5100));
    refused(await t.book(people[4]!, run, { pickup: spot(t.at(3000, 5500)) }), "ALREADY_PASSED");
    refused(await t.book(people[4]!, run, { pickup: stop(3) }), "ALREADY_PASSED");
    booked(await t.book(people[4]!, run, { pickup: spot(t.at(7900, 5030)) }));

    // The old way still closes when the trip leaves.
    const old = await t.call("POST", "/fixed-loop/reservations", people[5]!, { runId: run, requestId: randomUUID(), pickupIndex: 3, dropoffIndex: 4, seats: [9], standing: [] });
    assert.deepEqual([old.status, old.json.error], [409, "Reservations for this departure have closed."]);
  });
});

test("which trips take a booking", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const passenger = await t.passenger();
    const open = async (run: number) => {
      const ticket = await t.call("GET", `/fixed-loop/runs/${run}/availability`, passenger);
      return ticket.json.run.pickupOpen;
    };
    for (const [trip, isOpen] of [
      [{ status: "completed" }, false], [{ status: "cancelled" }, false], [{ departsInMin: -61 }, false],
      [{ departsInMin: -59 }, true], [{ status: "boarding", departsInMin: -1 }, true], [{ status: "on_route", departsInMin: -90 }, true],
    ] as const) {
      const run = await t.trip(trip);
      assert.equal(await open(run), isOpen, JSON.stringify(trip));
      const rider = await t.passenger();
      const answer = await t.book(rider, run, { pickup: spot(t.at(3000, 5500)) });
      if (isOpen) { booked(answer); continue; }
      refused(answer, "PICKUP_CLOSED");
      assert.equal(answer.json.error, "This trip is closed. Choose another.");
    }
    // Yesterday evening's trip, which the driver forgot to end.
    const forgotten = await t.trip({ status: "on_route", departsInMin: -60 });
    await t.db.execute(t.sql`update fixed_loop_runs set service_date = service_date - 1 where id = ${forgotten}`);
    assert.equal(await open(forgotten), false);
    refused(await t.book(await t.passenger(), forgotten), "PICKUP_CLOSED");
    // A trip that nobody can drive.
    const run = await t.trip();
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'rejected' where user_id = ${t.driver.id}`);
    refused(await t.book(passenger, run), "PICKUP_CLOSED");
  });
});

test("a road that no admin confirmed: only stops; stops that changed since are refused", { skip }, async (ctx) => {
  await withEjeep(ctx, { confirmed: false }, async (t) => {
    const run = await t.trip();
    const [a, b] = await t.passengers(2);
    refused(await t.book(a!, run, { pickup: spot(t.at(0, 500)) }), "NO_ROAD_LINE");
    refused(await t.book(a!, run, { dropoff: spot(t.at(0, 500)) }), "NO_ROAD_LINE");
    refused(await t.book(a!, run, { pickup: stop(1, "luna_nhs") }), "STOPS_CHANGED");
    const ticket = booked(await t.book(a!, run, { pickup: stop(1, "dagupan_gym"), dropoff: stop(3) }));
    assert.deepEqual([ticket.run.hasRoadLine, ticket.run.pickupOpen], [false, true]);
    assert.deepEqual(ticket.pickup, { kind: "stop", lat: null, lon: null, label: "Dagupan Gym", segment: 1 });
    assert.equal(ticket.dropoff.segment, 2);
    assert.ok(Math.abs(ticket.dropoff.lat - t.loop.pins.capitol.lat) < 1e-9, "a stop's place is its pin");
    booked(await t.book(b!, run, { dropoff: tell }));
  });
});

test("cancelling: until on board, also on a running trip; the place is free again at once", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const run = await t.trip({ status: "on_route", current: 0, departsInMin: -5 });
    const [a, b, c] = await t.passengers(3);
    const ticket = booked(await t.book(a!, run, { pickup: spot(t.at(3000, 5500)) }));
    assert.equal(ticket.canCancel, true);
    const cancel = (id: number, user = a!) => t.call("POST", `/fixed-loop/reservations/${id}/cancel`, user, {});
    const answer = await cancel(ticket.id);
    assert.deepEqual([answer.status, answer.json.reservation.status, answer.json.reservation.canCancel], [200, "cancelled", false]);
    assert.deepEqual(await t.held(ticket.id), []);
    assert.equal((await cancel(ticket.id)).status, 200, "a repeat");
    assert.deepEqual(booked(await t.book(b!, run, { pickup: spot(t.at(3000, 5500)) })).seats, [1]);
    // Booking again after a cancel is a new booking.
    const second = booked(await t.book(a!, run, { pickup: stop(3) }));
    await t.db.execute(t.sql`update fixed_loop_reservations set status = 'boarded' where id = ${second.id}`);
    const aboard = await t.call("GET", `/fixed-loop/reservations/${second.id}`, a!);
    assert.equal(aboard.json.reservation.canCancel, false);
    assert.equal((await cancel(second.id)).status, 409);
    // A trip that has not left yet although it is late.
    const late = await t.trip({ departsInMin: -10 });
    assert.equal((await cancel(booked(await t.book(c!, late)).id, c!)).status, 200);
  });
});

test("?active=true: open places on trips that have not ended, soonest first; both ways to book say ALREADY_BOOKED", { skip }, async (ctx) => {
  await withEjeep(ctx, {}, async (t) => {
    const passenger = await t.passenger();
    const late = booked(await t.book(passenger, await t.trip({ departsInMin: 240 })));
    const soon = booked(await t.book(passenger, await t.trip({ departsInMin: 30 })));
    const gone = booked(await t.book(passenger, await t.trip({ departsInMin: 60 })));
    await t.call("POST", `/fixed-loop/reservations/${gone.id}/cancel`, passenger, {});
    const ended = booked(await t.book(passenger, await t.trip({ departsInMin: 90 })));
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'completed' where id = ${ended.run.id}`);
    // Yesterday's trip never left, or was never ended: nobody is waiting for it any more.
    const old = [];
    for (const status of ["scheduled", "on_route"]) {
      const { id, run } = booked(await t.book(passenger, await t.trip({ departsInMin: 120 })));
      await t.db.execute(t.sql`update fixed_loop_runs set service_date = service_date - 1, status = ${status} where id = ${run.id}`);
      old.unshift(id);
    }
    const ids = async (query: string) => (await t.call("GET", `/fixed-loop/reservations${query}`, passenger)).json.reservations.map((r: any) => r.id);
    assert.deepEqual(await ids("?active=true"), [soon.id, late.id]);
    assert.deepEqual(await ids(""), [...old, ended.id, gone.id, soon.id, late.id], "without it: everything, newest first");
    assert.deepEqual(await ids("?active=false"), [...old, ended.id, gone.id, soon.id, late.id]);

    refused(await t.book(passenger, soon.run.id), "ALREADY_BOOKED");
    const again = await t.call("POST", "/fixed-loop/reservations", passenger, { runId: soon.run.id, requestId: randomUUID(), pickupIndex: 0, dropoffIndex: 1, seats: [9], standing: [] });
    refused(again, "ALREADY_BOOKED");
    assert.equal(again.json.error, "You already have a reservation on this departure. Cancel it before changing places.");
  });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { manilaDate, manilaWords } from "./manila-time";
import { byPhone, watchPushes, type Push } from "./push-test-kit";

/** A trip on the road ends: the office says how, or the driver does in the app. Against a real Postgres and the real routes. */

const stop = (index: number) => ({ kind: "stop", index });
const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer)); return answer.json; };
const refusal = ({ status, json }: Answer) => [status, json.code];

async function setUp(t: Ejeep) {
  const admin = await t.createUser("admin");
  const phones = await watchPushes();
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    admin, phones, minutesAgo,
    end: (run: number, how: string, reason?: string, user = admin) => t.call("POST", `/admin/fixed-loop/runs/${run}/end`, user, { how, ...(reason && { reason }) }),
    control: (run: number, action: string, more: object = {}) => t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action, ...more }),
    /** Booked before the trip left. */
    book: async (run: number, user: Account, people = 1, from = 0, to = 4): Promise<number> => {
      const { status, current_stop_index: index } = await t.run(run);
      await t.db.execute(t.sql`update fixed_loop_runs set status = 'boarding', current_stop_index = 0 where id = ${run}`);
      const { reservation } = ok(await t.book(user, run, { pickup: stop(from), dropoff: stop(to), people }));
      await t.db.execute(t.sql`update fixed_loop_runs set status = ${status}, current_stop_index = ${index} where id = ${run}`);
      return reservation.id;
    },
    board: async (id: number) => ok(await t.call("POST", `/fixed-loop/reservations/${id}/check-in`, t.driver, { action: "board" })),
    hop: async (run: number, kind: "on" | "off") => ok(await t.call("POST", `/fixed-loop/runs/${run}/hops`, t.driver, { tapId: randomUUID(), kind })),
    /** The trip left so long ago, and everything that happened on it too. */
    aged: async (run: number, minutes: number) => {
      const ago = t.sql.raw(`interval '${minutes} minutes'`);
      await t.db.execute(t.sql`update fixed_loop_runs set departure_at = departure_at - ${ago}, arrival_at = arrival_at - ${ago}, started_at = started_at - ${ago} where id = ${run}`);
      await t.db.execute(t.sql`update fixed_loop_reservations set created_at = created_at - ${ago}, boarded_at = boarded_at - ${ago} where run_id = ${run}`);
      await t.db.execute(t.sql`update fixed_loop_taps set created_at = created_at - ${ago} where run_id = ${run}`);
      await t.db.execute(t.sql`update audit_logs set created_at = created_at - ${ago} where metadata->>'runId' = ${String(run)}`);
    },
    nameOf: async (run: number) => {
      const row = await t.run(run);
      return `The ${manilaWords(new Date(row.departure_at)).clock} e-jeep to ${row.direction === "to_asc" ? "Luna" : "Pudtol"}`;
    },
    rowOf: async (id: number) => {
      const row = await t.reservation(id);
      return [row.status, row.no_show_source, row.run_cancelled_at !== null, (await t.held(id)).length];
    },
    audits: async (run: number, actions: string[]) => (await t.rows(t.sql`
      select action, metadata from audit_logs where metadata->>'runId' = ${String(run)} and action in (${t.sql.join(actions.map((a) => t.sql`${a}`), t.sql`, `)}) order by id`))
      .map(({ action, metadata }) => [action, metadata]),
  };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;
const withOffice = (ctx: { skip: (why: string) => void }, fn: (t: Ejeep, o: SetUp) => Promise<void>) =>
  withEjeep(ctx, {}, async (t) => {
    const o = await setUp(t);
    try { await fn(t, o); } finally { o.phones.stop(); }
  });
const seen = (pushes: Push[]) => pushes.map(({ to, title, body, data }) => ({ to, title, body, data }));
const ENDS = ["fixed_loop.run_ended", "fixed_loop.completed", "fixed_loop.run_cancelled"];

test("the e-jeep broke down: who is on board has ridden, who still waits loses the ride and reads why", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, end, book, board, hop, nameOf, rowOf, audits }) => {
    const run = await t.trip({ status: "on_route", current: 1, departsInMin: -20 });
    const [ana, ben, cora, eva] = await t.passengers(4) as [Account, Account, Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id), driver: await phones.phoneOf(t.driver.id) };
    await t.db.execute(t.sql`update users set full_name = 'Cora Ventura', phone = '09170001203' where id = ${cora.id}`);
    const tickets = { ana: await book(run, ana, 2), ben: await book(run, ben, 3, 2), cora: await book(run, cora, 1, 3), eva: await book(run, eva) };
    await board(tickets.ana);
    await hop(run, "on");
    ok(await t.call("POST", `/fixed-loop/reservations/${tickets.eva}/check-in`, t.driver, { action: "no_show" }));
    const live = t.published.length;

    const answer = ok(await end(run, "cannot_go_on", "broken"));
    assert.deepEqual([answer.endedEarly, answer.carried], [true, 3]);
    assert.deepEqual(answer.told, {
      people: 4, told: 3, tooLate: 0,
      toCall: [{ runId: run, direction: "to_asc", departureAt: new Date((await t.run(run)).departure_at).toISOString(), name: "Cora Ventura", phone: "09170001203", people: 1, stop: t.stops.outboundStops[3]!.name }],
      driver: { name: "Rider 0", phone: null, onDuty: false, told: true },
    });
    const name = await nameOf(run);
    // Ana rides in it: she knows.
    assert.deepEqual(seen(await phones.next(2)), [
      { to: phone.ben, title: "E-jeep trip can't go on", body: `${name} can't go on. The e-jeep is broken.`, data: { type: "fixed_loop_cancelled", runId: run, reservationId: tickets.ben } },
      { to: phone.driver, title: "E-jeep trip ended", body: `The office ended ${name.replace("The", "the").replace("e-jeep", "trip")}.`, data: { type: "ejeep_office" } },
    ].sort(byPhone));
    const row = await t.run(run);
    assert.deepEqual([row.status, row.cancel_reason_code, row.cancelled_by, row.current_stop_index], ["completed", "broken", "office", 1], "it never came to the last stop");
    assert.ok(Math.abs(Date.parse(row.ended_at) - Date.now()) < 60_000);
    assert.deepEqual([await rowOf(tickets.ana), await rowOf(tickets.ben), await rowOf(tickets.cora), await rowOf(tickets.eva)],
      [["completed", null, false, 0], ["cancelled", null, true, 0], ["cancelled", null, true, 0], ["no_show", "driver", false, 0]]);
    assert.equal((await t.reservation(tickets.ana)).driver_name_snapshot, "Rider 0.", "the receipt keeps the driver");
    // The installed app says "This trip was cancelled." only when it reads so. Who rode it, or did not come, has another ticket.
    const onTicket = async (user: Account, id: number) => ok(await t.call("GET", `/fixed-loop/reservations/${id}`, user)).reservation.run.status;
    assert.deepEqual([await onTicket(ben, tickets.ben), await onTicket(ana, tickets.ana), await onTicket(eva, tickets.eva)], ["cancelled", "completed", "completed"]);
    assert.equal((await t.rows(t.sql`select status from loop_vehicles where id = ${t.vehicleId}`))[0].status, "idle");
    assert.deepEqual(await audits(run, ENDS), [["fixed_loop.run_ended", { runId: run, how: "cannot_go_on", reason: "broken", people: 4 }]]);
    assert.deepEqual(t.published.slice(live), [`fixedloop:updates:${t.serviceId} {"runId":0}`]);

    // The answer got lost: the same again, and nobody is told twice.
    assert.deepEqual(ok(await end(run, "cannot_go_on", "weather")), answer);
    assert.deepEqual(await phones.next(0), []);
    assert.deepEqual(refusal(await end(run, "arrived")), [409, "TRIP_OVER"]);
    assert.equal((await t.run(run)).cancel_reason_code, "broken");
  });
});

test("the driver forgot to end it: the office says that it arrived", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, end, book, board, rowOf, audits }) => {
    const run = await t.trip({ status: "on_route", departsInMin: -40 });
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    await phones.phoneOf(ana.id);
    await phones.phoneOf(ben.id);
    const tickets = [await book(run, ana, 2), await book(run, ben)];
    await board(tickets[0]!);
    const answer = ok(await end(run, "arrived"));
    assert.deepEqual([answer.endedEarly, answer.carried, answer.told.people, answer.told.toCall], [false, 2, 0, []]);
    assert.deepEqual(await phones.next(0), [], "nobody lost a ride");
    assert.deepEqual([await rowOf(tickets[0]!), await rowOf(tickets[1]!)], [["completed", null, false, 0], ["no_show", "run_end", false, 0]]);
    const row = await t.run(run);
    assert.deepEqual([row.status, row.cancel_reason_code, row.cancelled_by, row.current_stop_index], ["completed", null, null, row.stops.length - 1]);
    assert.deepEqual(await audits(run, ENDS), [["fixed_loop.run_ended", { runId: run, how: "arrived", reason: null, people: 0 }]]);
    assert.deepEqual(ok(await end(run, "arrived")), answer);
  });
});

test("the office says that it arrived: who booked it after that is told, by the plan or by its last sign", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, phones, end, control, book, hop, aged, minutesAgo, rowOf, nameOf }) => {
    const [rosa, tom, eva] = await t.passengers(3) as [Account, Account, Account];
    const [toRosa, toEva] = [await phones.phoneOf(rosa.id), await phones.phoneOf(eva.id)];
    await t.db.execute(t.sql`update users set full_name = 'Tom Agbayani' where id = ${tom.id}`);
    const onTheWay = async (run: number, user: Account) => ok(await t.book(user, run, { pickup: stop(3), dropoff: stop(4) })).reservation.id as number;
    // An hour is planned in these tests. It left 95 minutes ago and nobody ended it, so people can still book it.
    const run = await t.trip({ status: "on_route", departsInMin: 0 });
    const before = await book(run, eva);
    await aged(run, 95);
    const after = [await onTheWay(run, rosa), await onTheWay(run, tom)];
    const answer = ok(await end(run, "arrived"));
    assert.deepEqual([answer.endedEarly, answer.told.people, answer.told.told, answer.told.toCall.map(({ name }: { name: string }) => name)], [false, 2, 1, ["Tom Agbayani"]]);
    assert.deepEqual((await phones.next(1)).map(({ to, body }) => [to, body]), [[toRosa, `${await nameOf(run)} is over already. Please book another trip.`]], `not ${toEva}`);
    assert.deepEqual([await rowOf(before), await rowOf(after[0]!), await rowOf(after[1]!)], [["no_show", "run_end", false, 0], ["cancelled", null, true, 0], ["cancelled", null, true, 0]]);
    assert.ok(Date.now() - Date.parse((await t.run(run)).ended_at) < 60_000, "its hours are saved as before");
    assert.deepEqual(ok(await end(run, "arrived")), answer, "pressed again");
    const shown = ok(await t.call("GET", "/admin/fixed-loop/day", admin)).runs.find(({ id }: { id: number }) => id === run);
    assert.deepEqual([shown.state, shown.lost, shown.toCall], ["completed", 2, answer.told.toCall], "the page says it too, when the answer is closed or was lost");

    // Somebody got on after the planned end: until then it was a slow trip.
    const slow = await t.trip({ status: "on_route", departsInMin: 0 });
    await aged(slow, 95);
    await hop(slow, "on");
    await t.db.execute(t.sql`update fixed_loop_taps set created_at = ${minutesAgo(20)} where run_id = ${slow}`);
    await t.db.execute(t.sql`update fixed_loop_reservations set boarded_at = ${minutesAgo(20)} where run_id = ${slow}`);
    const [early, late] = [await onTheWay(slow, eva), await onTheWay(slow, rosa)];
    for (const [id, minutes] of [[early, 25], [late, 10]] as const) await t.db.execute(t.sql`update fixed_loop_reservations set created_at = ${minutesAgo(minutes)} where id = ${id}`);
    assert.equal(ok(await end(slow, "arrived")).told.people, 1);
    assert.deepEqual((await phones.next(1)).map(({ to }) => to), [toRosa]);
    assert.deepEqual([await rowOf(early), await rowOf(late)], [["no_show", "run_end", false, 0], ["cancelled", null, true, 0]]);

    // The driver ends a slow trip in the app: nobody knows of a rider who was not marked, so nobody reads "over already".
    const own = await t.trip({ status: "on_route", departsInMin: 0 });
    await aged(own, 95);
    const evas = await onTheWay(own, eva);
    ok(await control(own, "finish", { confirmAlighted: true }));
    assert.deepEqual([await rowOf(evas), await phones.next(0)], [["no_show", "run_end", false, 0], []]);
  });
});

test("what can't be ended", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { end }) => {
    assert.deepEqual(refusal(await end(await t.trip(), "arrived")), [409, "NOT_LEFT"]);
    assert.deepEqual(refusal(await end(await t.trip({ status: "boarding" }), "cannot_go_on", "broken")), [409, "NOT_LEFT"]);
    assert.deepEqual(refusal(await end(await t.trip({ status: "cancelled" }), "arrived")), [409, "TRIP_OVER"]);
    assert.deepEqual(refusal(await end(2_000_000_000, "arrived")), [404, "RUN_NOT_FOUND"]);
    const run = await t.trip({ status: "on_route" });
    assert.equal((await end(run, "cannot_go_on")).status, 400, "why?");
    assert.equal((await end(run, "cannot_go_on", "changed_mind")).status, 400);
    assert.equal((await end(run, "sunk", "broken")).status, 400);
    assert.equal((await t.call("POST", "/admin/fixed-loop/runs/x/end", t.driver, { how: "arrived" })).status, 403);
    for (const role of ["passenger", "municipal_admin", "driver_applicant"]) assert.equal((await end(run, "arrived", undefined, await t.createUser(role))).status, 403);
    assert.equal((await t.run(run)).status, "on_route");
  });
});

test("a trip that nobody ended for hours: it ended when it should have, or at its last sign", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, end, control, book, board, hop, aged, minutesAgo, rowOf, nameOf }) => {
    const endOf = async (run: number) => Math.round((Date.now() - Date.parse((await t.run(run)).ended_at)) / 60_000);
    // An hour is planned in these tests. Nothing happened on it: 5 hours ago it left, 4 hours ago it should have arrived.
    const quiet = await t.trip({ status: "on_route", departsInMin: 0 });
    await aged(quiet, 300);
    ok(await end(quiet, "arrived"));
    assert.equal(await endOf(quiet), 240);

    // The last tap was 200 minutes ago.
    const busy = await t.trip({ status: "on_route", departsInMin: 0 });
    await hop(busy, "on");
    await aged(busy, 300);
    await hop(busy, "on");
    await t.db.execute(t.sql`update fixed_loop_taps set created_at = ${minutesAgo(200)} where run_id = ${busy} and created_at > now() - interval '1 minute'`);
    await t.db.execute(t.sql`update fixed_loop_reservations set boarded_at = ${minutesAgo(220)} where run_id = ${busy} and boarded_at > now() - interval '1 minute'`);
    ok(await control(busy, "finish", { confirmAlighted: true }));
    assert.equal(await endOf(busy), 200, "also when the driver ends it");

    // "Arrived at" in the installed app is a sign too.
    const stops = await t.trip({ status: "on_route", departsInMin: 0 });
    ok(await control(stops, "next_stop", { expectedStopIndex: 0 }));
    await aged(stops, 300);
    await t.db.execute(t.sql`update audit_logs set created_at = ${minutesAgo(180)} where action = 'fixed_loop.stop_confirmed' and metadata->>'runId' = ${String(stops)}`);
    ok(await end(stops, "arrived"));
    assert.equal(await endOf(stops), 180);

    // So is somebody who got on: the office's own list has no tap.
    const rode = await t.trip({ status: "on_route", departsInMin: 0 });
    const last = await book(rode, await t.passenger());
    await board(last);
    await aged(rode, 300);
    await t.db.execute(t.sql`update fixed_loop_reservations set boarded_at = ${minutesAgo(190)} where id = ${last}`);
    ok(await end(rode, "arrived"));
    assert.equal(await endOf(rode), 190);

    // Less than two hours: a slow trip, not a forgotten one.
    const slow = await t.trip({ status: "on_route", departsInMin: 0 });
    await aged(slow, 115);
    ok(await end(slow, "arrived"));
    assert.equal(await endOf(slow), 0);

    // While it was "on the road" somebody booked it an hour ago. The e-jeep had arrived long before.
    const late = await t.trip({ status: "on_route", departsInMin: 0 });
    const [ana, ben, cora] = await t.passengers(3) as [Account, Account, Account];
    const [toAna, toBen] = [await phones.phoneOf(ana.id), await phones.phoneOf(ben.id)];
    const before = await book(late, ana);
    const rider = await book(late, cora);
    await board(rider);
    await aged(late, 300);
    const after = await book(late, ben, 2, 1);
    await t.db.execute(t.sql`update fixed_loop_reservations set created_at = ${minutesAgo(60)} where id = ${after}`);
    const { told, carried } = ok(await end(late, "arrived"));
    assert.deepEqual([carried, told.people, told.told], [1, 2, 2]);
    assert.deepEqual([await rowOf(before), await rowOf(rider), await rowOf(after)], [["no_show", "run_end", false, 0], ["completed", null, false, 0], ["cancelled", null, true, 0]]);
    assert.deepEqual((await phones.next(1)).map(({ to, body }) => [to, body]), [[toBen, `${await nameOf(late)} is over already. Please book another trip.`]], `not ${toAna}`);
  });
});

test("the driver's own buttons: a trip that somebody rode was not cancelled, it ended on the way", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, control, book, board, hop, rowOf, nameOf, audits }) => {
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    const toBen = (await phones.phoneOf(ana.id), await phones.phoneOf(ben.id));
    const run = await t.trip({ status: "on_route", departsInMin: -10 });
    const tickets = [await book(run, ana), await book(run, ben, 1, 2)];
    await board(tickets[0]!);
    assert.equal((await control(run, "cancel")).status, 409, "first: is nobody on board any more?");
    // The installed app reads the state of the trip in the answer.
    assert.equal(ok(await control(run, "cancel", { confirmAlighted: true })).run.status, "completed");
    const row = await t.run(run);
    assert.deepEqual([row.status, row.cancelled_by, row.cancel_reason_code, row.current_stop_index], ["completed", "driver", null, 0]);
    assert.deepEqual([await rowOf(tickets[0]!), await rowOf(tickets[1]!)], [["completed", null, false, 0], ["cancelled", null, true, 0]]);
    assert.deepEqual((await phones.next(1)).map(({ to, title, body }) => [to, title, body]), [[toBen, "E-jeep trip can't go on", `${await nameOf(run)} can't go on.`]]);
    assert.deepEqual(await audits(run, ENDS), [["fixed_loop.run_ended", { runId: run, how: "cannot_go_on", reason: null, people: 1 }]]);
    // The answer got lost.
    assert.equal(ok(await control(run, "cancel", { confirmAlighted: true })).run.status, "completed");
    assert.deepEqual(await phones.next(0), []);

    // Somebody hopped on and got off again: people rode it.
    const hopped = await t.trip({ status: "on_route", departsInMin: -11 });
    await hop(hopped, "on");
    await hop(hopped, "off");
    assert.equal(ok(await control(hopped, "cancel")).run.status, "completed");
    // It passed a stop.
    assert.equal(ok(await control(await t.trip({ status: "on_route", current: 1, departsInMin: -12 }), "cancel")).run.status, "completed");
    // Started by mistake: nobody rode, it stands at the first stop. That is a cancelled trip.
    const mistake = await t.trip({ status: "on_route", departsInMin: -13 });
    await t.db.execute(t.sql`update loop_vehicles set status = 'on_route' where id = ${t.vehicleId}`);
    assert.equal(ok(await control(mistake, "cancel")).run.status, "cancelled");
    assert.equal((await t.rows(t.sql`select status from loop_vehicles where id = ${t.vehicleId}`))[0].status, "idle", "the e-jeep is free again");
    assert.deepEqual([(await t.run(mistake)).cancelled_by, (await audits(mistake, ENDS)).length], ["driver", 1]);
    // A trip that arrived stays what it is.
    const done = await t.trip({ status: "on_route", departsInMin: -14 });
    ok(await control(done, "finish"));
    assert.equal((await control(done, "cancel")).status, 409);
  });
});

test("the driver ends the trip far from the last stop while somebody still waits: it did not arrive", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, control, book, rowOf, aged }) => {
    const last = t.stops.outboundStops.at(-1)!;
    const at = (kmNorth: number) => ({ lat: last.lat! + kmNorth / 111.2, lon: last.lon! });
    await t.db.execute(t.sql`update driver_profiles set is_on_shift = true where user_id = ${t.driver.id}`);
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    const finished = async (place: { lat: number; lon: number } | null, secondsAgo = 0, booked = true, minutes = 0, current = 0) => {
      const run = await t.trip({ status: "on_route", departsInMin: -20, current });
      const ticket = booked ? await book(run, user, 1, 2) : null;
      if (minutes) await aged(run, minutes);
      await t.vehicleAt(place, secondsAgo);
      assert.equal(ok(await control(run, "finish", { confirmAlighted: true })).run.status, "completed");
      return [(await t.run(run)).cancelled_by, ticket && (await rowOf(ticket))[0], (await phones.next(0)).length];
    };
    assert.deepEqual(await finished(at(1.2)), ["driver", "cancelled", 1]);
    assert.deepEqual(await finished(at(0.8)), [null, "no_show", 0], "at the last stop");
    assert.deepEqual(await finished(at(1.2), 200), [null, "no_show", 0], "an old place says nothing");
    assert.deepEqual(await finished(null), [null, "no_show", 0]);
    assert.deepEqual(await finished(at(1.2), 0, false), [null, null, 0], "nobody waits");
    assert.deepEqual(await finished(at(1.2), 0, true, 0, 2), ["driver", "cancelled", 1], "it stands at the stop where somebody waits");
    assert.deepEqual(await finished(at(1.2), 0, true, 0, 3), [null, "no_show", 0], "it passed the only stop where somebody had booked: they did not come");
    assert.deepEqual(await finished(at(30), 0, true, 180), [null, "no_show", 0], "hours later the driver is at home");
  });
});

test("a trip of yesterday can be ended today", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, end, book, aged }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    const toDriver = await phones.phoneOf(t.driver.id);
    const run = await t.trip({ status: "on_route", departsInMin: 0 });
    await book(run, user, 1, 2);
    await aged(run, 24 * 60);
    const yesterday = manilaDate(new Date(Date.now() - 86_400_000));
    await t.db.execute(t.sql`update fixed_loop_runs set service_date = ${yesterday} where id = ${run}`);
    const { told } = ok(await end(run, "cannot_go_on", "other"));
    assert.deepEqual([told.people, told.told, told.tooLate], [1, 0, 1], "nobody waits since yesterday");
    const [push] = await phones.next(1);
    assert.equal(push!.to, toDriver);
    assert.match(push!.body, /^The office ended the \d+:\d\d [AP]M trip to Luna on \w{3}, \w{3} \d+\.$/);
  });
});

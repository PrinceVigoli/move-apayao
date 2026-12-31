import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { manilaDate, manilaWords } from "./manila-time";
import { byPhone, watchPushes, type Push } from "./push-test-kit";

/** The office cancels e-jeep trips and brings them back, against a real Postgres and the real routes. */

const stop = (index: number) => ({ kind: "stop", index });
const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer)); return answer.json; };
const CLEAN_TIME = 12 * 60;
/** Trips "of today" that leave in some minutes: not in the last hours before midnight in Manila, where they would be of tomorrow. */
const lateInTheDay = () => (Date.now() + 8 * 3_600_000) % 86_400_000 > (24 * 60 - CLEAN_TIME / 4) * 60_000;

async function setUp(t: Ejeep) {
  const admin = await t.createUser("admin");
  const phones = await watchPushes();
  return {
    admin, phones,
    cancel: (runIds: number[], reason: string = "broken", user = admin) => t.call("POST", "/admin/fixed-loop/cancel", user, { runIds, reason }),
    restore: (runIds: number[], user = admin) => t.call("POST", "/admin/fixed-loop/restore", user, { runIds }),
    book: async (run: number, user: Account, people = 1, from = 0, to = 4): Promise<number> =>
      ok(await t.book(user, run, { pickup: stop(from), dropoff: stop(to), people })).reservation.id,
    board: async (id: number) => ok(await t.call("POST", `/fixed-loop/reservations/${id}/check-in`, t.driver, { action: "board" })),
    walkIn: async (run: number) => ok(await t.call("POST", `/fixed-loop/runs/${run}/hops`, t.driver, { tapId: randomUUID(), kind: "on" })).reservationId as number,
    giveUp: async (user: Account, id: number) => ok(await t.call("POST", `/fixed-loop/reservations/${id}/cancel`, user, {})),
    /** How the trip is called in a message. */
    nameOf: async (run: number) => {
      const row = await t.run(run);
      return `The ${manilaWords(new Date(row.departure_at)).clock} e-jeep to ${row.direction === "to_asc" ? "Luna" : "Pudtol"}`;
    },
    rowOf: async (id: number) => {
      const row = await t.reservation(id);
      return { status: row.status, runCancelled: row.run_cancelled_at !== null, reason: row.cancel_reason_code, held: await t.held(id) };
    },
    audits: async (action: string) => (await t.rows(t.sql`select metadata from audit_logs where actor_user_id = ${admin.id} and action = ${action} order by id`)).map((row) => row.metadata),
    bookedAgo: (id: number, minutes: number) => t.db.execute(t.sql`update fixed_loop_reservations set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`),
    control: async (run: number, action: string) => ok(await t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action, confirmAlighted: true })).run.status as string,
    turn: async (enabled: boolean) => ok(await t.call("PUT", "/admin/fixed-loop/enabled", admin, { enabled, ...(!enabled && { reason: "broken" }) })),
    /** As if the cancel had been some minutes ago. */
    later: async (run: number, minutes: number) => {
      const ago = t.sql.raw(`interval '${minutes} minutes'`);
      await t.db.execute(t.sql`update fixed_loop_places set released_at = released_at - ${ago} where run_id = ${run}`);
      await t.db.execute(t.sql`update fixed_loop_reservations set run_cancelled_at = run_cancelled_at - ${ago} where run_id = ${run}`);
      await t.db.execute(t.sql`update fixed_loop_runs set ended_at = ended_at - ${ago} where id = ${run}`);
    },
  };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;
const withOffice = (ctx: { skip: (why: string) => void }, fn: (t: Ejeep, o: SetUp) => Promise<void>) =>
  withEjeep(ctx, {}, async (t) => {
    const o = await setUp(t);
    try { await fn(t, o); } finally { o.phones.stop(); }
  });
const seen = (pushes: Push[]) => pushes.map(({ to, title, body, data }) => ({ to, title, body, data }));

test("the office cancels a trip: everybody who booked loses the ride and reads why", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, phones, cancel, book, board, walkIn, giveUp, nameOf, rowOf, audits }) => {
    const run = await t.trip({ status: "boarding", departsInMin: 10 });
    await t.trip({ departsInMin: 40, direction: "to_pudtol" });
    const [ana, ben, cora, eva] = await t.passengers(4) as [Account, Account, Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id), driver: await phones.phoneOf(t.driver.id) };
    await phones.phoneOf(eva.id);
    await t.db.execute(t.sql`update users set full_name = 'Cora Ventura', phone = '09170001203' where id = ${cora.id}`);
    await t.db.execute(t.sql`update users set full_name = 'Nestor Pagulayan', phone = '09170001108' where id = ${t.driver.id}`);
    // Ana gave up once and booked again: hers is the second ticket. Eva is not coming any more.
    const first = await book(run, ana);
    await giveUp(ana, first);
    const tickets = { ana: await book(run, ana), ben: await book(run, ben, 3, 1, 3), cora: await book(run, cora, 2, 2, 4) };
    const evas = await book(run, eva);
    await giveUp(eva, evas);
    // Ben's group sits in it already, and somebody without a booking.
    await board(tickets.ben);
    const stranger = await walkIn(run);
    const live = t.published.length;

    const answer = ok(await cancel([run]));
    const name = await nameOf(run);
    assert.deepEqual(answer, {
      cancelled: [run], skipped: [],
      told: {
        people: 6, told: 4, tooLate: 0,
        toCall: [{ runId: run, direction: "to_asc", departureAt: new Date((await t.run(run)).departure_at).toISOString(), name: "Cora Ventura", phone: "09170001203", people: 2, stop: t.stops.outboundStops[2]!.name }],
        driver: { name: "Nestor Pagulayan", phone: "09170001108", onDuty: false, told: true },
      },
    });
    const push = (to: string, body: string, reservationId: number) =>
      ({ to, title: "E-jeep trip cancelled", body, data: { type: "fixed_loop_cancelled", runId: run, reservationId } });
    assert.deepEqual(seen(await phones.next(3)), [
      push(phone.ana, `${name} does not come. The e-jeep is broken.`, tickets.ana),
      push(phone.ben, `${name} does not leave. The e-jeep is broken.`, tickets.ben),
      { to: phone.driver, title: "E-jeep trip cancelled", body: `The office cancelled the ${name.slice(4).replace("e-jeep", "trip")}.`, data: { type: "ejeep_office" } },
    ].sort(byPhone));

    const row = await t.run(run);
    assert.deepEqual([row.status, row.cancel_reason_code, row.cancelled_by], ["cancelled", "broken", "office"]);
    for (const id of [tickets.ana, tickets.ben, tickets.cora, stranger]) {
      assert.deepEqual(await rowOf(id), { status: "cancelled", runCancelled: true, reason: null, held: [] });
      assert.equal((await t.reservation(id)).run_cancelled_at, row.ended_at, "one moment for all");
    }
    // Who gave up alone did not lose the ride by the trip.
    for (const id of [first, evas]) assert.equal((await rowOf(id)).runCancelled, false);
    assert.equal((await t.rows(t.sql`select status from loop_vehicles where id = ${t.vehicleId}`))[0].status, "idle");
    assert.deepEqual(await audits("fixed_loop.runs_cancelled"), [{ runIds: [run], date: manilaDate(), reason: "broken", people: 6 }]);
    assert.deepEqual(t.published.slice(live), [`fixedloop:updates:${t.serviceId} {"runId":0}`]);

    // The answer got lost and the office presses again: the same numbers, and nobody is told twice.
    assert.deepEqual(ok(await cancel([run], "weather")), answer);
    assert.deepEqual(await phones.next(0), []);
    assert.equal((await t.run(run)).cancel_reason_code, "broken");
    assert.equal((await audits("fixed_loop.runs_cancelled")).length, 1);
    assert.equal((await t.rows(t.sql`select id from fixed_loop_reservations where run_id = ${run} and passenger_id = ${admin.id}`)).length, 0);
  });
});

test("several trips at once: what left, is over or was cancelled by the driver is skipped and named", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, audits }) => {
    const yesterday = manilaDate(new Date(Date.now() - 86_400_000));
    const done = await t.trip({ status: "completed", departsInMin: -90 });
    const byDriver = await t.trip({ departsInMin: 30 });
    ok(await t.call("POST", `/fixed-loop/runs/${byDriver}/control`, t.driver, { action: "cancel" }));
    const past = await t.trip({ departsInMin: -24 * 60, serviceDate: yesterday });
    const open = [await t.trip({ departsInMin: 60 }), await t.trip({ departsInMin: 90, direction: "to_pudtol" })];
    const left = await t.trip({ status: "on_route", departsInMin: -5 });
    await phones.phoneOf(t.driver.id);
    const { cancelled, skipped, told } = ok(await cancel([left, ...open, done, byDriver, past, 2_000_000_000], "weather"));
    assert.deepEqual(cancelled, open);
    assert.deepEqual(skipped, [
      { id: left, why: "left" }, { id: done, why: "done" }, { id: byDriver, why: "cancelled" }, { id: past, why: "past" }, { id: 2_000_000_000, why: "unknown" },
    ]);
    assert.deepEqual([told.people, told.toCall, told.driver.told], [0, [], true]);
    // One message for the press, not one for each trip.
    assert.deepEqual((await phones.next(1)).map(({ body }) => body), ["The office cancelled 2 trips of today."]);
    assert.deepEqual((await audits("fixed_loop.runs_cancelled")).map(({ runIds }) => runIds), [open]);

    // Nothing at all: no row in the activity log, no message.
    assert.deepEqual(ok(await cancel([left])), { cancelled: [], skipped: [{ id: left, why: "left" }], told: { people: 0, told: 0, tooLate: 0, toCall: [], driver: null } });
    assert.deepEqual([await phones.next(0), (await audits("fixed_loop.runs_cancelled")).length], [[], 1]);
    assert.equal((await t.run(left)).status, "on_route");
  });
});

test("a trip of yesterday that people were getting on can be cancelled, and nobody is told so late", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, book, bookedAgo }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    await phones.phoneOf(t.driver.id);
    const run = await t.trip({ status: "boarding", departsInMin: 5 });
    await bookedAgo(await book(run, user, 2), 24 * 60);
    const yesterday = manilaDate(new Date(Date.now() - 86_400_000));
    await t.db.execute(t.sql`update fixed_loop_runs set service_date = ${yesterday}, departure_at = departure_at - interval '1 day', arrival_at = arrival_at - interval '1 day' where id = ${run}`);
    assert.deepEqual(ok(await cancel([run])).told, { people: 2, told: 0, tooLate: 2, toCall: [], driver: null });
    assert.deepEqual(await phones.next(0), []);
  });
});

test("an hour after its time a trip that did not leave is cancelled quietly, before that people are told", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, book, bookedAgo }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    for (const [minutes, told] of [[-58, 1], [-62, 0]] as const) {
      const run = await t.trip({ departsInMin: 5 });
      await bookedAgo(await book(run, user), 90);
      await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() + make_interval(mins => ${minutes}), arrival_at = now() + interval '1 hour' where id = ${run}`);
      const answer = ok(await cancel([run])).told;
      assert.deepEqual([answer.people, answer.told, answer.tooLate], [1, told, 1 - told]);
      assert.equal(answer.driver !== null, told === 1, "the driver has nothing to do with it either");
      const pushes = await phones.next(told);
      assert.equal(pushes.length, told);
      // Worth reading for ten minutes at least.
      for (const push of pushes) assert.equal(push.ttl, 600);
    }
  });
});

test("an hour late or more: who booked a moment ago waits from now on, and is told", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, book, bookedAgo, nameOf }) => {
    const [rosa, tom, nena] = await t.passengers(3) as [Account, Account, Account];
    const phone = { rosa: await phones.phoneOf(rosa.id), driver: await phones.phoneOf(t.driver.id) };
    await phones.phoneOf(nena.id);
    await t.db.execute(t.sql`update users set full_name = 'Tom Agbayani', phone = '09170001302' where id = ${tom.id}`);
    // People are getting on, and nobody presses Start: the app lets passengers book it at any hour.
    const run = await t.trip({ status: "boarding", departsInMin: -65 });
    await bookedAgo(await book(run, nena), 70);
    const ticket = await book(run, rosa);
    await book(run, tom, 3);

    const answer = ok(await cancel([run]));
    const { told } = answer;
    assert.deepEqual([told.people, told.told, told.tooLate], [5, 1, 1]);
    assert.deepEqual(told.toCall.map(({ name, people }: { name: string; people: number }) => [name, people]), [["Tom Agbayani", 3]]);
    assert.equal(told.driver.told, true, "the driver stands there with the door open");
    const pushes = await phones.next(2);
    assert.deepEqual(pushes.map(({ to, data }) => [to, data.reservationId ?? data.type]), [[phone.rosa, ticket], [phone.driver, "ejeep_office"]].sort(([a], [b]) => String(a).localeCompare(String(b))));
    const { body, ttl } = pushes.find(({ to }) => to === phone.rosa)!;
    assert.ok(body.startsWith(`${await nameOf(run)} does not come.`));
    assert.ok(ttl! > 58 * 60 && ttl! <= 60 * 60, `an hour from the booking on: ${ttl}`);
    assert.deepEqual(ok(await cancel([run])), answer, "pressed again");

    // Nobody is waiting any more, but the driver still is.
    const empty = await t.trip({ status: "boarding", departsInMin: -65 });
    await bookedAgo(await book(empty, nena), 70);
    const quiet = ok(await cancel([empty])).told;
    assert.deepEqual([quiet.told, quiet.tooLate, quiet.driver?.told], [0, 1, true]);
    assert.deepEqual((await phones.next(1)).map(({ to }) => to), [phone.driver]);
  });
});

test("the driver cancels: who booked a late trip a moment ago is told, and who waits for one that has just left", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, book, bookedAgo, control }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    const late = await t.trip({ status: "boarding", departsInMin: -65 });
    await book(late, user);
    assert.equal(await control(late, "cancel"), "cancelled");
    assert.equal((await phones.next(1)).length, 1);

    // It left an hour late, and breaks down before the first stop.
    const left = await t.trip({ status: "boarding", departsInMin: -62 });
    await bookedAgo(await book(left, user), 70);
    assert.deepEqual([await control(left, "start"), await control(left, "cancel")], ["on_route", "cancelled"]);
    const [push] = await phones.next(1);
    assert.ok(push!.ttl! > 118 * 60 && push!.ttl! <= 120 * 60, `on the road people wait longer: ${push!.ttl}`);
  });
});

test("the last trips of a day: people read that no other e-jeep comes", { skip: skip || (lateInTheDay() && "too close to midnight") }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, book }) => {
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    const [toAna] = [await phones.phoneOf(ana.id), await phones.phoneOf(ben.id)];
    const tomorrow = manilaDate(new Date(Date.now() + 86_400_000));
    const today = [await t.trip({ departsInMin: 30 }), await t.trip({ departsInMin: 60 })];
    const next = await t.trip({ departsInMin: 24 * 60, serviceDate: tomorrow });
    await book(today[0]!, ana);
    await book(next, ben);
    ok(await cancel([today[1]!, today[0]!]));
    const [push] = await phones.next(1);
    assert.equal(push!.to, toAna);
    assert.match(push!.body, /does not come\. The e-jeep is broken\. No more e-jeep trips today\.$/);
    assert.ok(push!.ttl! > 80 * 60 && push!.ttl! <= 90 * 60, `until an hour after the departure: ${push!.ttl}`);
    ok(await cancel([next], "holiday"));
    assert.match((await phones.next(1))[0]!.body, / on \w{3}, \w{3} \d+ does not come\. It is a holiday\. No e-jeep comes on that day\.$/);
  });
});

test("a late trip and one on the road still come: only without them people read that no other e-jeep comes today", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones, book }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    const saysNoMore = async () => {
      const last = await t.trip({ departsInMin: 30 });
      await book(last, user);
      ok(await cancel([last]));
      return / No more e-jeep trips today\.$/.test((await phones.next(1))[0]!.body);
    };
    const late = await t.trip({ departsInMin: -58 });
    assert.equal(await saysNoMore(), false, "58 minutes late");
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = departure_at - interval '4 minutes' where id = ${late}`);
    assert.equal(await saysNoMore(), true, "62 minutes late");
    await t.trip({ status: "on_route", departsInMin: -20 });
    assert.equal(await saysNoMore(), false, "on the road");
  });
});

test("while the office cancels, somebody books: nobody keeps a place on a cancelled trip", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, phones }) => {
    for (let round = 0; round < 3; round += 1) {
      const run = await t.trip({ departsInMin: 30 + round });
      const users = await t.passengers(4);
      const [answer, ...bookings] = await Promise.all([cancel([run]), ...users.map((user) => t.book(user, run, { pickup: stop(0), dropoff: stop(2) }))]);
      const booked = bookings.filter(({ status }) => status === 201).length;
      for (const { status } of bookings) assert.ok([201, 409].includes(status));
      assert.equal(ok(answer).told.people, booked);
      for (const row of await t.reservationsOf(run)) {
        assert.equal(row.status, "cancelled");
        assert.deepEqual(await t.held(row.id), []);
      }
    }
    await phones.next(0);
  });
});

test("two people cancel in the same second and the driver presses Start: it left or it is cancelled, and everybody reads it once", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, book, phones }) => {
    const colleague = await t.createUser("superadmin");
    for (let round = 0; round < 4; round += 1) {
      const user = await t.passenger();
      await phones.phoneOf(user.id);
      const run = await t.trip({ status: "boarding", departsInMin: 30 + round });
      await book(run, user, 2);
      const [start, ...answers] = await Promise.all([
        t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action: "start" }), cancel([run], "broken"), cancel([run], "weather", colleague),
      ]);
      const { status, cancel_reason_code } = await t.run(run);
      const read = answers.map((answer) => { const { cancelled, skipped, told } = ok(answer); return [cancelled, skipped, told.people, told.told]; });
      if (status === "on_route") {
        assert.deepEqual([start.status, read], [200, Array(2).fill([[], [{ id: run, why: "left" }], 0, 0])]);
      } else {
        assert.deepEqual([start.status, read], [409, Array(2).fill([[run], [], 2, 2])], "both read the same numbers");
        assert.ok(["broken", "weather"].includes(cancel_reason_code));
      }
      assert.equal((await phones.next(status === "on_route" ? 0 : 1)).length, status === "on_route" ? 0 : 1);
    }
  });
});

test("only the province may cancel, and only with trips and a reason", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore }) => {
    const run = await t.trip();
    for (const role of ["passenger", "municipal_admin", "driver_applicant"]) {
      const user = await t.createUser(role);
      assert.equal((await cancel([run], "broken", user)).status, 403, role);
      assert.equal((await restore([run], user)).status, 403, role);
    }
    assert.equal((await cancel([run], "broken", t.driver)).status, 403);
    for (const [ids, reason] of [[[], "broken"], [[run], "changed_mind"], [[0], "broken"], [[1.5], "broken"], [Array.from({ length: 113 }, (_, i) => i + 1), "broken"]] as const) {
      assert.equal((await cancel([...ids], reason)).status, 400, `${ids.length} ${reason}`);
    }
    assert.equal((await t.run(run)).status, "scheduled");
    const superadmin = await t.createUser("superadmin");
    assert.deepEqual(ok(await cancel([run, run], "broken", superadmin)).cancelled, [run], "the same trip twice is one trip");
  });
});

test("brought back within 15 minutes: everybody has the same places again", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, book, board, walkIn, giveUp, phones, nameOf, rowOf, audits }) => {
    const run = await t.trip({ status: "boarding", departsInMin: 10 });
    const [ana, ben, eva] = await t.passengers(3) as [Account, Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id), driver: await phones.phoneOf(t.driver.id) };
    const tickets = { ana: await book(run, ana, 1, 1, 3), ben: await book(run, ben, 3) };
    const evas = await book(run, eva);
    await giveUp(eva, evas);
    await board(tickets.ben);
    // One of Ben's group got out again: that place is free, also after the trip came back.
    await t.db.execute(t.sql`update fixed_loop_places set released_at = now() where reservation_id = ${tickets.ben} and place_number = (select max(place_number) from fixed_loop_places where reservation_id = ${tickets.ben})`);
    const stranger = await walkIn(run);
    const before = { ana: await t.held(tickets.ana), ben: await t.held(tickets.ben) };
    assert.equal(before.ben.length, 2);
    ok(await cancel([run]));
    await phones.next(3);

    const answer = ok(await restore([run]));
    assert.deepEqual(answer, {
      restored: [run], skipped: [], keptPlaces: 3,
      told: { people: 3, told: 3, tooLate: 0, toCall: [], driver: { name: (await t.rows(t.sql`select full_name from users where id = ${t.driver.id}`))[0].full_name, phone: null, onDuty: false, told: true } },
    });
    const name = await nameOf(run);
    const push = (to: string, reservationId: number) => ({
      to, title: "E-jeep trip runs after all", body: `${name} runs after all. Your place is still yours.`, data: { type: "fixed_loop_cancelled", runId: run, reservationId },
    });
    assert.deepEqual(seen(await phones.next(3)), [
      push(phone.ana, tickets.ana), push(phone.ben, tickets.ben),
      { to: phone.driver, title: "E-jeep trip runs again", body: `${name.replace("e-jeep", "trip")} runs again. Mark again who is on board.`, data: { type: "ejeep_office" } },
    ].sort(byPhone));
    const row = await t.run(run);
    assert.deepEqual([row.status, row.ended_at, row.cancel_reason_code, row.cancelled_by], ["scheduled", null, null, null]);
    assert.deepEqual({ ana: await t.held(tickets.ana), ben: await t.held(tickets.ben) }, before);
    for (const id of [tickets.ana, tickets.ben]) assert.deepEqual([(await rowOf(id)).status, (await rowOf(id)).runCancelled, (await t.reservation(id)).boarded_at], ["confirmed", false, null]);
    // Who had given up, and who sat in it without a booking, do not come back by themselves.
    assert.deepEqual([(await rowOf(evas)).status, (await rowOf(stranger)).status], ["cancelled", "cancelled"]);
    assert.deepEqual(await audits("fixed_loop.runs_restored"), [{ runIds: [run], date: manilaDate(), people: 3, keptPlaces: 3 }]);

    // Pressed again: it runs already, nobody is told again.
    assert.deepEqual(ok(await restore([run])), { restored: [run], skipped: [], keptPlaces: 0, told: { people: 0, told: 0, tooLate: 0, toCall: [], driver: null } });
    assert.deepEqual(await phones.next(0), []);
    // And it is a trip like any other: the driver can start it.
    ok(await t.call("POST", `/fixed-loop/runs/${run}/control`, t.driver, { action: "boarding" }));
    assert.equal(ok(await t.call("GET", `/fixed-loop/reservations/${tickets.ben}`, ben)).reservation.status, "confirmed");
  });
});

test("brought back later: people must book again, and a second cancel tells those who did not", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, book, phones, nameOf, rowOf, later }) => {
    const run = await t.trip({ departsInMin: 90 });
    const [ana, ben, cora] = await t.passengers(3) as [Account, Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id) };
    const old = { ana: await book(run, ana, 2), ben: await book(run, ben) };
    await book(run, cora);
    ok(await cancel([run]));
    await phones.next(2);
    await later(run, 16);
    const answer = ok(await restore([run]));
    assert.deepEqual([answer.restored, answer.keptPlaces, answer.told.people, answer.told.told, answer.told.toCall.length], [[run], 0, 4, 3, 1]);
    const name = await nameOf(run);
    assert.deepEqual(seen(await phones.next(2)), [phone.ana, phone.ben].map((to) => ({
      to, title: "E-jeep trip runs again", body: `${name} runs again. Your old ticket does not count. Book again in the app.`, data: { type: "fixed_loop_restored", runId: run },
    })).sort(byPhone));
    assert.deepEqual(await rowOf(old.ana), { status: "cancelled", runCancelled: true, reason: null, held: [] });

    // Ana books again, Ben only comes to the stop. The trip is cancelled once more: both are told, one person lost a place.
    // Cora has no phone for messages and lost nothing this time: the office does not have to call.
    const again = await book(run, ana);
    const second = ok(await cancel([run])).told;
    assert.deepEqual([second.people, second.toCall], [1, []]);
    assert.deepEqual((await phones.next(2)).map(({ to, data }) => [to, data.reservationId]), [[phone.ana, again], [phone.ben, old.ben]].sort(([a], [b]) => String(a).localeCompare(String(b))));
    // And back within 15 minutes: only the ticket of the second time is good again.
    assert.equal(ok(await restore([run])).keptPlaces, 1);
    assert.deepEqual([(await rowOf(again)).status, (await rowOf(old.ana)).status, (await rowOf(old.ben)).status], ["confirmed", "cancelled", "cancelled"]);
    const told = await phones.next(2);
    assert.deepEqual(told.map(({ to, title }) => [to, title]), [[phone.ana, "E-jeep trip runs after all"], [phone.ben, "E-jeep trip runs again"]].sort(([a], [b]) => a!.localeCompare(b!)));
  });
});

test("a late trip came back and is cancelled once more: who read that it runs after all is told, and the driver too", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, cancel, restore, book, bookedAgo, phones, control }) => {
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), driver: await phones.phoneOf(t.driver.id) };
    await t.db.execute(t.sql`update users set full_name = 'Ben Agbayani' where id = ${ben.id}`);
    const passes = (minutes: number, run: number) => t.db.execute(t.sql`
      update fixed_loop_runs set departure_at = departure_at - make_interval(mins => ${minutes}), restored_at = restored_at - make_interval(mins => ${minutes}) where id = ${run}`);
    /** Booked three hours before; 35 minutes late it is cancelled and brought back, and that was half an hour ago. */
    const late = async (users: Account[]) => {
      const run = await t.trip({ departsInMin: 5 });
      for (const user of users) await bookedAgo(await book(run, user), 180);
      await passes(40, run);
      ok(await cancel([run]));
      ok(await restore([run]));
      await phones.next(users.length === 0 ? 2 : 4);
      await passes(30, run);
      return run;
    };
    const readers = async () => (await phones.next(2)).map(({ to }) => to).sort();
    for (const boards of [false, true]) {
      const run = await late([ana, ben]);
      if (boards) await control(run, "boarding");
      const shown = ok(await t.call("GET", "/admin/fixed-loop/day", admin)).runs.find(({ id }: { id: number }) => id === run);
      assert.deepEqual([shown.booked, shown.tooLate], [2, 0], "the window counts on the message too");
      const { told } = ok(await cancel([run]));
      assert.deepEqual([told.people, told.told, told.tooLate, told.toCall.map(({ name }: { name: string }) => name), told.driver?.told], [2, 1, 0, ["Ben Agbayani"], true]);
      assert.deepEqual(await readers(), [phone.ana, phone.driver].sort());
    }
    // Nobody had booked: the driver still looks for it under Details.
    const empty = await late([]);
    assert.equal(ok(await cancel([empty])).told.driver?.told, true);
    assert.deepEqual((await phones.next(1)).map(({ to }) => to), [phone.driver]);
    // More than an hour after it came back nobody waits any more.
    const old = await late([ana]);
    await passes(31, old);
    assert.deepEqual([ok(await cancel([old])).told.tooLate, await phones.next(0)], [1, []]);
  });
});

test("too late to book: who had lost the ride before reads that it comes, and when it breaks down on the way", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, cancel, restore, book, later, phones, control }) => {
    for (const how of ["cannot_go_on", "arrived"]) {
      const [ben, eva] = await t.passengers(2) as [Account, Account];
      const phone = { ben: await phones.phoneOf(ben.id), eva: await phones.phoneOf(eva.id) };
      const run = await t.trip({ departsInMin: 30 });
      await book(run, ben);
      await book(run, eva);
      ok(await cancel([run]));
      await later(run, 16);
      ok(await restore([run]));
      await phones.next(4);
      // Eva books again, Ben does not.
      await book(run, eva);
      await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '25 minutes' where id = ${run}`);
      ok(await cancel([run]));
      await phones.next(2);
      const { told } = ok(await restore([run]));
      assert.deepEqual([told.people, told.told], [1, 1]);
      const read = new Map((await phones.next(2)).map(({ to, title, body }) => [to, [title, String(body).split(". ").slice(1).join(". ")]]));
      assert.deepEqual(read.get(phone.eva), ["E-jeep trip runs after all", "Your place is still yours."]);
      assert.deepEqual(read.get(phone.ben), ["E-jeep trip runs again", "Your old ticket does not count. You can get on without a booking when there is space."]);
      assert.equal((await t.book(ben, run)).json.code, "PICKUP_CLOSED", "it is true");

      // So Ben waits at his stop as well. Only Eva lost a place.
      await control(run, "start");
      const end = ok(await t.call("POST", `/admin/fixed-loop/runs/${run}/end`, admin, { how, ...(how === "cannot_go_on" && { reason: "broken" }) }));
      const isBroken = how === "cannot_go_on";
      assert.deepEqual([end.told.people, end.told.told, end.told.toCall], isBroken ? [1, 1, []] : [0, 0, []]);
      const heard = (await phones.next(isBroken ? 2 : 0)).map(({ to, title }) => [to, title]);
      assert.deepEqual(heard.sort(), isBroken ? [phone.ben, phone.eva].map((to) => [to, "E-jeep trip can't go on"]).sort() : []);
    }
  });
});

test("a trip that came back and ran was not cancelled, also not on a ticket from before", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, book, board, later, control }) => {
    const run = await t.trip({ status: "boarding", departsInMin: 20 });
    const user = await t.passenger();
    const onTicket = async (id: number) => ok(await t.call("GET", `/fixed-loop/reservations/${id}`, user)).reservation.run.status;
    const old = await book(run, user);
    ok(await cancel([run]));
    assert.equal(await onTicket(old), "cancelled");
    await later(run, 16);
    ok(await restore([run]));
    const again = await book(run, user);
    await control(run, "boarding");
    await board(again);
    // Its time has come.
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '1 minute' where id = ${run}`);
    await control(run, "start");
    assert.equal(await onTicket(old), "on_route");
    await control(run, "finish");
    assert.deepEqual([await onTicket(old), await onTicket(again)], ["completed", "completed"]);
  });
});

test("who sat in it when it was cancelled did not ride, and does not sit in it when it comes back", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, cancel, restore, book, board, walkIn, phones, later, control }) => {
    const ben = await t.passenger();
    await phones.phoneOf(ben.id);
    const run = await t.trip({ status: "boarding", departsInMin: 29 });
    await board(await book(run, ben, 3));
    await walkIn(run);
    const bodyAfter = async (press: () => Promise<Answer>) => { ok(await press()); return (await phones.next(1))[0]!.body; };
    assert.match(await bodyAfter(() => cancel([run])), / does not leave\. /);
    await later(run, 16);
    assert.match(await bodyAfter(() => restore([run])), / runs again\. /);
    const shown = ok(await t.call("GET", "/admin/fixed-loop/day", admin)).runs.find(({ id }: { id: number }) => id === run);
    assert.deepEqual([shown.state, shown.onBoard, shown.carried], ["planned", 0, 0]);
    // Ben did not book again: this time he may stand at the stop, nobody sits in it.
    assert.match(await bodyAfter(() => cancel([run])), / does not come\. /);

    // Started by mistake: nobody rode it, so it is a cancelled trip and not one that ended on the way.
    await later(run, 16);
    ok(await restore([run]));
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '1 minute' where id = ${run}`);
    assert.deepEqual([await control(run, "start"), await control(run, "cancel")], ["on_route", "cancelled"]);

    // The only one on board had no booking.
    const toDriver = await phones.phoneOf(t.driver.id);
    const other = await t.trip({ status: "boarding", departsInMin: 29 });
    await walkIn(other);
    await bodyAfter(() => cancel([other]));
    ok(await restore([other]));
    assert.deepEqual((await phones.next(1)).map(({ to, body }) => [to, body.endsWith(" runs again. Mark again who is on board.")]), [[toDriver, true]]);
  });
});

test("the driver marks people again only when they sat in it at this cancel, a moment ago", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, walkIn, later, phones }) => {
    await phones.phoneOf(t.driver.id);
    const run = await t.trip({ status: "boarding", departsInMin: 29 });
    const read = async () => { ok(await restore([run])); return (await phones.next(1))[0]!.body as string; };
    await walkIn(run);
    ok(await cancel([run]));
    await phones.next(1);
    await later(run, 16);
    assert.ok((await read()).endsWith(" runs again."), "by now they have gone home");
    // Cancelled once more, and nobody had got on.
    ok(await cancel([run]));
    await phones.next(1);
    assert.ok((await read()).endsWith(" runs again."));
  });
});

test("what can't come back is skipped and named", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, later }) => {
    const over = await t.trip({ departsInMin: 5 });
    const late = await t.trip({ departsInMin: 6 });
    const tooLate = await t.trip({ departsInMin: 7 });
    ok(await cancel([over, late, tooLate]));
    // Cancelled long ago and its time is over; the other was cancelled a minute ago and is half an hour late.
    await later(over, 20);
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '1 minute' where id = ${over}`);
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '30 minutes' where id = ${late}`);
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '62 minutes' where id = ${tooLate}`);
    const done = await t.trip({ status: "completed", departsInMin: -100 });
    const left = await t.trip({ status: "on_route", departsInMin: -7 });
    const answer = ok(await restore([over, late, tooLate, done, left, 2_000_000_000]));
    assert.deepEqual([answer.restored, answer.skipped], [[late], [
      { id: over, why: "past" }, { id: tooLate, why: "past" }, { id: done, why: "done" }, { id: left, why: "left" }, { id: 2_000_000_000, why: "unknown" },
    ]]);
    // A trip that had left and was cancelled on the road does not come back.
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'cancelled', ended_at = now(), cancelled_by = 'office' where id = ${left}`);
    assert.deepEqual(ok(await restore([left])).skipped, [{ id: left, why: "cancelled" }]);
  });
});

test("no trip comes back while the e-jeep is off or nobody may drive it", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore }) => {
    const run = await t.trip();
    ok(await cancel([run]));
    const refusal = async () => { const { status, json } = await restore([run]); return [status, json.code]; };
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'rejected' where user_id = ${t.driver.id}`);
    assert.deepEqual(await refusal(), [409, "NOBODY_MAY_DRIVE"]);
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'approved' where user_id = ${t.driver.id}`);
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    assert.deepEqual(await refusal(), [409, "EJEEP_OFF"]);
    assert.equal((await t.run(run)).status, "cancelled");
  });
});

test("the office cancels a trip that the switch had cancelled: it stays cancelled when the e-jeep runs again", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, book, phones, audits, turn }) => {
    const user = await t.passenger();
    await phones.phoneOf(user.id);
    const [run, other] = [await t.trip({ departsInMin: 60 }), await t.trip({ departsInMin: 90 })];
    await book(run, user);
    await turn(false);
    await phones.next(1);
    const { ended_at } = await t.run(run);

    // On a page from before the switch.
    const answer = ok(await cancel([run], "holiday"));
    assert.deepEqual([answer.cancelled, answer.told.people, await phones.next(0)], [[run], 1, []], "nobody is told twice");
    const row = await t.run(run);
    assert.deepEqual([row.status, row.cancelled_by, row.cancel_reason_code, row.ended_at], ["cancelled", "office", "holiday", ended_at]);
    assert.deepEqual(await audits("fixed_loop.runs_cancelled"), [{ runIds: [run], date: manilaDate(), reason: "holiday", people: 1 }]);

    assert.equal((await turn(true)).trips, 1);
    assert.deepEqual([(await t.run(run)).status, (await t.run(other)).status], ["cancelled", "scheduled"]);
    assert.equal(ok(await restore([run])).keptPlaces, 1, "the office brings it back like any other");
  });
});

test("a trip without any booking comes back with the stops of now, one with bookings keeps its own", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { cancel, restore, book }) => {
    const [empty, booked] = [await t.trip({ departsInMin: 60 }), await t.trip({ departsInMin: 90 })];
    await book(booked, await t.passenger());
    ok(await cancel([empty, booked]));
    await t.db.execute(t.sql`update fixed_loop_services set outbound_stops = jsonb_set(outbound_stops, '{0,name}', '"New name"') where id = ${t.serviceId}`);
    ok(await restore([empty, booked]));
    assert.deepEqual([(await t.run(empty)).stops[0].name, (await t.run(booked)).stops[0].name], ["New name", t.stops.outboundStops[0]!.name]);
  });
});

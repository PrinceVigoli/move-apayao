import assert from "node:assert/strict";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { dailyDepartures } from "./fixed-loop-schedule";
import { manilaDate, manilaWords } from "./manila-time";
import { byPhone, watchPushes, type Push } from "./push-test-kit";

/** The office switches the whole e-jeep off and on, against a real Postgres and the real routes. */

const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer)); return answer.json; };
const refusal = ({ status, json }: Answer) => [status, json.code];
const day = (offset: number) => manilaDate(new Date(Date.now() + offset * 86_400_000));
const NOBODY = { people: 0, told: 0, tooLate: 0, toCall: [], driver: null };

async function setUp(t: Ejeep) {
  const admin = await t.createUser("admin");
  const phones = await watchPushes();
  return {
    admin, phones,
    turn: (enabled: boolean, reason?: string, user = admin) => t.call("PUT", "/admin/fixed-loop/enabled", user, { enabled, ...(reason && { reason }) }),
    enabled: async () => (await t.rows(t.sql`select enabled from fixed_loop_services where id = ${t.serviceId}`))[0].enabled as boolean,
    book: async (run: number, user: Account, people = 1): Promise<number> =>
      ok(await t.book(user, run, { pickup: { kind: "stop", index: 0 }, dropoff: { kind: "stop", index: 2 }, people })).reservation.id,
    clockOf: async (run: number) => manilaWords(new Date((await t.run(run)).departure_at)).clock,
    states: async (runs: number[]) => Promise.all(runs.map(async (id) => { const row = await t.run(id); return [row.status, row.cancelled_by]; })),
    audits: async (action: string) => (await t.rows(t.sql`select metadata from audit_logs where actor_user_id = ${admin.id} and action = ${action} order by id`)).map((row) => row.metadata),
    later: async (minutes: number) => {
      const ago = t.sql.raw(`interval '${minutes} minutes'`);
      const runs = t.sql`(select id from fixed_loop_runs where service_id = ${t.serviceId})`;
      await t.db.execute(t.sql`update fixed_loop_places set released_at = released_at - ${ago} where run_id in ${runs}`);
      await t.db.execute(t.sql`update fixed_loop_reservations set run_cancelled_at = run_cancelled_at - ${ago} where run_id in ${runs}`);
      await t.db.execute(t.sql`update fixed_loop_runs set ended_at = ended_at - ${ago} where service_id = ${t.serviceId}`);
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

test("switched off: every coming trip is cancelled, and people read that it does not run for some time", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, turn, enabled, book, clockOf, states, audits }) => {
    const [ana, ben, cora] = await t.passengers(3) as [Account, Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id), driver: await phones.phoneOf(t.driver.id) };
    await t.db.execute(t.sql`update users set full_name = 'Cora Ventura', phone = '09170001203' where id = ${cora.id}`);
    const done = await t.trip({ status: "completed", departsInMin: -90 });
    const past = await t.trip({ departsInMin: -24 * 60, serviceDate: day(-1) });
    const byDriver = await t.trip({ departsInMin: 20 });
    ok(await t.call("POST", `/fixed-loop/runs/${byDriver}/control`, t.driver, { action: "cancel" }));
    const getting = await t.trip({ status: "boarding", departsInMin: 5 });
    const planned = await t.trip({ departsInMin: 60 });
    const next = await t.trip({ departsInMin: 48 * 60, serviceDate: day(2), direction: "to_pudtol" });
    const tickets = [await book(planned, ana, 2), await book(next, ben)];
    await book(next, cora, 3);
    const live = t.published.length;

    const answer = ok(await turn(false, "no_driver"));
    assert.deepEqual(answer, {
      enabled: false, changed: true, trips: 3, keptPlaces: 0,
      told: {
        people: 6, told: 3, tooLate: 0,
        // Trips of several days: the office must be able to say which one does not come.
        toCall: [{ runId: next, direction: "to_pudtol", departureAt: new Date((await t.run(next)).departure_at).toISOString(), name: "Cora Ventura", phone: "09170001203", people: 3, stop: t.stops.returnStops[0]!.name }],
        driver: { name: "Rider 0", phone: null, onDuty: false, told: true },
      },
    });
    const off = "There is no driver. The e-jeep does not run for some time.";
    const push = (to: string, run: number, reservationId: number, body: string) => ({ to, title: "E-jeep trip cancelled", body, data: { type: "fixed_loop_cancelled", runId: run, reservationId } });
    assert.deepEqual(seen(await phones.next(3)), [
      push(phone.ana, planned, tickets[0]!, `The ${await clockOf(planned)} e-jeep to Luna does not come. ${off}`),
      push(phone.ben, next, tickets[1]!, `The ${await clockOf(next)} e-jeep to Pudtol on ${manilaWords(new Date((await t.run(next)).departure_at)).weekday} does not come. ${off}`),
      // One message for the driver, whatever the number of trips.
      { to: phone.driver, title: "The e-jeep is switched off", body: "Passengers can't book it now. The office tells you when it runs again.", data: { type: "ejeep_office" } },
    ].sort(byPhone));
    assert.equal(await enabled(), false);
    assert.deepEqual(await states([getting, planned, next, done, past, byDriver]),
      [["cancelled", "switch"], ["cancelled", "switch"], ["cancelled", "switch"], ["completed", null], ["scheduled", null], ["cancelled", "driver"]]);
    assert.deepEqual(await audits("fixed_loop.switched_off"), [{ reason: "no_driver", runIds: [getting, planned, next], people: 6 }]);
    assert.deepEqual(t.published.slice(live), [`fixedloop:updates:${t.serviceId} {"runId":0}`]);

    // Passengers find no e-jeep, and nobody can book or start.
    assert.equal(ok(await t.call("GET", "/fixed-loop/service", ana)).service, null);
    assert.deepEqual(ok(await t.call("GET", "/fixed-loop/runs", ana)).runs, []);
    // No trips are made for new days, not even when the driver looks: they would have to be cancelled again.
    ok(await t.call("GET", `/fixed-loop/operator/runs?date=${day(4)}`, t.driver));
    assert.equal((await t.rows(t.sql`select id from fixed_loop_runs where service_id = ${t.serviceId} and service_date = ${day(4)}`)).length, 0);

    // Pressed twice.
    assert.deepEqual(ok(await turn(false, "broken")), { enabled: false, changed: false, trips: 0, keptPlaces: 0, told: NOBODY });
    assert.deepEqual([await phones.next(0), (await audits("fixed_loop.switched_off")).length], [[], 1]);
  });
});

test("switched on again: what the switch cancelled comes back, what somebody cancelled before does not", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, phones, turn, book, clockOf, states, audits, later }) => {
    const [ana, ben] = await t.passengers(2) as [Account, Account];
    const phone = { ana: await phones.phoneOf(ana.id), ben: await phones.phoneOf(ben.id), driver: await phones.phoneOf(t.driver.id) };
    const byOffice = await t.trip({ departsInMin: 30 });
    ok(await t.call("POST", "/admin/fixed-loop/cancel", admin, { runIds: [byOffice], reason: "weather" }));
    const planned = await t.trip({ departsInMin: 60 });
    const next = await t.trip({ departsInMin: 24 * 60, serviceDate: day(1) });
    const ticket = await book(planned, ana, 2);
    await phones.next(1);
    ok(await turn(false, "broken"));
    await phones.next(2);

    // Within 15 minutes: the same places.
    const answer = ok(await turn(true));
    assert.deepEqual([answer.enabled, answer.changed, answer.trips, answer.keptPlaces, answer.told.people, answer.told.told], [true, true, 2, 2, 2, 2]);
    assert.deepEqual(seen(await phones.next(2)), [
      { to: phone.ana, title: "E-jeep trip runs after all", body: `The ${await clockOf(planned)} e-jeep to Luna runs after all. Your place is still yours.`, data: { type: "fixed_loop_cancelled", runId: planned, reservationId: ticket } },
      { to: phone.driver, title: "The e-jeep is switched on", body: "Passengers can book it again. You find your trips under Details, Trips.", data: { type: "ejeep_office" } },
    ].sort(byPhone));
    assert.deepEqual(await states([planned, next, byOffice]), [["scheduled", null], ["scheduled", null], ["cancelled", "office"]]);
    assert.equal((await t.reservation(ticket)).status, "confirmed");
    assert.deepEqual(await audits("fixed_loop.switched_on"), [{ runIds: [planned, next], people: 2, keptPlaces: 2 }]);
    assert.deepEqual(ok(await turn(true)), { enabled: true, changed: false, trips: 0, keptPlaces: 0, told: NOBODY });

    // Days later: people must book again, and what is over stays cancelled.
    await book(next, ben);
    ok(await turn(false, "other"));
    await phones.next(3);
    await later(3 * 24 * 60);
    await t.db.execute(t.sql`update fixed_loop_runs set departure_at = now() - interval '5 minutes' where id = ${planned}`);
    const back = ok(await turn(true));
    assert.deepEqual([back.trips, back.keptPlaces, back.told.people], [1, 0, 1]);
    assert.deepEqual((await phones.next(2)).map(({ to, title }) => [to, title]), [[phone.ben, "E-jeep trip runs again"], [phone.driver, "The e-jeep is switched on"]].sort(([a], [b]) => a!.localeCompare(b!)));
    assert.deepEqual(await states([planned, next]), [["cancelled", "switch"], ["scheduled", null]]);
  });
});

test("people were getting on when it was switched off: the driver must mark them again", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { phones, turn, book }) => {
    await phones.phoneOf(t.driver.id);
    const run = await t.trip({ status: "boarding", departsInMin: 10 });
    const id = await book(run, await t.passenger(), 2);
    ok(await t.call("POST", `/fixed-loop/reservations/${id}/check-in`, t.driver, { action: "board" }));
    ok(await turn(false, "broken"));
    await phones.next(1);
    assert.equal(ok(await turn(true)).keptPlaces, 2);
    assert.deepEqual((await phones.next(1)).map(({ body }) => body), ["Passengers can book it again. You find your trips under Details, Trips. Mark again who is on board."]);
  });
});

test("the page knows before the press how many trips run again", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, turn, later }) => {
    const runAgain = async () => ok(await t.call("GET", "/admin/fixed-loop/day", admin)).runAgain as number;
    // One is late and can still leave, one comes today, one tomorrow, and one is cancelled by the office.
    await t.trip({ departsInMin: -12 });
    await t.trip({ departsInMin: 60 });
    await t.trip({ departsInMin: 24 * 60, serviceDate: day(1) });
    ok(await t.call("POST", "/admin/fixed-loop/cancel", admin, { runIds: [await t.trip({ departsInMin: 30 })], reason: "weather" }));
    ok(await turn(false, "broken"));
    assert.equal(await runAgain(), 3);
    assert.equal(ok(await turn(true)).trips, 3);
    assert.equal(await runAgain(), 0, "nothing is left to bring back while it is on");

    // Days later the late one is over. The page has made today's other trips in the meantime.
    ok(await turn(false, "broken"));
    await later(3 * 24 * 60);
    const shown = await runAgain();
    assert.ok(shown >= 2, String(shown));
    assert.equal(ok(await turn(true)).trips, shown);
  });
});

test("today's departures that were over when it was switched on are saved as cancelled, not left as planned", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { turn, admin }) => {
    ok(await turn(false, "no_driver"));
    // Nobody made today's trips while it was off.
    assert.equal((await t.rows(t.sql`select id from fixed_loop_runs where service_id = ${t.serviceId}`)).length, 0);
    ok(await turn(true));
    ok(await t.call("GET", "/fixed-loop/runs", await t.passenger()));
    const now = Date.now();
    const rows = await t.rows(t.sql`select departure_at, status, cancelled_by, cancel_reason_code from fixed_loop_runs where service_id = ${t.serviceId} order by departure_at`);
    assert.equal(rows.length, 16);
    for (const [index, row] of rows.entries()) {
      assert.equal(Date.parse(row.departure_at), dailyDepartures(day(0))[index]!.departureAt.getTime());
      const over = Date.parse(row.departure_at) < now;
      assert.deepEqual([row.status, row.cancelled_by], over ? ["cancelled", "switch"] : ["scheduled", null], row.departure_at);
    }
    void admin;
  });
});

test("when it can't be switched", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { turn, enabled }) => {
    const run = await t.trip({ status: "on_route" });
    assert.deepEqual(refusal(await turn(false, "broken")), [409, "TRIP_ON_THE_ROAD"]);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'completed', ended_at = now() where id = ${run}`);
    assert.equal((await turn(false)).status, 400, "why?");
    assert.equal((await turn(false, "changed_mind")).status, 400);
    for (const role of ["passenger", "municipal_admin", "driver_applicant"]) assert.equal((await turn(false, "broken", await t.createUser(role))).status, 403);
    assert.equal((await t.call("PUT", "/admin/fixed-loop/enabled", await t.createUser("admin"), {})).status, 400);
    assert.equal(await enabled(), true);

    ok(await turn(false, "broken"));
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'revoked' where user_id = ${t.driver.id}`);
    assert.deepEqual(refusal(await turn(true)), [409, "NOBODY_MAY_DRIVE"]);
    assert.equal(await enabled(), false);
  });
});

test("somebody opens the timetable or books in the second of the switch: no trip stays planned", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { turn }) => {
    for (let round = 1; round <= 3; round += 1) {
      const user = await t.passenger();
      const run = await t.trip({ departsInMin: 30 + round });
      const [off] = await Promise.all([
        turn(false, "broken"),
        t.call("GET", `/fixed-loop/runs?date=${day(round)}`, user),
        t.call("GET", `/fixed-loop/operator/runs?date=${day(round)}`, t.driver),
        t.book(user, run),
      ]);
      ok(off);
      const open = await t.rows(t.sql`select id, service_date, status from fixed_loop_runs where service_id = ${t.serviceId} and status in ('scheduled', 'boarding')`);
      assert.deepEqual(open, []);
      assert.deepEqual((await t.reservationsOf(run)).map(({ status }) => status).filter((status) => status !== "cancelled"), []);
      ok(await turn(true));
    }
  });
});

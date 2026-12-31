import assert from "node:assert/strict";
import test from "node:test";
import { ejeepTestSkip as skip, withEjeep, type Account, type Answer, type Ejeep } from "./ejeep-test-kit";
import { manilaDate } from "./manila-time";
import { byPhone, watchPushes, type Push } from "./push-test-kit";

/** The office gives the e-jeep to another driver, and who may read a passenger list. Against a real Postgres and the real routes. */

const ok = (answer: Answer) => { assert.ok([200, 201].includes(answer.status), JSON.stringify(answer)); return answer.json; };
const refusal = ({ status, json }: Answer) => [status, json.code];
const day = (offset: number) => manilaDate(new Date(Date.now() + offset * 86_400_000));

async function setUp(t: Ejeep) {
  const admin = await t.createUser("admin");
  const phones = await watchPushes();
  const change = (to: string, from: string = t.driver.id, user = admin) => t.call("PUT", "/admin/fixed-loop/driver", user, { driverId: to, expectedDriverId: from });
  return {
    admin, phones, change,
    list: async (user = admin) => ok(await t.call("GET", "/admin/fixed-loop/drivers", user)).items as { id: string; name: string; phone: string | null; onDuty: boolean }[],
    named: async (serviceClass: string, name: string, phone: string | null = null): Promise<Account> => {
      const driver = await t.newDriver(serviceClass);
      await t.db.execute(t.sql`update users set full_name = ${name}, phone = ${phone} where id = ${driver.id}`);
      return driver;
    },
    onDuty: (id: string, on = true) => t.db.execute(t.sql`update driver_profiles set is_on_shift = ${on} where user_id = ${id}`),
    control: (run: number, action: string, user = t.driver) => t.call("POST", `/fixed-loop/runs/${run}/control`, user, { action, confirmAlighted: true }),
    manifest: async (run: number, user: Account) => (await t.call("GET", `/fixed-loop/runs/${run}/manifest`, user)).status,
    vehicle: async () => (await t.rows(t.sql`select driver_id, driver_since, status from loop_vehicles where id = ${t.vehicleId}`))[0],
  };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;
const withOffice = (ctx: { skip: (why: string) => void }, fn: (t: Ejeep, o: SetUp) => Promise<void>) =>
  withEjeep(ctx, {}, async (t) => {
    const o = await setUp(t);
    try { await fn(t, o); } finally { o.phones.stop(); }
  });
const seen = (pushes: Push[]) => pushes.map(({ to, title, body, data }) => ({ to, title, body, data }));

test("who else could drive: approved, active e-jeep drivers by name, without the present one", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { named, list, onDuty }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan", "09170001108");
    const alma = await named("ejeep", "alma Reyes");
    await onDuty(alma.id);
    const [trike, waiting, off, demoted] = [await named("ctrike", "Benjie A"), await named("ejeep", "Benjie B"), await named("ejeep", "Benjie C"), await named("ejeep", "Benjie D")];
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'pending' where user_id = ${waiting.id}`);
    await t.db.execute(t.sql`update users set is_active = false where id = ${off.id}`);
    await t.db.execute(t.sql`update users set role = 'driver_applicant' where id = ${demoted.id}`);
    const mine = (await list()).filter(({ id }) => [nestor, alma, trike, waiting, off, demoted, t.driver].some((driver) => driver.id === id));
    assert.deepEqual(mine, [
      { id: alma.id, name: "alma Reyes", phone: null, onDuty: true },
      { id: nestor.id, name: "Nestor Pagulayan", phone: "09170001108", onDuty: false },
    ]);
  });
});

test("the e-jeep gets another driver: they start the trips from now on, both get a message", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, phones, change, named, onDuty, control, vehicle, list }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan", "09170001108");
    await t.db.execute(t.sql`update users set full_name = 'Benjie Orbino', phone = '09170001107' where id = ${t.driver.id}`);
    await onDuty(t.driver.id);
    const phone = { nestor: await phones.phoneOf(nestor.id), benjie: await phones.phoneOf(t.driver.id) };
    // People are getting on: no reason to wait.
    const run = await t.trip({ status: "boarding", departsInMin: -1 });
    assert.equal((await t.call("GET", "/fixed-loop/operator/runs", nestor)).json.service, null);
    const live = t.published.length;

    const answer = ok(await change(nestor.id));
    assert.deepEqual(answer, {
      changed: true,
      driver: { name: "Nestor Pagulayan", phone: "09170001108", onDuty: false, told: true },
      before: { name: "Benjie Orbino", phone: "09170001107", onDuty: true, told: true },
    });
    assert.deepEqual(seen(await phones.next(2)), [
      { to: phone.nestor, title: "You drive the e-jeep now", body: "Press \"Start duty\" in the app. Then you see your trips.", data: { type: "ejeep_office" } },
      { to: phone.benjie, title: "Another driver has the e-jeep now", body: "Please press \"End duty\" in the app.", data: { type: "ejeep_office" } },
    ].sort(byPhone));
    const row = await vehicle();
    assert.equal(row.driver_id, nestor.id);
    assert.ok(Math.abs(Date.parse(row.driver_since) - Date.now()) < 60_000);
    assert.deepEqual(t.published.slice(live), [`fixedloop:updates:${t.serviceId} {"runId":0}`]);
    const audits = await t.rows(t.sql`select action, target_user_id, metadata from audit_logs where actor_user_id = ${admin.id}`);
    assert.deepEqual(audits, [{ action: "fixed_loop.driver_changed", target_user_id: nestor.id, metadata: { vehicleId: t.vehicleId, driverId: nestor.id, previousDriverId: t.driver.id } }]);

    assert.equal((await control(run, "start")).status, 403, "Benjie can't start it any more");
    assert.equal(ok(await control(run, "start", nestor)).run.status, "on_route");
    assert.equal((await t.run(run)).driver_id, nestor.id);
    assert.equal((await t.call("GET", "/fixed-loop/operator/runs", nestor)).json.service.id, t.serviceId);
    assert.ok((await list()).some(({ id }) => id === t.driver.id), "Benjie can have it again");

    // Pressed twice, or two admins with the same idea.
    assert.deepEqual(ok(await change(nestor.id)), { changed: false, driver: answer.driver, before: null });
    assert.deepEqual(await phones.next(0), []);
  });
});

test("what the new driver must do: start duty, look at the trips, or wait until the e-jeep runs again", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { change, named, onDuty, phones }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan");
    await phones.phoneOf(nestor.id);
    const read = async () => {
      ok(await change(nestor.id));
      const [push] = await phones.next(1);
      await t.db.execute(t.sql`update loop_vehicles set driver_id = ${t.driver.id} where id = ${t.vehicleId}`);
      return [push!.title, push!.body];
    };
    const title = "You drive the e-jeep now";
    assert.deepEqual(await read(), [title, "Press \"Start duty\" in the app. Then you see your trips."]);
    await onDuty(nestor.id);
    assert.deepEqual(await read(), [title, "Look at your trips in the app."]);
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    for (const on of [true, false]) {
      await onDuty(nestor.id, on);
      assert.deepEqual(await read(), [title, "The e-jeep is switched off now. The office tells you when it runs again."]);
    }
  });
});

test("when the e-jeep can't change hands", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { change, named, vehicle }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan");
    const alma = await named("ejeep", "Alma Reyes");
    // The page of this admin is old: somebody gave it to Alma meanwhile.
    assert.deepEqual(refusal(await change(nestor.id, alma.id)), [409, "DRIVER_CHANGED"]);
    const run = await t.trip({ status: "on_route" });
    assert.deepEqual(refusal(await change(nestor.id)), [409, "TRIP_ON_THE_ROAD"]);
    await t.db.execute(t.sql`update fixed_loop_runs set status = 'completed', ended_at = now() where id = ${run}`);

    const trike = await named("ctrike", "Benjie A");
    const gone = await named("ejeep", "Benjie B");
    await t.db.execute(t.sql`update users set is_active = false where id = ${gone.id}`);
    for (const id of [trike.id, gone.id, (await t.passenger()).id, "00000000-0000-4000-8000-000000000000"]) assert.deepEqual(refusal(await change(id)), [400, "NOT_EJEEP_DRIVER"], id);
    assert.equal((await change("nestor")).status, 400);
    await t.db.execute(t.sql`insert into loop_vehicles (route_id, driver_id, status) values (${t.routeId}, ${alma.id}, 'idle')`);
    assert.deepEqual(refusal(await change(alma.id)), [409, "DRIVER_HAS_VEHICLE"]);
    for (const role of ["passenger", "municipal_admin", "driver_applicant"]) {
      const user = await t.createUser(role);
      assert.equal((await change(nestor.id, t.driver.id, user)).status, 403);
      assert.equal((await t.call("GET", "/admin/fixed-loop/drivers", user)).status, 403);
    }
    assert.equal((await vehicle()).driver_id, t.driver.id);

    // It works while the e-jeep is off, and when the present driver is not approved any more.
    await t.db.execute(t.sql`update fixed_loop_services set enabled = false where id = ${t.serviceId}`);
    await t.db.execute(t.sql`update driver_profiles set approval_status = 'rejected' where user_id = ${t.driver.id}`);
    assert.equal(ok(await change(nestor.id)).changed, true);
  });
});

test("two admins choose at the same moment: one wins, the other reads that it changed", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { change, named, vehicle }) => {
    const [nestor, alma] = [await named("ejeep", "Nestor Pagulayan"), await named("ejeep", "Alma Reyes")];
    const answers = await Promise.all([change(nestor.id), change(alma.id)]);
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(answers.find(({ status }) => status === 409)!.json.code, "DRIVER_CHANGED");
    assert.equal((await vehicle()).driver_id, answers[0]!.status === 200 ? nestor.id : alma.id);
  });
});

test("the driver presses Start while the office gives the e-jeep away: never a trip with the wrong driver", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { change, named, control, vehicle }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan");
    let [now, other] = [t.driver, nestor];
    for (let round = 0; round < 6; round += 1) {
      const run = await t.trip({ status: "boarding", departsInMin: -1 });
      const [given, started] = await Promise.all([change(other.id, now.id), control(run, "start", now)]);
      const row = await t.run(run);
      if (given.status === 200) {
        assert.deepEqual([started.status, row.status, row.driver_id], [403, "boarding", null]);
        [now, other] = [other, now];
      } else assert.deepEqual([refusal(given), started.status, row.status, row.driver_id], [[409, "TRIP_ON_THE_ROAD"], 200, "on_route", now.id]);
      assert.equal((await vehicle()).driver_id, now.id);
      await t.db.execute(t.sql`update fixed_loop_runs set status = 'completed', ended_at = now() where id = ${run}`);
    }
  });
});

test("who reads the names of a trip: its driver on that day and the day after, never the next driver", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { admin, change, named, manifest, control }) => {
    const nestor = await named("ejeep", "Nestor Pagulayan");
    const past = async (offset: number, status: string, driverId: string | null, endedHoursAgo = 24) => {
      const run = await t.trip({ departsInMin: offset * 24 * 60, serviceDate: day(offset) });
      await t.db.execute(t.sql`update fixed_loop_runs set status = ${status}, driver_id = ${driverId}, ended_at = now() - make_interval(hours => ${endedHoursAgo}) where id = ${run}`);
      return run;
    };
    const mine = await past(-1, "completed", t.driver.id);
    const older = await past(-2, "completed", t.driver.id, 48);
    const cancelled = await past(-1, "cancelled", null);
    const forgotten = await t.trip({ departsInMin: -24 * 60, serviceDate: day(-1) });
    const planned = await t.trip({ departsInMin: 60 });
    const seenBy = async (user: Account) => [await manifest(mine, user), await manifest(older, user), await manifest(cancelled, user), await manifest(forgotten, user), await manifest(planned, user)];
    // Planned for yesterday, never started and never cancelled: nobody drives that any more.
    assert.deepEqual(await seenBy(t.driver), [200, 403, 200, 403, 200]);
    assert.deepEqual(await seenBy(admin), [200, 200, 200, 200, 200]);
    ok(await change(nestor.id));
    assert.deepEqual(await seenBy(t.driver), [403, 403, 403, 403, 403], "Benjie does not drive the e-jeep any more");
    assert.deepEqual(await seenBy(nestor), [403, 403, 403, 403, 200], "Nestor sees only what they drive");

    // Nestor cancels a trip that nobody started: they may look at it again.
    ok(await control(planned, "cancel", nestor));
    assert.equal(await manifest(planned, nestor), 200);
    // And one that was left open yesterday can still be ended by whoever drives now.
    const open = await t.trip({ status: "on_route", departsInMin: -24 * 60, serviceDate: day(-1) });
    assert.equal(await manifest(open, nestor), 200);
    // The list of trips names none that would be refused.
    const { runs } = ok(await t.call("GET", `/fixed-loop/operator/runs?date=${day(-1)}`, nestor));
    assert.deepEqual(runs.map(({ id }: { id: number }) => id), [forgotten, open]);
    // One reservation of such a trip is not readable either.
    assert.equal((await t.call("GET", `/fixed-loop/runs/${mine}/manifest?view=driver`, nestor)).json.code, "NOT_YOUR_TRIP");
  });
});

test("while a driver has a trip under way they are not demoted, whoever started it", { skip }, async (ctx) => {
  await withOffice(ctx, async (t, { change, named }) => {
    const superadmin = await t.createUser("superadmin");
    const nestor = await named("ejeep", "Nestor Pagulayan");
    // People are getting on: the trip has no driver yet, but it is Benjie's.
    const run = await t.trip({ status: "boarding" });
    const demote = (id: string) => t.call("PATCH", `/admin/drivers/${id}/approval`, superadmin, { status: "revoked", reason: "The papers are missing." });
    const reclass = (id: string) => t.call("PATCH", `/admin/drivers/${id}/service-class`, superadmin, { serviceClass: "ctrike" });
    for (const refused of [await demote(t.driver.id), await reclass(t.driver.id)]) {
      assert.deepEqual([refused.status, refused.json.error], [409, "This driver has an e-jeep trip under way. Wait until it ends, or the provincial office ends or cancels it on the page E-jeep."]);
    }
    // The e-jeep goes to Nestor. Now Benjie is free and Nestor is not.
    ok(await change(nestor.id));
    assert.deepEqual([(await demote(nestor.id)).status, (await reclass(nestor.id)).status], [409, 409]);
    assert.equal((await reclass(t.driver.id)).status, 200);
    assert.equal((await t.run(run)).status, "boarding");
  });
});

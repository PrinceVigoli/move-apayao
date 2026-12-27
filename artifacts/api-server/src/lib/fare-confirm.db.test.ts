import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTripKit, tripTestSkip as skip, type Account, type DriverAccount, type TripKit } from "./trip-test-kit";

/**
 * Release 2, contract 3.3: the passenger answers "keep this ride at the new
 * fare?". One test per row of the fare-confirm table, the race with Start, and
 * what a free cancel gives back. Rides go through the real offer and accept.
 * Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.1, lon: 121.5 };
let kit: TripKit;
let commitOffer: typeof import("./dispatch").commitOffer;

before(async () => {
  if (skip) return;
  kit = await createTripKit(SPOT);
  ({ commitOffer } = await import("./dispatch"));
});
after(async () => {
  if (!skip) await kit.close();
});

const CLOSED = { error: "Time ran out, so the ride was kept.", code: "FARE_CONFIRM_CLOSED" };
const CHANGED = { error: "This trip already changed. Refresh and try again.", code: "TRIP_CHANGED" };

const answer = (id: number, who: Account, decision: unknown) => kit.call("POST", `/trips/${id}/fare-confirm`, who.token, { decision });
const cancel = (id: number, who: Account, reason: string) =>
  kit.call("POST", `/trips/${id}/cancel`, who.token, { reason, clientRequestId: `cancel-${id}-${reason}` });
const row = async (id: number) => (await kit.rows(kit.sql`select * from trips where id = ${id}`))[0]!;
/** Moves the end of the question to `seconds` from now, by database time. */
const endsIn = (id: number, seconds: number) =>
  kit.db.execute(kit.sql`update trips set fare_confirm_expires_at = clock_timestamp() + make_interval(secs => ${seconds}) where id = ${id}`);
const setStatus = (id: number, status: string) =>
  kit.db.execute(kit.sql`update trips set status = ${status}, arrived_at = now() where id = ${id}`);

/** A ride the driver accepted at 82 pesos, booked at 60. The question is open unless `newFare` is close. */
const accepted = async (driver?: DriverAccount, newFare = 82, mode: "nearest" | "terminal" = "nearest") => {
  const by = driver ?? (await kit.createDriver());
  const { id, passenger } = await kit.createTrip("requested", null);
  await kit.db.execute(kit.sql`update trips set estimated_fare_amount = 60, fare_confirm_supported = true where id = ${id}`);
  const offer = await commitOffer(id, { driverId: by.id, ttlMs: 30_000, mode, serviceClass: "ctrike" }, by.vehicleId, {
    pickupLegKm: 3.2,
    pickupLegSource: "osrm",
    fareAmount: newFare,
  });
  assert.equal(offer.kind, "matched");
  const res = await kit.call("POST", `/trips/${id}/accept`, by.token);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.trip.fareConfirm?.status, newFare > 70 ? "pending" : undefined);
  return { id, passenger, driver: by };
};

test("keep, open: 200 kept at the new fare, and the driver can start", { skip }, async () => {
  const { id, passenger, driver } = await accepted();
  const res = await answer(id, passenger, "keep");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result, "kept");
  assert.equal(res.json.idempotentReplay, undefined);
  assert.equal(res.json.trip.status, "accepted");
  assert.equal(res.json.trip.fareAmount, 82);
  assert.equal(res.json.trip.fareConfirm.status, "kept");
  assert.equal(res.json.trip.fareConfirm.secondsLeft, 0);
  assert.equal("fareConfirmStatus" in res.json.trip, false);
  await setStatus(id, "arrived");
  assert.equal((await kit.call("POST", `/trips/${id}/start`, driver.token)).status, 200);
});

test("keep, already kept or time over: 200 with idempotentReplay, also once the ride started", { skip }, async () => {
  const kept = await accepted();
  await answer(kept.id, kept.passenger, "keep");
  const late = await accepted();
  await endsIn(late.id, -1);
  for (const { id, passenger } of [kept, late]) {
    for (const status of ["accepted", "arrived", "in_progress"]) {
      await setStatus(id, status);
      const res = await answer(id, passenger, "keep");
      assert.equal(res.status, 200, status);
      assert.equal(res.json.result, "kept");
      assert.equal(res.json.idempotentReplay, true);
      assert.equal(res.json.trip.fareConfirm.status, "kept");
    }
  }
});

test("cancel, open: 200, free, and the driver is told and free again", { skip }, async () => {
  for (const status of ["accepted", "arrived"]) {
    const { id, passenger, driver } = await accepted();
    await setStatus(id, status);
    const phone = await kit.registerPhone(driver);
    const res = await answer(id, passenger, "cancel");
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.result, "cancelled");
    assert.equal(res.json.idempotentReplay, undefined);
    assert.equal(res.json.trip.status, "cancelled");
    assert.equal(res.json.trip.fareConfirm.status, "declined");
    assert.equal(res.json.trip.cancelReasonLabel, "You did not take the new fare.");

    const stored = await row(id);
    assert.equal(stored.cancel_reason_code, "fare_change_declined");
    assert.equal(stored.cancelled_by_role, "passenger");
    assert.equal(stored.cancelled_by, passenger.id);
    assert.equal(stored.cancel_stage, status);
    assert.ok(stored.cancelled_at);

    const push = await kit.waitFor(() => kit.pushes.find((p) => p.to === phone), "the driver's push");
    assert.equal(push.title, "Ride cancelled");
    assert.equal(push.body, "The passenger did not OK the new fare. This does not count against you.");
    assert.deepEqual(push.data, { type: "trip_status", tripId: id, status: "cancelled" });
    const seen = (await kit.call("GET", `/trips/${id}`, driver.token)).json.trip;
    assert.equal(seen.cancelReasonCode, "fare_change_declined");
    assert.equal(seen.cancelReasonLabel, push.body);
    const [profile] = await kit.rows(kit.sql`select is_available from driver_profiles where user_id = ${driver.id}`);
    assert.equal(profile.is_available, true);
  }
});

test("cancel, already declined: 200 with idempotentReplay; keeping it is too late", { skip }, async () => {
  const { id, passenger, driver } = await accepted();
  const phone = await kit.registerPhone(driver);
  const both = await Promise.all([answer(id, passenger, "cancel"), answer(id, passenger, "cancel")]);
  assert.deepEqual(both.map((r) => [r.status, r.json.result]), [[200, "cancelled"], [200, "cancelled"]]);
  assert.equal(both.filter((r) => r.json.idempotentReplay === true).length, 1);
  const again = await answer(id, passenger, "cancel");
  assert.equal(again.json.idempotentReplay, true);
  assert.equal(again.json.trip.status, "cancelled");
  const keep = await answer(id, passenger, "keep");
  assert.equal(keep.status, 409);
  assert.deepEqual(keep.json, CHANGED);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(kit.pushes.filter((p) => p.to === phone && p.title === "Ride cancelled").length, 1);
});

test("cancel, kept or time over: 409 FARE_CONFIRM_CLOSED and the ride goes on", { skip }, async () => {
  const kept = await accepted();
  await answer(kept.id, kept.passenger, "keep");
  const late = await accepted();
  await endsIn(late.id, -1);
  for (const { id, passenger } of [kept, late]) {
    for (const status of ["accepted", "arrived", "in_progress"]) {
      await setStatus(id, status);
      const res = await answer(id, passenger, "cancel");
      assert.equal(res.status, 409, status);
      assert.deepEqual(res.json, CLOSED);
      assert.equal((await row(id)).status, status);
    }
  }
});

test("never asked, or the trip changed: 409 TRIP_CHANGED", { skip }, async () => {
  const same = await accepted(undefined, 65);
  const waiting = await kit.createTrip("requested", null);
  const offered = await kit.createTrip("matched", await kit.createDriver());
  const byDriver = await accepted();
  assert.equal((await cancel(byDriver.id, byDriver.driver, "cannot_reach_pickup")).status, 200);
  const done = await accepted();
  await setStatus(done.id, "completed");
  for (const { id, passenger } of [same, waiting, offered, byDriver, done]) {
    const { status } = await row(id);
    for (const decision of ["keep", "cancel"]) {
      const res = await answer(id, passenger, decision);
      assert.equal(res.status, 409, `${decision} ${status}`);
      assert.deepEqual(res.json, CHANGED);
      assert.equal((await row(id)).status, status);
    }
  }
});

test("bad body or id 400, not the passenger 403, no trip 404; nothing changes", { skip }, async () => {
  const { id, passenger, driver } = await accepted();
  for (const decision of [undefined, "maybe", 1, null]) assert.equal((await answer(id, passenger, decision)).status, 400);
  assert.equal((await kit.call("POST", `/trips/${id}/fare-confirm`, passenger.token)).status, 400);
  assert.equal((await kit.call("POST", "/trips/abc/fare-confirm", passenger.token, { decision: "keep" })).status, 400);
  const stranger = await kit.createUser("passenger");
  const admin = await kit.createUser("admin");
  for (const other of [driver, stranger, admin]) {
    for (const decision of ["keep", "cancel"]) assert.equal((await answer(id, other, decision)).status, 403);
  }
  assert.equal((await answer(2_000_000_000, passenger, "keep")).status, 404);
  assert.equal((await row(id)).fare_confirm_status, "pending");
});

test("the free cancel is not behind the shared 10 a minute limit", { skip }, async () => {
  const { id, passenger } = await accepted();
  for (let i = 0; i < 14; i++) assert.equal((await answer(id, passenger, "maybe")).status, 400);
  assert.equal((await answer(id, passenger, "cancel")).status, 200);
});

test("the server alone writes fare_change_declined: a cancel request with it is refused", { skip }, async () => {
  const { id, passenger } = await accepted();
  const res = await cancel(id, passenger, "fare_change_declined");
  assert.equal(res.status, 400);
  assert.equal(res.json.code, "CANCEL_REASON_INVALID");
  assert.equal((await row(id)).status, "accepted");
});

test("keep and cancel at the same moment: one answer holds", { skip }, async () => {
  for (let round = 0; round < 6; round++) {
    const { id, passenger } = await accepted();
    const [keep, drop] = await Promise.all([answer(id, passenger, "keep"), answer(id, passenger, "cancel")]);
    assert.deepEqual([keep.status, drop.status].sort(), [200, 409], `round ${round}`);
    const stored = await row(id);
    if (keep.status === 200) {
      assert.deepEqual([stored.status, stored.fare_confirm_status], ["accepted", "kept"]);
      assert.deepEqual(drop.json, CLOSED);
    } else {
      assert.deepEqual([stored.status, stored.fare_confirm_status], ["cancelled", "declined"]);
      assert.deepEqual(keep.json, CHANGED);
    }
  }
});

test("cancel and Start at second 30: one winner, never both", { skip }, async () => {
  const seen = { cancelled: 0, started: 0 };
  for (let round = 0; round < 16; round++) {
    const { id, passenger, driver } = await accepted();
    await setStatus(id, "arrived");
    await endsIn(id, round % 4 === 0 ? 5 : round % 4 === 1 ? -1 : 0.004 * round);
    const start = () => kit.call("POST", `/trips/${id}/start`, driver.token);
    const [dropped, started] = await Promise.all([answer(id, passenger, "cancel"), start()]);
    assert.ok(!(dropped.status === 200 && started.status === 200), `round ${round}: both won`);
    const { status } = await row(id);
    if (dropped.status === 200) {
      seen.cancelled += 1;
      assert.equal(status, "cancelled");
      assert.equal(started.status, 409);
    } else {
      assert.deepEqual(dropped.json, CLOSED);
      if (started.status === 200) seen.started += 1;
      else assert.equal(started.json.code, "FARE_CONFIRM_PENDING");
      assert.equal(status, started.status === 200 ? "in_progress" : "arrived");
      if (started.status !== 200) assert.equal((await start()).status, 200, "it is over now");
    }
  }
  assert.ok(seen.cancelled >= 4 && seen.started >= 4, JSON.stringify(seen));
});

test("a normal cancel and Start at second 30: one winner, and only a cancel in time is free", { skip }, async () => {
  const seen = { cancelled: 0, started: 0 };
  for (let round = 0; round < 16; round++) {
    const { id, passenger, driver } = await accepted();
    await setStatus(id, "arrived");
    await endsIn(id, round % 4 === 0 ? 5 : round % 4 === 1 ? -1 : 0.004 * round);
    const [dropped, started] = await Promise.all([
      cancel(id, passenger, "changed_mind"),
      kit.call("POST", `/trips/${id}/start`, driver.token),
    ]);
    const stored = await row(id);
    if (dropped.status === 200) {
      seen.cancelled += 1;
      assert.equal(started.status, 409, `round ${round}: both won`);
      assert.equal(stored.status, "cancelled");
      if (round % 4 === 0) assert.equal(stored.fare_confirm_status, "declined");
      if (round % 4 === 1) assert.equal(stored.fare_confirm_status, "pending", "too late to be free");
    } else {
      seen.started += 1;
      assert.equal(dropped.status, 409, `round ${round}`);
      assert.equal(started.status, 200, `round ${round}: nobody won`);
      assert.equal(stored.status, "in_progress");
      assert.equal(stored.fare_confirm_status, "pending");
    }
  }
  assert.ok(seen.cancelled >= 4, JSON.stringify(seen));
});

test("the driver's own cancel just after the passenger's: 409 in the agreed words, and still on duty", { skip }, async () => {
  const { id, passenger, driver } = await accepted();
  assert.equal((await answer(id, passenger, "cancel")).status, 200);
  const late = await cancel(id, driver, "vehicle_problem");
  assert.equal(late.status, 409);
  assert.deepEqual(late.json, CHANGED);
  const [profile] = await kit.rows(kit.sql`select is_on_shift from driver_profiles where user_id = ${driver.id}`);
  assert.equal(profile.is_on_shift, true);
});

/** The driver waits in a line, then gets a ride with an open question. */
const fromQueue = async (mode: "nearest" | "terminal" = "nearest") => {
  const driver = await kit.createDriver();
  const [terminal] = await kit.rows(kit.sql`insert into trike_terminals (name, position)
    values (${`Fare terminal ${driver.id}`}, ST_SetSRID(ST_MakePoint(${SPOT.lon}, ${SPOT.lat}), 4326)) returning id`);
  const join = async (minutesAgo: number) =>
    (await kit.rows(kit.sql`insert into trike_terminal_queue (terminal_id, driver_id, service_class, joined_at, consecutive_expired_offers)
      values (${terminal.id}, ${driver.id}, 'ctrike', now() - make_interval(mins => ${minutesAgo}), 2) returning id, joined_at`))[0]!;
  const entry = await join(25);
  const entries = () => kit.rows(kit.sql`select * from trike_terminal_queue where driver_id = ${driver.id} order by id`);
  const remove = async () => {
    await kit.db.execute(kit.sql`delete from trike_terminal_queue where terminal_id = ${terminal.id}`);
    await kit.db.execute(kit.sql`delete from trike_terminals where id = ${terminal.id}`);
  };
  const ride = await accepted(driver, 82, mode);
  assert.equal((await entries())[0].leave_reason, mode === "terminal" ? "accepted" : "trip");
  return { ...ride, terminal, entry, join, entries, remove };
};

test("a declined fare gives the driver the same place in line back, once", { skip }, async () => {
  for (const [by, mode] of [["fare-confirm", "nearest"], ["cancel", "nearest"], ["fare-confirm", "terminal"]] as const) {
    const t = await fromQueue(mode);
    try {
      const res = await (by === "cancel" ? cancel(t.id, t.passenger, "changed_mind") : answer(t.id, t.passenger, "cancel"));
      assert.equal(res.status, 200, by);
      const [entry, ...more] = await t.entries();
      assert.equal(more.length, 0);
      assert.equal(entry.id, t.entry.id);
      assert.equal(entry.left_at, null);
      assert.equal(entry.leave_reason, null);
      assert.equal(entry.joined_at, t.entry.joined_at);
      assert.equal(entry.consecutive_expired_offers, 0, "they answered this offer");
      await kit.db.execute(kit.sql`update trike_terminal_queue set left_at = now(), leave_reason = 'left' where id = ${entry.id}`);
      await answer(t.id, t.passenger, "cancel");
      assert.equal((await t.entries())[0].leave_reason, "left", "a repeat does not put them back");
    } finally {
      await t.remove();
    }
  }
});

test("the place stays closed when the driver went off duty, joined again, or the terminal closed", { skip }, async () => {
  const cases: Record<string, (t: Awaited<ReturnType<typeof fromQueue>>) => Promise<unknown>> = {
    "off duty": (t) => kit.db.execute(kit.sql`update driver_profiles set is_on_shift = false where user_id = ${t.driver.id}`),
    "in a line already": (t) => t.join(0),
    "terminal closed": (t) => kit.db.execute(kit.sql`update trike_terminals set status = 'closed' where id = ${t.terminal.id}`),
  };
  for (const [name, change] of Object.entries(cases)) {
    const t = await fromQueue();
    try {
      await change(t);
      assert.equal((await answer(t.id, t.passenger, "cancel")).status, 200, name);
      assert.equal((await t.entries())[0].leave_reason, "trip", name);
      assert.equal((await t.entries()).filter((e) => e.left_at === null).length, name === "in a line already" ? 1 : 0, name);
    } finally {
      await t.remove();
    }
  }
});

test("the terminal closes at the same moment: nobody is left waiting in a closed terminal", { skip }, async () => {
  const { closeTerminalQueue } = await import("./terminal-queue-db");
  const t = await fromQueue();
  try {
    let answered: ReturnType<typeof answer> | undefined;
    await kit.db.transaction(async (trx) => {
      await trx.execute(kit.sql`select id from trike_terminals where id = ${t.terminal.id} for update`);
      // The cancel runs into the locked terminal and waits for the close.
      answered = answer(t.id, t.passenger, "cancel");
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal((await row(t.id)).status, "accepted", "still waiting");
      await trx.execute(kit.sql`update trike_terminals set status = 'closed' where id = ${t.terminal.id}`);
      await closeTerminalQueue(trx, t.terminal.id);
    });
    assert.equal((await answered)?.status, 200);
    assert.equal((await row(t.id)).status, "cancelled");
    assert.equal((await t.entries()).filter((e) => e.left_at === null).length, 0);
  } finally {
    await t.remove();
  }
});

test("a normal cancel after the question ended gives no place back", { skip }, async () => {
  const t = await fromQueue();
  try {
    await endsIn(t.id, -1);
    assert.equal((await cancel(t.id, t.passenger, "changed_mind")).status, 200);
    assert.equal((await t.entries())[0].leave_reason, "trip");
    assert.equal((await row(t.id)).fare_confirm_status, "pending", "it counts as any other cancel");
  } finally {
    await t.remove();
  }
});

test("a normal cancel tells the driver that it does not count, only while the question is open", { skip }, async () => {
  for (const [seconds, body] of [
    [20, "The passenger cancelled — changed their mind. This does not count against you."],
    [-1, "The passenger cancelled — changed their mind"],
  ] as const) {
    const { id, passenger, driver } = await accepted();
    const phone = await kit.registerPhone(driver);
    await endsIn(id, seconds);
    assert.equal((await cancel(id, passenger, "changed_mind")).status, 200);
    const push = await kit.waitFor(() => kit.pushes.find((p) => p.to === phone), "the driver's push");
    assert.deepEqual([push.title, push.body], ["Trip cancelled", body]);
    assert.equal((await kit.call("GET", `/trips/${id}`, driver.token)).json.trip.cancelReasonLabel, body);
  }
});

test("a safety concern while the question is open files its report and is free", { skip }, async () => {
  const { id, passenger } = await accepted();
  const res = await cancel(id, passenger, "safety_concern");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.trip.fareConfirm.status, "declined");
  const stored = await row(id);
  assert.equal(stored.cancel_reason_code, "safety_concern");
  assert.equal(stored.fare_confirm_status, "declined");
  const reports = await kit.rows(kit.sql`select type, reporter_id from incident_reports where trip_id = ${id}`);
  assert.deepEqual(reports, [{ type: "safety_report", reporter_id: passenger.id }]);
  const replay = await answer(id, passenger, "cancel");
  assert.equal(replay.json.idempotentReplay, true);
});

test("a driver or admin cancel while the question is open is an ordinary one", { skip }, async () => {
  const mine = await accepted();
  assert.equal((await cancel(mine.id, mine.driver, "vehicle_problem")).status, 200);
  assert.equal((await row(mine.id)).fare_confirm_status, "pending");
  const office = await accepted();
  const admin = await kit.createUser("admin");
  const res = await kit.call("POST", `/trips/${office.id}/cancel`, admin.token, {
    reason: "admin_other", details: "Asked by phone", clientRequestId: "admin-cancel-1",
  });
  assert.equal(res.status, 200, res.text);
  assert.equal((await row(office.id)).fare_confirm_status, "pending");
});

test("a declined fare counts for nobody: dashboard counts and the drivers report", { skip }, async () => {
  const { loadDriversReport } = await import("./reports/drivers");
  const { manilaDateRange } = await import("./manila-time");
  const admin = await kit.createUser("admin");
  const free = await accepted();
  await answer(free.id, free.passenger, "cancel");
  const second = await accepted(free.driver);
  await cancel(second.id, second.passenger, "changed_mind");
  const late = await accepted(free.driver);
  await endsIn(late.id, -1);
  await cancel(late.id, late.passenger, "changed_mind");
  for (const { id } of [free, second, late]) await kit.db.execute(kit.sql`update trips set created_at = '2033-03-01T04:00:00Z' where id = ${id}`);
  const counts = async (query: string) =>
    (await kit.call("GET", `/analytics/cancellations?${query}&startDate=2033-03-01&endDate=2033-03-01`, admin.token)).json;

  const { driver } = await counts(`driverId=${free.driver.id}`);
  assert.equal(driver.acceptedTrips, 1);
  assert.equal(driver.driverCancellations.total, 0);
  assert.deepEqual(driver.passengerCancellations, { total: 1, byReason: [{ reason: "changed_mind", count: 1 }] });
  for (const { passenger } of [free, second]) {
    assert.equal((await counts(`passengerId=${passenger.id}`)).passenger.passengerCancellations.total, 0);
  }
  assert.equal((await counts(`passengerId=${late.passenger.id}`)).passenger.passengerCancellations.total, 1);

  const report = await loadDriversReport(manilaDateRange("2033-03-01", "2033-03-01"), { kind: "province" });
  const line = report.drivers.find((d) => d.name === free.driver.name)!;
  assert.equal(line.passengerCancellations, 1);
  assert.equal(line.driverCancelRate, 0);
});

test("the admin trip list shows the question in words, not the stored columns", { skip }, async () => {
  const admin = await kit.createUser("admin");
  const { id, driver } = await accepted();
  const res = await kit.call("GET", `/analytics/trips?driverId=${driver.id}`, admin.token);
  const trip = res.json.trips.find((t: any) => t.id === id);
  assert.equal(trip.fareConfirm.status, "pending");
  assert.equal(trip.fareAmount, 82);
  for (const raw of ["fareConfirmSupported", "fareConfirmStatus", "fareConfirmExpiresAt"]) assert.equal(raw in trip, false, raw);
});

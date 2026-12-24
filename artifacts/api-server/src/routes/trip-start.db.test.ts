import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTripKit, tripTestSkip as skip, type TripKit } from "../lib/trip-test-kit";

/**
 * Release 2, contract 3.3: starting a ride needs no pickup PIN. One test per
 * row of the start table, plus arrive. A new app takes a 400 from /start as
 * "old server", so a good id must never get one. Needs TEST_DATABASE_URL and
 * REDIS_URL.
 */
const SPOT = { lat: 18.36, lon: 121.25 };
let kit: TripKit;

before(async () => {
  if (!skip) kit = await createTripKit(SPOT);
});
after(async () => {
  if (!skip) await kit.close();
});

const start = (id: number, token: string, body?: unknown) => kit.call("POST", `/trips/${id}/start`, token, body);

/** Opens the fare question; `seconds` from now by database time (negative = over). */
const ask = (id: number, seconds: number) =>
  kit.db.execute(kit.sql`update trips set fare_confirm_supported = true, fare_confirm_status = 'pending', estimated_fare_amount = 60,
    fare_amount = 82, fare_confirm_expires_at = now() + make_interval(secs => ${seconds}) where id = ${id}`);

const storedStatus = async (id: number) => (await kit.rows(kit.sql`select status from trips where id = ${id}`))[0]!.status;

test("arrived: starts with no body; a second tap is a 200 replay with one push", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("arrived", driver);
  const phone = await kit.registerPhone(passenger);
  const first = await start(id, driver.token);
  assert.equal(first.status, 200);
  assert.equal(first.json.trip.status, "in_progress");
  assert.equal(first.json.trip.pickupCode, null);
  assert.equal(first.json.idempotentReplay, undefined);
  const second = await start(id, driver.token);
  assert.equal(second.status, 200);
  assert.equal(second.json.idempotentReplay, true);
  assert.equal(second.json.trip.startedAt, first.json.trip.startedAt);
  const sent = () => kit.pushes.filter((p) => p.to === phone && p.title === "Trip started");
  await kit.waitFor(() => sent()[0], "the started push");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(sent().length, 1);
});

test("a pickupCode, right, wrong or odd, is ignored (old driver apps still send 4 digits)", { skip }, async () => {
  for (const body of [{}, { pickupCode: "4821" }, { pickupCode: "0000" }, { pickupCode: 12 }, { other: "x" }]) {
    const driver = await kit.createDriver();
    const { id } = await kit.createTrip("arrived", driver);
    const res = await start(id, driver.token, body);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(await storedStatus(id), "in_progress");
  }
});

test("two taps at the same moment: one start, both answers are 200", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await kit.createTrip("arrived", driver);
  const answers = await Promise.all([start(id, driver.token), start(id, driver.token)]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  assert.equal(answers.filter((a) => a.json.idempotentReplay === true).length, 1);
});

test("question open: 409 FARE_CONFIRM_PENDING before and after Arrived, with the seconds left", { skip }, async () => {
  for (const status of ["accepted", "arrived"]) {
    const driver = await kit.createDriver();
    const { id } = await kit.createTrip(status, driver);
    await ask(id, 30);
    const res = await start(id, driver.token);
    assert.equal(res.status, 409, status);
    assert.equal(res.json.code, "FARE_CONFIRM_PENDING", status);
    assert.equal(res.json.error, "Waiting for the passenger to OK the new fare. Try again in a few seconds.");
    assert.ok(Number.isInteger(res.json.remainingSeconds) && res.json.remainingSeconds >= 20 && res.json.remainingSeconds <= 30, String(res.json.remainingSeconds));
    assert.equal(await storedStatus(id), status);
  }
});

test("the question ends by itself: over or kept, the ride starts", { skip }, async () => {
  const late = await kit.createDriver();
  const over = await kit.createTrip("arrived", late);
  await ask(over.id, -1);
  const started = await start(over.id, late.token);
  assert.equal(started.status, 200);
  assert.equal(started.json.trip.fareConfirm.status, "kept");
  assert.equal(started.json.trip.fareAmount, 82);

  const kept = await kit.createDriver();
  const answered = await kit.createTrip("arrived", kept);
  await ask(answered.id, 25);
  await kit.db.execute(kit.sql`update trips set fare_confirm_status = 'kept' where id = ${answered.id}`);
  assert.equal((await start(answered.id, kept.token)).status, 200);
});

test("accepted with no open question: 409 NOT_ARRIVED", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await kit.createTrip("accepted", driver);
  const res = await start(id, driver.token, { pickupCode: "4821" });
  assert.equal(res.status, 409);
  assert.deepEqual(res.json, { error: "Mark that you have arrived first.", code: "NOT_ARRIVED" });
  await ask(id, -1);
  assert.equal((await start(id, driver.token)).json.code, "NOT_ARRIVED", "a question that is over changes nothing");
});

test("anything else: 409 TRIP_CHANGED, never a 400 for a good id", { skip }, async () => {
  const changed = { error: "This trip already changed. Refresh and try again.", code: "TRIP_CHANGED" };
  const driver = await kit.createDriver();
  const stranger = await kit.createDriver();
  for (const status of ["matched", "arrived", "in_progress"]) {
    const other = await kit.createDriver();
    const { id } = await kit.createTrip(status, other);
    const res = await start(id, stranger.token);
    assert.equal(res.status, 409, `someone else's ${status} trip`);
    assert.deepEqual(res.json, changed);
    assert.equal(await storedStatus(id), status);
  }
  const { id } = await kit.createTrip("matched", driver);
  assert.deepEqual((await start(id, driver.token)).json, changed, "my own offer");
  for (const status of ["completed", "cancelled"]) {
    await kit.db.execute(kit.sql`update trips set status = ${status}, cancelled_by_role = 'passenger' where id = ${id}`);
    const res = await start(id, driver.token);
    assert.equal(res.status, 409, status);
    assert.deepEqual(res.json, changed, status);
  }
  const missing = await start(2_000_000_000, driver.token);
  assert.equal(missing.status, 409);
  assert.deepEqual(missing.json, changed);
  assert.equal((await kit.call("POST", "/trips/abc/start", driver.token)).status, 400, "only a bad id is 400");
});

test("the ordinary limiter's 429 carries no code, so no app reads it as a locked PIN", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id } = await kit.createTrip("accepted", driver);
  let last = await start(id, driver.token);
  for (let i = 0; i < 10; i++) last = await start(id, driver.token);
  assert.equal(last.status, 429);
  assert.equal(last.json?.code, undefined);
});

test("a new booking stores no PIN", { skip }, async () => {
  const passenger = await kit.createUser("passenger");
  await kit.seedRoute(SPOT, kit.dropoff, 2);
  const res = await kit.call("POST", "/trips", passenger.token, kit.bookingBody());
  assert.equal(res.status, 201);
  assert.equal(res.json.trip.pickupCode, null);
  const [row] = await kit.rows(kit.sql`select pickup_code from trips where id = ${res.json.trip.id}`);
  assert.equal(row.pickup_code, null);
});

test("arrive: allowed while the question is open; the push names the colour and plate, not a PIN", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const phone = await kit.registerPhone(passenger);
  await ask(id, 30);
  const arrived = await kit.call("POST", `/trips/${id}/arrive`, driver.token);
  assert.equal(arrived.status, 200);
  assert.equal(arrived.json.trip.status, "arrived");
  assert.equal(arrived.json.trip.fareConfirm.status, "pending");
  const push = await kit.waitFor(() => kit.pushes.find((p) => p.to === phone), "the arrived push");
  assert.equal(push.title, "Your driver has arrived");
  assert.equal(push.body, `Look for ${driver.color} ${driver.plate}, then get in.`);
  assert.deepEqual(push.data, { type: "trip_status", tripId: id, status: "arrived" });

  const noPlate = await kit.createDriver();
  await kit.db.execute(kit.sql`update driver_profiles set plate_number = null where user_id = ${noPlate.id}`);
  const second = await kit.createTrip("accepted", noPlate);
  const secondPhone = await kit.registerPhone(second.passenger);
  assert.equal((await kit.call("POST", `/trips/${second.id}/arrive`, noPlate.token)).status, 200);
  const plain = await kit.waitFor(() => kit.pushes.find((p) => p.to === secondPhone), "the plain arrived push");
  assert.equal(plain.body, "Check the plate and colour, then get in.");
});

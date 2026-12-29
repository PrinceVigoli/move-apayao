import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTripKit, tripTestSkip as skip, type TripKit } from "../lib/trip-test-kit";

/**
 * Release 2, contract 3.2 and 3.3: the tracking stream tells the passenger
 * nothing about a driver who was only asked, and sends the first position by
 * itself once one accepted. Needs TEST_DATABASE_URL and REDIS_URL.
 */
const SPOT = { lat: 18.2, lon: 121.5 };
let kit: TripKit;

before(async () => {
  if (!skip) kit = await createTripKit(SPOT);
});
after(async () => {
  if (!skip) await kit.close();
});

type StreamEvent = { event: string; data: any };

/** Opens the stream as `token`'s user and collects its events until `stop`. */
async function openStream(tripId: number, token: string) {
  const ticket = await kit.call("POST", `/trips/${tripId}/track/ticket`, token);
  assert.equal(ticket.status, 200);
  const controller = new AbortController();
  const res = await kit.realFetch(`${kit.baseUrl}/trips/${tripId}/track/stream?ticket=${ticket.json.ticket}`, {
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const events: StreamEvent[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let split: number;
      while ((split = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        if (event) events.push({ event, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) });
      }
    }
  })().catch(() => undefined);
  return {
    events,
    of: (name: string) => events.filter((e) => e.event === name).map((e) => e.data),
    ended: reading,
    stop: async () => {
      controller.abort();
      await reading;
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the passenger gets no position and no `matched` before accept; the first position comes right after it", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("matched", driver);
  const stream = await openStream(id, passenger.token);
  try {
    await kit.waitFor(() => stream.of("status")[0], "the first status");
    // The asked driver moves (phone and vehicle tracker), and at least one 4 s check passes.
    await kit.redis.publishDriverLocation(driver.id, SPOT.lat, SPOT.lon);
    await kit.redis.publishVehicleLocation(driver.vehicleId, driver.id, SPOT.lat, SPOT.lon, new Date());
    await sleep(4_600);
    await kit.redis.publishDriverLocation(driver.id, SPOT.lat, SPOT.lon);
    await sleep(200);
    assert.deepEqual(stream.of("status"), [{ status: "requested" }]);
    assert.deepEqual(stream.of("location"), []);
    assert.ok(!JSON.stringify(stream.events).includes(driver.id));

    assert.equal((await kit.call("POST", `/trips/${id}/accept`, driver.token)).status, 200);
    // Nobody publishes a position now: the server sends the stored one itself.
    const location = await kit.waitFor(() => stream.of("location")[0], "the first position", 6_000);
    assert.equal(location.driverId, driver.id);
    assert.equal(location.vehicleId, driver.vehicleId);
    assert.equal(location.lat, SPOT.lat);
    await kit.waitFor(() => stream.of("status").find((s) => s.status === "accepted"), "the accepted status");
    assert.equal(stream.of("location").length, 1, "sent once, not on every check");
    // An app that still thinks "requested" may drop a position, and this one is sent only once.
    assert.deepEqual(stream.events.map((e) => e.event), ["status", "status", "location"], "`accepted` goes out before the position");

    // Live positions follow from here.
    await kit.redis.publishDriverLocation(driver.id, SPOT.lat + 0.001, SPOT.lon);
    await kit.waitFor(() => stream.of("location").find((l) => l.lat === SPOT.lat + 0.001), "a live position");
  } finally {
    await stream.stop();
  }
});

test("an offer that is declined, or cancelled before accept, leaves nothing about the driver in the stream", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("requested", null);
  const stream = await openStream(id, passenger.token);
  try {
    await kit.waitFor(() => stream.of("status")[0], "the first status");
    await kit.db.execute(kit.sql`update trips set status = 'matched', driver_id = ${driver.id}, vehicle_id = ${driver.vehicleId},
      matched_at = now(), offer_expires_at = now() + interval '30 seconds' where id = ${id}`);
    await sleep(4_600);
    assert.deepEqual(stream.events, [{ event: "status", data: { status: "requested" } }]);
    await kit.db.execute(kit.sql`update trips set status = 'cancelled', cancelled_by_role = 'passenger', cancel_stage = 'matched',
      cancelled_at = now() where id = ${id}`);
    await kit.waitFor(() => stream.of("end")[0], "the end", 6_000);
    await stream.ended;
    assert.deepEqual(stream.events, [
      { event: "status", data: { status: "requested" } },
      { event: "status", data: { status: "cancelled" } },
      { event: "end", data: { reason: "cancelled" } },
    ]);
  } finally {
    await stream.stop();
  }
});

test("after the ride the passenger can't follow the driver: status and end, no position, no driver", { skip }, async () => {
  const driver = await kit.createDriver();
  // The driver's last stored place may be their home by now.
  const over = {
    completed: kit.sql`status = 'completed', completed_at = now() - interval '1 day'`,
    cancelled: kit.sql`status = 'cancelled', cancelled_by_role = 'passenger', cancel_stage = 'accepted', cancelled_at = now() - interval '1 day'`,
  };
  for (const [status, change] of Object.entries(over)) {
    const { id, passenger } = await kit.createTrip("in_progress", driver);
    await kit.db.execute(kit.sql`update trips set ${change} where id = ${id}`);
    const stream = await openStream(id, passenger.token);
    try {
      await kit.waitFor(() => stream.events[0], `the first event of a ${status} ride`);
      await sleep(300);
      await kit.redis.publishDriverLocation(driver.id, SPOT.lat, SPOT.lon);
      await kit.redis.publishVehicleLocation(driver.vehicleId, driver.id, SPOT.lat, SPOT.lon, new Date());
      await kit.waitFor(() => stream.of("end")[0], `the end of a ${status} ride`, 6_000);
      await stream.ended;
      assert.deepEqual(stream.events, [
        { event: "status", data: { status } },
        { event: "end", data: { reason: status } },
      ]);
    } finally {
      await stream.stop();
    }
  }
});

test("a ride that ends while the passenger watches says so and stops", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("in_progress", driver);
  const stream = await openStream(id, passenger.token);
  try {
    await kit.waitFor(() => stream.of("location")[0], "the position during the ride");
    await kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() where id = ${id}`);
    await kit.waitFor(() => stream.of("end")[0], "the end", 6_000);
    await stream.ended;
    assert.deepEqual(stream.events.map((e) => e.event), ["location", "status", "end"]);
    assert.deepEqual(stream.of("status"), [{ status: "completed" }]);
  } finally {
    await stream.stop();
  }
});

test("a position that comes while the ride ends is not sent after it", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("in_progress", driver);
  const stream = await openStream(id, passenger.token);
  let going = true;
  const moving = (async () => {
    while (going) await Promise.all(Array.from({ length: 20 }, () => kit.redis.publishDriverLocation(driver.id, SPOT.lat, SPOT.lon)));
  })();
  try {
    await kit.waitFor(() => stream.of("location")[0], "the position during the ride");
    await kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() where id = ${id}`);
    await kit.waitFor(() => stream.of("end")[0], "the end", 6_000);
    // Without a driver id: the stream knew already that there is nobody to follow.
    assert.equal(stream.of("location").filter((at) => at.driverId === null).length, 0);
  } finally {
    going = false;
    await moving;
    await stream.stop();
  }
});

test("an admin and the asked driver still get the position while the offer is out", { skip }, async () => {
  const driver = await kit.createDriver();
  const admin = await kit.createUser("admin");
  const { id } = await kit.createTrip("matched", driver);
  for (const viewer of [admin, driver]) {
    const stream = await openStream(id, viewer.token);
    try {
      const location = await kit.waitFor(() => stream.of("location")[0], "the position at open");
      assert.equal(location.driverId, driver.id);
      assert.equal(location.vehicleId, driver.vehicleId);
    } finally {
      await stream.stop();
    }
  }
});

test("an admin whose account is switched off stops seeing the ride", { skip }, async () => {
  const driver = await kit.createDriver();
  const admin = await kit.createUser("admin");
  const { id } = await kit.createTrip("in_progress", driver);
  const stream = await openStream(id, admin.token);
  try {
    await kit.waitFor(() => stream.of("location")[0], "the position at open");
    await kit.db.execute(kit.sql`update users set is_active = false where id = ${admin.id}`);
    await kit.waitFor(() => stream.of("end")[0], "the end", 6_000);
    await stream.ended;
    assert.deepEqual(stream.of("end"), [{ reason: "signed_out" }]);
  } finally {
    await stream.stop();
  }
});

test("a driver who declined stops following the ride: the next driver's id and position never reach them", { skip }, async () => {
  const asked = await kit.createDriver();
  const next = await kit.createDriver();
  const { id } = await kit.createTrip("matched", asked);
  const stream = await openStream(id, asked.token);
  try {
    await kit.waitFor(() => stream.of("location")[0], "their own position while the offer is out");
    assert.equal((await kit.call("POST", `/trips/${id}/decline`, asked.token, { reason: "too_far" })).status, 200);
    // The next driver is asked and accepts.
    await kit.db.execute(kit.sql`update trips set status = 'accepted', driver_id = ${next.id}, vehicle_id = ${next.vehicleId},
      matched_at = now(), offer_expires_at = null, accepted_at = now() where id = ${id}`);
    await kit.waitFor(() => stream.of("end")[0], "the end for the driver who declined", 6_000);
    await kit.redis.publishDriverLocation(next.id, SPOT.lat, SPOT.lon);
    await kit.redis.publishVehicleLocation(next.vehicleId, next.id, SPOT.lat, SPOT.lon, new Date());
    await stream.ended;
    assert.deepEqual(stream.of("end"), [{ reason: "reassigned" }]);
    assert.deepEqual(stream.of("status"), [], "nor how the ride goes on");
    const heard = JSON.stringify(stream.events);
    assert.ok(!heard.includes(next.id) && !heard.includes(next.vehicleId), heard);
  } finally {
    await stream.stop();
  }
});

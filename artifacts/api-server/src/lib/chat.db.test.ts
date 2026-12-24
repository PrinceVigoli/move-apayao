import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { testJpeg } from "./jpeg-test-kit";

/**
 * Part 26 trip chat against a real Postgres with the migrated schema (0014).
 * Skipped unless TEST_DATABASE_URL points at a disposable database. Every
 * test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const PICKUP = { lat: 18.2, lon: 121.1 };

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  const createUser = async (role: string) => {
    const email = `chat-${run}-${userIds.length}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role) values (${email}, ${role}) returning id`,
    );
    userIds.push(user!.id);
    const token = await signAccessToken({ sub: user!.id, email, role });
    return { id: user!.id, token };
  };

  const createDriver = async () => {
    const driver = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available)
      values (${driver.id}, 'e-trike', 'etrike', 'approved', true, false)`);
    return driver;
  };

  /** A trip in `status` for a fresh passenger. `endedDaysAgo` back-dates completion or cancellation. */
  const trip = async (status: string, driverId: string | null, endedDaysAgo = 0) => {
    const passenger = await createUser("passenger");
    const { rows: [row] } = await db.execute<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon, status,
                         matched_at, accepted_at, completed_at, cancelled_at, cancelled_by_role)
      values (${passenger.id}, ${driverId}, ${PICKUP.lat}, ${PICKUP.lon}, ${PICKUP.lat + 0.01}, ${PICKUP.lon}, ${status},
              now(), now(),
              case when ${status} = 'completed' then now() - make_interval(days => ${endedDaysAgo}) else null end,
              case when ${status} = 'cancelled' then now() - make_interval(days => ${endedDaysAgo}) else null end,
              case when ${status} = 'cancelled' then 'passenger' else null end)
      returning id`);
    return { id: row!.id, passenger };
  };

  const messages = async (tripId: number) => {
    const { rows } = await db.execute<{
      id: number;
      kind: string;
      body: string | null;
      lat: number | null;
      sender_id: string | null;
      sender_role: string;
      driver_id: string;
      erase_pending: boolean;
    }>(sql`select id::int as id, kind, body, lat, sender_id, sender_role, driver_id, erase_pending_at is not null as erase_pending
           from trip_messages where trip_id = ${tripId} order by id`);
    return rows;
  };

  const reads = async (tripId: number) => {
    const { rows } = await db.execute<{ user_id: string; last_read_message_id: number }>(
      sql`select user_id, last_read_message_id::int as last_read_message_id from trip_chat_reads where trip_id = ${tripId} order by user_id`,
    );
    return rows;
  };

  const cleanup = async () => {
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    const tripIds = sql`select id from trips where passenger_id in (${ids}) or driver_id in (${ids})`;
    await db.execute(sql`delete from incident_reports where trip_id in (${tripIds}) or reporter_id in (${ids})`);
    await db.execute(sql`delete from trip_chat_reads where trip_id in (${tripIds})`);
    await db.execute(sql`delete from trip_messages where trip_id in (${tripIds})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from account_deletion_requests where user_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return { db, sql, createUser, createDriver, trip, messages, reads, cleanup };
}

type Call = (method: string, path: string, token: string, body?: unknown) => Promise<{ status: number; json: any }>;

async function withApi<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const { default: app } = await import("../app");
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call: Call = async (method, path, token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

const text = (body: string, clientMessageId: string = randomUUID()) => ({ clientMessageId, kind: "text", body });

test("a replay of the same clientMessageId returns the original with 200, even concurrently and after close", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      const cid = randomUUID();
      const first = await call("POST", `/trips/${id}/messages`, passenger.token, text("Hello po", cid));
      assert.equal(first.status, 201);
      assert.equal(first.json.message.body, "Hello po");
      assert.equal(first.json.message.mine, true);
      assert.equal(first.json.message.clientMessageId, cid);
      // A different body under the same key still returns the original.
      const replay = await call("POST", `/trips/${id}/messages`, passenger.token, text("Changed", cid));
      assert.equal(replay.status, 200);
      assert.equal(replay.json.message.id, first.json.message.id);
      assert.equal(replay.json.message.body, "Hello po");

      const dup = randomUUID();
      const both = await Promise.all([
        call("POST", `/trips/${id}/messages`, driver.token, text("On my way", dup)),
        call("POST", `/trips/${id}/messages`, driver.token, text("On my way", dup)),
      ]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
      assert.equal(both[0]!.json.message.id, both[1]!.json.message.id);

      // The same key from the other participant is a different message.
      const other = await call("POST", `/trips/${id}/messages`, passenger.token, text("Ok", dup));
      assert.equal(other.status, 201);

      await t.db.execute(
        t.sql`update trips set status = 'cancelled', cancelled_at = now(), cancelled_by_role = 'passenger' where id = ${id}`,
      );
      const afterClose = await call("POST", `/trips/${id}/messages`, passenger.token, text("Hello po", cid));
      assert.equal(afterClose.status, 200, "a replay is answered even once the chat closed");
      const fresh = await call("POST", `/trips/${id}/messages`, passenger.token, text("Hello again"));
      assert.equal(fresh.status, 409);
      assert.equal(fresh.json.code, "CHAT_CLOSED");
    });
    assert.equal((await t.messages(id)).length, 3);
  } finally {
    await t.cleanup();
  }
});

test("a send racing a cancel: the send waits on the trip lock and loses to a committed cancel", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      let sendSettled = false;
      let send!: Promise<{ status: number; json: any }>;
      await t.db.transaction(async (trx) => {
        // An in-flight cancel holds the row lock.
        await trx.execute(
          t.sql`update trips set status = 'cancelled', cancelled_at = now(), cancelled_by_role = 'passenger' where id = ${id}`,
        );
        send = call("POST", `/trips/${id}/messages`, passenger.token, text("Wait!"));
        void send.then(() => {
          sendSettled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(sendSettled, false, "the send blocks on FOR SHARE while the cancel is uncommitted");
      });
      const result = await send;
      assert.equal(result.status, 409);
      assert.equal(result.json.code, "CHAT_CLOSED");
    });
    assert.equal((await t.messages(id)).length, 0);
  } finally {
    await t.cleanup();
  }
});

test("send racing the real cancel route: exactly one outcome per round, never a message after the cancel", { skip }, async () => {
  const t = await setup();
  try {
    await withApi(async (call) => {
      for (let round = 0; round < 6; round++) {
        const driver = await t.createDriver();
        const { id, passenger } = await t.trip("accepted", driver.id);
        const [sent, cancel] = await Promise.all([
          call("POST", `/trips/${id}/messages`, driver.token, text("Malapit na")),
          call("POST", `/trips/${id}/cancel`, passenger.token, {
            reason: "driver_not_moving",
            clientRequestId: randomUUID(),
          }),
        ]);
        assert.equal(cancel.status, 200);
        const rows = await t.messages(id);
        if (sent.status === 201) {
          assert.equal(rows.length, 1, "the message committed before the cancel");
        } else {
          assert.equal(sent.status, 409);
          assert.equal(sent.json.code, "CHAT_CLOSED");
          assert.equal(rows.length, 0);
        }
      }
    });
  } finally {
    await t.cleanup();
  }
});

test("a rematch hides the conversation from the old driver (403); the new driver sees only their own", { skip }, async () => {
  const t = await setup();
  try {
    const oldDriver = await t.createDriver();
    const newDriver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", oldDriver.id);
    await withApi(async (call) => {
      assert.equal((await call("POST", `/trips/${id}/messages`, oldDriver.token, text("Papunta na"))).status, 201);
      assert.equal((await call("POST", `/trips/${id}/messages`, passenger.token, text("Salamat"))).status, 201);

      await t.db.execute(t.sql`update trips set driver_id = ${newDriver.id} where id = ${id}`);

      for (const [method, path, body] of [
        ["GET", `/trips/${id}/messages`, undefined],
        ["POST", `/trips/${id}/messages`, text("still here?")],
        ["POST", `/trips/${id}/messages/read`, { lastReadId: 1 }],
        ["POST", `/trips/${id}/chat/ticket`, undefined],
      ] as const) {
        const res = await call(method, path, oldDriver.token, body);
        assert.equal(res.status, 403, `${method} ${path}`);
      }

      const fresh = await call("GET", `/trips/${id}/messages`, newDriver.token);
      assert.equal(fresh.status, 200);
      assert.deepEqual(fresh.json.messages, []);
      assert.equal((await call("POST", `/trips/${id}/messages`, newDriver.token, text("Ako na po"))).status, 201);

      const passengerView = await call("GET", `/trips/${id}/messages`, passenger.token);
      assert.equal(passengerView.json.messages.length, 3);
      const driverIds = passengerView.json.messages.map((m: { driverId: string }) => m.driverId);
      assert.deepEqual(driverIds, [oldDriver.id, oldDriver.id, newDriver.id], "the passenger can draw the divider");

      const newView = await call("GET", `/trips/${id}/messages`, newDriver.token);
      assert.deepEqual(newView.json.messages.map((m: { body: string }) => m.body), ["Ako na po"]);
      // A read pointer past the new driver's messages clamps to their newest.
      const read = await call("POST", `/trips/${id}/messages/read`, newDriver.token, { lastReadId: 999_999_999 });
      assert.equal(read.json.lastReadId, newView.json.messages[0].id);
    });
  } finally {
    await t.cleanup();
  }
});

test("the read pointer never goes down and is clamped to the newest message", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("in_progress", driver.id);
    await withApi(async (call) => {
      const ids: number[] = [];
      for (const body of ["one", "two", "three"]) {
        ids.push((await call("POST", `/trips/${id}/messages`, driver.token, text(body))).json.message.id);
      }
      const mark = (lastReadId: number) => call("POST", `/trips/${id}/messages/read`, passenger.token, { lastReadId });
      assert.equal((await mark(ids[1]!)).json.lastReadId, ids[1]);
      assert.equal((await mark(ids[0]!)).json.lastReadId, ids[1], "an older id never lowers the pointer");
      const concurrent = await Promise.all([mark(ids[2]!), mark(ids[0]!), mark(ids[1]!)]);
      assert.ok(concurrent.every((r) => r.status === 200));
      assert.equal((await t.reads(id))[0]!.last_read_message_id, ids[2]);
      assert.equal((await mark(ids[2]! + 1_000_000)).json.lastReadId, ids[2], "clamped to the newest message");

      const driverView = await call("GET", `/trips/${id}/messages`, driver.token);
      assert.equal(driverView.json.otherLastReadId, ids[2]);
      assert.equal(driverView.json.chatOpen, true);
    });
  } finally {
    await t.cleanup();
  }
});

test("retention removes chats of trips that ended over 90 days ago, but not with an open incident", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const old = await t.trip("completed", driver.id, 91);
    const oldCancelled = await t.trip("cancelled", driver.id, 120);
    const recent = await t.trip("completed", driver.id, 89);
    const reported = await t.trip("completed", driver.id, 95);
    const resolved = await t.trip("completed", driver.id, 95);
    const seed = async (tripId: number, passengerId: string) => {
      const { rows: [m] } = await t.db.execute<{ id: number }>(t.sql`
        insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id)
        values (${tripId}, ${driver.id}, ${passengerId}, 'passenger', 'text', 'hi', ${randomUUID()}) returning id::int as id`);
      await t.db.execute(t.sql`
        insert into trip_chat_reads (trip_id, user_id, last_read_message_id) values (${tripId}, ${driver.id}, ${m!.id})`);
      return m!.id;
    };
    for (const trip of [old, oldCancelled, recent]) await seed(trip.id, trip.passenger.id);
    const reportedMessage = await seed(reported.id, reported.passenger.id);
    const resolvedMessage = await seed(resolved.id, resolved.passenger.id);
    for (const [trip, messageId, status] of [
      [reported, reportedMessage, "open"],
      [resolved, resolvedMessage, "resolved"],
    ] as const) {
      await t.db.execute(t.sql`
        insert into incident_reports (reporter_id, trip_id, trip_message_id, type, lat, lon, severity, status)
        values (${driver.id}, ${trip.id}, ${messageId}, 'chat_report', ${PICKUP.lat}, ${PICKUP.lon}, 'medium', ${status})`);
    }

    const { purgeExpiredTripChats } = await import("./chat-db");
    await purgeExpiredTripChats();

    assert.equal((await t.messages(old.id)).length, 0);
    assert.equal((await t.reads(old.id)).length, 0);
    assert.equal((await t.messages(oldCancelled.id)).length, 0);
    assert.equal((await t.messages(recent.id)).length, 1);
    assert.equal((await t.reads(recent.id)).length, 1);
    assert.equal((await t.messages(reported.id)).length, 1, "an open chat_report keeps the transcript");
    assert.equal((await t.messages(resolved.id)).length, 0, "a closed incident no longer holds it");
    const { rows: [incident] } = await t.db.execute<{ trip_message_id: number | null }>(
      t.sql`select trip_message_id from incident_reports where trip_id = ${resolved.id}`,
    );
    assert.equal(incident!.trip_message_id, null, "the resolved report survives with its message link cleared");
  } finally {
    await t.cleanup();
  }
});

test("account deletion blanks the user's own messages and drops their read pointers; the other side's stay", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    const { id, passenger } = await t.trip("in_progress", driver.id);
    await withApi(async (call) => {
      const mine = await call("POST", `/trips/${id}/messages`, passenger.token, text("My gate is blue"));
      assert.equal(mine.status, 201);
      const where = await call("POST", `/trips/${id}/messages`, passenger.token, {
        clientMessageId: randomUUID(),
        kind: "location",
        lat: 18.21,
        lon: 121.11,
      });
      assert.equal(where.status, 201);
      assert.equal((await call("POST", `/trips/${id}/messages`, driver.token, text("Got it"))).status, 201);
      const newest = (await t.messages(id)).at(-1)!.id;
      await call("POST", `/trips/${id}/messages/read`, passenger.token, { lastReadId: newest });
      await call("POST", `/trips/${id}/messages/read`, driver.token, { lastReadId: newest });

      await t.db.execute(t.sql`update trips set status = 'completed', completed_at = now() - interval '2 hours' where id = ${id}`);
      const { rows: [request] } = await t.db.execute<{ id: string }>(
        t.sql`insert into account_deletion_requests (user_id) values (${passenger.id}) returning id`,
      );
      const done = await call("PATCH", `/account-deletion/requests/${request!.id}`, admin.token, {
        action: "complete",
        confirmDeletion: true,
        retentionReason: "Trip records are kept for fare and safety audits.",
        retentionUntil: new Date(Date.now() + 86_400_000 * 365).toISOString(),
      });
      assert.equal(done.status, 200, JSON.stringify(done.json));
    });
    const rows = await t.messages(id);
    assert.equal(rows.length, 3);
    for (const row of rows.filter((r) => r.sender_role === "passenger")) {
      assert.equal(row.kind, "deleted");
      assert.equal(row.body, null);
      assert.equal(row.lat, null);
      assert.equal(row.sender_id, null);
    }
    const kept = rows.find((r) => r.sender_role === "driver")!;
    assert.equal(kept.body, "Got it");
    assert.equal(kept.sender_id, driver.id);
    assert.deepEqual((await t.reads(id)).map((r) => r.user_id), [driver.id]);

    // A late write for the deleted account is refused by the insert guard.
    await assert.rejects(
      t.db.execute(t.sql`
        insert into trip_chat_reads (trip_id, user_id, last_read_message_id) values (${id}, ${passenger.id}, 1)`),
    );
  } finally {
    await t.cleanup();
  }
});

test("account deletion keeps a reported chat as evidence until the trip's incidents close (m12)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    const { id, passenger } = await t.trip("in_progress", driver.id);
    // An earlier trip of the same driver (just completed, so the chat is
    // still open) with no incident: blanked at once.
    const other = await t.trip("completed", driver.id);
    await withApi(async (call) => {
      const rude = (await call("POST", `/trips/${id}/messages`, driver.token, text("rude words"))).json.message.id;
      assert.equal((await call("POST", `/trips/${id}/messages`, passenger.token, text("please stop"))).status, 201);
      assert.equal((await call("POST", `/trips/${other.id}/messages`, driver.token, text("hello"))).status, 201);
      const report = await call("POST", `/trips/${id}/messages/${rude}/report`, passenger.token);
      assert.equal(report.status, 201);

      await t.db.execute(t.sql`update trips set status = 'completed', completed_at = now() - interval '2 hours' where id in (${id}, ${other.id})`);
      const { rows: [request] } = await t.db.execute<{ id: string }>(
        t.sql`insert into account_deletion_requests (user_id) values (${driver.id}) returning id`,
      );
      const done = await call("PATCH", `/account-deletion/requests/${request!.id}`, admin.token, {
        action: "complete",
        confirmDeletion: true,
        retentionReason: "Trip records are kept for fare and safety audits.",
        retentionUntil: new Date(Date.now() + 86_400_000 * 365).toISOString(),
      });
      assert.equal(done.status, 200, JSON.stringify(done.json));

      // The reported trip: kept, marked, and still linked to the sender.
      const kept = (await t.messages(id)).find((r) => r.sender_role === "driver")!;
      assert.equal(kept.kind, "text");
      assert.equal(kept.body, "rude words");
      assert.equal(kept.sender_id, driver.id);
      assert.equal(kept.erase_pending, true);
      // The other trip: blanked now.
      const blanked = (await t.messages(other.id))[0]!;
      assert.equal(blanked.kind, "deleted");
      assert.equal(blanked.body, null);
      assert.equal(blanked.erase_pending, false);

      // The passenger already sees it as deleted; staff still see the content.
      const seen = await call("GET", `/trips/${id}/messages`, passenger.token);
      const shown = seen.json.messages.find((m: { id: number }) => m.id === rude);
      assert.equal(shown.kind, "deleted");
      assert.equal(shown.body, null);
      const transcript = await call("GET", `/admin/trips/${id}/chat`, admin.token);
      const evidence = transcript.json.messages.find((m: { id: number }) => m.id === rude);
      assert.equal(evidence.body, "rude words");
      assert.equal(evidence.erasePending, true);

      // Moving the report to reviewing keeps it; resolving it blanks it.
      const incidentId = report.json.report.id;
      assert.equal((await call("PATCH", `/incidents/${incidentId}`, admin.token, { status: "reviewing" })).status, 200);
      assert.equal((await t.messages(id)).find((r) => r.id === rude)!.erase_pending, true);
      assert.equal((await call("PATCH", `/incidents/${incidentId}`, admin.token, { status: "resolved" })).status, 200);
    });
    const after = (await t.messages(id)).find((r) => r.sender_role === "driver")!;
    assert.deepEqual(
      { kind: after.kind, body: after.body, sender: after.sender_id, pending: after.erase_pending },
      { kind: "deleted", body: null, sender: null, pending: false },
    );
    assert.equal((await t.messages(id)).find((r) => r.sender_role === "passenger")!.body, "please stop");

    // The daily catch-up blanks a mark left with no open incident (a resolve
    // that raced the deletion), and leaves one with an open incident alone.
    const { blankPendingChatMessages } = await import("./chat-db");
    const late = await t.trip("completed", null);
    const lateDriver = await t.createDriver();
    await t.db.execute(t.sql`update trips set driver_id = ${lateDriver.id} where id = ${late.id}`);
    const insert = (tripId: number, body: string) => t.db.execute(t.sql`
      insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id, erase_pending_at)
      values (${tripId}, ${lateDriver.id}, ${lateDriver.id}, 'driver', 'text', ${body}, gen_random_uuid(), now())`);
    await insert(late.id, "left marked");
    const open = await t.trip("completed", null);
    await t.db.execute(t.sql`update trips set driver_id = ${lateDriver.id} where id = ${open.id}`);
    await insert(open.id, "still evidence");
    await t.db.execute(t.sql`
      insert into incident_reports (reporter_id, trip_id, type, severity, lat, lon, description)
      values (${open.passenger.id}, ${open.id}, 'chat_report', 'medium', ${PICKUP.lat}, ${PICKUP.lon}, 'test')`);
    assert.ok((await blankPendingChatMessages(t.db)) >= 1);
    assert.equal((await t.messages(late.id))[0]!.kind, "deleted");
    assert.equal((await t.messages(open.id))[0]!.body, "still evidence");
  } finally {
    await t.cleanup();
  }
});

test("erasing a deleted account's chat racing an incident resolve: every row ends blanked or marked (round 2)", { skip }, async () => {
  const t = await setup();
  try {
    const { eraseAccountChat, blankPendingChatMessages } = await import("./chat-db");
    for (let round = 0; round < 12; round++) {
      const driver = await t.createDriver();
      const { id, passenger } = await t.trip("completed", driver.id);
      await t.db.execute(t.sql`
        insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id)
        select ${id}, ${driver.id}, ${driver.id}, 'driver', 'text', 'evidence ' || g, gen_random_uuid()
          from generate_series(1, 20) g`);
      const { rows: [incident] } = await t.db.execute<{ id: number }>(t.sql`
        insert into incident_reports (reporter_id, trip_id, type, severity, lat, lon, description)
        values (${passenger.id}, ${id}, 'chat_report', 'medium', ${PICKUP.lat}, ${PICKUP.lon}, 'test') returning id`);
      // The erase and a resolve (with its blank step, as the incident route
      // does) run concurrently; the resolve's timing varies per round.
      await Promise.all([
        t.db.transaction((tx) => eraseAccountChat(tx, driver.id)),
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, round % 4));
          await t.db.transaction(async (tx) => {
            await tx.execute(t.sql`update incident_reports set status = 'resolved', resolved_at = now() where id = ${incident!.id}`);
            await blankPendingChatMessages(tx, id);
          });
        })(),
      ]);
      for (const row of await t.messages(id)) {
        assert.ok(
          row.kind === "deleted" ? row.body === null && row.sender_id === null && !row.erase_pending : row.erase_pending,
          `round ${round}: row ${row.id} is neither blanked nor marked (${row.kind}, pending ${row.erase_pending})`,
        );
      }
    }
  } finally {
    await t.cleanup();
  }
});

test("the 300-message cap is per sender: one side using it up doesn't silence the other (m9)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("in_progress", driver.id);
    await t.db.execute(t.sql`
      insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id, created_at)
      select ${id}, ${driver.id}, ${passenger.id}, 'passenger', 'text', 'x', gen_random_uuid(), now() - interval '5 minutes'
        from generate_series(1, 300)`);
    await withApi(async (call) => {
      const capped = await call("POST", `/trips/${id}/messages`, passenger.token, text("one more"));
      assert.equal(capped.status, 429);
      assert.equal(capped.json.code, "CHAT_TRIP_LIMIT");
      assert.equal(capped.json.retryAfter, null);
      assert.equal((await call("POST", `/trips/${id}/messages`, driver.token, text("I found your bag"))).status, 201);
    });
  } finally {
    await t.cleanup();
  }
});

test("reporting a received message creates one chat_report per message; admins read it audited, read-only", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const admin = await t.createUser("admin");
    const { id, passenger } = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      const sent = await call("POST", `/trips/${id}/messages`, driver.token, text("rude words"));
      const messageId = sent.json.message.id;
      const own = await call("POST", `/trips/${id}/messages/${messageId}/report`, driver.token);
      assert.equal(own.status, 409, "you can't report your own message");
      const first = await call("POST", `/trips/${id}/messages/${messageId}/report`, passenger.token);
      assert.equal(first.status, 201);
      assert.equal(first.json.report.type, "chat_report");
      assert.equal(first.json.report.severity, "medium");
      const again = await call("POST", `/trips/${id}/messages/${messageId}/report`, passenger.token);
      assert.equal(again.status, 200);
      assert.equal(again.json.report.id, first.json.report.id);

      assert.equal((await call("POST", `/trips/${id}/messages`, admin.token, text("admin here"))).status, 403);
      assert.equal((await call("GET", `/admin/trips/${id}/chat`, passenger.token)).status, 403);
      const view = await call("GET", `/admin/trips/${id}/chat`, admin.token);
      assert.equal(view.status, 200);
      assert.equal(view.json.messages.length, 1);
      assert.deepEqual(view.json.messages[0].reportIncidentIds, [first.json.report.id]);
    });
    const { rows } = await t.db.execute<{ action: string; metadata: { tripId: number } }>(
      t.sql`select action, metadata from audit_logs where actor_user_id = ${admin.id}`,
    );
    assert.deepEqual(rows, [{ action: "trip_chat.viewed", metadata: { tripId: id } }]);
  } finally {
    await t.cleanup();
  }
});

/** Reads SSE events from a fetch response body until `until` returns true or the timeout passes. */
async function readEvents(
  body: ReadableStream<Uint8Array>,
  until: (events: Array<{ event: string; id?: string; data: any }>) => boolean,
  timeoutMs = 8_000,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: Array<{ event: string; id?: string; data: any }> = [];
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (!until(events) && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), Math.max(0, deadline - Date.now())),
      ),
    ]);
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let split: number;
    while ((split = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const fields = Object.fromEntries(
        block
          .split("\n")
          .filter((line) => line && !line.startsWith(":") && line.includes(": "))
          .map((line) => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)]),
      );
      if (fields.event) events.push({ event: fields.event, id: fields.id, data: JSON.parse(fields.data ?? "null") });
    }
  }
  reader.releaseLock();
  return events;
}

test("the stream replays past Last-Event-ID, delivers live messages, marks presence and closes on cancel", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    const { default: app } = await import("../app");
    const { signTrackingTicket } = await import("./tokens");
    const { isChatPresent } = await import("./chat-realtime");
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/api`;
    const call: Call = async (method, path, token, body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await res.text();
      return { status: res.status, json: raw ? JSON.parse(raw) : null };
    };
    const controller = new AbortController();
    try {
      const m1 = (await call("POST", `/trips/${id}/messages`, passenger.token, text("first"))).json.message.id;
      const m2 = (await call("POST", `/trips/${id}/messages`, passenger.token, text("second"))).json.message.id;

      const tracking = await fetch(`${base}/trips/${id}/chat/stream?ticket=${await signTrackingTicket(driver.id, id)}`);
      assert.equal(tracking.status, 401, "a tracking ticket can't open the chat");
      await tracking.body?.cancel();

      const { ticket } = (await call("POST", `/trips/${id}/chat/ticket`, driver.token)).json;
      const stream = await fetch(`${base}/trips/${id}/chat/stream?ticket=${ticket}`, {
        headers: { "Last-Event-ID": String(m1) },
        signal: controller.signal,
      });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
      const body = stream.body!;

      const replay = await readEvents(body, (events) => events.some((e) => e.event === "read"));
      const replayed = replay.filter((e) => e.event === "message");
      assert.deepEqual(replayed.map((e) => Number(e.id)), [m2], "only messages past Last-Event-ID");
      assert.equal(replayed[0]!.data.body, "second");
      assert.equal(replayed[0]!.data.mine, false);
      assert.equal(replayed[0]!.data.clientMessageId, null, "the sender's key is not shown to the other side");

      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(await isChatPresent(id, driver.id), true, "an open stream marks the driver present");
      assert.equal(await isChatPresent(id, passenger.id), false);

      const m3 = (await call("POST", `/trips/${id}/messages`, passenger.token, text("third"))).json.message.id;
      const live = await readEvents(body, (events) => events.some((e) => e.event === "message"));
      assert.deepEqual(live.filter((e) => e.event === "message").map((e) => Number(e.id)), [m3]);

      // Release 2: a photo arrives live as a photo, with the line old apps show.
      const photo = await fetch(`${base}/trips/${id}/messages/photo?clientMessageId=${randomUUID()}`, {
        method: "POST",
        headers: { authorization: `Bearer ${passenger.token}`, "content-type": "image/jpeg" },
        body: new Uint8Array(testJpeg()),
      });
      assert.equal(photo.status, 201);
      const withPhoto = await readEvents(body, (events) => events.some((e) => e.event === "message"));
      const shown = withPhoto.find((e) => e.event === "message")!.data;
      assert.deepEqual(shown.photo, { width: 640, height: 480 });
      assert.equal(shown.kind, "text");
      assert.equal(shown.body, "Sent a photo. Update the app to see it.");

      const cancel = await call("POST", `/trips/${id}/cancel`, passenger.token, {
        reason: "driver_not_moving",
        clientRequestId: randomUUID(),
      });
      assert.equal(cancel.status, 200);
      const closing = await readEvents(body, (events) => events.some((e) => e.event === "closed"));
      const closed = closing.find((e) => e.event === "closed");
      assert.deepEqual(closed?.data, { reason: "cancelled", closesAt: null });
      assert.equal(closing.filter((e) => e.event === "message").length, 0, "nothing is sent twice");
    } finally {
      controller.abort();
      server.close();
    }
  } finally {
    await t.cleanup();
  }
});

test("a client that leaves while the stream is opening leaves no presence behind (I1); a closed chat answers 204 (m4)", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    const { default: app } = await import("../app");
    const { signChatTicket } = await import("./tokens");
    const { isChatPresent, resetChatMemoryState } = await import("./chat-realtime");
    resetChatMemoryState();
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const url = async () => `http://127.0.0.1:${port}/api/trips/${id}/chat/stream?ticket=${await signChatTicket(passenger.id, id)}`;
    try {
      // Abort at several points of the opening (ticket check, trip load,
      // subscribe, replay); none may leave the passenger marked present.
      for (const delayMs of [0, 1, 3, 6, 10, 20, 40]) {
        const controller = new AbortController();
        const opening = fetch(await url(), { signal: controller.signal }).then(
          (res) => res.body?.cancel(),
          () => undefined,
        );
        setTimeout(() => controller.abort(), delayMs);
        await opening;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      assert.equal(await isChatPresent(id, passenger.id), false, "no zombie stream holds presence");

      // Once the chat is closed the stream answers 204, which stops EventSource.
      await t.db.execute(
        t.sql`update trips set status = 'cancelled', cancelled_at = now(), cancelled_by_role = 'passenger' where id = ${id}`,
      );
      const closed = await fetch(await url());
      assert.equal(closed.status, 204);
    } finally {
      server.close();
    }
  } finally {
    await t.cleanup();
  }
});

test("the per-minute rate limit answers 429 with retryAfter", { skip }, async () => {
  const t = await setup();
  try {
    const driver = await t.createDriver();
    const { id, passenger } = await t.trip("accepted", driver.id);
    await withApi(async (call) => {
      for (let i = 0; i < 20; i++) {
        assert.equal((await call("POST", `/trips/${id}/messages`, passenger.token, text(`m${i}`))).status, 201);
      }
      const limited = await call("POST", `/trips/${id}/messages`, passenger.token, text("one more"));
      assert.equal(limited.status, 429);
      assert.equal(limited.json.code, "CHAT_RATE_LIMITED");
      assert.ok(limited.json.retryAfter >= 1 && limited.json.retryAfter <= 60);
      // The limit is per user: the driver can still answer.
      assert.equal((await call("POST", `/trips/${id}/messages`, driver.token, text("ok"))).status, 201);
    });
  } finally {
    await t.cleanup();
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { EXIF_GPS, segment, testJpeg } from "./jpeg-test-kit";
import { createTripKit, tripTestSkip as skip, type Account, type TripKit } from "./trip-test-kit";

/**
 * Release 2, contract 3.5: chat photos. Needs TEST_DATABASE_URL and REDIS_URL.
 */
let kit: TripKit;
let admin: Account;
const deletedAccounts: string[] = [];

before(async () => {
  if (skip) return;
  kit = await createTripKit({ lat: 18.12, lon: 121.02 });
  admin = await kit.createUser("admin");
});
after(async () => {
  if (skip) return;
  for (const userId of deletedAccounts) {
    await kit.db.execute(kit.sql`delete from account_deletion_requests where user_id = ${userId}`);
  }
  await kit.close();
});

const CLEAN = testJpeg();
const WITH_GPS = testJpeg({ before: [segment(0xe1, EXIF_GPS)] });
const OLD_APP_TEXT = "Sent a photo. Update the app to see it.";

type Answer = { status: number; json: any; headers: Headers; bytes: Buffer };

async function raw(method: string, path: string, token: string, body?: Buffer, contentType?: string): Promise<Answer> {
  const res = await kit.realFetch(`${kit.baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(contentType ? { "content-type": contentType } : {}) },
    body: body ? new Uint8Array(body) : undefined,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let json: any = null;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    // A picture.
  }
  return { status: res.status, json, headers: res.headers, bytes };
}

const send = (tripId: number, who: Account, photo: Buffer | undefined, clientMessageId: string = randomUUID(), contentType = "image/jpeg") =>
  raw("POST", `/trips/${tripId}/messages/photo?clientMessageId=${clientMessageId}`, who.token, photo, contentType);
const view = (tripId: number, messageId: number, who: Account) =>
  raw("GET", `/trips/${tripId}/messages/${messageId}/photo`, who.token);
const adminView = (tripId: number, messageId: number, who: Account) =>
  raw("GET", `/admin/trips/${tripId}/messages/${messageId}/photo`, who.token);

const messagesOf = (tripId: number) =>
  kit.rows(kit.sql`select m.id::int as id, m.kind, m.body, m.photo_width, m.photo_height, p.bytes
    from trip_messages m left join trip_message_photos p on p.message_id = m.id where m.trip_id = ${tripId} order by m.id`);
const storedPhotos = async (messageId: number) =>
  (await kit.rows(kit.sql`select 1 from trip_message_photos where message_id = ${messageId}`)).length;
const auditRows = () =>
  kit.rows(kit.sql`select metadata from audit_logs where action = 'trip_chat.photo_viewed' and actor_user_id = ${admin.id} order by id`);

/** An accepted ride with one photo from the driver. */
async function rideWithPhoto() {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const sent = await send(id, driver, CLEAN);
  assert.equal(sent.status, 201, JSON.stringify(sent.json));
  return { id, passenger, driver, messageId: sent.json.message.id as number };
}

async function deleteAccount(user: Account) {
  deletedAccounts.push(user.id);
  const [request] = await kit.rows<{ id: string }>(kit.sql`insert into account_deletion_requests (user_id) values (${user.id}) returning id`);
  const done = await kit.call("PATCH", `/account-deletion/requests/${request!.id}`, admin.token, {
    action: "complete",
    confirmDeletion: true,
    retentionReason: "Trip records are kept for fare and safety audits.",
    retentionUntil: new Date(Date.now() + 86_400_000 * 365).toISOString(),
  });
  assert.equal(done.status, 200, done.text);
}

const report = async (tripId: number, messageId: number, reporter: Account): Promise<number> => {
  const res = await kit.call("POST", `/trips/${tripId}/messages/${messageId}/report`, reporter.token);
  assert.equal(res.status, 201, res.text);
  return res.json.report.id;
};

test("a photo is cleaned, stored once and shown to old apps as text; the push says so", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const phone = await kit.registerPhone(passenger);
  const cid = randomUUID();
  const first = await send(id, driver, WITH_GPS, cid);
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(first.json.idempotentReplay, false);
  const { message } = first.json;
  assert.equal(message.kind, "text");
  assert.equal(message.body, OLD_APP_TEXT);
  assert.deepEqual(message.photo, { width: 640, height: 480 });
  assert.equal(message.mine, true);
  assert.equal(message.clientMessageId, cid);

  // A lost reply: the same photo again is a replay, and only one is stored.
  const again = await send(id, driver, WITH_GPS, cid.toUpperCase());
  assert.equal(again.status, 200);
  assert.equal(again.json.idempotentReplay, true);
  assert.equal(again.json.message.id, message.id);
  const both = randomUUID();
  const pair = await Promise.all([send(id, passenger, CLEAN, both), send(id, passenger, CLEAN, both)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);

  const stored = await messagesOf(id);
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[0].bytes, CLEAN, "the GPS position is not in the stored bytes");

  // Both apps read it in the ordinary list, next to ordinary text.
  await kit.call("POST", `/trips/${id}/messages`, passenger.token, { clientMessageId: randomUUID(), kind: "text", body: "Nice" });
  const list = await kit.call("GET", `/trips/${id}/messages`, passenger.token);
  assert.equal(list.json.photosAllowed, true);
  assert.deepEqual(list.json.messages.map((m: any) => m.photo), [{ width: 640, height: 480 }, { width: 640, height: 480 }, null]);
  assert.equal(list.json.messages[0].kind, "text");
  assert.equal(list.json.messages[0].clientMessageId, null, "not the other side's key");

  const push = await kit.waitFor(() => kit.pushes.find((p) => p.to === phone && p.data.type === "trip_chat"), "the photo push");
  assert.equal(push.title, "New message from your driver");
  assert.equal(push.body, "Sent a photo");
});

test("only the two riders open a photo, never cached; a text, another trip and an unknown id are not found", { skip }, async () => {
  const { id, passenger, driver, messageId } = await rideWithPhoto();
  for (const who of [passenger, driver]) {
    const res = await view(id, messageId, who);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-disposition"), "inline");
    assert.deepEqual(res.bytes, CLEAN);
    // The apps ask with HEAD why a picture did not load.
    const asked = await raw("HEAD", `/trips/${id}/messages/${messageId}/photo`, who.token);
    assert.equal(asked.status, 200);
    assert.equal(asked.bytes.length, 0);
    assert.equal((await raw("HEAD", `/trips/${id}/messages/2000000000/photo`, who.token)).status, 404);
  }
  const stranger = await kit.createUser("passenger");
  const otherDriver = await kit.createDriver();
  for (const who of [stranger, otherDriver, admin]) {
    assert.equal((await view(id, messageId, who)).status, 403);
    assert.equal((await send(id, who, CLEAN)).status, 403);
  }
  const { json } = await kit.call("POST", `/trips/${id}/messages`, passenger.token, { clientMessageId: randomUUID(), kind: "text", body: "Hi" });
  const other = await kit.createTrip("completed", otherDriver, passenger);
  for (const res of [
    await view(id, json.message.id, passenger),
    await view(other.id, messageId, passenger),
    await view(id, 2_000_000_000, passenger),
  ]) {
    assert.equal(res.status, 404);
    assert.equal(res.json.code, "PHOTO_NOT_FOUND");
  }
  assert.equal((await raw("GET", `/trips/${id}/messages/abc/photo`, passenger.token)).status, 400);

  // The ride moves to another driver: the first one is out, the new one sees only their own part.
  await kit.db.execute(kit.sql`update trips set driver_id = ${otherDriver.id} where id = ${id}`);
  assert.equal((await view(id, messageId, driver)).status, 403);
  assert.equal((await view(id, messageId, otherDriver)).status, 404);
  assert.equal((await view(id, messageId, passenger)).status, 200);
});

test("a photo that is too big, of another type or unreadable gets its own answer and is not stored", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const cases: [string, Answer, number, string, string][] = [
    ["over 1 MB", await send(id, passenger, Buffer.concat([CLEAN, Buffer.alloc(1_100_000)])), 413, "PHOTO_TOO_LARGE", "This photo is too big. Choose another photo."],
    ["over 600 KB after cleaning", await send(id, passenger, testJpeg({ scans: [Buffer.alloc(700_000, 1)] })), 413, "PHOTO_TOO_LARGE", "This photo is too big. Choose another photo."],
    ["over 2048 pixels", await send(id, passenger, testJpeg({ width: 4000 })), 413, "PHOTO_TOO_LARGE", "This photo is too big. Choose another photo."],
    ["a renamed PNG", await send(id, passenger, Buffer.from("\x89PNG\r\n\x1a\n0000", "latin1")), 415, "PHOTO_TYPE_UNSUPPORTED", "Only photos can be sent."],
    ["another content type", await send(id, passenger, CLEAN, undefined, "image/png"), 415, "PHOTO_TYPE_UNSUPPORTED", "Only photos can be sent."],
    ["JSON", await send(id, passenger, Buffer.from("{}"), undefined, "application/json"), 415, "PHOTO_TYPE_UNSUPPORTED", "Only photos can be sent."],
    ["cut off", await send(id, passenger, CLEAN.subarray(0, CLEAN.length - 6)), 400, "PHOTO_INVALID", "This photo could not be read. Choose another photo."],
    ["no body", await send(id, passenger, undefined), 400, "PHOTO_INVALID", "This photo could not be read. Choose another photo."],
  ];
  for (const [what, res, status, code, error] of cases) {
    assert.equal(res.status, status, what);
    assert.deepEqual(res.json, { error, code }, what);
  }
  assert.equal((await raw("POST", `/trips/${id}/messages/photo`, passenger.token, CLEAN, "image/jpeg")).status, 400, "no clientMessageId");
  assert.equal((await send(id, passenger, CLEAN, "not-a-uuid")).status, 400);
  assert.equal((await send(2_000_000_000, passenger, CLEAN)).status, 404);
  assert.equal((await messagesOf(id)).length, 0);
});

test("photos open and close with the chat; a replay is still answered after it closed", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const cid = randomUUID();
  assert.equal((await send(id, passenger, CLEAN, cid)).status, 201);
  await kit.db.execute(kit.sql`update trips set status = 'cancelled', cancelled_at = now(), cancelled_by_role = 'passenger' where id = ${id}`);
  const closed = await send(id, passenger, CLEAN);
  assert.equal(closed.status, 409);
  assert.equal(closed.json.code, "CHAT_CLOSED");
  assert.equal(closed.json.reason, "cancelled");
  assert.equal((await send(id, passenger, CLEAN, cid)).status, 200);
  assert.equal((await messagesOf(id)).length, 1);

  const waiting = await kit.createTrip("requested", null);
  const early = await send(waiting.id, waiting.passenger, CLEAN);
  assert.equal(early.status, 409);
  assert.equal(early.json.reason, "not_started");
});

test("the 21st photo of one sender is refused; the other side and text go on; photos count as messages", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  const seed = (count: number, age: string) =>
    kit.db.execute(kit.sql`insert into trip_messages (trip_id, driver_id, sender_id, sender_role, kind, body, client_message_id, photo_width, photo_height, created_at)
      select ${id}, ${driver.id}, ${passenger.id}, 'passenger', 'text', ${OLD_APP_TEXT}, gen_random_uuid(), 640, 480, now() - ${age}::interval
        from generate_series(1, ${count}::int)`);
  await seed(19, "5 minutes");
  assert.equal((await send(id, passenger, CLEAN)).status, 201, "the 20th");
  const over = await send(id, passenger, CLEAN);
  assert.equal(over.status, 429);
  assert.equal(over.json.code, "CHAT_PHOTO_LIMIT");
  assert.equal(over.json.error, "You have sent the most photos for this trip.");
  assert.equal((await send(id, driver, CLEAN)).status, 201);
  const sendText = () => kit.call("POST", `/trips/${id}/messages`, passenger.token, { clientMessageId: randomUUID(), kind: "text", body: "Hi" });
  assert.equal((await sendText()).status, 201);

  // Twenty in the last minute, photos among them: the ordinary limit answers.
  await seed(18, "10 seconds");
  const fast = await sendText();
  assert.equal(fast.status, 429);
  assert.equal(fast.json.code, "CHAT_RATE_LIMITED");
});

test("20 uploads a minute per account: the next one gets the chat's own 429 answer", { skip }, async () => {
  const driver = await kit.createDriver();
  const { id, passenger } = await kit.createTrip("accepted", driver);
  for (let i = 0; i < 20; i += 1) assert.equal((await send(id, passenger, undefined)).status, 400);
  const blocked = await send(id, passenger, CLEAN);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.code, "CHAT_RATE_LIMITED");
  assert.ok(blocked.json.retryAfter >= 1);
  assert.equal((await send(id, driver, CLEAN)).status, 201);
});

test("each staff view writes one audit row; the transcript never carries the picture; other roles are refused", { skip }, async () => {
  const { id, passenger, driver, messageId } = await rideWithPhoto();
  const before = (await auditRows()).length;
  const transcript = await kit.call("GET", `/admin/trips/${id}/chat`, admin.token);
  assert.deepEqual(transcript.json.messages[0].photo, { width: 640, height: 480 });
  assert.ok(!("bytes" in transcript.json.messages[0]));
  assert.equal((await auditRows()).length, before, "reading the transcript is not a photo view");

  for (let i = 1; i <= 2; i += 1) {
    const res = await adminView(id, messageId, admin);
    assert.equal(res.status, 200);
    assert.deepEqual(res.bytes, CLEAN);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const rows = await auditRows();
    assert.equal(rows.length, before + i);
    assert.deepEqual(rows.at(-1)!.metadata, { tripId: id, messageId });
  }
  const town = await kit.createUser("passenger");
  await kit.db.execute(kit.sql`update users set role = 'municipal_admin', municipality = 'Luna' where id = ${town.id}`);
  assert.equal((await adminView(id, messageId, town)).status, 403, "a municipal admin");
  assert.equal((await view(id, messageId, town)).status, 403);
  for (const who of [passenger, driver]) assert.equal((await adminView(id, messageId, who)).status, 403);
  const none = await adminView(id, 2_000_000_000, admin);
  assert.equal(none.status, 404);
  assert.equal(none.json.code, "PHOTO_NOT_FOUND");
  assert.equal((await adminView(2_000_000_000, messageId, admin)).status, 404);
  const otherRide = await rideWithPhoto();
  assert.equal((await adminView(otherRide.id, messageId, admin)).status, 404, "a photo of another trip");
  assert.equal((await auditRows()).length, before + 2, "nothing was seen, so nothing is audited");
});

test("deleting the account removes the photo at once", { skip }, async () => {
  const { id, passenger, driver, messageId } = await rideWithPhoto();
  const kept = await send(id, passenger, CLEAN);
  await kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() - interval '2 hours' where id = ${id}`);
  await deleteAccount(driver);
  const [row] = await messagesOf(id);
  assert.deepEqual(
    { kind: row.kind, body: row.body, width: row.photo_width, height: row.photo_height, bytes: row.bytes },
    { kind: "deleted", body: null, width: null, height: null, bytes: null },
  );
  assert.equal(await storedPhotos(messageId), 0);
  const gone = await view(id, messageId, passenger);
  assert.equal(gone.status, 404);
  assert.equal(gone.json.code, "PHOTO_NOT_FOUND");
  assert.equal((await view(id, kept.json.message.id, passenger)).status, 200, "the other side's photo stays");
});

test("an open incident keeps the photo for staff only; resolving it deletes the photo", { skip }, async () => {
  const { id, passenger, driver, messageId } = await rideWithPhoto();
  const incidentId = await report(id, messageId, passenger);
  await kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() - interval '2 hours' where id = ${id}`);
  await deleteAccount(driver);

  assert.equal(await storedPhotos(messageId), 1);
  const list = await kit.call("GET", `/trips/${id}/messages`, passenger.token);
  assert.equal(list.json.messages[0].kind, "deleted");
  assert.equal(list.json.messages[0].photo, null);
  assert.equal((await view(id, messageId, passenger)).status, 404);
  const transcript = await kit.call("GET", `/admin/trips/${id}/chat`, admin.token);
  assert.deepEqual(transcript.json.messages[0].photo, { width: 640, height: 480 });
  assert.equal((await adminView(id, messageId, admin)).status, 200);

  assert.equal((await kit.call("PATCH", `/incidents/${incidentId}`, admin.token, { status: "resolved" })).status, 200);
  assert.equal(await storedPhotos(messageId), 0);
  assert.equal((await messagesOf(id))[0].photo_width, null);
  assert.equal((await adminView(id, messageId, admin)).status, 404);
});

test("photos go with the chat after 90 days, and stay while an incident is open", { skip }, async () => {
  const old = await rideWithPhoto();
  const recent = await rideWithPhoto();
  const reported = await rideWithPhoto();
  await report(reported.id, reported.messageId, reported.passenger);
  const end = (id: number, days: number) =>
    kit.db.execute(kit.sql`update trips set status = 'completed', completed_at = now() - make_interval(days => ${days}) where id = ${id}`);
  await end(old.id, 91);
  await end(recent.id, 89);
  await end(reported.id, 91);
  const { purgeExpiredTripChats } = await import("./chat-db");
  await purgeExpiredTripChats();
  assert.equal(await storedPhotos(old.messageId), 0);
  assert.equal(await storedPhotos(recent.messageId), 1);
  assert.equal(await storedPhotos(reported.messageId), 1);
});

test("a message removed by an older server hides its photo at once, and the daily run deletes it", { skip }, async () => {
  const { id, passenger, messageId } = await rideWithPhoto();
  const other = await rideWithPhoto();
  // What the old server writes: it does not know the photo columns.
  await kit.db.execute(kit.sql`update trip_messages set kind = 'deleted', body = null, sender_id = null where id = ${messageId}`);
  const list = await kit.call("GET", `/trips/${id}/messages`, passenger.token);
  assert.equal(list.json.messages[0].photo, null);
  assert.equal((await view(id, messageId, passenger)).status, 404);
  assert.equal((await adminView(id, messageId, admin)).status, 404);
  const { deletePhotosOfDeletedMessages } = await import("./chat-db");
  assert.ok((await deletePhotosOfDeletedMessages()) >= 1);
  assert.equal(await storedPhotos(messageId), 0);
  assert.equal((await messagesOf(id))[0].photo_width, null);
  assert.equal(await storedPhotos(other.messageId), 1);
});

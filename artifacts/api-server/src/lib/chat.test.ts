import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  APAYAO_BBOX,
  CHAT_AFTER_COMPLETION_MS,
  CHAT_BODY_MAX_CHARS,
  CHAT_MAX_PER_SENDER_PER_TRIP,
  CHAT_PUSH_COALESCE_MS,
  CHAT_RATE_PER_MINUTE,
  DRIVER_QUICK_REPLIES,
  PASSENGER_QUICK_REPLIES,
  QUICK_REPLY_CODES,
  SHARE_LOCATION_CODE,
  chatAccess,
  CHAT_PHOTO_BODY,
  chatPushContent,
  chatRateDecision,
  chatWindow,
  clampReadPointer,
  coalesceAllows,
  createChatDrainer,
  insideApayao,
  mergeChatBatch,
  messageVisibleTo,
  normalizeChatText,
  parseChatPage,
  prepareChatMessage,
  pushDecision,
  quickReplyText,
  resolveStreamCursor,
} from "./chat";
import { CHAT_OPEN, TRIP_STATUSES } from "./trip-status";

const now = new Date("2026-12-15T08:00:00.000Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

// --- Text normalization -------------------------------------------------------

test("text is NFC-normalized and trimmed", () => {
  // "e" + combining acute -> precomposed é
  assert.deepEqual(normalizeChatText("  Café po  "), { ok: true, text: "Café po" });
});

test("control characters are stripped except the newline", () => {
  assert.deepEqual(normalizeChatText("a\u0000b\u0007c\u001bd\u007fe\u0085f\tg\nh"), { ok: true, text: "abcdefg\nh" });
  // CR and CRLF become a newline rather than vanishing.
  assert.deepEqual(normalizeChatText("one\r\ntwo\rthree"), { ok: true, text: "one\ntwo\nthree" });
});

test("bidi overrides are stripped so a message can't spoof its direction", () => {
  assert.deepEqual(normalizeChatText("pay ‮gnp.exe"), { ok: true, text: "pay gnp.exe" });
});

test("runs of more than 2 newlines collapse to 2", () => {
  assert.deepEqual(normalizeChatText("a\n\nb"), { ok: true, text: "a\n\nb" });
  assert.deepEqual(normalizeChatText("a\n\n\n\n\nb"), { ok: true, text: "a\n\nb" });
  // Lines holding only spaces count as blank lines.
  assert.deepEqual(normalizeChatText("a\n \n\t\n  \nb"), { ok: true, text: "a\n\nb" });
});

test("empty, whitespace-only and invisible-only text is rejected", () => {
  for (const raw of ["", "   ", "\n\n", "​​", "‍﻿ ⁠", "­", "ㅤ", "\u0000\u0001"]) {
    assert.deepEqual(normalizeChatText(raw), { ok: false, code: "EMPTY_MESSAGE" }, JSON.stringify(raw));
  }
});

test("a visible character among invisible ones keeps the text", () => {
  assert.deepEqual(normalizeChatText("​ok​"), { ok: true, text: "​ok​" });
});

test("the body is 1–500 characters after normalization, counted in code points", () => {
  assert.equal(CHAT_BODY_MAX_CHARS, 500);
  assert.deepEqual(normalizeChatText("x".repeat(500)), { ok: true, text: "x".repeat(500) });
  assert.deepEqual(normalizeChatText(`  ${"x".repeat(500)}  `), { ok: true, text: "x".repeat(500) });
  assert.deepEqual(normalizeChatText("x".repeat(501)), { ok: false, code: "MESSAGE_TOO_LONG" });
  // 500 emoji are 1000 UTF-16 units but 500 characters (Postgres char_length).
  const emoji = "\u{1F697}".repeat(500);
  assert.deepEqual(normalizeChatText(emoji), { ok: true, text: emoji });
  assert.deepEqual(normalizeChatText(emoji + "\u{1F697}"), { ok: false, code: "MESSAGE_TOO_LONG" });
});

test("phone numbers and links are not filtered", () => {
  const text = "Call 0917 123 4567 or see https://example.com/pin";
  assert.deepEqual(normalizeChatText(text), { ok: true, text });
});

// --- Send window --------------------------------------------------------------

test("CHAT_OPEN is accepted, arrived and in_progress", () => {
  assert.deepEqual([...CHAT_OPEN].sort(), ["accepted", "arrived", "in_progress"]);
});

test("the chat is open in accepted, arrived and in_progress, with no close time", () => {
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.deepEqual(chatWindow({ status, completedAt: null }, now), { open: true, closesAt: null }, status);
  }
});

test("there is no chat at the offer stage", () => {
  for (const status of ["requested", "matched", "completing"]) {
    assert.deepEqual(chatWindow({ status, completedAt: null }, now), { open: false, reason: "not_started", closesAt: null }, status);
  }
});

test("a cancelled trip's chat is read-only", () => {
  assert.deepEqual(chatWindow({ status: "cancelled", completedAt: null }, now), { open: false, reason: "cancelled", closesAt: null });
});

test("a completed trip's chat stays open for exactly 30 minutes", () => {
  assert.equal(CHAT_AFTER_COMPLETION_MS, 30 * 60_000);
  const completedAt = minutesAgo(10);
  const closesAt = new Date(completedAt.getTime() + CHAT_AFTER_COMPLETION_MS);
  assert.deepEqual(chatWindow({ status: "completed", completedAt }, now), { open: true, closesAt });
  // One millisecond before the boundary: open.
  const justInside = new Date(now.getTime() - CHAT_AFTER_COMPLETION_MS + 1);
  assert.equal(chatWindow({ status: "completed", completedAt: justInside }, now).open, true);
  // At the boundary: closed.
  const atBoundary = new Date(now.getTime() - CHAT_AFTER_COMPLETION_MS);
  assert.deepEqual(chatWindow({ status: "completed", completedAt: atBoundary }, now), {
    open: false,
    reason: "expired",
    closesAt: now,
  });
  assert.equal(chatWindow({ status: "completed", completedAt: minutesAgo(31) }, now).open, false);
});

test("a completed trip without completed_at is closed (never open-ended)", () => {
  assert.deepEqual(chatWindow({ status: "completed", completedAt: null }, now), { open: false, reason: "expired", closesAt: null });
});

test("every trip status has a defined window", () => {
  for (const status of TRIP_STATUSES) {
    const window = chatWindow({ status, completedAt: minutesAgo(1) }, now);
    assert.equal(typeof window.open, "boolean", status);
  }
  assert.equal(chatWindow({ status: "nonsense", completedAt: null }, now).open, false);
});

// --- Participants and visibility -----------------------------------------------

const trip = { passengerId: "p1", driverId: "d2", driverMunicipality: "Luna" };
const user = (userId: string, role: string, adminScope: Parameters<typeof chatAccess>[1]["adminScope"] = null) => ({
  userId,
  role,
  adminScope,
});

test("the passenger and the assigned driver are participants", () => {
  assert.deepEqual(chatAccess(trip, user("p1", "passenger")), { kind: "passenger" });
  assert.deepEqual(chatAccess(trip, user("d2", "driver")), { kind: "driver" });
});

test("the old driver after a rematch is refused with 403", () => {
  assert.deepEqual(chatAccess(trip, user("d1", "driver")), { kind: "forbidden" });
  // Back to requested: no driver at all.
  assert.deepEqual(chatAccess({ ...trip, driverId: null }, user("d2", "driver")), { kind: "forbidden" });
});

test("a stranger is refused", () => {
  assert.deepEqual(chatAccess(trip, user("x", "passenger")), { kind: "forbidden" });
});

test("provincial admins read any trip chat", () => {
  assert.deepEqual(chatAccess(trip, user("a", "admin", { kind: "province" })), { kind: "admin" });
  assert.deepEqual(chatAccess({ ...trip, driverMunicipality: null }, user("s", "superadmin", { kind: "province" })), {
    kind: "admin",
  });
});

test("a municipal admin reads only trips whose driver is in their municipality; anything else is 404", () => {
  const scope = { kind: "municipality" as const, municipality: "Luna" };
  assert.deepEqual(chatAccess(trip, user("m", "municipal_admin", scope)), { kind: "admin" });
  assert.deepEqual(chatAccess({ ...trip, driverMunicipality: "Flora" }, user("m", "municipal_admin", scope)), {
    kind: "not_found",
  });
  assert.deepEqual(chatAccess({ ...trip, driverMunicipality: null }, user("m", "municipal_admin", scope)), {
    kind: "not_found",
  });
  assert.deepEqual(chatAccess({ ...trip, driverId: null, driverMunicipality: null }, user("m", "municipal_admin", scope)), {
    kind: "not_found",
  });
});

test("an admin role without a resolved scope gets no access", () => {
  assert.deepEqual(chatAccess(trip, user("a", "admin", null)), { kind: "forbidden" });
});

test("a driver sees only messages of their own assignment; the passenger and admins see all", () => {
  assert.equal(messageVisibleTo({ kind: "driver" }, "d2", "d2"), true);
  assert.equal(messageVisibleTo({ kind: "driver" }, "d1", "d2"), false);
  assert.equal(messageVisibleTo({ kind: "passenger" }, "d1", "p1"), true);
  assert.equal(messageVisibleTo({ kind: "admin" }, "d1", "a"), true);
});

// --- Quick replies ------------------------------------------------------------

test("the quick-reply lists are exactly the specified codes and texts", () => {
  assert.deepEqual(DRIVER_QUICK_REPLIES, {
    on_my_way: "I'm on my way",
    arrived: "I've arrived at the pickup",
    running_late: "Running about 5 minutes late",
    wait_at_road: "Please wait by the main road",
    cant_find_you: "I can't find you — where exactly are you?",
  });
  assert.deepEqual(PASSENGER_QUICK_REPLIES, {
    coming_out: "I'm coming out now",
    at_pickup: "I'm at the pickup point",
    wait_2_min: "Please wait 2 minutes",
    where_are_you: "Where are you?",
  });
  assert.equal(SHARE_LOCATION_CODE, "share_location");
});

test("a quick-reply code renders only for its own sender role", () => {
  assert.equal(quickReplyText("driver", "on_my_way"), "I'm on my way");
  assert.equal(quickReplyText("passenger", "coming_out"), "I'm coming out now");
  assert.equal(quickReplyText("passenger", "on_my_way"), null);
  assert.equal(quickReplyText("driver", "coming_out"), null);
  // share_location is a location message, never a text quick reply.
  assert.equal(quickReplyText("passenger", "share_location"), null);
  assert.equal(quickReplyText("driver", "toString"), null);
  assert.equal(quickReplyText("driver", "__proto__"), null);
});

const migration = () => {
  const dir = new URL("../../../../lib/db/drizzle/", import.meta.url);
  return readFileSync(new URL("0014_trip_chat.sql", dir), "utf8");
};

test("the DB quick-reply check lists exactly QUICK_REPLY_CODES", () => {
  const line = migration().split("\n").find((l) => l.includes("trip_messages_quick_reply_check"));
  assert.ok(line);
  const match = /quick_reply_code" in \(([^)]*)\)/.exec(line!);
  assert.ok(match, "no in (...) list");
  const codes = match![1]!.split(",").map((s) => s.trim().replace(/'/g, "")).sort();
  assert.deepEqual(codes, [...QUICK_REPLY_CODES].sort());
  assert.deepEqual([...QUICK_REPLY_CODES].sort(), [...Object.keys(DRIVER_QUICK_REPLIES), ...Object.keys(PASSENGER_QUICK_REPLIES)].sort());
});

const CID = "3f2a9c1e-8b7d-4e6f-9a01-23456789abcd";

test("a quick reply is stored with its code and the text rendered for the sender's role", () => {
  assert.deepEqual(prepareChatMessage({ clientMessageId: CID, kind: "quick_reply", quickReplyCode: "on_my_way", body: "ignored" }, "driver"), {
    ok: true,
    message: { clientMessageId: CID, kind: "quick_reply", body: "I'm on my way", quickReplyCode: "on_my_way", lat: null, lon: null },
  });
  for (const [code, role] of [
    ["on_my_way", "passenger"],
    ["coming_out", "driver"],
    ["share_location", "passenger"],
    ["nope", "driver"],
    [undefined, "driver"],
  ] as const) {
    const result = prepareChatMessage({ clientMessageId: CID, kind: "quick_reply", quickReplyCode: code }, role);
    assert.deepEqual(result, { ok: false, error: "Unknown quick reply", code: "INVALID_QUICK_REPLY" }, `${code} as ${role}`);
  }
});

test("share_location sends a passenger location inside Apayao; drivers can't", () => {
  assert.deepEqual(prepareChatMessage({ clientMessageId: CID, kind: "location", lat: 18.2, lon: 121.1 }, "passenger"), {
    ok: true,
    message: { clientMessageId: CID, kind: "location", body: null, quickReplyCode: null, lat: 18.2, lon: 121.1 },
  });
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "location", lat: 14.6, lon: 121.0 }, "passenger") as { code: string }).code, "LOCATION_OUT_OF_AREA");
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "location" }, "passenger") as { code: string }).code, "LOCATION_OUT_OF_AREA");
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "location", lat: 18.2, lon: 121.1 }, "driver") as { code: string }).code, "LOCATION_NOT_ALLOWED");
});

test("a text body is normalized; bad ids, kinds and bodies are 400", () => {
  assert.deepEqual(prepareChatMessage({ clientMessageId: CID.toUpperCase(), kind: "text", body: "  hi\n\n\n\nthere " }, "passenger"), {
    ok: true,
    message: { clientMessageId: CID, kind: "text", body: "hi\n\nthere", quickReplyCode: null, lat: null, lon: null },
  });
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "text", body: "​" }, "passenger") as { code: string }).code, "EMPTY_MESSAGE");
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "text" }, "passenger") as { code: string }).code, "EMPTY_MESSAGE");
  assert.equal((prepareChatMessage({ clientMessageId: CID, kind: "text", body: "x".repeat(501) }, "passenger") as { code: string }).code, "MESSAGE_TOO_LONG");
  for (const bad of [
    { clientMessageId: "not-a-uuid", kind: "text", body: "hi" },
    { clientMessageId: CID, kind: "deleted" },
    { clientMessageId: CID, kind: "text", body: 42 },
    null,
  ]) {
    assert.equal((prepareChatMessage(bad, "passenger") as { code: string }).code, "INVALID_MESSAGE", JSON.stringify(bad));
  }
});

// --- Location bounding box ----------------------------------------------------

test("the Apayao bounding box is 120.70,17.50,121.80,18.70", () => {
  assert.deepEqual(APAYAO_BBOX, { minLon: 120.7, minLat: 17.5, maxLon: 121.8, maxLat: 18.7 });
  const line = migration().split("\n").find((l) => l.includes("trip_messages_location_check"));
  assert.ok(line);
  assert.match(line!, /between 17\.5 and 18\.7/);
  assert.match(line!, /between 120\.7 and 121\.8/);
});

test("a location must lie inside the box, edges included", () => {
  assert.equal(insideApayao(18.2, 121.1), true);
  assert.equal(insideApayao(17.5, 120.7), true);
  assert.equal(insideApayao(18.7, 121.8), true);
  assert.equal(insideApayao(17.49, 121.1), false);
  assert.equal(insideApayao(18.71, 121.1), false);
  assert.equal(insideApayao(18.2, 120.69), false);
  assert.equal(insideApayao(18.2, 121.81), false);
  // lat/lon swapped is outside.
  assert.equal(insideApayao(121.1, 18.2), false);
  assert.equal(insideApayao(Number.NaN, 121.1), false);
  assert.equal(insideApayao(18.2, Number.POSITIVE_INFINITY), false);
});

// --- Rate limits --------------------------------------------------------------

const secondsAgo = (s: number) => new Date(now.getTime() - s * 1000);

test("20 messages a minute per user per trip, then 429 with retryAfter", () => {
  assert.equal(CHAT_RATE_PER_MINUTE, 20);
  const nineteen = Array.from({ length: 19 }, (_, i) => secondsAgo(50 - i));
  assert.deepEqual(chatRateDecision({ recentSendTimes: nineteen, sentInTrip: 19, now }), { ok: true });
  const twenty = Array.from({ length: 20 }, (_, i) => secondsAgo(50 - i));
  // The oldest of the 20 was 50 s ago, so it leaves the window in 10 s.
  assert.deepEqual(chatRateDecision({ recentSendTimes: twenty, sentInTrip: 20, now }), {
    ok: false,
    code: "CHAT_RATE_LIMITED",
    retryAfter: 10,
  });
});

test("sends older than a minute don't count, and retryAfter is at least 1 s and rounded up", () => {
  const old = Array.from({ length: 30 }, () => secondsAgo(61));
  assert.deepEqual(chatRateDecision({ recentSendTimes: old, sentInTrip: 30, now }), { ok: true });
  const edge = [new Date(now.getTime() - 59_999), ...Array.from({ length: 19 }, () => secondsAgo(1))];
  assert.deepEqual(chatRateDecision({ recentSendTimes: edge, sentInTrip: 20, now }), {
    ok: false,
    code: "CHAT_RATE_LIMITED",
    retryAfter: 1,
  });
  const fractional = [new Date(now.getTime() - 50_500), ...Array.from({ length: 19 }, () => secondsAgo(1))];
  assert.equal((chatRateDecision({ recentSendTimes: fractional, sentInTrip: 20, now }) as { retryAfter: number }).retryAfter, 10);
});

test("the order of send times does not matter", () => {
  const times = Array.from({ length: 20 }, (_, i) => secondsAgo(30 + i)).reverse();
  const shuffled = [...times.slice(10), ...times.slice(0, 10)];
  // Oldest is 49 s ago -> 11 s.
  assert.deepEqual(chatRateDecision({ recentSendTimes: shuffled, sentInTrip: 20, now }), {
    ok: false,
    code: "CHAT_RATE_LIMITED",
    retryAfter: 11,
  });
});

test("300 messages per sender per trip, then 429 with no retry", () => {
  assert.equal(CHAT_MAX_PER_SENDER_PER_TRIP, 300);
  assert.deepEqual(chatRateDecision({ recentSendTimes: [], sentInTrip: 299, now }), { ok: true });
  assert.deepEqual(chatRateDecision({ recentSendTimes: [], sentInTrip: 300, now }), {
    ok: false,
    code: "CHAT_TRIP_LIMIT",
    retryAfter: null,
  });
});

// --- Push --------------------------------------------------------------------

test("push only while the chat is open and the recipient has no live stream, at most one per 20 s", () => {
  assert.equal(pushDecision({ chatOpen: false, recipientPresent: false }), "skip_closed");
  assert.equal(pushDecision({ chatOpen: true, recipientPresent: true }), "skip_present");
  assert.equal(pushDecision({ chatOpen: true, recipientPresent: false }), "push");
});

test("coalescing allows one push per recipient per trip every 20 s", () => {
  assert.equal(CHAT_PUSH_COALESCE_MS, 20_000);
  const t = now.getTime();
  assert.equal(coalesceAllows(null, t), true);
  assert.equal(coalesceAllows(t - 19_999, t), false);
  assert.equal(coalesceAllows(t - 20_000, t), true);
  assert.equal(coalesceAllows(t, t), false);
  // A last push stamped in the future (another instance's clock) never unlocks early.
  assert.equal(coalesceAllows(t + 5_000, t), false);
});

test("push text: the sender's role in the title, then the first 80 characters, the quick-reply text or 'Shared a location'", () => {
  assert.deepEqual(chatPushContent("driver", { kind: "text", body: "Nandito na po ako" }), {
    title: "New message from your driver",
    body: "Nandito na po ako",
  });
  assert.deepEqual(chatPushContent("passenger", { kind: "quick_reply", body: "I'm coming out now" }), {
    title: "New message from your passenger",
    body: "I'm coming out now",
  });
  assert.deepEqual(chatPushContent("passenger", { kind: "location", body: null }), {
    title: "New message from your passenger",
    body: "Shared a location",
  });
  assert.deepEqual(chatPushContent("driver", { kind: "text", body: CHAT_PHOTO_BODY, photoWidth: 1280 }), {
    title: "New message from your driver",
    body: "Sent a photo",
  });
  const long = "\u{1F697}".repeat(100);
  assert.equal(chatPushContent("driver", { kind: "text", body: long }).body, "\u{1F697}".repeat(80));
  assert.equal(chatPushContent("driver", { kind: "text", body: "line one\n\nline two" }).body, "line one line two");
});

// --- Fetch paging and read pointer -------------------------------------------

test("fetch paging: after (ascending), before (paging back), or the latest page", () => {
  assert.deepEqual(parseChatPage({}), { ok: true, mode: "latest", limit: 50 });
  assert.deepEqual(parseChatPage({ after: "12", limit: "20" }), { ok: true, mode: "after", cursor: 12, limit: 20 });
  assert.deepEqual(parseChatPage({ after: "0" }), { ok: true, mode: "after", cursor: 0, limit: 50 });
  assert.deepEqual(parseChatPage({ before: "40" }), { ok: true, mode: "before", cursor: 40, limit: 50 });
  assert.deepEqual(parseChatPage({ limit: "1000" }), { ok: true, mode: "latest", limit: 100 });
  assert.equal(parseChatPage({ after: "1", before: "5" }).ok, false);
  assert.equal(parseChatPage({ after: "-1" }).ok, false);
  assert.equal(parseChatPage({ after: "1.5" }).ok, false);
  assert.equal(parseChatPage({ after: "abc" }).ok, false);
  assert.equal(parseChatPage({ before: "0" }).ok, false);
  assert.equal(parseChatPage({ limit: "0" }).ok, false);
  assert.equal(parseChatPage({ after: "99999999999999999999" }).ok, false);
});

test("the read pointer is clamped to the newest visible message and never negative", () => {
  assert.equal(clampReadPointer(50, 42), 42);
  assert.equal(clampReadPointer(10, 42), 10);
  assert.equal(clampReadPointer(10, null), null);
});

// --- Stream cursor, replay and de-duplication ----------------------------------

test("Last-Event-ID wins over ?after; neither means live-only", () => {
  assert.equal(resolveStreamCursor("41", "7"), 41);
  assert.equal(resolveStreamCursor(undefined, "7"), 7);
  assert.equal(resolveStreamCursor("", "7"), 7);
  assert.equal(resolveStreamCursor("garbage", "7"), 7);
  assert.equal(resolveStreamCursor(undefined, undefined), null);
  assert.equal(resolveStreamCursor("-3", "x"), null);
});

test("the merge sends each id once, in ascending order, only past the cursor", () => {
  const replay = [{ id: 5 }, { id: 7 }, { id: 9 }];
  const live = [{ id: 9 }, { id: 11 }, { id: 4 }, { id: 10 }];
  assert.deepEqual(mergeChatBatch(4, replay, live), {
    toSend: [{ id: 5 }, { id: 7 }, { id: 9 }, { id: 10 }, { id: 11 }],
    lastSentId: 11,
  });
  assert.deepEqual(mergeChatBatch(11, replay, live), { toSend: [], lastSentId: 11 });
});

test("the drainer replays from the cursor, then picks up messages that arrived during the replay, without duplicates", async () => {
  const rows = [{ id: 3 }, { id: 8 }, { id: 12 }];
  const sent: number[] = [];
  let releaseFirst!: () => void;
  let calls = 0;
  const drainer = createChatDrainer<{ id: number }>({
    cursor: 3,
    pageSize: 100,
    fetchAfter: async (after) => {
      calls += 1;
      if (calls === 1) {
        // The replay query is in flight while a live notification arrives and
        // a new message commits.
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        const snapshot = rows.filter((r) => r.id > after);
        rows.push({ id: 15 });
        return snapshot;
      }
      return rows.filter((r) => r.id > after);
    },
    send: (row) => sent.push(row.id),
  });
  const replay = drainer.drain();
  await new Promise((resolve) => setImmediate(resolve));
  const live = drainer.drain(); // notification during the replay
  releaseFirst();
  await Promise.all([replay, live]);
  assert.deepEqual(sent, [8, 12, 15]);
  assert.equal(drainer.lastSentId(), 15);
  await drainer.drain();
  assert.deepEqual(sent, [8, 12, 15]);
});

test("the drainer pages through a long backlog", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: i + 1 }));
  const sent: number[] = [];
  const drainer = createChatDrainer<{ id: number }>({
    cursor: 0,
    pageSize: 100,
    fetchAfter: async (after, limit) => rows.filter((r) => r.id > after).slice(0, limit),
    send: (row) => sent.push(row.id),
  });
  await drainer.drain();
  assert.equal(sent.length, 250);
  assert.deepEqual(sent, rows.map((r) => r.id));
});

test("a failed fetch keeps the cursor so the next drain retries", async () => {
  let fail = true;
  const sent: number[] = [];
  const drainer = createChatDrainer<{ id: number }>({
    cursor: 0,
    pageSize: 100,
    fetchAfter: async () => {
      if (fail) throw new Error("db down");
      return [{ id: 1 }];
    },
    send: (row) => sent.push(row.id),
  });
  await assert.rejects(drainer.drain());
  assert.equal(drainer.lastSentId(), 0);
  fail = false;
  await drainer.drain();
  assert.deepEqual(sent, [1]);
});

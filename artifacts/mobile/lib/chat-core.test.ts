import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  CHAT_BODY_MAX_CHARS,
  OUTBOX_MAX_AGE_MS,
  OUTBOX_MAX_AUTO_ATTEMPTS,
  OUTBOX_MAX_PER_TRIP,
  RATE_LIMIT_FALLBACK_MS,
  applyChatPatch,
  applySendFailure,
  buildTimeline,
  chatEntryVisible,
  chatLoadFailed,
  chatPushTripId,
  chatAskOnReturn,
  chatRefused,
  isRouteOnScreen,
  notificationRefreshes,
  notificationRoute,
  notificationTripId,
  classifyChatError,
  closeTripOutbox,
  composerState,
  counterAnnouncement,
  noticeAnnouncement,
  enqueue,
  jwtSubject,
  markSent,
  mergeChatSnapshot,
  mergeMessages,
  newOutboxItem,
  nextDue,
  parseStoredOutbox,
  persistableOutbox,
  photoBlockedText,
  readPointerToSend,
  reconcileOutbox,
  reconnectDelayMs,
  removeItem,
  resumeNow,
  retainOwner,
  retryDelayMs,
  retryItem,
  seenMarkerId,
  streamOpenOutcome,
  tripOutbox,
  unreadCount,
  dropExpiredPhotos,
  droppedFiles,
  MAX_WAITING_PHOTOS,
  type ChatMessage,
  type ChatSnapshot,
  type OutboxItem,
} from "./chat-core";
import { PHOTOS_WAITING_TEXT, PHOTO_LIMIT_TEXT, PHOTO_NOT_YET_TEXT } from "./chat-copy";

const A = "user-a";
const B = "user-b";
const CID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function msg(id: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    tripId: 7,
    driverId: "driver-1",
    senderRole: "driver",
    mine: false,
    kind: "text",
    body: `m${id}`,
    quickReplyCode: null,
    lat: null,
    lon: null,
    clientMessageId: null,
    createdAt: new Date(1_700_000_000_000 + id * 1000).toISOString(),
    ...over,
  };
}

function mine(id: number, cid: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return msg(id, { mine: true, senderRole: "passenger", clientMessageId: CID(cid), ...over });
}

function item(n: number, over: Partial<OutboxItem> = {}): OutboxItem {
  return {
    ...newOutboxItem({
      ownerId: A,
      tripId: 7,
      kind: "text",
      body: `hello ${n}`,
      clientMessageId: CID(n),
      nowMs: 1000 * n,
    }),
    ...over,
  };
}

function snap(messages: ChatMessage[], over: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    messages,
    myLastReadId: 0,
    otherLastReadId: 0,
    chatOpen: true,
    closesAt: null,
    closedReason: null,
    ...over,
  };
}

describe("outbox: enqueue and owner stamp", () => {
  it("stamps owner, trip and a pending state, due immediately", () => {
    const it0 = newOutboxItem({ ownerId: A, tripId: 7, kind: "text", body: "hi", clientMessageId: CID(1), nowMs: 5000 });
    assert.equal(it0.ownerId, A);
    assert.equal(it0.tripId, 7);
    assert.equal(it0.status, "pending");
    assert.equal(it0.attempts, 0);
    assert.equal(it0.nextAttemptAtMs, 5000);
    assert.equal(it0.createdAtMs, 5000);
    assert.equal(it0.failure, null);
  });

  it("keeps the client message id and refuses a duplicate", () => {
    const first = enqueue([], item(1));
    assert.ok(first.ok);
    const again = enqueue(first.items, item(1));
    assert.deepEqual(again, { ok: false, reason: "duplicate" });
  });

  it("refuses past the per-trip cap of unsent messages, per owner and trip", () => {
    let items: OutboxItem[] = [];
    for (let n = 1; n <= OUTBOX_MAX_PER_TRIP; n++) {
      const r = enqueue(items, item(n));
      assert.ok(r.ok);
      items = r.items;
    }
    assert.deepEqual(enqueue(items, item(999)), { ok: false, reason: "full" });
    // Another trip, or another owner, is not affected.
    assert.ok(enqueue(items, item(1000, { tripId: 8 })).ok);
    assert.ok(enqueue(items, item(1001, { ownerId: B })).ok);
  });

  it("does not count failed messages toward the cap", () => {
    let items: OutboxItem[] = [];
    for (let n = 1; n <= OUTBOX_MAX_PER_TRIP; n++) items.push(item(n, { status: "failed", failure: "gave_up" }));
    assert.ok(enqueue(items, item(500)).ok);
  });

  it("retainOwner drops every other user's messages (the user changed)", () => {
    const items = [item(1), item(2, { ownerId: B }), item(3)];
    assert.deepEqual(retainOwner(items, A).map((i) => i.clientMessageId), [CID(1), CID(3)]);
    assert.deepEqual(retainOwner(items, B).map((i) => i.clientMessageId), [CID(2)]);
  });

  it("tripOutbox lists one owner's messages for one trip in creation order", () => {
    const items = [item(3), item(1), item(2, { tripId: 8 }), item(4, { ownerId: B })];
    assert.deepEqual(tripOutbox(items, A, 7).map((i) => i.clientMessageId), [CID(1), CID(3)]);
  });
});

describe("outbox: retry schedule", () => {
  it("backs off 2, 4, 8, 16, 32 s, then caps at 60 s", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7, 20].map(retryDelayMs),
      [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000],
    );
  });

  it("a network failure counts an attempt and schedules the next one", () => {
    const items = applySendFailure([item(1)], CID(1), { kind: "network" }, 10_000);
    assert.equal(items[0]!.status, "pending");
    assert.equal(items[0]!.attempts, 1);
    assert.equal(items[0]!.nextAttemptAtMs, 12_000);
    const again = applySendFailure(items, CID(1), { kind: "server" }, 12_000);
    assert.equal(again[0]!.attempts, 2);
    assert.equal(again[0]!.nextAttemptAtMs, 16_000);
  });

  it("gives up after the automatic attempts, then a tap retries from scratch", () => {
    let items = [item(1)];
    for (let n = 0; n < OUTBOX_MAX_AUTO_ATTEMPTS; n++) items = applySendFailure(items, CID(1), { kind: "network" }, 0);
    assert.equal(items[0]!.status, "failed");
    assert.equal(items[0]!.failure, "gave_up");
    const retried = retryItem(items, CID(1), 99_000);
    assert.equal(retried[0]!.status, "pending");
    assert.equal(retried[0]!.attempts, 0);
    assert.equal(retried[0]!.nextAttemptAtMs, 99_000);
    assert.equal(retried[0]!.failure, null);
  });

  it("a tap does not retry a message that can never be sent", () => {
    for (const failure of ["closed", "forbidden", "trip_limit", "invalid"] as const) {
      const items = [item(1, { status: "failed", failure })];
      assert.deepEqual(retryItem(items, CID(1), 5), items, failure);
    }
  });

  it("a reconnect makes every pending message due now, without counting an attempt", () => {
    const items = applySendFailure([item(1), item(2)], CID(1), { kind: "network" }, 10_000);
    const resumed = resumeNow(items, 11_000);
    assert.equal(resumed[0]!.nextAttemptAtMs, 11_000);
    assert.equal(resumed[0]!.attempts, 1);
    assert.equal(resumed[1]!.nextAttemptAtMs, 11_000);
  });

  it("a reconnect does not cut a server rate-limit wait short", () => {
    const items = applySendFailure([item(1)], CID(1), { kind: "rate_limited", retryAfterMs: 20_000, fromServer: true }, 10_000);
    assert.equal(resumeNow(items, 11_000)[0]!.nextAttemptAtMs, 30_000);
  });

  it("a rate limit delays every pending message of the trip until retryAfter, with no attempt counted", () => {
    const items = applySendFailure(
      [item(1), item(2), item(3, { tripId: 8 })],
      CID(1),
      { kind: "rate_limited", retryAfterMs: 7_000, fromServer: true },
      10_000,
    );
    assert.equal(items[0]!.nextAttemptAtMs, 17_000);
    assert.equal(items[0]!.attempts, 0);
    assert.equal(items[0]!.lastError, "rate_limited");
    assert.equal(items[1]!.nextAttemptAtMs, 17_000);
    assert.equal(items[2]!.nextAttemptAtMs, 3000, "another trip is untouched");
  });

  it("the trip limit fails every pending message of the trip, never retried", () => {
    const items = applySendFailure([item(1), item(2), item(3, { tripId: 8 })], CID(1), { kind: "trip_limit" }, 0);
    assert.deepEqual(items.map((i) => i.failure), ["trip_limit", "trip_limit", null]);
    assert.equal(nextDue(items.slice(0, 2), A, 1e12), null);
  });

  it("an invalid message fails alone", () => {
    const items = applySendFailure([item(1), item(2)], CID(1), { kind: "invalid", message: "Type a message first." }, 0);
    assert.equal(items[0]!.failure, "invalid");
    assert.equal(items[0]!.failureMessage, "Type a message first.");
    assert.equal(items[1]!.status, "pending");
  });

  it("nextDue sends each trip's oldest pending message first and waits for it", () => {
    const items = [item(2), item(1, { nextAttemptAtMs: 50_000 })];
    // The oldest (1) is not due yet: 2 must wait behind it (order is kept).
    assert.deepEqual(nextDue(items, A, 10_000), { waitMs: 40_000 });
    const due = nextDue(items, A, 50_000);
    assert.ok(due && "item" in due);
    assert.equal(due.item.clientMessageId, CID(1));
  });

  it("nextDue skips failed messages and other owners", () => {
    const items = [item(1, { status: "failed", failure: "gave_up" }), item(2), item(3, { ownerId: B })];
    const due = nextDue(items, A, 1e9);
    assert.ok(due && "item" in due);
    assert.equal(due.item.clientMessageId, CID(2));
    assert.equal(nextDue([item(3, { ownerId: B })], A, 1e9), null);
  });

  it("markSent removes the message; removeItem deletes one", () => {
    assert.deepEqual(markSent([item(1), item(2)], CID(1)).map((i) => i.clientMessageId), [CID(2)]);
    assert.deepEqual(removeItem([item(1), item(2)], CID(2)).map((i) => i.clientMessageId), [CID(1)]);
  });
});

describe("outbox: chat closed, forbidden and persistence", () => {
  it("CHAT_CLOSED marks every pending message of the trip failed with the reason", () => {
    const items = applySendFailure(
      [item(1), item(2), item(3, { tripId: 8 })],
      CID(1),
      { kind: "closed", reason: "cancelled" },
      0,
    );
    assert.deepEqual(items.map((i) => i.failure), ["closed", "closed", null]);
    assert.equal(items[0]!.failureMessage, "cancelled");
  });

  it("a 403 marks the trip's messages forbidden; a 404 too", () => {
    for (const kind of ["forbidden", "not_found"] as const) {
      const items = applySendFailure([item(1), item(2)], CID(2), { kind }, 0);
      assert.deepEqual(items.map((i) => i.failure), ["forbidden", "forbidden"], kind);
    }
  });

  it("closeTripOutbox leaves failed-for-another-reason messages alone", () => {
    const items = closeTripOutbox([item(1, { status: "failed", failure: "invalid" }), item(2)], 7, "closed", "expired");
    assert.deepEqual(items.map((i) => i.failure), ["invalid", "closed"]);
  });

  it("persists pending and retryable messages, drops closed, forbidden and old ones", () => {
    const now = 10 * OUTBOX_MAX_AGE_MS;
    const items = [
      item(1, { createdAtMs: now }),
      item(2, { createdAtMs: now, status: "failed", failure: "gave_up" }),
      item(3, { createdAtMs: now, status: "failed", failure: "closed" }),
      item(4, { createdAtMs: now, status: "failed", failure: "forbidden" }),
      item(5, { createdAtMs: now - OUTBOX_MAX_AGE_MS - 1 }),
    ];
    assert.deepEqual(persistableOutbox(items, now).map((i) => i.clientMessageId), [CID(1), CID(2)]);
  });

  it("parseStoredOutbox survives garbage and keeps only well-formed items", () => {
    assert.deepEqual(parseStoredOutbox(null), []);
    assert.deepEqual(parseStoredOutbox("nope"), []);
    assert.deepEqual(parseStoredOutbox({ v: 1, items: [{ junk: true }, 4] }), []);
    const good = item(1);
    assert.deepEqual(parseStoredOutbox({ v: 1, items: [good, { ...good, tripId: "x" }] }), [good]);
    assert.deepEqual(parseStoredOutbox({ v: 2, items: [good] }), [], "unknown version");
  });

  it("a message for one driver is still for that driver after a restart", () => {
    const one = newOutboxItem({ ownerId: A, tripId: 7, kind: "text", body: "x", clientMessageId: CID(1), nowMs: 1, onlyDriverId: "d1" });
    assert.equal(one.onlyDriverId, "d1");
    assert.equal("onlyDriverId" in item(2), false);
    const saved = JSON.parse(JSON.stringify({ v: 1, items: [one, item(2), { ...item(3), onlyDriverId: 5 }] }));
    assert.deepEqual(parseStoredOutbox(saved), [one, item(2)], "a broken mark is not a message for everybody");
  });

  it("reconcileOutbox drops messages whose echo arrived (case-insensitive id)", () => {
    const items = [item(1), item(2)];
    const echo = mine(40, 1, { clientMessageId: CID(1).toUpperCase() });
    assert.deepEqual(reconcileOutbox(items, [echo, msg(41)]).map((i) => i.clientMessageId), [CID(2)]);
  });
});

describe("photos in the outbox", () => {
  const photo = (n: number, over: Partial<OutboxItem> = {}) =>
    item(n, { kind: "photo", body: null, fileUri: `file:///${n}.jpg`, photoWidth: 1600, photoHeight: 1200, ...over });
  const NOW = 100_000;
  const next = (items: OutboxItem[], lane?: "photo" | "message") => {
    const r = nextDue(items, A, NOW, lane);
    return r && "item" in r ? r.item.clientMessageId : r;
  };

  it("text and photos go in their own lanes, each oldest first", () => {
    const items = [photo(1), photo(2), item(3), item(4)];
    assert.equal(next(items, "photo"), CID(1));
    assert.equal(next(items, "message"), CID(3));
    assert.equal(next(items), CID(3), "a waiting photo never holds back a text");
    assert.equal(next([photo(1)], "message"), null);
  });

  it("at most 3 photos wait per trip; texts still go in", () => {
    assert.equal(MAX_WAITING_PHOTOS, 3);
    let items: OutboxItem[] = [];
    for (const n of [1, 2, 3]) {
      const r = enqueue(items, photo(n));
      assert.ok(r.ok);
      items = r.items;
    }
    assert.deepEqual(enqueue(items, photo(4)), { ok: false, reason: "photos_full" });
    assert.ok(enqueue(items, item(5)).ok);
    assert.ok(enqueue(items, photo(6, { tripId: 8 })).ok);
  });

  it("a photo survives save and load with its file and size", () => {
    const saved = JSON.parse(JSON.stringify({ v: 1, items: persistableOutbox([photo(2)], NOW) }));
    assert.deepEqual(parseStoredOutbox(saved), [photo(2)]);
    assert.deepEqual(parseStoredOutbox({ v: 1, items: [photo(3, { fileUri: null })] }), [], "a photo without its file is dropped");
  });

  it("a message saved before photos existed still loads, with no file", () => {
    const { fileUri: _f, photoWidth: _w, photoHeight: _h, ...old } = item(1);
    assert.deepEqual(parseStoredOutbox({ v: 1, items: [old] }), [item(1)]);
    assert.equal(item(1).fileUri, null);
  });

  it("the photo limit stops this trip's photos only", () => {
    const out = applySendFailure([photo(1), photo(2), item(3), photo(4, { tripId: 8 })], CID(1), { kind: "photo_limit" }, NOW);
    assert.deepEqual(out.map((i) => i.failure), ["photo_limit", "photo_limit", null, null]);
  });

  it("a server without the photo address fails that photo, not the chat", () => {
    const out = applySendFailure([photo(1), item(2)], CID(1), { kind: "not_found" }, NOW);
    assert.equal(out[0]?.failure, "invalid");
    assert.equal(out[0]?.failureMessage, PHOTO_NOT_YET_TEXT);
    assert.equal(out[1]?.status, "pending");
    // A text's 404 still closes the chat, as before.
    assert.equal(applySendFailure([photo(1), item(2)], CID(2), { kind: "not_found" }, NOW)[0]?.failure, "forbidden");
  });

  it("photos are dropped after a day, and their files are named for deleting", () => {
    const items = [photo(1, { createdAtMs: 0 }), item(2, { createdAtMs: 0 }), photo(3, { createdAtMs: OUTBOX_MAX_AGE_MS })];
    const kept = dropExpiredPhotos(items, OUTBOX_MAX_AGE_MS + 1);
    assert.deepEqual(kept.map((i) => i.clientMessageId), [CID(2), CID(3)]);
    assert.deepEqual(droppedFiles(items, kept), ["file:///1.jpg"]);
    assert.deepEqual(droppedFiles(kept, items), []);
    assert.equal(dropExpiredPhotos(kept, OUTBOX_MAX_AGE_MS + 1), kept, "nothing to drop: the same list");
  });

  it("reads the server's photo answers by code", () => {
    const at = (status: number, code?: string) => classifyChatError({ status, data: code ? { error: "x", code } : null });
    assert.deepEqual(at(400, "PHOTO_INVALID"), { kind: "invalid", message: "This photo could not be read. Choose another photo." });
    assert.deepEqual(at(413, "PHOTO_TOO_LARGE"), { kind: "invalid", message: "This photo is too big. Choose another photo." });
    assert.deepEqual(at(413), { kind: "invalid", message: "This photo is too big. Choose another photo." });
    assert.deepEqual(at(415, "PHOTO_TYPE_UNSUPPORTED"), { kind: "invalid", message: "Only photos can be sent." });
    assert.deepEqual(at(429, "CHAT_PHOTO_LIMIT"), { kind: "photo_limit" });
    assert.equal(at(429, "CHAT_RATE_LIMITED").kind, "rate_limited");
  });

  it("whether photos are allowed always comes from the newest answer", () => {
    const merged = mergeChatSnapshot(snap([], { photosAllowed: true }), snap([]));
    assert.notEqual(merged.photosAllowed, true, "an old server does not say it");
    assert.equal(mergeChatSnapshot(snap([]), snap([], { photosAllowed: true })).photosAllowed, true);
    assert.equal(applyChatPatch(snap([], { photosAllowed: true }), { messages: [msg(1)] })?.photosAllowed, true);
  });
});

describe("merge and order", () => {
  it("sorts by server id and de-duplicates by id (the newer copy wins)", () => {
    const merged = mergeMessages([msg(3), msg(1)], [msg(2), msg(3, { body: "edited" }), msg(1)]);
    assert.deepEqual(merged.map((m) => m.id), [1, 2, 3]);
    assert.equal(merged[2]!.body, "edited");
  });

  it("orders by id even when created times disagree", () => {
    const merged = mergeMessages([], [msg(2, { createdAt: "2026-01-01T00:00:00Z" }), msg(1, { createdAt: "2027-01-01T00:00:00Z" })]);
    assert.deepEqual(merged.map((m) => m.id), [1, 2]);
  });

  it("keeps pending messages after every server message, in creation order", () => {
    const rows = buildTimeline(snap([msg(1), msg(5)]), [item(9), item(8)]);
    assert.deepEqual(
      rows.map((r) => (r.type === "message" ? `s${r.message.id}` : r.type === "pending" ? `p${r.item.body}` : r.type)),
      ["s1", "s5", "phello 8", "phello 9"],
    );
  });

  it("the server echo replaces its pending copy: nothing duplicates or jumps", () => {
    const pending = [item(1), item(2)];
    const before = buildTimeline(snap([msg(10)]), pending);
    assert.equal(before.filter((r) => r.type === "pending").length, 2);
    const after = buildTimeline(snap([msg(10), mine(11, 1)]), pending);
    assert.deepEqual(
      after.map((r) => (r.type === "message" ? `s${r.message.id}` : r.type === "pending" ? `p${r.item.clientMessageId}` : r.type)),
      ["s10", "s11", `p${CID(2)}`],
    );
  });

  it("a divider marks a new driver between messages", () => {
    const rows = buildTimeline(snap([msg(1), msg(2), msg(3, { driverId: "driver-2" })]), []);
    assert.deepEqual(rows.map((r) => r.type), ["message", "message", "divider", "message"]);
  });

  it("mergeChatSnapshot unions pages, keeps cursors monotonic and takes the fresh state", () => {
    const old = snap([msg(1), msg(2)], { myLastReadId: 5, otherLastReadId: 9, chatOpen: true });
    const fresh = snap([msg(2), msg(3)], { myLastReadId: 3, otherLastReadId: 4, chatOpen: true, closesAt: "x" });
    const merged = mergeChatSnapshot(old, fresh);
    assert.deepEqual(merged.messages.map((m) => m.id), [1, 2, 3]);
    assert.equal(merged.myLastReadId, 5);
    assert.equal(merged.otherLastReadId, 9);
    assert.equal(merged.closesAt, "x");
    assert.deepEqual(mergeChatSnapshot(undefined, fresh), fresh);
  });

  it("a cancelled or expired chat never reopens from a stale response", () => {
    const closed = snap([], { chatOpen: false, closedReason: "cancelled" });
    const stale = snap([], { chatOpen: true, closedReason: null });
    const merged = mergeChatSnapshot(closed, stale);
    assert.equal(merged.chatOpen, false);
    assert.equal(merged.closedReason, "cancelled");
    // not_started is not final: the chat opens when the driver accepts.
    const opened = mergeChatSnapshot(snap([], { chatOpen: false, closedReason: "not_started" }), stale);
    assert.equal(opened.chatOpen, true);
    assert.equal(opened.closedReason, null);
  });

  it("applyChatPatch adds streamed messages, the read cursor and the close", () => {
    const base = snap([msg(1)]);
    const next = applyChatPatch(base, {
      messages: [msg(2), msg(1)],
      otherLastReadId: 2,
      closed: { reason: "expired", closesAt: "t" },
    })!;
    assert.deepEqual(next.messages.map((m) => m.id), [1, 2]);
    assert.equal(next.otherLastReadId, 2);
    assert.equal(next.chatOpen, false);
    assert.equal(next.closedReason, "expired");
    assert.equal(applyChatPatch(next, { otherLastReadId: 1 })!.otherLastReadId, 2, "never lower");
    assert.equal(applyChatPatch(next, { myLastReadId: 1 })!.myLastReadId, 1);
    assert.equal(applyChatPatch(undefined, { messages: [msg(1)] }), undefined, "nothing to patch");
  });
});

describe("seen marker, unread and the read pointer", () => {
  const messages = [mine(1, 1), msg(2), mine(3, 3), mine(4, 4), msg(5)];

  it("Seen goes under my newest message the other side has read", () => {
    assert.equal(seenMarkerId(messages, 0), null);
    assert.equal(seenMarkerId(messages, 2), 1);
    assert.equal(seenMarkerId(messages, 3), 3);
    assert.equal(seenMarkerId(messages, 99), 4);
    const rows = buildTimeline(snap(messages, { otherLastReadId: 3 }), []);
    const seen = rows.filter((r) => r.type === "message" && r.seen).map((r) => (r.type === "message" ? r.message.id : 0));
    assert.deepEqual(seen, [3]);
  });

  it("counts unread messages from the other side past my cursor", () => {
    assert.equal(unreadCount(messages, 0), 2);
    assert.equal(unreadCount(messages, 2), 1);
    assert.equal(unreadCount(messages, 5), 0);
    assert.equal(unreadCount([msg(9, { kind: "deleted", body: null })], 0), 0, "a removed message is not unread");
  });

  it("sends the newest id only when an unread message from the other side is visible", () => {
    assert.equal(readPointerToSend({ messages, serverMyLastReadId: 0, sentMax: 0 }), 5);
    assert.equal(readPointerToSend({ messages, serverMyLastReadId: 5, sentMax: 0 }), null);
    assert.equal(readPointerToSend({ messages, serverMyLastReadId: 0, sentMax: 5 }), null, "already sent");
    assert.equal(readPointerToSend({ messages: [msg(2), mine(3, 3)], serverMyLastReadId: 2, sentMax: 0 }), null, "only mine is new");
    assert.equal(readPointerToSend({ messages: [], serverMyLastReadId: 0, sentMax: 0 }), null);
  });

  it("the pointer is monotonic: a lower server cursor never lowers what was sent", () => {
    assert.equal(readPointerToSend({ messages: [msg(2), msg(6)], serverMyLastReadId: 1, sentMax: 6 }), null);
    assert.equal(readPointerToSend({ messages: [msg(2), msg(6), msg(8)], serverMyLastReadId: 1, sentMax: 6 }), 8);
  });
});

describe("classifyChatError", () => {
  const api = (status: number, data: unknown) => ({ status, data });

  it("409 CHAT_CLOSED is closed, with the reason", () => {
    assert.deepEqual(classifyChatError(api(409, { error: "closed", code: "CHAT_CLOSED", reason: "expired" })), {
      kind: "closed",
      reason: "expired",
    });
    assert.deepEqual(classifyChatError(api(409, { code: "CHAT_CLOSED" })), { kind: "closed", reason: null });
  });

  it("429 with retryAfter waits that long", () => {
    assert.deepEqual(classifyChatError(api(429, { code: "CHAT_RATE_LIMITED", retryAfter: 12 })), {
      kind: "rate_limited",
      retryAfterMs: 12_000,
      fromServer: true,
    });
    assert.deepEqual(classifyChatError(api(429, { code: "CHAT_RATE_LIMITED", retryAfter: 0.2 })), {
      kind: "rate_limited",
      retryAfterMs: 1000,
      fromServer: true,
    });
  });

  it("429 without retryAfter falls back to a fixed wait", () => {
    for (const data of [{ code: "CHAT_RATE_LIMITED" }, { code: "CHAT_RATE_LIMITED", retryAfter: null }, {}, null]) {
      assert.deepEqual(
        classifyChatError(api(429, data)),
        { kind: "rate_limited", retryAfterMs: RATE_LIMIT_FALLBACK_MS, fromServer: false },
        JSON.stringify(data),
      );
    }
  });

  it("CHAT_TRIP_LIMIT (retryAfter null) is never retried", () => {
    assert.deepEqual(classifyChatError(api(429, { code: "CHAT_TRIP_LIMIT", retryAfter: null })), { kind: "trip_limit" });
  });

  it("403 is forbidden (no longer on the trip), 404 not found", () => {
    assert.deepEqual(classifyChatError(api(403, { code: "CHAT_FORBIDDEN" })), { kind: "forbidden" });
    assert.deepEqual(classifyChatError(api(403, { error: "This account is no longer active" })), { kind: "forbidden" });
    assert.deepEqual(classifyChatError(api(404, { error: "Trip not found" })), { kind: "not_found" });
  });

  it("400 is invalid, with the server's message", () => {
    assert.deepEqual(classifyChatError(api(400, { error: "Type a message first.", code: "EMPTY_MESSAGE" })), {
      kind: "invalid",
      message: "Type a message first.",
    });
    assert.deepEqual(classifyChatError(api(409, { code: "CHAT_REPORT_OWN_MESSAGE", error: "x" })), {
      kind: "invalid",
      message: "x",
    });
  });

  it("no response is network; 5xx is server; 401 is auth", () => {
    assert.deepEqual(classifyChatError(new TypeError("Network request failed")), { kind: "network" });
    assert.deepEqual(classifyChatError(undefined), { kind: "network" });
    assert.deepEqual(classifyChatError(api(503, null)), { kind: "server" });
    assert.deepEqual(classifyChatError(api(500, { error: "x" })), { kind: "server" });
    assert.deepEqual(classifyChatError(api(401, { error: "Unauthorized" })), { kind: "auth" });
  });
});

describe("composerState", () => {
  const base = {
    latched: true,
    offline: false,
    loadFailed: false,
    saved: true,
    chatOpen: true,
    closedReason: null,
    forbidden: false,
    tripItems: [] as OutboxItem[],
    nowMs: 0,
    text: "hello",
  };

  it("open: text, quick replies and location all work", () => {
    const s = composerState(base);
    assert.equal(s.mode, "open");
    assert.equal(s.canSend, true);
    assert.equal(s.canQuickReply, true);
    assert.equal(s.canShareLocation, true);
    assert.equal(s.notice, null);
    assert.equal(s.remaining, CHAT_BODY_MAX_CHARS - 5);
  });

  it("an empty, blank or too-long text cannot be sent, but quick replies can", () => {
    for (const text of ["", "   \n ", "x".repeat(CHAT_BODY_MAX_CHARS + 1)]) {
      const s = composerState({ ...base, text });
      assert.equal(s.canSend, false, JSON.stringify(text.slice(0, 5)));
      assert.equal(s.canQuickReply, true);
    }
    // Code points, not UTF-16 units: 500 emoji fit.
    assert.equal(composerState({ ...base, text: "😀".repeat(CHAT_BODY_MAX_CHARS) }).canSend, true);
  });

  it("rule 16: nothing is sent from saved data until the chat is fetched this session", () => {
    const offline = composerState({ ...base, latched: false, offline: true });
    assert.equal(offline.mode, "saved");
    assert.equal(offline.canSend || offline.canQuickReply || offline.canShareLocation, false);
    assert.match(offline.notice ?? "", /reconnect/i);
    assert.equal(composerState({ ...base, latched: false }).mode, "loading");
  });

  it("a server that does not answer is no loading: the phone has a network, but the chat cannot come", () => {
    const failed = { ...base, latched: false, loadFailed: true };
    const offline = { ...base, latched: false, offline: true };
    assert.deepEqual(composerState(failed), composerState(offline));
    // Nothing saved: the page itself says that the chat did not load.
    for (const input of [failed, offline]) assert.equal(composerState({ ...input, saved: false }).notice, null);
    // One failed question later on changes nothing: messages wait on the phone.
    assert.equal(composerState({ ...base, loadFailed: true }).mode, "open");
  });

  it("a chat that does not load says it once: no 'Loading' again at every new try, until the messages are there", async () => {
    // The real React Query, and a server that answers when the test says so.
    const asked: { answer: () => void; fail: () => void }[] = [];
    const chat = new QueryObserver<string>(new QueryClient(), {
      queryKey: ["chat"],
      queryFn: () =>
        new Promise((resolve, reject) =>
          asked.push({ answer: () => resolve("messages"), fail: () => reject(new Error("Network request failed")) }),
        ),
      retry: 1,
      retryDelay: 1,
    });
    const seen: string[] = [];
    const draw = () => {
      const query = chat.getCurrentResult();
      const now = query.data ?? (chatLoadFailed(query, false) ? "failed" : "loading");
      if (seen.at(-1) !== now) seen.push(now);
    };
    const close = chat.subscribe(draw);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
    draw();
    await settle();
    asked[0]!.fail();
    await settle();
    assert.equal(asked.length, 2, "the first try failed, the second is under way");
    assert.deepEqual(seen, ["loading", "failed"]);
    asked[1]!.fail();
    await settle();
    void chat.refetch(); // the next poll
    await settle();
    asked[2]!.answer();
    await settle();
    close();
    assert.deepEqual(seen, ["loading", "failed", "messages"]);
    // Once the chat was there, a failed poll is no reason to stop.
    assert.equal(chatLoadFailed({ failureCount: 2, isFetchedAfterMount: true }, true), false);
  });

  it("the page: one answer for the text, the box and the button, which is busy only after a tap", () => {
    const page = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8");
    assert.match(page, /const loadFailed = chatLoadFailed\(chatQuery, latched\);/);
    // With one's own waiting message in the list the page has no text of its own.
    assert.match(page, /\bloadFailed,\s*saved: !!snapshot \|\| tripItems\.length > 0,/);
    assert.match(page, /: loadFailed \? \([\s\S]{0,200}Couldn't load the chat\.[\s\S]{0,120}\btryAgain\b/);
    assert.doesNotMatch(page, /chatQuery\.(isError|isFetching)/);
    assert.match(page, /setRetrying\(true\);\s*void chatQuery\.refetch\(\)\.finally\(\(\) => setRetrying\(false\)\);/);
  });

  it("a chat that is not this person's is asked for once, not every 15 seconds", () => {
    for (const status of [403, 404]) assert.equal(chatRefused({ status, data: null }), true);
    for (const other of [null, new Error("Network request failed"), { status: 401, data: null }, { status: 429, data: null }, { status: 503, data: null }]) {
      assert.equal(chatRefused(other), false);
    }
    const hook = readFileSync(new URL("../hooks/useTripChat.ts", import.meta.url), "utf8");
    assert.match(hook, /refetchInterval: \(query\) => \{\s*if \(chatRefused\(query\.state\.error\)\) return false;/);
  });

  it("back on the ride's page after the ride: an open chat is asked for once at once, not when it just was", () => {
    const now = Date.parse("2026-12-26T08:10:00Z");
    const chat = (age: number, over: object = {}) => ({ data: { chatOpen: true }, dataUpdatedAt: now - age, error: null, ...over });
    for (const age of [5_000, 90_000, 20 * 60_000]) assert.equal(chatAskOnReturn(chat(age), now), true, String(age));
    for (const age of [0, 4_999]) assert.equal(chatAskOnReturn(chat(age), now), false, String(age));
    // The phone's clock was put back since: nobody knows how old it is.
    assert.equal(chatAskOnReturn(chat(-60_000), now), true);
    // Closed is the end, and so is a refusal; without an answer the first question is on its way.
    assert.equal(chatAskOnReturn(chat(90_000, { data: { chatOpen: false } }), now), false);
    assert.equal(chatAskOnReturn(chat(90_000, { data: undefined }), now), false);
    assert.equal(chatAskOnReturn(chat(90_000, { error: { status: 403, data: null } }), now), false);
    assert.equal(chatAskOnReturn(chat(90_000, { error: new Error("Network request failed") }), now), true);
    // Only when the page comes to the front or the ride ends, never because an answer came.
    const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(page, /const inFrontAfterRide = tripScreenVisible && trip\?\.status === "completed";/);
    assert.match(
      page,
      /useEffect\(\(\) => \{\s*if \(inFrontAfterRide && chatAskOnReturn\(chatQuery, Date\.now\(\)\)\) void chatQuery\.refetch\(\{ cancelRefetch: false \}\);\s*(\/\/[^\n]*\s*)*\}, \[inFrontAfterRide\]\);/,
    );
  });

  it("offline after a fetch this session: still sends (queued), with a notice", () => {
    const s = composerState({ ...base, offline: true });
    assert.equal(s.canSend, true);
    assert.equal(s.notice, "No signal. Messages will send when you have signal.");
  });

  it("closed: read-only with the reason", () => {
    const s = composerState({ ...base, chatOpen: false, closedReason: "cancelled" });
    assert.equal(s.mode, "closed");
    assert.equal(s.canSend || s.canQuickReply || s.canShareLocation || s.canType, false);
    assert.match(s.notice ?? "", /cancelled/i);
    assert.match(composerState({ ...base, chatOpen: false, closedReason: "expired" }).notice ?? "", /30 minutes/);
    assert.match(composerState({ ...base, chatOpen: false, closedReason: "not_started" }).notice ?? "", /accept/i);
  });

  it("a CHAT_CLOSED answer on a send closes the composer before the next fetch", () => {
    const s = composerState({ ...base, tripItems: [item(1, { status: "failed", failure: "closed", failureMessage: "expired" })] });
    assert.equal(s.mode, "closed");
    assert.match(s.notice ?? "", /30 minutes/);
  });

  it("forbidden: read-only, no longer on this trip", () => {
    const s = composerState({ ...base, forbidden: true });
    assert.equal(s.mode, "closed");
    assert.equal(s.canSend, false);
    assert.match(s.notice ?? "", /no longer on this trip/i);
  });

  it("the trip limit stops sending for good", () => {
    const s = composerState({ ...base, tripItems: [item(1, { status: "failed", failure: "trip_limit" })] });
    assert.equal(s.canSend || s.canQuickReply || s.canShareLocation, false);
    assert.match(s.notice ?? "", /limit/i);
  });

  it("rate limited: still queues, and says when the messages go out", () => {
    const s = composerState({
      ...base,
      nowMs: 1000,
      tripItems: [item(1, { lastError: "rate_limited", nextAttemptAtMs: 9_500 })],
    });
    assert.equal(s.canSend, true);
    assert.match(s.notice ?? "", /9 s/);
  });

  it("a full outbox stops new messages until earlier ones go out", () => {
    const tripItems = Array.from({ length: OUTBOX_MAX_PER_TRIP }, (_, n) => item(n + 1));
    const s = composerState({ ...base, tripItems });
    assert.equal(s.canSend || s.canQuickReply || s.canShareLocation, false);
    assert.equal(s.canType, true);
  });

  describe("photos follow the same rule as quick replies", () => {
    const waiting = (n: number, over: Partial<OutboxItem> = {}) =>
      item(n, { kind: "photo", body: null, fileUri: `file:///${n}.jpg`, ...over });
    const photos = (over: Partial<Parameters<typeof composerState>[0]>) => {
      const s = composerState({ ...base, ...over });
      return [s.canSendPhoto, s.photoNotice];
    };

    it("on while the chat is open, also with no signal and with nothing typed", () => {
      assert.deepEqual(photos({}), [true, null]);
      assert.deepEqual(photos({ offline: true, text: "" }), [true, null]);
    });

    it("off when the chat is closed, only saved, or not ours any more; the chat's own notice says why", () => {
      assert.deepEqual(photos({ chatOpen: false, closedReason: "expired" }), [false, null]);
      assert.deepEqual(photos({ latched: false, offline: true }), [false, null]);
      assert.deepEqual(photos({ forbidden: true }), [false, null]);
      assert.deepEqual(photos({ tripItems: [item(1, { status: "failed", failure: "trip_limit" })] }), [false, null]);
    });

    it("three waiting photos: the next one waits, text goes on, and failed ones do not count", () => {
      const three = [1, 2, 3].map((n) => waiting(n));
      assert.deepEqual(photos({ tripItems: three }), [false, PHOTOS_WAITING_TEXT]);
      assert.equal(composerState({ ...base, tripItems: three }).canSend, true);
      const failed = waiting(4, { status: "failed", failure: "gave_up" });
      assert.deepEqual(photos({ tripItems: [...three.slice(1), failed] }), [true, null]);
    });

    it("a photo already on the screen says why it cannot go now", () => {
      const why = (over: Partial<Parameters<typeof composerState>[0]>, allowed = true) =>
        photoBlockedText(composerState({ ...base, ...over }), allowed);
      assert.equal(why({}), null);
      assert.equal(why({ offline: true }), null, "it waits on the phone");
      assert.match(why({ chatOpen: false, closedReason: "expired" }) ?? "", /30 minutes/);
      assert.equal(why({ tripItems: [1, 2, 3].map((n) => waiting(n)) }), PHOTOS_WAITING_TEXT);
      assert.equal(why({}, false), PHOTO_NOT_YET_TEXT);
      assert.equal(why({ offline: true }, false), PHOTO_NOT_YET_TEXT);
      // A photo that came back after Android closed the app, and nothing of the chat was saved.
      for (const over of [{ offline: true }, { loadFailed: true }]) {
        assert.equal(why({ latched: false, saved: false, ...over }), PHOTO_NOT_YET_TEXT);
      }
    });

    it("after the server's photo limit only photos stop", () => {
      const tripItems = [waiting(1, { status: "failed", failure: "photo_limit" })];
      assert.deepEqual(photos({ tripItems }), [false, PHOTO_LIMIT_TEXT]);
      assert.equal(composerState({ ...base, tripItems }).canSend, true);
    });
  });

  it("reports the rate-limit seconds (0 when not limited or offline)", () => {
    const tripItems = [item(1, { lastError: "rate_limited", nextAttemptAtMs: 9_500 })];
    assert.equal(composerState({ ...base, nowMs: 1000, tripItems }).rateLimitedSeconds, 9);
    assert.equal(composerState({ ...base, nowMs: 10_000, tripItems }).rateLimitedSeconds, 0);
    assert.equal(composerState({ ...base, nowMs: 1000, tripItems, offline: true }).rateLimitedSeconds, 0);
    assert.equal(composerState(base).rateLimitedSeconds, 0);
  });
});

describe("noticeAnnouncement (m3: no per-second chatter)", () => {
  const quiet = { notice: null, rateLimitedSeconds: 0 };
  const limited = (n: number) => ({ notice: `They'll go out in ${n} s.`, rateLimitedSeconds: n });

  it("speaks the rate limit once when it starts, then stays quiet while it counts down", () => {
    assert.match(noticeAnnouncement(quiet, limited(30)) ?? "", /about 30 seconds/);
    for (let n = 30; n > 1; n--) assert.equal(noticeAnnouncement(limited(n), limited(n - 1)), null, String(n));
  });

  it("says you can send again when it ends", () => {
    assert.match(noticeAnnouncement(limited(1), quiet) ?? "", /send messages again/i);
  });

  it("when it ends because the device went offline, speaks the offline notice instead", () => {
    const offline = { notice: "You're offline.", rateLimitedSeconds: 0 };
    assert.equal(noticeAnnouncement(limited(5), offline), "You're offline.");
  });

  it("speaks other notices once when they appear or change, and never their removal", () => {
    const closed = { notice: "The trip was cancelled.", rateLimitedSeconds: 0 };
    assert.equal(noticeAnnouncement(quiet, closed), "The trip was cancelled.");
    assert.equal(noticeAnnouncement(closed, closed), null);
    assert.equal(noticeAnnouncement(closed, quiet), null);
  });
});

describe("counterAnnouncement (m3: thresholds only)", () => {
  it("is quiet on ordinary keystrokes", () => {
    assert.equal(counterAnnouncement(400, 399), null);
    assert.equal(counterAnnouncement(49, 48), null);
    assert.equal(counterAnnouncement(19, 18), null);
    assert.equal(counterAnnouncement(-3, -4), null);
    assert.equal(counterAnnouncement(10, 500), null, "clearing after a send");
  });

  it("speaks when crossing 50 and 20 left", () => {
    assert.equal(counterAnnouncement(51, 50), "50 characters left");
    assert.equal(counterAnnouncement(21, 1), "1 character left");
    assert.equal(counterAnnouncement(21, 20), "20 characters left");
    assert.equal(counterAnnouncement(60, 15), "15 characters left", "a paste across both thresholds speaks once");
  });

  it("speaks the limit and going over it, once each", () => {
    assert.match(counterAnnouncement(1, 0) ?? "", /limit reached/i);
    assert.equal(counterAnnouncement(0, 0), null);
    assert.match(counterAnnouncement(0, -1) ?? "", /over the character limit/i);
    assert.match(counterAnnouncement(30, -10) ?? "", /over the character limit/i);
  });
});

describe("chatEntryVisible", () => {
  const v = (status: string | null, over: Partial<{ hasDriver: boolean; messageCount: number; chatOpen: boolean }> = {}) =>
    chatEntryVisible({ status, hasDriver: true, messageCount: 0, chatOpen: false, ...over });

  it("shows while the trip is accepted, arrived or in progress", () => {
    for (const s of ["accepted", "arrived", "in_progress"]) assert.equal(v(s), true, s);
  });

  it("never at the offer stage or without a driver", () => {
    for (const s of ["requested", "matched", null]) assert.equal(v(s, { messageCount: 3, chatOpen: true }), false, String(s));
    assert.equal(v("accepted", { hasDriver: false }), false);
  });

  it("after the trip ends: only while open or when there is history", () => {
    assert.equal(v("completed"), false);
    assert.equal(v("completed", { chatOpen: true }), true);
    assert.equal(v("cancelled", { messageCount: 1 }), true);
    assert.equal(v("cancelled"), false);
  });
});

describe("stream outcomes and reconnect", () => {
  it("maps the stream's HTTP status", () => {
    assert.equal(streamOpenOutcome(200), "open");
    assert.equal(streamOpenOutcome(204), "closed");
    assert.equal(streamOpenOutcome(401), "reauth");
    assert.equal(streamOpenOutcome(403), "forbidden");
    assert.equal(streamOpenOutcome(404), "gone");
    assert.equal(streamOpenOutcome(500), "retry");
    assert.equal(streamOpenOutcome(0), "retry");
  });

  it("reconnects after 3 s, doubling to at most 30 s", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 10].map(reconnectDelayMs), [3000, 6000, 12000, 24000, 30000, 30000]);
  });
});

describe("push routing", () => {
  it("a chat push opens that trip's chat; other trip pushes open the trip", () => {
    assert.equal(notificationRoute({ type: "trip_chat", tripId: 12, messageId: 99 }), "/trip/12/chat");
    assert.equal(notificationRoute({ type: "trip_chat", tripId: "12", messageId: "99" }), "/trip/12/chat");
    assert.equal(notificationRoute({ type: "trip_status", tripId: 12 }), "/trip/12");
    assert.equal(notificationRoute({ tripId: 5 }), "/trip/5");
  });

  it("ignores pushes without a valid trip id", () => {
    for (const data of [null, undefined, {}, { type: "trip_chat" }, { tripId: "12/../x" }, { tripId: -1 }, { tripId: 1.5 }]) {
      assert.equal(notificationRoute(data), null, JSON.stringify(data));
    }
  });

  it("a cancelled e-jeep trip opens the ticket, or the list when the server does not say which one", () => {
    assert.equal(notificationRoute({ type: "fixed_loop_cancelled", runId: 4, reservationId: 31 }), "/reservation/31");
    assert.equal(notificationRoute({ type: "fixed_loop_cancelled", runId: "4", reservationId: "31" }), "/reservation/31");
    assert.equal(notificationRoute({ type: "fixed_loop_cancelled", runId: 4 }), "/reservations");
    for (const reservationId of ["31/../x", "", -1, 0, 1.5, {}]) {
      assert.equal(notificationRoute({ type: "fixed_loop_cancelled", reservationId }), null, JSON.stringify(reservationId));
    }
  });

  it("an e-trike wait that ended opens its route", () => {
    for (const status of ["served", "expired"]) {
      assert.equal(notificationRoute({ type: "etrike_wait", routeId: 3, waitId: 88, status }), "/etrike/3", status);
    }
    assert.equal(notificationRoute({ type: "etrike_wait", routeId: "3", waitId: "88", status: "served" }), "/etrike/3");
    for (const routeId of [undefined, null, "3/../x", -1, 1.5]) {
      assert.equal(notificationRoute({ type: "etrike_wait", routeId, waitId: 88 }), null, JSON.stringify(routeId));
    }
  });

  it("says what is old after a push about a wait or an e-jeep ticket", () => {
    assert.equal(notificationRefreshes({ type: "etrike_wait", routeId: 3, waitId: 88, status: "served" }), "wait");
    assert.equal(notificationRefreshes({ type: "fixed_loop_cancelled", runId: 4 }), "reservations");
    for (const data of [null, undefined, "x", {}, { type: "trip_status", tripId: 7 }, { type: "trip_chat", tripId: 7 }]) {
      assert.equal(notificationRefreshes(data), null, JSON.stringify(data));
    }
  });

  it("chatPushTripId only for chat pushes", () => {
    assert.equal(chatPushTripId({ type: "trip_chat", tripId: 3 }), 3);
    assert.equal(chatPushTripId({ tripId: 3 }), null);
  });

  it("notificationTripId reads any trip push", () => {
    assert.equal(notificationTripId({ type: "trip_status", tripId: "7" }), 7);
    assert.equal(notificationTripId({ type: "trip_chat", tripId: 3 }), 3);
    assert.equal(notificationTripId({ tripId: -2 }), null);
    assert.equal(notificationTripId(null), null);
  });

  // Tapping a push for the trip already on screen must not stack a copy.
  it("isRouteOnScreen compares paths only", () => {
    assert.equal(isRouteOnScreen("/trip/7", "/trip/7"), true);
    assert.equal(isRouteOnScreen("/trip/7", "/trip/7/"), true);
    assert.equal(isRouteOnScreen("/trip/7", "/trip/7?x=1"), true);
    assert.equal(isRouteOnScreen("/trip/7", "/trip/70"), false);
    assert.equal(isRouteOnScreen("/trip/7/chat", "/trip/7"), false);
    assert.equal(isRouteOnScreen("/trip/7", "/ctrike"), false);
    assert.equal(isRouteOnScreen("/trip/7", null), false);
    assert.equal(isRouteOnScreen("/etrike/3", "/etrike/3"), true);
    assert.equal(isRouteOnScreen("/reservations", "/reservation/31"), false);
  });
});

describe("jwtSubject", () => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  it("reads the token's subject without verifying it", () => {
    assert.equal(jwtSubject(`${b64({ alg: "HS256" })}.${b64({ sub: "user-a" })}.sig`), "user-a");
  });
  it("returns null for anything else", () => {
    assert.equal(jwtSubject(null), null);
    assert.equal(jwtSubject("garbage"), null);
    assert.equal(jwtSubject(`x.${b64({ nosub: 1 })}.y`), null);
    assert.equal(jwtSubject("a.%%%.c"), null);
  });
});

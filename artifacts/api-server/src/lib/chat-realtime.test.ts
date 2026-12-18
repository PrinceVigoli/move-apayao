import assert from "node:assert/strict";
import test from "node:test";

// The in-process fallback (REDIS_URL unset), exact for a single instance.
delete process.env.REDIS_URL;

test("presence: a stream marks its user present; closing another device's stream keeps the mark", async () => {
  const realtime = await import("./chat-realtime");
  realtime.resetChatMemoryState();
  assert.equal(await realtime.isChatPresent(1, "u"), false);
  await realtime.markChatPresent(1, "u", "phone");
  assert.equal(await realtime.isChatPresent(1, "u"), true);
  assert.equal(await realtime.isChatPresent(2, "u"), false, "presence is per trip");
  assert.equal(await realtime.isChatPresent(1, "other"), false, "and per user");
  // A second device's stream pinged last; the first one closing must not clear it.
  await realtime.markChatPresent(1, "u", "tablet");
  await realtime.clearChatPresence(1, "u", "phone");
  assert.equal(await realtime.isChatPresent(1, "u"), true);
  await realtime.clearChatPresence(1, "u", "tablet");
  assert.equal(await realtime.isChatPresent(1, "u"), false);
});

test("push slot: one per recipient per trip, then coalesced", async () => {
  const realtime = await import("./chat-realtime");
  realtime.resetChatMemoryState();
  assert.equal(await realtime.claimChatPushSlot(7, "r"), true);
  assert.equal(await realtime.claimChatPushSlot(7, "r"), false);
  assert.equal(await realtime.claimChatPushSlot(7, "someone-else"), true);
  assert.equal(await realtime.claimChatPushSlot(8, "r"), true);
});

test("channel events are parsed strictly and carry no message content", async () => {
  const { parseChatChannelEvent } = await import("./chat-realtime");
  assert.deepEqual(parseChatChannelEvent(JSON.stringify({ type: "message", id: 5, driverId: "d" })), {
    type: "message",
    id: 5,
    driverId: "d",
  });
  assert.deepEqual(parseChatChannelEvent(JSON.stringify({ type: "read", userId: "u", lastReadId: 9 })), {
    type: "read",
    userId: "u",
    lastReadId: 9,
  });
  assert.equal(parseChatChannelEvent("{"), null);
  assert.equal(parseChatChannelEvent(JSON.stringify({ type: "message", id: "5" })), null);
  assert.equal(parseChatChannelEvent(JSON.stringify({ type: "other" })), null);
});

test("account deletion handles both chat tables (C17, rule 23)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  assert.match(src, /await eraseAccountChat\(tx,uid\);/);
  const helper = readFileSync(new URL("./chat-db.ts", import.meta.url), "utf8");
  assert.match(helper, /delete from trip_chat_reads where user_id = \$\{userId\}/);
  assert.match(helper, /set kind = 'deleted', body = null, quick_reply_code = null, lat = null, lon = null,\s+sender_id = null/);
});

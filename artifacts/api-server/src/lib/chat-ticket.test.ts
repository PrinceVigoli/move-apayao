import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";

test("a chat ticket carries the user, the trip and the chat scope", async () => {
  const { signChatTicket, verifyChatTicket } = await import("./tokens");
  const ticket = await signChatTicket("user-1", 42);
  assert.deepEqual(await verifyChatTicket(ticket), { userId: "user-1", tripId: 42 });
});

test("a tracking ticket can't open the chat, and a chat ticket can't open tracking", async () => {
  const { signChatTicket, signTrackingTicket, verifyChatTicket, verifyTrackingTicket } = await import("./tokens");
  await assert.rejects(verifyChatTicket(await signTrackingTicket("user-1", 42)));
  await assert.rejects(verifyTrackingTicket(await signChatTicket("user-1", 42)));
});

test("an access token can't open the chat", async () => {
  const { signAccessToken, verifyChatTicket } = await import("./tokens");
  await assert.rejects(verifyChatTicket(await signAccessToken({ sub: "user-1", email: "a@b.c", role: "passenger" })));
});

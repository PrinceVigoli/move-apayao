import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-0123456789";

const { signFixedLoopTicket, verifyFixedLoopTicket, signTrackingTicket } = await import("./tokens");

test("fixed-loop ticket round-trips the user id", async () => {
  const ticket = await signFixedLoopTicket("user-1");
  assert.deepEqual(await verifyFixedLoopTicket(ticket), { userId: "user-1" });
});

test("a trip-tracking ticket cannot open the e-jeep stream", async () => {
  const trip = await signTrackingTicket("user-1", 5);
  await assert.rejects(verifyFixedLoopTicket(trip));
});

test("garbage tickets are rejected", async () => {
  await assert.rejects(verifyFixedLoopTicket("not-a-jwt"));
});

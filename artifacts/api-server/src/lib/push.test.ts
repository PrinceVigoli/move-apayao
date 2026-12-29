import assert from "node:assert/strict";
import test from "node:test";
import { db } from "@workspace/db";
import { logger } from "./logger";
import { sendPushToUser } from "./push";

// Many callers do not wait for it and look at no error. One error that nobody
// looks at ends the whole server, also while it tells the office about an SOS.
test("the database does not answer: the message does not go out, and nothing else happens", async (t) => {
  t.mock.method((db as unknown as { $client: { query: () => unknown } }).$client, "query", async () => {
    throw new Error("timeout exceeded when trying to connect");
  });
  const warn = t.mock.method(logger, "warn", () => {});
  assert.equal(await sendPushToUser("p-1", { title: "Your driver is on the way", body: "Go to the pickup point." }), undefined);
  assert.equal(warn.mock.callCount(), 1);
});

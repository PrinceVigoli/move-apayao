import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";

process.env.JWT_SECRET ??= "only for this test, and long enough for the check";

test("a database that does not answer signs nobody out: a driver's phone would give up its SOS", async (t) => {
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../lib/tokens");
  const { readOptionalUser, requireAuth } = await import("./auth");
  const asked = t.mock.method(db, "select", () => {
    throw new Error("timeout exceeded when trying to connect");
  });
  const request = (token: string) => ({ headers: { authorization: `Bearer ${token}` } }) as Request;
  let status: number | undefined;
  const response = { status: (code: number) => ((status = code), { json() {} }) } as unknown as Response;
  const next = () => assert.fail("nobody is signed in");

  const good = request(await signAccessToken({ sub: "driver-1", email: "driver@example.ph", role: "driver" }));
  // The error handler of the app answers 500, and the phone tries again.
  await assert.rejects(requireAuth(good, response, next), /timeout exceeded/);
  assert.equal(status, undefined);
  assert.equal(await readOptionalUser(good), null, "a public page is still shown");

  asked.mock.resetCalls();
  await requireAuth(request("not a token"), response, next);
  assert.equal(status, 401);
  assert.equal(asked.mock.callCount(), 0);
});

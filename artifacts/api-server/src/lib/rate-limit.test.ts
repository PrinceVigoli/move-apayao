import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, RequestHandler, Response } from "express";

process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
delete process.env.REDIS_URL;
const { officeSosLimiter, reportDownloadLimiter, signInAddressLimiter, signInLimiter } = await import("./rate-limit");
const { signAccessToken } = await import("./tokens");

/** Sends one request through these counters: true when it goes on to the route. `refused` gets what the person reads when it does not. */
async function passes(limiters: RequestHandler[], req: Partial<Request> & { ip: string }, refused: unknown[] = []): Promise<boolean> {
  for (const limiter of limiters) {
    const went = await new Promise<boolean>((resolve, reject) => {
      const res = { headersSent: false, writableEnded: false, setHeader() {}, append() {}, getHeader() {}, status: () => res, send: (body: unknown) => { refused.push(body); resolve(false); } };
      void limiter({ headers: {}, cookies: {}, app: { get: () => false }, ...req } as unknown as Request, res as unknown as Response, (err?: unknown) => (err ? reject(err) : resolve(true)));
    });
    if (!went) return false;
  }
  return true;
}
const times = async (n: number, ask: () => Promise<boolean>) => {
  let through = 0;
  for (let i = 0; i < n; i++) if (await ask()) through++;
  return through;
};

test("ten wrong passwords for one name do not keep the others at the same address from signing in", async () => {
  const signIn = (identifier: unknown, ip = "10.0.0.1") => () => passes([signInAddressLimiter, signInLimiter], { ip, body: { identifier } });
  assert.equal(await times(12, signIn("guest@example.com")), 10);
  assert.equal(await signIn(" Guest@Example.com ")(), false, "the same name, written in another way");
  assert.equal(await signIn("guest@example.com", "10.0.0.2")(), true, "from another address");
  assert.equal(await signIn("rosa@example.com")(), true);

  // A phone number is one name too, whatever stands between the digits.
  assert.equal(await times(6, signIn("0917 123 4567", "10.0.0.3")), 6);
  assert.equal(await times(6, signIn("0917-1234567", "10.0.0.3")), 4);
  // What is no name at all shares one count.
  assert.equal(await times(6, signIn("rosa", "10.0.0.4")), 6);
  assert.equal(await times(6, signIn({ $ne: "" }, "10.0.0.4")), 4);
});

test("one address tries 60 names a minute, not more", async () => {
  let n = 0;
  assert.equal(await times(70, () => passes([signInAddressLimiter, signInLimiter], { ip: "10.0.1.1", body: { identifier: `person${n++}@example.com` } })), 60);
});

test("ten files a minute; who wants an eleventh reads how long to wait", async () => {
  const refused: unknown[] = [];
  assert.equal(await times(11, () => passes([reportDownloadLimiter], { ip: "10.0.3.1" }, refused)), 10);
  assert.deepEqual(refused, [{ error: "Too many downloads. Wait a minute and try again." }]);
});

test("a stranger at the address of the office can't use up what the office may ask about an SOS", async () => {
  const asks = { ip: "10.0.2.1", method: "GET", originalUrl: "/api/admin/sos/active" };
  const signedIn = async (sub: string) => ({ ...asks, headers: { authorization: `Bearer ${await signAccessToken({ sub, email: `${sub}@example.com`, role: "admin" })}` } });
  const [rosa, ben] = [await signedIn("rosa"), await signedIn("ben")];
  const forged = { ...asks, headers: { authorization: "Bearer made-up" } };
  assert.equal(await times(610, () => passes([officeSosLimiter], forged)), 600);
  assert.equal(await passes([officeSosLimiter], asks), false, "without a sign-in the address is counted");
  assert.equal(await times(610, () => passes([officeSosLimiter], rosa)), 600);
  assert.equal(await passes([officeSosLimiter], ben), true);
});

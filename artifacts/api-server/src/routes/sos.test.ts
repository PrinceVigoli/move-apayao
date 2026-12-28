import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import type { OfficeEmail } from "../lib/sos-email";
import router, { sosTestEmailHandler } from "./sos";

/** Presses "Send me a test" as Rosa, with a mail server that takes the e-mail, refuses it, or is not there. */
async function press(server: { configured?: boolean; refuses?: unknown } = {}, body: unknown = {}) {
  const got = { status: 200, body: null as any, headers: {} as Record<string, unknown>, mails: [] as { to: string; email: OfficeEmail }[], logs: [] as unknown[] };
  const req = { user: { id: "u-1", email: "rosa@example.test", role: "municipal_admin" }, body, log: { warn: (...line: unknown[]) => got.logs.push(line) } };
  const res = {
    setHeader(name: string, value: unknown) { got.headers[name] = value; },
    status(code: number) { got.status = code; return res; },
    json(answer: unknown) { got.body = answer; return res; },
  };
  await sosTestEmailHandler({
    configured: () => server.configured ?? true,
    send: async (to, email) => {
      got.mails.push({ to, email });
      if (server.refuses) throw server.refuses;
    },
  })(req as unknown as Request, res as unknown as Response);
  return got;
}

test("the test e-mail goes to the signed-in admin, whatever address the request names", async (t) => {
  const before = process.env.DASHBOARD_DOMAIN;
  t.after(() => { if (before === undefined) delete process.env.DASHBOARD_DOMAIN; else process.env.DASHBOARD_DOMAIN = before; });
  process.env.DASHBOARD_DOMAIN = "admin.example.com";
  const got = await press({}, { to: "somebody@example.test", email: "somebody@example.test" });
  assert.deepEqual([got.status, got.body], [200, { to: "rosa@example.test" }]);
  assert.deepEqual(got.mails.map(({ to, email }) => [to, email.subject]), [["rosa@example.test", "Test of the SOS e-mail"]]);
  assert.match(got.mails[0]!.email.text, /https:\/\/admin\.example\.com\/sos\n/);
  assert.equal(got.headers["Cache-Control"], "no-store");
});

test("a server without a mail account says so and tries nothing", async () => {
  const got = await press({ configured: false });
  assert.deepEqual([got.status, got.body], [503, { error: "The server can't send e-mails yet.", code: "SOS_EMAIL_NOT_SET_UP" }]);
  assert.deepEqual(got.mails, []);
});

test("when the mail server refuses, the admin reads a sentence and the log has no address", async () => {
  const refuses = Object.assign(new Error("550 5.1.1 <rosa@example.test>: unknown"), { code: "EENVELOPE", rejected: ["rosa@example.test"] });
  const got = await press({ refuses });
  assert.deepEqual([got.status, got.body], [502, { error: "The e-mail could not be sent. Try again in a minute.", code: "SOS_EMAIL_FAILED" }]);
  const log = JSON.stringify(got.logs, (_key, value) => (value instanceof Error ? { ...value, message: value.message } : value));
  assert.match(log, /EENVELOPE/);
  assert.doesNotMatch(log, /rosa/);
  assert.equal((await press({ refuses: "no error at all" })).status, 502);
});

test("the test e-mail needs a signed-in admin and is limited", () => {
  const { stack } = router as unknown as { stack: { route?: { path: string; methods: Record<string, boolean>; stack: { name: string; handle: (...args: any[]) => unknown }[] } }[] };
  const route = stack.find((layer) => layer.route?.path === "/admin/sos/test-email" && layer.route.methods.post)?.route;
  assert.ok(route);
  assert.equal(route.stack[0]!.name, "requireAuth");
  assert.equal(route.stack.length, 4, "sign-in, admin scope, limit, answer");
  // The second guard lets the office through, and nobody else.
  for (const [user, allowed] of [
    [{ role: "admin" }, true],
    [{ role: "municipal_admin", municipality: "Luna" }, true],
    [{ role: "municipal_admin", municipality: null }, false],
    [{ role: "driver" }, false],
  ] as const) {
    let through = false;
    const res = { status: () => res, json: () => res };
    route.stack[1]!.handle({ user }, res, () => { through = true; });
    assert.equal(through, allowed, JSON.stringify(user));
  }
});

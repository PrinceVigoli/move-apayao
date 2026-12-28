import assert from "node:assert/strict";
import { test } from "node:test";
import { emailEach, SOS_EMAIL_RETRY_MS } from "./sos-notify";

/** A mail server that refuses an address as often as `refusals` says, and a clock that needs no time. */
function office(refusals: Record<string, number> = {}) {
  const tries: string[] = [];
  const waits: number[] = [];
  return {
    tries,
    waits,
    send: async (to: string) => {
      tries.push(to);
      if (tries.filter((tried) => tried === to).length <= (refusals[to] ?? 0)) throw new Error("550 refused");
    },
    stillOpen: async () => true,
    wait: async (ms: number) => { waits.push(ms); },
  };
}
const never = () => new Promise<never>(() => {});
const soon = () => new Promise((resolve) => setImmediate(resolve));

test("the e-mail goes to everybody at once, also while the first address is slow", async () => {
  const mail = office();
  void emailEach(["slow@example.test", "ana@example.test", "ben@example.test"], {
    ...mail,
    send: (to) => (mail.tries.push(to), to.startsWith("slow") ? never() : Promise.resolve()),
  });
  assert.deepEqual(mail.tries, ["slow@example.test", "ana@example.test", "ben@example.test"]);
});

test("an address that fails gets one more try after 30 seconds; the others get one e-mail", async () => {
  assert.equal(SOS_EMAIL_RETRY_MS, 30_000);

  const back = office({ "ben@example.test": 1 });
  assert.deepEqual(await emailEach(["ana@example.test", "ben@example.test", "cora@example.test"], back), { sent: 3, failed: 0 });
  assert.deepEqual(back.tries, ["ana@example.test", "ben@example.test", "cora@example.test", "ben@example.test"]);
  assert.deepEqual(back.waits, [30_000]);

  const gone = office({ "ben@example.test": 99 });
  assert.deepEqual(await emailEach(["ana@example.test", "ben@example.test"], gone), { sent: 1, failed: 1 });
  assert.equal(gone.tries.filter((to) => to === "ben@example.test").length, 2, "not a third time");
});

test("the second try of one address does not wait for another that hangs", async () => {
  const mail = office({ "ben@example.test": 1 });
  void emailEach(["slow@example.test", "ben@example.test"], {
    ...mail,
    send: (to) => (to.startsWith("slow") ? never() : mail.send(to)),
  });
  await soon();
  assert.deepEqual(mail.tries, ["ben@example.test", "ben@example.test"]);
});

test("no second try when the SOS is closed by then, or when that can't be read", async () => {
  for (const stillOpen of [async () => false, async () => { throw new Error("no database"); }]) {
    const mail = office({ "ana@example.test": 1 });
    assert.deepEqual(await emailEach(["ana@example.test"], { ...mail, stillOpen }), { sent: 0, failed: 1 });
    assert.equal(mail.tries.length, 1);
    assert.deepEqual(mail.waits, [30_000], "asked after the wait, not before");
  }
});

test("an address that is there twice gets one e-mail", async () => {
  const mail = office();
  assert.deepEqual(await emailEach(["ana@example.test", "Ana@Example.test", " ana@example.test "], mail), { sent: 1, failed: 0 });
  assert.deepEqual(mail.tries, ["ana@example.test"]);
});

test("nothing makes it throw", async () => {
  const broken = (): never => { throw new Error("broken"); };
  const fails = { send: broken, stillOpen: async () => true, wait: async () => {} };
  assert.deepEqual(await emailEach(["ana@example.test"], fails), { sent: 0, failed: 1 });
  assert.deepEqual(await emailEach(["ana@example.test"], { ...fails, wait: broken }), { sent: 0, failed: 1 });
  assert.deepEqual(await emailEach(["ana@example.test"], { ...fails, stillOpen: broken }), { sent: 0, failed: 1 });
  assert.deepEqual(await emailEach([], fails), { sent: 0, failed: 0 });
});

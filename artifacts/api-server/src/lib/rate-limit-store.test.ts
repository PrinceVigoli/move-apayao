import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { rateLimit } from "express-rate-limit";
import type { Request, Response } from "express";
import { logger } from "./logger";
import { RateLimitStore, askRedis } from "./rate-limit-store";

/** Redis, played here: it counts as the script of the store does, or it is away. */
function redis(t: TestContext) {
  const lines: unknown[][] = [];
  t.mock.method(logger, "warn", (...line: unknown[]) => { lines.push(line); });
  const counts = new Map<string, number>();
  const play = { state: "up" as "up" | "refuses" | "hangs", scripts: false, asked: 0, lines };
  const send = async (...[command, what, , key]: string[]): Promise<unknown> => {
    play.asked++;
    if (play.state === "refuses") throw new Error("connect ECONNREFUSED");
    if (play.state === "hangs") return new Promise(() => {});
    if (command === "SCRIPT") return ((play.scripts = true), "sha");
    if (command !== "EVALSHA") throw new Error(`unknown: ${command} ${what}`);
    if (!play.scripts) throw Object.assign(new Error("NOSCRIPT No matching script"), { name: "ReplyError" });
    counts.set(key!, (counts.get(key!) ?? 0) + 1);
    return [counts.get(key!), 60_000];
  };
  return { play, send };
}

/** One request from this address: "through", "429", or the error that would become a 500. */
function asker(limit: number, store: RateLimitStore) {
  const limiter = rateLimit({ windowMs: 60_000, limit, store, standardHeaders: true, legacyHeaders: false });
  return (ip = "10.0.0.1") =>
    new Promise<string>((resolve) => {
      const res = { headersSent: false, writableEnded: false, setHeader() {}, append() {}, getHeader() {}, status: (code: number) => (resolve(String(code)), res), send: () => res };
      void limiter({ ip, app: { get: () => false }, headers: {}, method: "GET", path: "/" } as unknown as Request, res as unknown as Response, (err?: unknown) =>
        resolve(err ? `error: ${(err as Error).message}` : "through"),
      );
    });
}

test("requests are counted in Redis while it answers", async (t) => {
  const { play, send } = redis(t);
  const ask = asker(2, new RateLimitStore("a:", askRedis(send)));
  const other = asker(2, new RateLimitStore("a:", askRedis(send)));
  assert.deepEqual([await ask(), await other(), await ask(), await ask("10.0.0.2")], ["through", "through", "429", "through"], "two servers count together");
  play.scripts = false; // Redis was started again and has forgotten the script.
  assert.deepEqual([await ask("10.0.0.3"), play.lines], ["through", []]);
});

test("while Redis is away every request gets through at once, and the limit still holds", async (t) => {
  const { play, send } = redis(t);
  play.state = "refuses";
  const ask = asker(2, new RateLimitStore("a:", askRedis(send)));
  // An error that nobody looks at would stop the whole server: the store loads its scripts when it is made.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([await ask(), await ask(), await ask(), await ask("10.0.0.2")], ["through", "through", "429", "through"]);
  assert.equal(play.lines.length, 1, "one line in the log, not one for each request");
});

test("a Redis that does not answer costs one second once, then it is left alone for ten", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { play, send } = redis(t);
  const asking = askRedis(send);
  const [ask, askOther] = [asker(5, new RateLimitStore("a:", asking)), asker(5, new RateLimitStore("b:", asking))];
  assert.equal(await ask(), "through");
  play.state = "hangs";
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await new Promise((resolve) => setImmediate(resolve)); };
  let first = "waits";
  void ask().then((answer) => { first = answer; });
  await tick(0); // the question is on its way
  await tick(999);
  assert.equal(first, "waits");
  await tick(1);
  assert.equal(first, "through");

  const before = play.asked;
  assert.deepEqual([await ask(), await askOther()], ["through", "through"], "nobody waits again, at no counter");
  assert.equal(play.asked, before);
  play.state = "up";
  await tick(10_000);
  assert.equal(await ask(), "through");
  assert.ok(play.asked > before, "asked again");
});

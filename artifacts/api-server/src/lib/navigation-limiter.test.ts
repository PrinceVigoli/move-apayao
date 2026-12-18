import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { NAV_RATE_LIMITED_BODY, navigationRouteLimiter } from "./rate-limit";

/**
 * Part 25 / review M2: the 31st route request in a minute gets a coded JSON
 * 429 so the app keeps its current route instead of falling back to Google.
 * A local loopback server only (in-memory store, no Redis, no OSRM).
 */
test("navigationRouteLimiter: 30 a minute per driver, then 429 NAV_RATE_LIMITED", async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: String(req.headers["x-user"]) };
    next();
  });
  app.get("/nav", navigationRouteLimiter, (_req, res) => {
    res.json({ ok: true });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const get = (user: string) => fetch(`http://127.0.0.1:${port}/nav`, { headers: { "x-user": user } });
  try {
    for (let i = 0; i < 30; i++) assert.equal((await get("driver-a")).status, 200);
    const limited = await get("driver-a");
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
    assert.deepEqual(await limited.json(), NAV_RATE_LIMITED_BODY);
    // Keyed per driver: another driver is unaffected.
    assert.equal((await get("driver-b")).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

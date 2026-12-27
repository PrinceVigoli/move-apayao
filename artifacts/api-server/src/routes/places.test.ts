import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import express, { type Request, type Response as Answer } from "express";
import { placeSearchLimiter } from "../lib/rate-limit";
import { requireAuth } from "../middlewares/auth";
import router from "./places";

/**
 * What the passenger app gets, also versions installed long ago: any status but
 * 2xx or `unavailable` makes it say "Tap the map instead".
 */
type Handler = (req: Request, res: Answer) => Promise<void>;
type Layer = { route?: { path: string; stack: { handle: unknown }[] } };

const REAL_FETCH = globalThis.fetch;
const savedKey = process.env.GOOGLE_PLACES_API_KEY;
beforeEach(() => { process.env.GOOGLE_PLACES_API_KEY = "KEY"; });
afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  if (savedKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
  else process.env.GOOGLE_PLACES_API_KEY = savedKey;
});

const handlesOf = (path: string) =>
  (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.map((s) => s.handle);

const get = async (path: string, query: Record<string, unknown>) => {
  const got = { status: 200, body: undefined as unknown };
  const res = { status(code: number) { got.status = code; return this; }, json(body: unknown) { got.body = body; } };
  await (handlesOf(path).at(-1) as Handler)({ query } as unknown as Request, res as unknown as Answer);
  return got;
};
/** Google gives this answer, or throws it. The list has what Google was asked. */
const google = (answer: unknown, status = 200) => {
  const asked: { url: URL; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url: new URL(url), body: JSON.parse(String(init?.body ?? "{}")) });
    if (answer instanceof Error) throw answer;
    return Response.json(answer, { status });
  }) as unknown as typeof fetch;
  return asked;
};
const TOKEN = "1798361530610-k3j9x0q2m7d";
const NO = { error: { code: 429, message: "Quota exceeded", status: "RESOURCE_EXHAUSTED" } };

test("both need a sign-in, then count in the limit for paid searches", () => {
  for (const path of ["/places/search", "/places/details"]) {
    assert.deepEqual(handlesOf(path).slice(0, -1), [requireAuth, placeSearchLimiter], path);
  }
});

test("the limit: 60 paid questions a minute for each person, both kinds together", async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { user: { id: string } }).user = { id: String(req.headers["x-user"]) };
    next();
  });
  app.get(["/search", "/details"], placeSearchLimiter, (_req, res) => { res.json({}); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const ask = (user: string, path: string) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers: { "x-user": user } });
  try {
    for (let i = 0; i < 60; i++) assert.equal((await ask("a", i % 2 ? "/search" : "/details")).status, 200);
    const refused = await ask("a", "/search");
    assert.equal(refused.status, 429);
    assert.equal(((await refused.json()) as { code: string }).code, "PLACES_RATE_LIMITED");
    assert.equal((await ask("b", "/search")).status, 200, "same network, another person");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("search: the list, trimmed text", async () => {
  const asked = google({ suggestions: [{ placePrediction: { placeId: "p1", structuredFormat: { mainText: { text: "Pudtol Public Market" }, secondaryText: { text: "Pudtol, Apayao" } } } }] });
  assert.deepEqual(await get("/places/search", { q: "  public market ", sessiontoken: TOKEN }), {
    status: 200, body: { predictions: [{ placeId: "p1~Pudtol Public Market", primary: "Pudtol Public Market", secondary: "Pudtol, Apayao" }] },
  });
  assert.equal(asked[0]!.body.input, "public market");
  assert.equal(asked[0]!.body.sessionToken, TOKEN);
});

test("search: one letter, or no text, asks nobody", async () => {
  const asked = google({});
  for (const q of ["p", "  p ", "", undefined, ["market", "hall"]]) {
    assert.deepEqual(await get("/places/search", { q }), { status: 200, body: { predictions: [] } });
  }
  assert.deepEqual(asked, []);
});

test("search: no key is marked unavailable, and the key is read each time", async () => {
  const asked = google({});
  for (const key of [undefined, "", "  "]) {
    if (key === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = key;
    assert.deepEqual(await get("/places/search", { q: "market" }), { status: 200, body: { predictions: [], unavailable: true } });
  }
  assert.deepEqual(asked, []);
});

test("search: a failure is never an empty list", async () => {
  google(NO, 429);
  assert.deepEqual(await get("/places/search", { q: "market" }), {
    status: 502, body: { error: "Place search unavailable", googleStatus: "RESOURCE_EXHAUSTED" },
  });
  google(new TypeError("fetch failed"));
  assert.deepEqual(await get("/places/search", { q: "market" }), { status: 502, body: { error: "Place search unavailable" } });
});

test("details: where the place is", async () => {
  const asked = google({ location: { latitude: 18.2348, longitude: 121.3725 }, formattedAddress: "69MF+W2J, Pudtol, Apayao" });
  assert.deepEqual(await get("/places/details", { placeId: "p1~Pudtol Public Market", sessiontoken: TOKEN }), {
    status: 200, body: { lat: 18.2348, lon: 121.3725, address: "Pudtol Public Market, 69MF+W2J, Pudtol, Apayao" },
  });
  assert.equal(asked[0]!.url.pathname, "/v1/places/p1");
  assert.equal(asked[0]!.url.searchParams.get("sessionToken"), TOKEN);
});

test("details: no id, no key, no position, no answer", async () => {
  const asked = google({});
  assert.deepEqual(await get("/places/details", { placeId: " " }), { status: 400, body: { error: "Missing placeId" } });
  delete process.env.GOOGLE_PLACES_API_KEY;
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), { status: 503, body: { error: "Place lookup unavailable" } });
  assert.deepEqual(asked, []);
  process.env.GOOGLE_PLACES_API_KEY = "KEY";
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), {
    status: 502, body: { error: "Place lookup unavailable", googleStatus: "NO_LOCATION" },
  });
  google(new TypeError("fetch failed"));
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), { status: 502, body: { error: "Place lookup unavailable" } });
});

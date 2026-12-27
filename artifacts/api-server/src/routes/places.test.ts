import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Request, Response as Answer } from "express";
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
/** Google gives this answer, or throws it. */
const google = (answer: unknown, status = 200) => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    if (answer instanceof Error) throw answer;
    return Response.json(answer, { status });
  }) as unknown as typeof fetch;
  return urls;
};
const NO = { error: { code: 429, message: "Quota exceeded", status: "RESOURCE_EXHAUSTED" } };

test("both need a sign-in, then count in the limit for paid searches", () => {
  for (const path of ["/places/search", "/places/details"]) {
    assert.deepEqual(handlesOf(path).slice(0, -1), [requireAuth, placeSearchLimiter], path);
  }
});

test("search: the list, trimmed text", async () => {
  google({ suggestions: [{ placePrediction: { placeId: "p1", structuredFormat: { mainText: { text: "Pudtol Public Market" }, secondaryText: { text: "Pudtol, Apayao" } } } }] });
  assert.deepEqual(await get("/places/search", { q: "  public market ", sessiontoken: "1798361530610-k3j9x0q2m7d" }), {
    status: 200, body: { predictions: [{ placeId: "p1", primary: "Pudtol Public Market", secondary: "Pudtol, Apayao" }] },
  });
});

test("search: one letter, or no text, asks nobody", async () => {
  const urls = google({});
  for (const q of ["p", "  p ", "", undefined, ["market", "hall"]]) {
    assert.deepEqual(await get("/places/search", { q }), { status: 200, body: { predictions: [] } });
  }
  assert.deepEqual(urls, []);
});

test("search: no key is marked unavailable, and the key is read each time", async () => {
  const urls = google({});
  for (const key of [undefined, "", "  "]) {
    if (key === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = key;
    assert.deepEqual(await get("/places/search", { q: "market" }), { status: 200, body: { predictions: [], unavailable: true } });
  }
  assert.deepEqual(urls, []);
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
  google({ location: { latitude: 18.2348, longitude: 121.3725 }, formattedAddress: "69MF+W2J, Pudtol, Apayao" });
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), {
    status: 200, body: { lat: 18.2348, lon: 121.3725, address: "69MF+W2J, Pudtol, Apayao" },
  });
});

test("details: no id, no key, no position, no answer", async () => {
  const urls = google({});
  assert.deepEqual(await get("/places/details", { placeId: " " }), { status: 400, body: { error: "Missing placeId" } });
  delete process.env.GOOGLE_PLACES_API_KEY;
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), { status: 503, body: { error: "Place lookup unavailable" } });
  assert.deepEqual(urls, []);
  process.env.GOOGLE_PLACES_API_KEY = "KEY";
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), {
    status: 502, body: { error: "Place lookup unavailable", googleStatus: "NO_LOCATION" },
  });
  google(new TypeError("fetch failed"));
  assert.deepEqual(await get("/places/details", { placeId: "p1" }), { status: 502, body: { error: "Place lookup unavailable" } });
});

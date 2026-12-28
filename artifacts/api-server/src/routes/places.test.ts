import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import express, { type Request, type Response as Answer } from "express";
import { logger } from "../lib/logger";
import type { StoredPlace } from "../lib/places";
import { placeSearchLimiter } from "../lib/rate-limit";
import { requireAuth } from "../middlewares/auth";
import { createPlacesRouter, type OwnList } from "./places";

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

/** Our own list of places. It also keeps which ones were asked for by id. */
const ownList = (places: StoredPlace[]) => {
  const askedIds: number[] = [];
  const own: OwnList = {
    all: async () => places,
    one: async (id) => { askedIds.push(id); return places.find((p) => p.id === id) ?? null; },
  };
  return { ...own, askedIds };
};
const NONE = ownList([]);
const failing = (): Promise<never> => Promise.reject(new Error("no database"));
const UNREADABLE: OwnList = { all: failing, one: failing };
const place = (id: number, name: string, change: Partial<StoredPlace> = {}): StoredPlace => ({
  id, name, otherNames: [], kind: "market", municipality: "Pudtol", lat: 18.2348, lon: 121.3725, shown: true,
  osmId: null, updatedAt: new Date("2026-12-28T00:00:00Z"), ...change,
});

const handlesOf = (path: string, own: OwnList = NONE) =>
  (createPlacesRouter(own) as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.map((s) => s.handle);

const get = async (path: string, query: Record<string, unknown>, own?: OwnList) => {
  const got = { status: 200, body: undefined as unknown };
  const res = { status(code: number) { got.status = code; return this; }, json(body: unknown) { got.body = body; } };
  await (handlesOf(path, own).at(-1) as Handler)({ query } as unknown as Request, res as unknown as Answer);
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
    status: 200, body: { predictions: [{ placeId: "p1~Pudtol Public Market", primary: "Pudtol Public Market", secondary: "Google Maps · Pudtol, Apayao" }] },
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

const GOOGLE_MARKET = { suggestions: [{ placePrediction: { placeId: "p1", structuredFormat: { mainText: { text: "Luna Market" } } } }] };
const GOOGLE_ROW = { placeId: "p1~Luna Market", primary: "Luna Market", secondary: "Google Maps" };

test("search: a place of ours is the answer, and Google is not asked, also without a key", async () => {
  const asked = google(GOOGLE_MARKET);
  const own = ownList([place(7, "Pudtol Public Market"), place(8, "Turod", { kind: "barangay", municipality: "Luna" })]);
  const ours = { status: 200, body: { predictions: [{ placeId: "own:7", primary: "Pudtol Public Market", secondary: "Pudtol · © OpenStreetMap" }] } };
  assert.deepEqual(await get("/places/search", { q: " palengke pudtol ", sessiontoken: TOKEN }, own), ours);
  delete process.env.GOOGLE_PLACES_API_KEY;
  assert.deepEqual(await get("/places/search", { q: "market" }, own), ours);
  assert.deepEqual(asked, []);
});

test("search: at most 8 places of ours", async () => {
  const own = ownList(Array.from({ length: 12 }, (_, i) => place(i + 1, `Market ${i + 1}`)));
  const { body } = await get("/places/search", { q: "market" }, own);
  assert.equal((body as { predictions: unknown[] }).predictions.length, 8);
});

test("search: none of ours, so Google is asked the same, and only its rows come", async () => {
  const asked = google(GOOGLE_MARKET);
  const own = ownList([place(8, "Turod", { kind: "barangay" })]);
  assert.deepEqual(await get("/places/search", { q: " luna market ", sessiontoken: TOKEN }, own), { status: 200, body: { predictions: [GOOGLE_ROW] } });
  assert.deepEqual([asked.length, asked[0]!.body.input, asked[0]!.body.sessionToken], [1, "luna market", TOKEN]);
});

test("search: our list can't be read, so Google is asked; the log has the error, not the typed words", async (t) => {
  const log = t.mock.method(logger, "error", () => {});
  google(GOOGLE_MARKET);
  assert.deepEqual(await get("/places/search", { q: "luna market" }, UNREADABLE), { status: 200, body: { predictions: [GOOGLE_ROW] } });
  assert.equal(log.mock.callCount(), 1);
  const [fields, message] = log.mock.calls[0]!.arguments as unknown as [{ err: Error }, string];
  assert.equal(fields.err.message, "no database");
  assert.deepEqual([Object.keys(fields), message], [["err"], "Own list of places unavailable"]);

  delete process.env.GOOGLE_PLACES_API_KEY;
  assert.deepEqual(await get("/places/search", { q: "luna market" }, UNREADABLE), { status: 200, body: { predictions: [], unavailable: true } });
});

test("search: odd questions get an answer; a long text is cut at 100 letters, also for our list", async () => {
  const asked = google({});
  const own = ownList([place(1, "Turod"), place(2, "a".repeat(100))]);
  for (const q of ["ng sa", "!!", "🙂🙂", "'%_\\", "constructor", "b".repeat(5000), `${"b".repeat(99)}🙂🙂`]) {
    assert.deepEqual(await get("/places/search", { q }, own), { status: 200, body: { predictions: [] } }, q.slice(0, 20));
  }
  assert.equal(asked.at(-2)!.body.input, "b".repeat(100));
  assert.equal(asked.at(-1)!.body.input, `${"b".repeat(99)}🙂`, "no half sign");
  const before = asked.length;
  const { body } = await get("/places/search", { q: "a".repeat(5000) }, own);
  assert.deepEqual((body as { predictions: { placeId: string }[] }).predictions.map((p) => p.placeId), ["own:2"]);
  assert.equal(asked.length, before);
});

test("details: a place of ours needs no key and no Google", async () => {
  const asked = google({});
  delete process.env.GOOGLE_PLACES_API_KEY;
  const own = ownList([place(7, "Pudtol Public Market")]);
  assert.deepEqual(await get("/places/details", { placeId: "own:7", sessiontoken: TOKEN }, own), {
    status: 200, body: { lat: 18.2348, lon: 121.3725, address: "Pudtol Public Market, Pudtol, Apayao" },
  });
  assert.deepEqual(asked, []);
});

test("details: an id of ours that no place has is not found, and never reaches Google", async () => {
  const asked = google({ location: { latitude: 1, longitude: 2 } });
  const own = ownList([place(7, "Pudtol Public Market")]);
  for (const placeId of ["own:8", "own:0", "own:-1", "own:1e3", "own:99999999999", "own:"]) {
    assert.deepEqual(await get("/places/details", { placeId }, own), { status: 404, body: { error: "Place not found" } }, placeId);
  }
  assert.deepEqual(own.askedIds, [8], "only an id the table can hold is looked up");
  assert.deepEqual(asked, []);
});

test("details: our list can't be read, answered like a failure of Google", async (t) => {
  const log = t.mock.method(logger, "error", () => {});
  const asked = google({});
  assert.deepEqual(await get("/places/details", { placeId: "own:7" }, UNREADABLE), { status: 502, body: { error: "Place lookup unavailable" } });
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(asked, []);
});

test("the public file: no sign-in, a GeoJSON file to save, with exactly the places passengers can find", async () => {
  const own = ownList([place(7, `<b>Niña's "Store"</b>`), place(9, "Turod", { osmId: "node/9" })]);
  const app = express();
  app.use(createPlacesRouter(own));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/places/open-data`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /^application\/geo\+json(;|$)/);
    assert.equal(res.headers.get("content-disposition"), 'attachment; filename="move-apayao-places.geojson"');
    const file = (await res.json()) as { generatedAt: string; features: { id: number; properties: { name: string } }[] };
    assert.deepEqual(file.features.map((f) => [f.id, f.properties.name]), [[7, `<b>Niña's "Store"</b>`], [9, "Turod"]]);
    assert.ok(Math.abs(Date.now() - Date.parse(file.generatedAt)) < 60_000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the public file: our list can't be read, so the answer is untouched and the server's own 500 is not a file to save", async () => {
  const handler = handlesOf("/places/open-data", UNREADABLE).at(-1) as Handler;
  await assert.rejects(handler({} as Request, {} as Answer), { message: "no database" });
});

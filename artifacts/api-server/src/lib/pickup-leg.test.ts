import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { quotePickupLegs as quote } from "./pickup-leg";
import { haversineKm } from "./service-area";

/**
 * Release 2, contract 3.3 and design ST 2.3: the driver's road to the pickup.
 * OSRM is a small local server, reached through OSRM_URL (read at call time).
 */
const PICKUP = { lat: 18.3, lon: 121.37 };
const NEAR = { driverId: "near", lat: 18.31, lon: 121.37 };
const FAR = { driverId: "far", lat: 18.33, lon: 121.38 };

let server: Server;
let requests: string[] = [];
let answer: { status?: number; body?: unknown; hang?: boolean } = {};
let baseUrl: string;
const savedUrl = process.env.OSRM_URL;

/** What the server must fall back to: the straight line times 1.3, 3 decimals. */
const guess = (from: { lat: number; lon: number }) => Math.round(haversineKm(from, PICKUP) * 1.3 * 1000) / 1000;

before(async () => {
  server = createServer((req, res) => {
    requests.push(req.url!);
    if (answer.hang) return;
    res.writeHead(answer.status ?? 200, { "content-type": "application/json" });
    res.end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (savedUrl === undefined) delete process.env.OSRM_URL;
  else process.env.OSRM_URL = savedUrl;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  requests = [];
  answer = {};
  process.env.OSRM_URL = baseUrl;
});

test("uses the OSRM table distance: one call for every driver, km with 3 decimals", async () => {
  answer = { body: { code: "Ok", distances: [[1500.4567], [3987.1]] } };
  const legs = await quote(PICKUP, [NEAR, FAR]);
  assert.deepEqual([...legs], [
    ["near", { km: 1.5, source: "osrm" }],
    ["far", { km: 3.987, source: "osrm" }],
  ]);
  assert.equal(requests.length, 1);
  const url = new URL(requests[0]!, baseUrl);
  // OSRM reads lon,lat. Drivers first, the pickup last: the distance is driver to pickup, not back.
  assert.equal(url.pathname, "/table/v1/driving/121.370000,18.310000;121.380000,18.330000;121.370000,18.300000");
  assert.equal(url.searchParams.get("sources"), "0;1");
  assert.equal(url.searchParams.get("destinations"), "2");
  assert.equal(url.searchParams.get("annotations"), "distance");
});

test("a time-out after 1.5 s falls back to 1.3 x the straight line", async () => {
  answer = { hang: true };
  const started = performance.now();
  const legs = await quote(PICKUP, [NEAR, FAR]);
  const tookMs = performance.now() - started;
  assert.deepEqual(legs.get("near"), { km: guess(NEAR), source: "straight_line" });
  assert.deepEqual(legs.get("far"), { km: guess(FAR), source: "straight_line" });
  assert.equal(requests.length, 1);
  assert.ok(tookMs >= 1_300 && tookMs < 4_000, `took ${tookMs} ms`);
  // 0.01 degree of latitude is about 1.112 km, so about 1.446 km here.
  assert.ok(Math.abs(legs.get("near")!.km - 1.446) < 0.002);
});

test("a null or odd cell falls back for that driver only", async () => {
  for (const cell of [null, -1, "12", undefined]) {
    answer = { body: { code: "Ok", distances: [[cell], [3987.1]] } };
    const legs = await quote(PICKUP, [NEAR, FAR]);
    assert.deepEqual(legs.get("near"), { km: guess(NEAR), source: "straight_line" }, String(cell));
    assert.deepEqual(legs.get("far"), { km: 3.987, source: "osrm" }, String(cell));
  }
});

test("a road shorter than the straight line means OSRM has no road there: that driver gets the guess", async () => {
  // OSRM moves each point to its nearest known road. A driver up an unmapped road lands on the
  // main road next to the pickup, and the answer would be a free pickup.
  const straightM = haversineKm(NEAR, PICKUP) * 1000;
  for (const meters of [0, 300, straightM - 250]) {
    answer = { body: { code: "Ok", distances: [[meters], [3987.1]] } };
    const legs = await quote(PICKUP, [NEAR, FAR]);
    assert.deepEqual(legs.get("near"), { km: guess(NEAR), source: "straight_line" }, String(meters));
    assert.deepEqual(legs.get("far"), { km: 3.987, source: "osrm" });
  }
  // Both ends move a little to reach the road, so slightly shorter is still a real answer.
  answer = { body: { code: "Ok", distances: [[1000]] } };
  assert.deepEqual((await quote(PICKUP, [NEAR])).get("near"), { km: 1, source: "osrm" });
});

test("an error answer of any kind falls back and never throws", async () => {
  const bad: (typeof answer)[] = [
    { status: 400, body: { code: "NoSegment" } },
    { status: 500, body: { code: "Ok", distances: [[1000]] } },
    { status: 502, body: "<html>bad gateway</html>" },
    { body: { code: "NoTable" } },
    { body: { code: "Ok" } },
    { body: { code: "Ok", distances: [] } },
    { body: null },
  ];
  for (const next of bad) {
    answer = next;
    const legs = await quote(PICKUP, [NEAR]);
    assert.deepEqual([...legs], [["near", { km: guess(NEAR), source: "straight_line" }]], JSON.stringify(next));
  }
});

test("no OSRM_URL, or skipOsrm, makes no request", async () => {
  const fallback = [["near", { km: guess(NEAR), source: "straight_line" }]];
  assert.deepEqual([...(await quote(PICKUP, [NEAR], { skipOsrm: true }))], fallback);
  for (const unset of ["", "  "]) {
    process.env.OSRM_URL = unset;
    assert.deepEqual([...(await quote(PICKUP, [NEAR]))], fallback);
  }
  delete process.env.OSRM_URL;
  assert.deepEqual([...(await quote(PICKUP, [NEAR]))], fallback);
  assert.equal(requests.length, 0);
});

test("no drivers: an empty answer and no request", async () => {
  assert.equal((await quote(PICKUP, [])).size, 0);
  assert.equal(requests.length, 0);
});

test("a driver standing at the pickup is 0 km, not a missing leg", async () => {
  answer = { body: { code: "Ok", distances: [[0]] } };
  assert.deepEqual((await quote(PICKUP, [{ ...PICKUP, driverId: "here" }])).get("here"), { km: 0, source: "osrm" });
});

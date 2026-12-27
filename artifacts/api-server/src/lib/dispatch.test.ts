import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  OFFER_TTL_MS,
  REQUEST_TTL_MS,
  TERMINAL_OFFER_TTL_MS,
  acceptedNotice,
  nextOfferTarget,
  offerNotice,
  offerPlan,
  pickFromQueue,
  ttlFor,
  type QueueCandidate,
} from "./dispatch";
import type { ServiceClass } from "./service-class";

const BOTH: ServiceClass[] = ["ctrike", "etrike"];
const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 8, minute));

const entry = (
  id: number,
  driverId: string,
  serviceClass: "ctrike" | "etrike",
  minute: number,
): QueueCandidate => ({ id, driverId, serviceClass, joinedAt: at(minute) });

const profile = (userId: string, serviceClass: ServiceClass, capacity = 4) => ({
  userId,
  serviceClass,
  capacity,
});

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

test("terminal offers live 30 s, ordinary offers 30 s", () => {
  assert.equal(TERMINAL_OFFER_TTL_MS, 30_000);
  assert.equal(OFFER_TTL_MS, 30_000);
  assert.equal(ttlFor("terminal"), TERMINAL_OFFER_TTL_MS);
  assert.equal(ttlFor("nearest"), OFFER_TTL_MS);
});

test("OFFER_TTL_MS is defined once (A2): trips.ts and the sweeper import it", () => {
  for (const file of ["../routes/trips.ts", "./trip-sweeper.ts"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(!/const OFFER_TTL_MS\s*=/.test(text), `${file} still defines OFFER_TTL_MS`);
  }
});

test("the search window is 5 minutes, defined once: the sweeper imports it", () => {
  assert.equal(REQUEST_TTL_MS, 5 * 60_000);
  const text = readFileSync(new URL("./trip-sweeper.ts", import.meta.url), "utf8");
  assert.ok(!/const REQUEST_TTL_MS\s*=/.test(text), "trip-sweeper.ts still defines REQUEST_TTL_MS");
  // Worst case for the passenger: an offer made just inside the window runs
  // its full TTL, then the next 5 s sweep releases and cancels the trip.
  assert.ok(REQUEST_TTL_MS + OFFER_TTL_MS + 5_000 <= 6 * 60_000);
});

/* ------------------------------------------------------------------ */
/* pickFromQueue (A1, A3)                                              */
/* ------------------------------------------------------------------ */

test("pickFromQueue returns one line in queue order", () => {
  const order = pickFromQueue(
    [entry(3, "c", "ctrike", 3), entry(1, "a", "ctrike", 1), entry(2, "b", "ctrike", 2)],
    [profile("a", "ctrike"), profile("b", "ctrike"), profile("c", "ctrike")],
    1,
    ["ctrike"],
    new Set(),
  );
  assert.deepEqual(order, ["a", "b", "c"]);
});

test("pickFromQueue never returns an excluded driver; empty means exhausted", () => {
  const queue = [entry(1, "a", "ctrike", 1), entry(2, "b", "ctrike", 2)];
  const profiles = [profile("a", "ctrike"), profile("b", "ctrike")];
  assert.deepEqual(pickFromQueue(queue, profiles, 1, ["ctrike"], new Set(["a"])), ["b"]);
  assert.deepEqual(pickFromQueue(queue, profiles, 1, ["ctrike"], new Set(["a", "b"])), []);
});

test("pickFromQueue never returns an ineligible driver (no eligible profile)", () => {
  const order = pickFromQueue(
    [entry(1, "gone", "ctrike", 1), entry(2, "b", "ctrike", 2)],
    [profile("b", "ctrike")],
    1,
    ["ctrike"],
    new Set(),
  );
  assert.deepEqual(order, ["b"]);
});

test("pickFromQueue applies the class and capacity filters of pickCandidate", () => {
  const queue = [
    entry(1, "small", "etrike", 1),
    entry(2, "jeep", "etrike", 2),
    entry(3, "ok", "etrike", 3),
  ];
  const profiles = [
    profile("small", "etrike", 2),
    profile("jeep", "ejeep", 20), // reclassed while queued: never offered from a trike line
    profile("ok", "etrike", 4),
  ];
  assert.deepEqual(pickFromQueue(queue, profiles, 3, BOTH, new Set()), ["ok"]);
});

test("a class request only uses that class's line", () => {
  const queue = [entry(1, "e1", "etrike", 1), entry(2, "c1", "ctrike", 2)];
  const profiles = [profile("e1", "etrike"), profile("c1", "ctrike")];
  assert.deepEqual(pickFromQueue(queue, profiles, 1, ["ctrike"], new Set()), ["c1"]);
  assert.deepEqual(pickFromQueue(queue, profiles, 1, ["etrike"], new Set()), ["e1"]);
});

test("no class preference: the line whose head waited longest goes first, then the other line", () => {
  const queue = [
    entry(1, "c1", "ctrike", 5),
    entry(2, "e1", "etrike", 1),
    entry(3, "c2", "ctrike", 6),
    entry(4, "e2", "etrike", 9),
  ];
  const profiles = ["c1", "c2"].map((id) => profile(id, "ctrike")).concat(
    ["e1", "e2"].map((id) => profile(id, "etrike")),
  );
  assert.deepEqual(pickFromQueue(queue, profiles, 1, BOTH, new Set()), ["e1", "e2", "c1", "c2"]);
});

test("the line choice is sticky: an attempted head keeps its place and its line (C11)", () => {
  const queue = [
    entry(1, "c1", "ctrike", 5),
    entry(2, "e1", "etrike", 1),
    entry(3, "c2", "ctrike", 6),
    entry(4, "e2", "etrike", 9),
  ];
  const profiles = ["c1", "c2"].map((id) => profile(id, "ctrike")).concat(
    ["e1", "e2"].map((id) => profile(id, "etrike")),
  );
  // e1 declined: e2 (same line) is next even though c1 waited longer than e2.
  assert.deepEqual(pickFromQueue(queue, profiles, 1, BOTH, new Set(["e1"])), ["e2", "c1", "c2"]);
});

/* ------------------------------------------------------------------ */
/* nextOfferTarget / offerPlan (A2, A3)                                */
/* ------------------------------------------------------------------ */

test("expiry of a terminal offer goes to queue #2 with 30 s", () => {
  const target = nextOfferTarget({
    terminalId: 7,
    queue: ["q1", "q2", "q3"],
    attempted: new Set(["q1"]),
    nearest: ["n1", "q1"],
  });
  assert.deepEqual(target, { driverId: "q2", ttlMs: 30_000, mode: "terminal" });
});

test("queue exhausted falls back to nearest with 30 s", () => {
  const target = nextOfferTarget({
    terminalId: 7,
    queue: ["q1"],
    attempted: new Set(["q1"]),
    nearest: ["n1"],
  });
  assert.deepEqual(target, { driverId: "n1", ttlMs: 30_000, mode: "nearest" });
});

test("A,B both attempted → nearest, excluding A and B", () => {
  const target = nextOfferTarget({
    terminalId: 7,
    queue: ["A", "B"],
    attempted: new Set(["A", "B"]),
    nearest: ["A", "B", "C"],
  });
  assert.deepEqual(target, { driverId: "C", ttlMs: 30_000, mode: "nearest" });
});

test("a booking outside every terminal never uses the queue", () => {
  const target = nextOfferTarget({
    terminalId: null,
    queue: ["q1"],
    attempted: new Set(),
    nearest: ["n1"],
  });
  assert.deepEqual(target, { driverId: "n1", ttlMs: 30_000, mode: "nearest" });
});

test("nobody left → null (the trip stays requested)", () => {
  assert.equal(
    nextOfferTarget({ terminalId: 7, queue: ["a"], attempted: new Set(["a", "b"]), nearest: ["b"] }),
    null,
  );
});

test("offerPlan lists queue targets before nearest ones, each driver once", () => {
  const plan = offerPlan({
    terminalId: 1,
    queue: ["q1", "q2"],
    attempted: new Set(),
    nearest: ["q2", "n1", "n1"],
  });
  assert.deepEqual(
    plan.map((t) => [t.driverId, t.mode]),
    [
      ["q1", "terminal"],
      ["q2", "terminal"],
      ["n1", "nearest"],
    ],
  );
});

/* ------------------------------------------------------------------ */
/* Push copy (release 2, contract 3.4)                                 */
/* ------------------------------------------------------------------ */

test("offer push: km to the pickup, km of the trip and the fare; about = a guess", () => {
  const trip = {
    pickupLegKm: 1.4,
    pickupLegSource: "osrm",
    distanceKm: 2,
    fareAmount: 67,
    pickupAddress: "Market",
    dropoffAddress: "School",
  };
  assert.deepEqual(offerNotice(trip), {
    title: "New ride request",
    body: "To pickup 1.4 km · Trip 2.0 km · ₱67\nMarket → School",
  });
  assert.equal(
    offerNotice({ ...trip, pickupLegSource: "straight_line", fareAmount: 67.5 }).body,
    "To pickup about 1.4 km · Trip 2.0 km · ₱67.50\nMarket → School",
  );
  // Booked before release 2: no leg to name.
  assert.equal(offerNotice({ ...trip, pickupLegKm: null, pickupLegSource: null }).body, "Trip 2.0 km · ₱67\nMarket → School");
  const unknown = { pickupLegKm: null, pickupLegSource: null, distanceKm: null, fareAmount: null, pickupAddress: null, dropoffAddress: null };
  assert.equal(offerNotice(unknown).body, "Pickup → Destination");
});

test("accepted push: the fixed fare, or the question", () => {
  assert.deepEqual(acceptedNotice({ fareAmount: 67, fareConfirmStatus: null }), {
    title: "Your driver accepted",
    body: "Your driver is on the way. Fare ₱67.",
  });
  assert.deepEqual(acceptedNotice({ fareAmount: 82, fareConfirmStatus: "pending" }), {
    title: "New fare ₱82",
    body: "Your driver is farther away. Keep the ride or cancel for free within 30 seconds.",
  });
  assert.equal(acceptedNotice({ fareAmount: null, fareConfirmStatus: null }).body, "Your driver is on the way.");
});

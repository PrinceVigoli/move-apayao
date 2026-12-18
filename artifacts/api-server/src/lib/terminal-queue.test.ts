import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  TERMINAL_QUEUE_LEAVE_REASONS,
  TERMINAL_QUEUE_CLASSES,
  TERMINAL_STATUSES,
} from "@workspace/db/schema";
import {
  QUEUE_OUT_OF_RADIUS_DROP_MS,
  QUEUE_RULES,
  isInsideTerminal,
  orderQueue,
  placeInQueue,
  queueOutKey,
  shouldDropForRadius,
  sortTerminalsByDistance,
} from "./terminal-queue";
import { haversineMeters } from "./trail-distance";

const t0 = new Date("2026-12-17T01:00:00.000Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

/* ---------------- place ordering ---------------- */

test("placeInQueue counts from 1 in joined_at order", () => {
  const entries = [
    { id: 3, driverId: "c", joinedAt: at(2000) },
    { id: 1, driverId: "a", joinedAt: at(0) },
    { id: 2, driverId: "b", joinedAt: at(1000) },
  ];
  assert.equal(placeInQueue(entries, "a"), 1);
  assert.equal(placeInQueue(entries, "b"), 2);
  assert.equal(placeInQueue(entries, "c"), 3);
});

test("placeInQueue returns null for a driver who is not in the line", () => {
  assert.equal(placeInQueue([{ id: 1, driverId: "a", joinedAt: t0 }], "z"), null);
  assert.equal(placeInQueue([], "a"), null);
});

test("placeInQueue breaks a tied joined_at by id, so the place never flips (A4 d)", () => {
  const tied = [
    { id: 9, driverId: "late-id", joinedAt: t0 },
    { id: 4, driverId: "early-id", joinedAt: t0 },
  ];
  assert.equal(placeInQueue(tied, "early-id"), 1);
  assert.equal(placeInQueue(tied, "late-id"), 2);
  // Same answer whatever order the rows arrive in.
  assert.equal(placeInQueue([...tied].reverse(), "early-id"), 1);
  assert.equal(placeInQueue([...tied].reverse(), "late-id"), 2);
});

test("orderQueue sorts by (joinedAt, id) and does not mutate its input", () => {
  const input = [
    { id: 5, driverId: "x", joinedAt: at(10) },
    { id: 2, driverId: "y", joinedAt: at(10) },
    { id: 7, driverId: "z", joinedAt: at(0) },
  ];
  const snapshot = JSON.stringify(input);
  assert.deepEqual(
    orderQueue(input).map((e) => e.id),
    [7, 2, 5],
  );
  assert.equal(JSON.stringify(input), snapshot);
});

/* ---------------- inside / outside the radius ---------------- */

const terminal = { lat: 18.2, lon: 121.1, radiusM: 75 };

/** A point `meters` due north of the terminal. */
function north(meters: number) {
  return { lat: terminal.lat + meters / 111_195, lon: terminal.lon };
}

test("isInsideTerminal: the centre is inside", () => {
  assert.equal(isInsideTerminal({ lat: terminal.lat, lon: terminal.lon }, terminal), true);
});

test("isInsideTerminal: exactly on the radius counts as inside (haversine <= radius)", () => {
  // Pick the point, then set the radius to its exact haversine distance.
  const p = north(75);
  const exact = haversineMeters(terminal, p);
  assert.equal(isInsideTerminal(p, { ...terminal, radiusM: exact }), true);
  assert.equal(isInsideTerminal(p, { ...terminal, radiusM: exact - 0.01 }), false);
});

test("isInsideTerminal: just inside and just outside 75 m", () => {
  assert.equal(isInsideTerminal(north(74.5), terminal), true);
  assert.equal(isInsideTerminal(north(75.5), terminal), false);
});

test("isInsideTerminal: non-finite coordinates are never inside", () => {
  assert.equal(isInsideTerminal({ lat: Number.NaN, lon: terminal.lon }, terminal), false);
});

/* ---------------- the 3-minute out-of-radius boundary ---------------- */

test("the out-of-radius drop is 3 minutes", () => {
  assert.equal(QUEUE_OUT_OF_RADIUS_DROP_MS, 3 * 60_000);
});

test("shouldDropForRadius: never outside means no drop", () => {
  assert.equal(shouldDropForRadius(null, t0.getTime()), false);
});

test("shouldDropForRadius: drops at exactly 3 minutes, not one millisecond before", () => {
  const first = t0.getTime();
  assert.equal(shouldDropForRadius(first, first + 3 * 60_000 - 1), false);
  assert.equal(shouldDropForRadius(first, first + 3 * 60_000), true);
  assert.equal(shouldDropForRadius(first, first + 10 * 60_000), true);
});

test("shouldDropForRadius uses the server clock only: a first-outside mark in the future never drops", () => {
  // The mark is always written from the server clock (Date.now() at the ping),
  // never from device capturedAt. A mark "ahead" of now (clock step) is
  // treated as just set.
  const now = t0.getTime();
  assert.equal(shouldDropForRadius(now + 60_000, now), false);
  assert.equal(shouldDropForRadius(Number.NaN, now), false);
});

test("queueOutKey is queue:out:<driverId>", () => {
  assert.equal(queueOutKey("d-1"), "queue:out:d-1");
});

/* ---------------- terminal listing ---------------- */

test("sortTerminalsByDistance: nearest first with distance and insideRadius", () => {
  const terminals = [
    { id: 1, name: "Far", lat: terminal.lat + 0.01, lon: terminal.lon, radiusM: 75 },
    { id: 2, name: "Here", lat: terminal.lat, lon: terminal.lon, radiusM: 75 },
  ];
  const sorted = sortTerminalsByDistance(terminals, north(10));
  assert.deepEqual(
    sorted.map((t) => [t.id, t.insideRadius]),
    [
      [2, true],
      [1, false],
    ],
  );
  assert.equal(sorted[0]!.distanceM, 10);
});

test("sortTerminalsByDistance: without an origin, by name with null distance and not inside", () => {
  const sorted = sortTerminalsByDistance(
    [
      { id: 1, name: "b", lat: 18, lon: 121, radiusM: 75 },
      { id: 2, name: "A", lat: 18, lon: 121, radiusM: 75 },
    ],
    null,
  );
  assert.deepEqual(
    sorted.map((t) => [t.name, t.distanceM, t.insideRadius]),
    [
      ["A", null, false],
      ["b", null, false],
    ],
  );
});

/* ---------------- per-class lines (Part 22) ---------------- */

test("QUEUE_RULES has one entry per trike class, with the default offer rules", () => {
  assert.deepEqual(Object.keys(QUEUE_RULES).sort(), [...TERMINAL_QUEUE_CLASSES].sort());
  for (const cls of TERMINAL_QUEUE_CLASSES) {
    assert.equal(QUEUE_RULES[cls].keepPlaceOnMissedOffer, true);
    assert.equal(QUEUE_RULES[cls].maxConsecutiveExpiredOffers, 3);
  }
});

/* ---------------- status sets match the migration (rule 2) ---------------- */

const migration = readFileSync(
  fileURLToPath(new URL("../../../../lib/db/drizzle/0010_trike_terminals.sql", import.meta.url)),
  "utf8",
);

function checkValues(name: string): string[] {
  const line = migration.split("\n").find((l) => l.includes(`"${name}"`) && l.includes("CHECK"));
  assert.ok(line, `${name} not found`);
  const match = / in \(([^)]*)\)/.exec(line!);
  assert.ok(match, `${name} predicate not found`);
  return match![1]!.split(",").map((s) => s.trim().replace(/'/g, ""));
}

test("TERMINAL_QUEUE_LEAVE_REASONS matches the leave_reason check", () => {
  assert.deepEqual(
    checkValues("trike_terminal_queue_leave_reason_check").sort(),
    [...TERMINAL_QUEUE_LEAVE_REASONS].sort(),
  );
});

test("TERMINAL_QUEUE_CLASSES matches the service_class check", () => {
  assert.deepEqual(
    checkValues("trike_terminal_queue_service_class_check").sort(),
    [...TERMINAL_QUEUE_CLASSES].sort(),
  );
});

test("TERMINAL_STATUSES matches the status check", () => {
  assert.deepEqual(checkValues("trike_terminals_status_check").sort(), [...TERMINAL_STATUSES].sort());
});

test("one open queue entry per driver is a partial unique index on left_at is null", () => {
  const line = migration
    .split("\n")
    .find((l) => l.includes('"trike_terminal_queue_open_driver_idx"'));
  assert.ok(line, "index not found");
  assert.match(line!, /CREATE UNIQUE INDEX/);
  assert.match(line!, /\("driver_id"\)/);
  assert.match(line!, /"left_at" is null/);
});

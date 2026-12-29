import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CANCELLABLE,
  DRIVER_ACTIVE,
  FORCE_CLOSABLE,
  PASSENGER_ACTIVE,
  POSITION_VISIBLE,
  SHAREABLE,
  SOS_RIDE,
  TERMINAL,
  TRIP_STATUSES,
} from "./trip-status";
import { DRIVER_BUSY_TRIP_STATUSES } from "./driver-eligibility";

const migration = (name: string) =>
  readFileSync(new URL(`../../../../lib/db/drizzle/${name}`, import.meta.url), "utf8");

/** The `in (...)` list of a partial unique index's predicate, as a sorted array. */
function indexPredicate(sqlText: string, indexName: string): string[] {
  const line = sqlText.split("\n").find((l) => l.includes(`"${indexName}"`));
  assert.ok(line, `${indexName} not found`);
  const match = /WHERE .* in \(([^)]*)\)/.exec(line!);
  assert.ok(match, `${indexName} has no in (...) predicate`);
  return match![1]!.split(",").map((s) => s.trim().replace(/'/g, "")).sort();
}

const sorted = (values: readonly string[]) => [...values].sort();

test("DRIVER_ACTIVE equals the predicate of trips_active_driver_unique_idx (C1, rule 2)", () => {
  const sqlText = migration("0000_bitter_green_goblin.sql");
  assert.deepEqual(sorted(DRIVER_ACTIVE), indexPredicate(sqlText, "trips_active_driver_unique_idx"));
});

test("PASSENGER_ACTIVE equals the predicate of trips_active_passenger_unique_idx (C1, rule 2)", () => {
  const sqlText = migration("0000_bitter_green_goblin.sql");
  assert.deepEqual(
    sorted(PASSENGER_ACTIVE),
    indexPredicate(sqlText, "trips_active_passenger_unique_idx"),
  );
});

test("the eligibility busy set is DRIVER_ACTIVE", () => {
  assert.deepEqual(sorted(DRIVER_BUSY_TRIP_STATUSES), sorted(DRIVER_ACTIVE));
});

test("sharing starts only once a driver accepted (C1 overrides Part 21)", () => {
  assert.deepEqual(sorted(SHAREABLE), sorted(["accepted", "arrived", "in_progress"]));
  assert.ok(!SHAREABLE.includes("matched" as never));
  assert.deepEqual(sorted(POSITION_VISIBLE), sorted(["accepted", "arrived", "in_progress"]));
});

test("an SOS belongs to a ride the driver has accepted, never to an offer", () => {
  assert.deepEqual(sorted(SOS_RIDE), sorted(DRIVER_ACTIVE.filter((status) => status !== "matched")));
});

test("cancel covers requested..arrived, never in_progress", () => {
  assert.deepEqual(sorted(CANCELLABLE), sorted(["requested", "matched", "accepted", "arrived"]));
});

test("`completing` is transient and in no set; every set is a subset of the status check", () => {
  const sets = { DRIVER_ACTIVE, PASSENGER_ACTIVE, CANCELLABLE, SHAREABLE, POSITION_VISIBLE, SOS_RIDE, TERMINAL, FORCE_CLOSABLE };
  for (const [name, set] of Object.entries(sets)) {
    assert.ok(!(set as readonly string[]).includes("completing"), `${name} contains completing`);
    for (const status of set) assert.ok(TRIP_STATUSES.includes(status), `${name}: ${status}`);
  }
  assert.deepEqual(sorted(TERMINAL), ["cancelled", "completed"]);
});

test("TRIP_STATUSES equals the trips status check constraint", () => {
  const sqlText = migration("0000_bitter_green_goblin.sql");
  const line = sqlText.split("\n").find((l) => l.includes('"trips_status_check"'));
  assert.ok(line);
  const list = /in \(([^)]*)\)/.exec(line!)![1]!.split(",").map((s) => s.trim().replace(/'/g, ""));
  assert.deepEqual(sorted(TRIP_STATUSES), sorted(list));
});

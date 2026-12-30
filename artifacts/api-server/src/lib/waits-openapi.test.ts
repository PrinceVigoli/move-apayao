import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ListStuckTripsResponse } from "@workspace/api-zod";

/**
 * The admin page can be newer than the server. An older server sends neither
 * the names of the drivers nor the e-jeep trips. As long as the contract calls
 * them optional, the type check makes the page say "Could not check the e-jeep
 * trips" where it would otherwise claim that every ride has ended.
 */
const spec = readFileSync(new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** The fields of a schema, and the ones among them that every server has to send. */
function schema(name: string) {
  const block = spec.split(`\n    ${name}:\n`)[1]?.split(/\n {4}\w+:\n/)[0];
  assert.ok(block, `${name} is in the contract`);
  return {
    fields: [...block.matchAll(/^ {8}(\w+):/gm)].map(([, field]) => field),
    required: /^ {6}required: \[(.*)\]$/m.exec(block)?.[1]?.split(", ") ?? assert.fail(`${name} has no list of required fields`),
  };
}

test("the names of the drivers and the e-jeep trips stay optional in the list of rides that nobody ended", () => {
  for (const [name, optional, sinceEver] of [
    ["StuckTrip", "driverName", ["id", "status", "passengerId", "driverId", "since"]],
    ["StuckWalkUp", "driverName", ["id", "status", "driverId", "since"]],
    ["StuckWorkResponse", "ejeepRuns", ["trips", "walkUps", "stuckAfterMinutes"]],
  ] as const) {
    const { fields, required } = schema(name);
    assert.deepEqual([...fields].sort(), [...sinceEver, optional].sort(), name);
    assert.deepEqual(required, sinceEver, `${name}.${optional} is optional, the old fields are not`);
  }
});

test("the answer of an older server still fits", () => {
  const [passengerId, driverId] = ["1", "2"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-${"1".repeat(12)}`);
  const since = "2026-12-28T02:45:00.000Z";
  const older = {
    trips: [
      { id: 409, status: "in_progress", passengerId, driverId, since },
      { id: 410, status: "requested", passengerId, driverId: null, since },
    ],
    walkUps: [{ id: 7, status: "in_progress", driverId, since }],
    stuckAfterMinutes: 180,
  };
  assert.deepEqual(JSON.parse(JSON.stringify(ListStuckTripsResponse.parse(older))), older);
});

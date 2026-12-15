import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RUN_ACTIVE } from "./run-status";

test("RUN_ACTIVE matches the fixed_loop_one_active_run_idx predicate", () => {
  const sql = readFileSync(
    fileURLToPath(new URL("../../../../lib/db/drizzle/0003_fixed_loop_reservations.sql", import.meta.url)),
    "utf8",
  );
  const line = sql.split("\n").find((l) => l.includes('"fixed_loop_one_active_run_idx"'));
  assert.ok(line, "index not found");
  const match = /"status" in \(([^)]*)\)/.exec(line!);
  assert.ok(match, "predicate not found");
  const statuses = match![1]!.split(",").map((s) => s.trim().replace(/'/g, ""));
  assert.deepEqual([...statuses].sort(), [...RUN_ACTIVE].sort());
});

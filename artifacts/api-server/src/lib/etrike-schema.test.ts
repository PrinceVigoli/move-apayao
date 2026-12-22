import assert from "node:assert/strict";
import test from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  ETRIKE_WAIT_END_REASONS,
  ETRIKE_WAIT_STATUSES,
  etrikeDutySessionsTable,
  etrikeWaitsTable,
  loopRoutesTable,
  loopStopsTable,
} from "@workspace/db";

test("loop tables carry the e-trike columns", () => {
  const r = getTableConfig(loopRoutesTable);
  const s = getTableConfig(loopStopsTable);
  const col = (t: typeof r, n: string) => t.columns.find((c) => c.name === n);
  assert.equal(col(r, "stops_version")?.notNull, true);
  assert.equal(col(r, "stops_version")?.default, 1);
  for (const n of ["service", "municipality"]) assert.equal(col(r, n)?.notNull, false);
  assert.equal(col(s, "is_active")?.default, true);
  assert.equal(col(s, "is_end")?.default, false);
  for (const n of ["leg_seconds_to_next", "leg_meters_to_next"]) assert.equal(col(s, n)?.notNull, false);
  const idx = s.indexes.find((i) => i.config.name === "loop_stops_route_sequence_idx")!;
  assert.equal(idx.config.unique, true);
  assert.ok(idx.config.where);
});

test("waits and duty sessions reference users by uuid", () => {
  const w = getTableConfig(etrikeWaitsTable);
  const d = getTableConfig(etrikeDutySessionsTable);
  for (const n of ["passenger_id", "served_by_driver_id"]) {
    assert.equal(w.columns.find((c) => c.name === n)!.getSQLType(), "uuid");
  }
  assert.equal(d.columns.find((c) => c.name === "driver_id")!.getSQLType(), "uuid");
  assert.deepEqual([...ETRIKE_WAIT_STATUSES], ["waiting", "served", "expired", "cancelled"]);
  assert.deepEqual(
    [...ETRIKE_WAIT_END_REASONS],
    ["served", "passenger_cancelled", "expired", "stop_retired", "route_inactive", "account_deleted"],
  );
});

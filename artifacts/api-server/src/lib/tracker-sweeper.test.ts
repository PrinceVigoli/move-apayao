import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { openSilentAlertsSql } from "./tracker-sweeper";
import { TRACCAR_PROTOCOL } from "./tracker-health";

// Ruling (Task 16 review): "tracker silent" is for e-trike Traccar trackers
// only; https_json_v1 e-jeep devices must never get it.
test("the silent sweep only opens alerts for active Traccar trackers, at write time", () => {
  const { sql: text, params } = new PgDialect().sqlToQuery(openSilentAlertsSql());
  const compact = text.replace(/\s+/g, " ");
  assert.equal(TRACCAR_PROTOCOL, "traccar");
  assert.match(compact, /where d\.is_active and d\.protocol = \$\d+ and coalesce\(d\.last_seen_at, d\.created_at\) <= now\(\) - /);
  assert.ok(params.includes("traccar"), "protocol is bound as 'traccar'");
  assert.ok(params.includes(30), "the 30-minute threshold is bound");
  // A14: rows are locked and skipped while ingestion holds them; opens are idempotent.
  assert.match(compact, /for update of d skip locked/);
  assert.match(compact, /on conflict do nothing/);
});

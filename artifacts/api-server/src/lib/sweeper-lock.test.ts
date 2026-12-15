import assert from "node:assert/strict";
import test from "node:test";
import { lockKey } from "./sweeper-lock";

test("a sweeper's lock key is stable and namespaced", () => {
  assert.equal(lockKey("trip-sweeper"), "move-apayao:sweeper:trip-sweeper");
  assert.equal(lockKey("trip-sweeper"), lockKey("trip-sweeper"));
});

test("different sweepers get different lock keys", () => {
  const names = ["trip-sweeper", "push-receipts", "refresh-token-purge"];
  assert.equal(new Set(names.map(lockKey)).size, names.length);
});

test("lock names must be short lowercase identifiers", () => {
  for (const bad of ["", "Trip Sweeper", "a".repeat(64), "trip sweeper", "x'; drop table"]) {
    assert.throws(() => lockKey(bad), bad);
  }
});

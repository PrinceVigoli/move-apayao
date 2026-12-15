import assert from "node:assert/strict";
import test from "node:test";
import { SWEEPER_LOCK_NAMESPACE, lockKey } from "./sweeper-lock";

test("a sweeper's lock key is stable and namespaced", () => {
  assert.equal(lockKey("trip-sweeper"), "move-apayao:sweeper:trip-sweeper");
  assert.equal(lockKey("trip-sweeper"), lockKey("trip-sweeper"));
});

test("the sweeper lock namespace is a fixed int4 for the two-key advisory lock", () => {
  assert.equal(SWEEPER_LOCK_NAMESPACE, 1297045061);
  assert.ok(Number.isInteger(SWEEPER_LOCK_NAMESPACE));
  assert.ok(SWEEPER_LOCK_NAMESPACE > 0 && SWEEPER_LOCK_NAMESPACE <= 2 ** 31 - 1);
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

import assert from "node:assert/strict";
import test from "node:test";

/** Skipped unless TEST_DATABASE_URL points at a disposable Postgres. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

test("two concurrent runExclusive calls with one name: only one runs", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { runExclusive } = await import("./sweeper-lock");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let runs = 0;
  const first = runExclusive("db-test-lock", async () => {
    runs++;
    await held;
    return "first";
  });
  // Give the first call time to take the lock.
  await new Promise((r) => setTimeout(r, 200));
  const second = await runExclusive("db-test-lock", async () => {
    runs++;
    return "second";
  });
  release();
  assert.deepEqual(await first, { ran: true, value: "first" });
  assert.deepEqual(second, { ran: false });
  assert.equal(runs, 1);

  // Once released, the next pass runs.
  assert.deepEqual(await runExclusive("db-test-lock", async () => "third"), { ran: true, value: "third" });
});

test("different names do not block each other", { skip }, async () => {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { runExclusive } = await import("./sweeper-lock");
  const results = await Promise.all([
    runExclusive("db-test-a", async () => "a"),
    runExclusive("db-test-b", async () => "b"),
  ]);
  assert.deepEqual(results, [
    { ran: true, value: "a" },
    { ran: true, value: "b" },
  ]);
});

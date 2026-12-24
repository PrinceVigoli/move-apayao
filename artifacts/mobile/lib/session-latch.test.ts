import { test } from "node:test";
import assert from "node:assert/strict";
import { answeredSince, nextSessionLatch, sessionData, type QuerySnapshot } from "./session-latch";

const data = { user: { termsVersion: null } };
const restored: QuerySnapshot<typeof data> = { data, isFetchedAfterMount: false, isSuccess: true };
const fetched: QuerySnapshot<typeof data> = { data, isFetchedAfterMount: true, isSuccess: true };
// TanStack v5: a failed refetch keeps data but sets status to "error".
const refetchFailed: QuerySnapshot<typeof data> = { data, isFetchedAfterMount: true, isSuccess: false };
const firstFetchFailed: QuerySnapshot<typeof data> = { data: undefined, isFetchedAfterMount: true, isSuccess: false };

test("data restored from disk alone never latches", () => {
  const latched = nextSessionLatch(false, restored, true);
  assert.equal(latched, false);
  assert.equal(sessionData(latched, restored), undefined);
});

test("restored data with a failed refetch never latches", () => {
  assert.equal(nextSessionLatch(false, refetchFailed, true), false);
  assert.equal(nextSessionLatch(false, firstFetchFailed, true), false);
});

test("success, then an error refetch, keeps the last good data", () => {
  let latched = nextSessionLatch(false, fetched, true);
  assert.equal(latched, true);
  assert.equal(sessionData(latched, fetched), data);
  latched = nextSessionLatch(latched, refetchFailed, true);
  assert.equal(latched, true);
  assert.equal(sessionData(latched, refetchFailed), data);
});

test("disabling the query (sign-out) resets the latch", () => {
  assert.equal(nextSessionLatch(true, fetched, false), false);
});

test("an answer from before the question does not count; the first one after it stays", () => {
  const at = (dataUpdatedAt: number, isSuccess = true) => answeredSince({ ...fetched, isSuccess, dataUpdatedAt }, 1000);
  assert.equal(nextSessionLatch(false, at(999), true), false);
  assert.equal(nextSessionLatch(false, at(1000), true), true);
  // Later without signal: the last good answer still counts.
  assert.equal(nextSessionLatch(true, at(1000, false), true), true);
  assert.equal(nextSessionLatch(false, answeredSince({ ...restored, dataUpdatedAt: 2000 }, 1000), true), false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { nextArmedAt, nextSessionLatch, sessionData, type QuerySnapshot } from "./session-latch";

test("after a re-enable, only data updated since then latches (offline then online)", () => {
  // Mounted and enabled: armedAt 0, the first fetch latches.
  let armed = nextArmedAt(null, true, 1_000);
  assert.equal(armed, 0);
  const old = { data: { queue: { place: 2 } }, isFetchedAfterMount: true, isSuccess: true, dataUpdatedAt: 1_500 };
  assert.equal(nextSessionLatch(false, old, true, armed), true);
  // Offline: disabled, latch and arm reset.
  armed = nextArmedAt({ enabled: true, armedAt: armed }, false, 2_000);
  assert.equal(nextSessionLatch(true, old, false, armed), false);
  // Online again at t=3000: the cached data from t=1500 must not latch.
  armed = nextArmedAt({ enabled: false, armedAt: armed }, true, 3_000);
  assert.equal(armed, 3_000);
  assert.equal(nextSessionLatch(false, old, true, armed), false);
  // The refetch lands: it latches.
  const fresh = { ...old, data: { queue: null }, dataUpdatedAt: 3_200 };
  assert.equal(nextSessionLatch(false, fresh, true, armed), true);
  // Staying enabled keeps the arm time.
  assert.equal(nextArmedAt({ enabled: true, armedAt: armed }, true, 9_000), 3_000);
});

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

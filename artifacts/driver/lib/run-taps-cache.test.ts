import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  getGetFixedLoopManifestQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  type FixedLoopManifestResponse,
} from "@workspace/api-client-react";
import { manifestLoad } from "./old-server";
import { tripCache } from "./run-taps-cache";
import type { RunTap } from "./run-taps-core";

// The real React Query memory, with a server that answers when the test says so.

const trip = (onBoard: number): FixedLoopManifestResponse => {
  const m = {
    run: { id: 7, currentStopIndex: 0, status: "on_route", stops: [{}, {}, {}] },
    reservations: [],
  } as unknown as FixedLoopManifestResponse;
  const load = manifestLoad(m);
  return { ...m, load: { ...load, onBoard, seated: onBoard, placesFree: load.placesFree - onBoard } };
};
const on = { tapId: "t1", runId: 7, at: 0, kind: "on" } as RunTap;
const KEY = getGetFixedLoopManifestQueryKey(7);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const open: (() => void)[] = [];
afterEach(() => open.splice(0).forEach((close) => close()));

/** The e-jeep screen is open: it reads the trip, and each read waits for its answer. */
function screen(saved?: FixedLoopManifestResponse) {
  const client = new QueryClient();
  if (saved) client.setQueryData(KEY, saved);
  const reads: { answer: (m: FixedLoopManifestResponse) => void; stopped: () => boolean }[] = [];
  const observer = new QueryObserver<FixedLoopManifestResponse>(client, {
    queryKey: KEY,
    queryFn: ({ signal }) =>
      new Promise((resolve) => reads.push({ answer: resolve, stopped: () => signal.aborted })),
  });
  const close = observer.subscribe(() => {});
  open.push(() => {
    close();
    client.clear();
  });
  return { client, reads, trips: tripCache(client), shown: () => observer.getCurrentResult().data?.load?.onBoard };
}

test("a list that was asked for before the tap does not come in after its answer", async () => {
  const s = screen(trip(3));
  assert.equal(s.reads.length, 1, "a read is on its way");
  await s.trips.apply(on, { load: trip(4).load! });
  assert.equal(s.shown(), 4);
  assert.equal(s.reads[0].stopped(), true);
  s.reads[0].answer(trip(3));
  await settle();
  assert.equal(s.shown(), 4);
  assert.equal(s.trips.saved(7)?.load?.onBoard, 4);
});

test("the trip is not known yet: it is read again, not left on loading", async () => {
  const s = screen();
  await s.trips.apply(on, { load: trip(4).load! });
  await settle();
  assert.equal(s.reads.length, 2);
  s.reads[0].answer(trip(3));
  s.reads[1].answer(trip(4));
  await settle();
  assert.equal(s.shown(), 4);
});

test("refresh: this trip, and the lists of trips of every day only when asked", async () => {
  const s = screen(trip(3));
  const today = getListFixedLoopOperatorRunsQueryKey({ date: "2026-12-24" });
  s.client.setQueryData(today, { runs: [] });
  s.client.setQueryData(getGetFixedLoopManifestQueryKey(8), trip(1));
  const old = (key: readonly unknown[]) => s.client.getQueryState(key)?.isInvalidated;
  s.trips.refresh(7, false);
  assert.deepEqual([old(KEY), old(getGetFixedLoopManifestQueryKey(8)), old(today)], [true, false, false]);
  s.trips.refresh(7, true);
  assert.equal(old(today), true);
});

test("keep: a trip that was read for a refused tap is the one on the screen", () => {
  const s = screen(trip(3));
  s.trips.keep(trip(5));
  assert.equal(s.shown(), 5);
});

test("the trip in an answer goes into the lists of trips too: a finished trip is over on every screen at once", async () => {
  const s = screen(trip(3));
  const today = getListFixedLoopOperatorRunsQueryKey({ date: "2026-12-24" });
  const other = getListFixedLoopOperatorRunsQueryKey({ date: "2026-12-25" });
  s.client.setQueryData(today, { service: null, runs: [{ id: 6, status: "completed" }, { id: 7, status: "on_route" }] });
  s.client.setQueryData(other, { service: null, runs: [{ id: 9, status: "scheduled" }] });
  const statuses = (key: readonly unknown[]) =>
    (s.client.getQueryData(key) as { runs: { status: string }[] }).runs.map((r) => r.status);

  const run = { ...trip(3).run, status: "completed", currentStopIndex: 2 } as FixedLoopManifestResponse["run"];
  await s.trips.apply({ ...on, kind: "arrive", fromIndex: 1, toName: "ASC" } as RunTap, { run });
  assert.deepEqual([statuses(today), statuses(other)], [["completed", "completed"], ["scheduled"]]);

  // The answer to "Open boarding" or "Start trip".
  s.trips.keepRun({ ...run, status: "boarding" });
  assert.equal(s.trips.saved(7)?.run.status, "boarding");
  assert.deepEqual(statuses(today), ["completed", "boarding"]);
  assert.equal(s.shown(), 3, "the count stays");
});

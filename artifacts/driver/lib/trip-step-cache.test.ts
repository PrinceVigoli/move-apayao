import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { getGetTripQueryKey, type TripResponse, type TripStatus } from "@workspace/api-client-react";
import { navigationPhase } from "./navigation";
import { sendTripStep } from "./trip-stage";
import { keepTripStep } from "./trip-step-cache";
import { forgetTripsOfThisRun, loadedLiveTrip, noteTripLoaded } from "./trips-this-run";

// The real React Query memory, with a server that answers when the test says so.

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const KEY = getGetTripQueryKey(7);
const trip = (status: string, more: object = {}) => ({ trip: { id: 7, status, fareAmount: 67, ...more } }) as unknown as TripResponse;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const open: (() => void)[] = [];
afterEach(() => open.splice(0).forEach((close) => close()));

/** A trip page is open: it reads the trip, and each read waits for its answer. */
function screen(saved: TripResponse) {
  const client = new QueryClient();
  client.setQueryData(KEY, saved);
  const reads: { answer: (t: TripResponse) => void }[] = [];
  const observer = new QueryObserver<TripResponse>(client, {
    queryKey: KEY,
    queryFn: ({ signal }) => (void signal, new Promise((resolve) => reads.push({ answer: resolve }))),
  });
  const close = observer.subscribe(() => {});
  open.push(() => {
    close();
    client.clear();
  });
  return { client, reads, known: () => client.getQueryData<TripResponse>(KEY) };
}

test("Start is confirmed and the next read hangs: navigation knows at once that it goes to the drop-off", async () => {
  forgetTripsOfThisRun();
  noteTripLoaded("ana", 7);
  const s = screen(trip("arrived"));
  assert.equal(s.reads.length, 1, "a read is on its way");
  const result = await sendTripStep({
    send: () => Promise.resolve(trip("in_progress")).then(keepTripStep(s.client, 7)),
    readAgain: async () => undefined,
    wanted: "in_progress",
  });
  assert.deepEqual(result, { done: true });
  const seen = loadedLiveTrip("ana", 7, s.known()?.trip);
  assert.deepEqual(navigationPhase(seen?.status, false), { kind: "navigate", leg: "to_dropoff" });
  // The page then reads the trip again; the read from before the start does not bring "arrived" back.
  void s.client.invalidateQueries({ queryKey: KEY });
  s.reads[0].answer(trip("arrived"));
  await settle();
  assert.equal(s.known()?.trip.status, "in_progress");
  s.reads[1].answer(trip("in_progress", { fareAmount: 70 }));
  await settle();
  assert.equal(s.known()?.trip.fareAmount, 70);
});

test("each step takes over the server's trip, and who the passenger is stays", () => {
  const steps: [TripStatus, TripStatus][] = [
    ["accepted", "arrived"],
    ["arrived", "in_progress"],
    ["in_progress", "completed"],
  ];
  for (const [from, to] of steps) {
    const passenger = { id: "p1", fullName: "Ana Reyes", phone: null, avatarUrl: null };
    const s = screen({ ...trip(from), passenger });
    keepTripStep(s.client, 7)(trip(to, { startedAt: "2026-12-25T01:00:00.000Z" }));
    assert.equal(s.known()?.trip.status, to);
    assert.equal(s.known()?.trip.startedAt, "2026-12-25T01:00:00.000Z");
    assert.deepEqual(s.known()?.passenger, passenger);
  }
});

test("a late answer never takes back what was read since", () => {
  for (const now of ["cancelled", "completed", "in_progress"]) {
    const s = screen(trip(now));
    keepTripStep(s.client, 7)(trip("arrived"));
    assert.equal(s.known()?.trip.status, now);
  }
});

test("no trip in the answer, or none on the phone: nothing is written", () => {
  const s = screen(trip("arrived"));
  const before = s.client.getQueryState(KEY)?.dataUpdatedAt;
  // A Wi-Fi sign-in page also comes with status 200.
  for (const answer of ["<html>", null, {}]) keepTripStep(s.client, 7)(answer as never);
  assert.equal(s.known()?.trip.status, "arrived");
  assert.equal(s.client.getQueryState(KEY)?.dataUpdatedAt, before);
  const empty = new QueryClient();
  keepTripStep(empty, 7)(trip("in_progress"));
  assert.equal(empty.getQueryData(KEY), undefined);
});

test("wiring: Start, Arrived and Finish write their answer into the trip before anything opens or closes", () => {
  for (const [file, step] of [
    ["../app/trip/[id].tsx", "startTrip.mutateAsync({ id: tripId, data: startBody(code) })"],
    ["../hooks/useArriveStep.ts", "arriveTrip.mutateAsync({ id: tripId })"],
    ["../hooks/useFinishTrip.ts", "completeTrip.mutateAsync({ id: tripId })"],
  ] as const) {
    assert.ok(read(file).includes(`send: () => ${step}.then(keepTripStep(queryClient, tripId)),`), file);
  }
});

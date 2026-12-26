/** The list with a C-trike driver's open rides: who asks for it, how often, and that Home still notices a dead line in time. */
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClient, QueryObserver, environmentManager, type QueryObserverOptions } from "@tanstack/react-query";
import { getListTripsQueryKey, type ListTripsResponse, type Trip } from "@workspace/api-client-react";
import { NO_ANSWER_MS } from "./lgu-signal";
import { OFFER_TRIPS_PARAMS, OPEN_RIDE_POLL_MS, answerInList, closeInList, offerPollMs, openRide } from "./open-rides";
import { LIVE_QUERY_TAG, shouldPersistQuery } from "./query-persist-rules";
import { OFFER_POLL_MS, liveOffer, offerClock } from "./ride-offer";
import { WALK_UP_POLL_MS, walkUpPollMs } from "./trike-home";
import { signalInput, signalStep, type SignalWatch } from "./trike-signal";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const T0 = 1_766_000_000_000;
const KEY = [...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG];
const ride = (id: number, status: string) => ({ id, status }) as Trip;
const list = (...trips: Trip[]): ListTripsResponse => ({ trips, limit: 10, offset: 0 });

test("asked for: only the rides that are not over; a server that does not know the word sends ten rides", () => {
  assert.deepEqual(OFFER_TRIPS_PARAMS, { open: true, limit: 10 });
  const ten = [ride(9, "completed"), ride(8, "cancelled"), ride(7, "arrived"), ride(6, "completed")];
  assert.equal(openRide(ten)?.id, 7);
  assert.equal(openRide([ride(9, "completed"), ride(8, "cancelled"), ride(7, "matched"), ride(6, "requested")]), undefined);
  assert.equal(openRide(undefined), undefined);
  assert.equal(offerPollMs(ten.slice(0, 2), "/trip/9"), OFFER_POLL_MS);
});

test("every 3 s; every 15 s only while the open ride's own page, which asks for the ride itself, is in front", () => {
  assert.equal(OFFER_POLL_MS, 3_000);
  assert.equal(OPEN_RIDE_POLL_MS, 15_000);
  for (const status of ["accepted", "arrived", "in_progress"]) {
    for (const page of ["/trip/7", "/trip/7/navigate", "/trip/7/chat"]) {
      assert.equal(offerPollMs([ride(7, status)], page), 15_000, `${status} ${page}`);
    }
    // Home and the other pages have nobody else to tell them of a cancel or a dead line.
    for (const page of ["/", "/earnings", "/trip/70", "/trip/8"]) {
      assert.equal(offerPollMs([ride(7, status)], page), 3_000, `${status} ${page}`);
    }
  }
  // A ride request, a ride that is over, nothing at all.
  for (const trips of [[ride(7, "matched")], [ride(7, "completed")], [ride(7, "cancelled")], [], undefined]) {
    assert.equal(offerPollMs(trips, "/trip/7"), 3_000);
  }
});

// The real React Query on a clock of the test's own.

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const STEP_MS = 250;
/** How long an answer takes. */
const WAY_MS = 500;

const closers: (() => void)[] = [];
const closeAll = () => closers.splice(0).forEach((close) => close());
beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
  // Without a window the library takes the test for a server and never repeats.
  environmentManager.setIsServer(() => false);
});
afterEach(() => {
  closeAll();
  environmentManager.setIsServer(() => typeof window === "undefined");
  mock.timers.reset();
});

/** The driver's phone: the gate, the watcher and Home read the list. `before`: as it was, Home asking as well. */
function phone({ isOnline = true, before = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const startedAt = Date.now();
  const seconds = () => (Date.now() - startedAt) / 1000;
  const asked = { list: [] as number[], walkUp: [] as number[] };
  let line: "up" | "down" | "silent" = "up";
  let trips: Trip[] = [];
  let pathname = "/";
  const answer = <T,>(name: keyof typeof asked, data: () => T) => {
    asked[name].push(seconds());
    if (line === "silent") return new Promise<T>(() => {});
    const failed = line === "down";
    return new Promise<T>((resolve, reject) => {
      setTimeout(() => (failed ? reject(new TypeError("Network request failed")) : resolve(data())), failed ? 10 : WAY_MS);
    });
  };
  const reader = <T,>(options: QueryObserverOptions<T>) => {
    const observer = new QueryObserver<T>(client, options);
    closers.push(observer.subscribe(() => {}));
    return observer;
  };
  const trikeList = { queryKey: KEY, queryFn: () => answer("list", () => list(...trips)) };
  const walkUp = { queryKey: ["walk-up"], queryFn: () => answer("walkUp", () => ({ walkUp: null })) };
  closers.push(() => client.clear());

  reader<ListTripsResponse>({ ...trikeList, refetchInterval: 30_000 });
  reader({ ...walkUp, refetchInterval: before ? 30_000 : WALK_UP_POLL_MS });
  const watching = (): QueryObserverOptions<ListTripsResponse> => ({
    ...trikeList,
    enabled: isOnline,
    refetchInterval: before ? OFFER_POLL_MS : (query) => offerPollMs(query.state.data?.trips, pathname),
  });
  const watcher = reader(watching());
  const home = reader<ListTripsResponse>({ ...trikeList, enabled: before && isOnline, refetchInterval: before ? OFFER_POLL_MS : false });
  const watchingWalkUp = (): QueryObserverOptions<{ walkUp: null }> => ({
    ...walkUp,
    refetchInterval: before ? 15_000 : (query) => walkUpPollMs(query.state.status, isOnline),
  });
  const terminalHook = reader(watchingWalkUp());
  const homeWalkUp = reader({ ...walkUp, enabled: false });

  let watch: SignalWatch | null = null;
  const flips: { lost: boolean; at: number }[] = [];
  const self = {
    client,
    asked,
    flips,
    /** Seconds between an answer and the next question. */
    pauses: () => asked.list.slice(1).map((at, i) => at - asked.list[i]! - WAY_MS / 1000),
    home: () => home.getCurrentResult(),
    line: (now: typeof line) => void (line = now),
    server: (...now: Trip[]) => void (trips = now),
    page: (now: string) => {
      pathname = now;
      watcher.setOptions(watching());
    },
    /** Home comes in front again: hooks/useTrikeTerminal.ts asks for the walk-up at once. */
    backHome: () => {
      self.page("/");
      void terminalHook.refetch({ cancelRefetch: false });
    },
    goOnline: () => {
      isOnline = true;
      watcher.setOptions(watching());
      terminalHook.setOptions(watchingWalkUp());
    },
    async pass(forSeconds: number) {
      for (let ms = 0; ms < forSeconds * 1000; ms += STEP_MS) {
        mock.timers.tick(STEP_MS);
        await settle();
        const lost = watch?.lost ?? false;
        watch = signalStep(watch, signalInput([home.getCurrentResult(), homeWalkUp.getCurrentResult()], false), Date.now());
        if (watch.lost !== lost) flips.push({ lost: watch.lost, at: seconds() });
      }
      return self;
    },
  };
  return self;
}

test("three readers, one question: only the watcher's 3 s run out", async () => {
  const p = await phone().pass(60);
  assert.ok(p.asked.list.length >= 16 && p.asked.list.length <= 18, `${p.asked.list.length} in a minute`);
  for (const pause of p.pauses()) assert.ok(pause >= 3 && pause <= 3 + (2 * STEP_MS) / 1000, `${pause}`);
  assert.deepEqual(p.home().data, list());
});

test("off duty only the gate asks for the list, every 30 s, and Home for the walk-up every 15 s; going online asks at once", async () => {
  const p = await phone({ isOnline: false }).pass(95);
  assert.equal(p.asked.list.length, 4);
  for (const pause of p.pauses()) assert.ok(pause >= 30 && pause <= 31, `${pause}`);
  assert.equal(p.asked.walkUp.length, 7);
  const before = p.asked.list.length;
  p.goOnline();
  assert.equal(p.asked.list.length, before + 1);
  assert.equal(p.asked.list.at(-1), 95);
  // Online the list tells of a dead line, and the walk-up needs no more than 60 s.
  await p.pass(58);
  assert.equal(p.asked.walkUp.length, 7);
});

test("with an open ride: 15 s on its page, 3 s on Home, and 3 s again as soon as its page knows that it is over", async () => {
  const p = phone();
  p.server(ride(7, "accepted"));
  p.page("/trip/7");
  await p.pass(50);
  assert.equal(p.asked.list.length, 4);
  p.page("/");
  await p.pass(10);
  assert.equal(p.asked.list.length, 7);
  p.page("/trip/7");
  await p.pass(4);
  const asked = p.asked.list.length;
  // The passenger cancels: the ride's page reads it. The next request must not wait 15 s.
  p.server();
  closeInList(p.client, KEY, ride(7, "cancelled"));
  await p.pass(3.25);
  assert.equal(p.asked.list.length, asked + 1);
});

test("a finished ride is not open for Home until the list is read again; when it was read stays as it was", async () => {
  const p = phone();
  p.server(ride(9, "completed"), ride(7, "in_progress"), ride(8, "accepted"));
  await p.pass(1);
  const readAt = p.home().dataUpdatedAt;
  await p.pass(1);
  for (const status of ["matched", "accepted", "arrived", "in_progress"]) {
    closeInList(p.client, KEY, ride(7, status));
    assert.equal(openRide(p.home().data?.trips)?.id, 7, status);
  }
  closeInList(p.client, KEY, ride(7, "completed"));
  await p.pass(0.25);
  assert.equal(openRide(p.home().data?.trips)?.id, 8);
  assert.deepEqual(p.home().data?.trips.map((t) => t.status), ["completed", "completed", "accepted"]);
  // The seconds of a ride request count from then (lib/ride-offer.ts OfferClock).
  assert.equal(p.home().dataUpdatedAt, readAt);
  // Nothing to close: nothing is written, also not into a list that was never read.
  const known = p.home().data;
  closeInList(p.client, KEY, ride(7, "cancelled"));
  closeInList(p.client, KEY, ride(5, "completed"));
  assert.equal(p.client.getQueryData(KEY), known);
  p.client.removeQueries({ queryKey: KEY });
  closeInList(p.client, KEY, ride(8, "completed"));
  assert.equal(p.client.getQueryData(KEY), undefined);
});

test("an answered request is none for Home until the list is read again; when it was read stays as it was", async () => {
  const p = phone();
  const request = (id: number) => ({ ...ride(id, "matched"), matchedAt: `offer ${id}`, offerSecondsLeft: 28 }) as Trip;
  const offered = () => liveOffer(p.home().data?.trips, Date.now(), offerClock, p.home().dataUpdatedAt)?.id;
  p.server(request(22), request(21), ride(20, "completed"));
  await p.pass(1);
  const readAt = p.home().dataUpdatedAt;
  await p.pass(1);
  assert.equal(offered(), 22);
  answerInList(p.client, KEY, 22);
  await p.pass(0.25);
  // The next one is there, with the seconds it has left since that answer.
  assert.equal(offered(), 21);
  assert.deepEqual(p.home().data?.trips.map((t) => t.id), [21, 20]);
  assert.equal(p.home().dataUpdatedAt, readAt);
  answerInList(p.client, KEY, 21, true);
  await p.pass(0.25);
  assert.equal(offered(), undefined);
  assert.equal(openRide(p.home().data?.trips)?.id, 21);
  assert.equal(p.home().dataUpdatedAt, readAt);
  // Not a request, not in the list: nothing is written, also not into a list that was never read.
  const known = p.home().data;
  for (const id of [20, 21, 5]) answerInList(p.client, KEY, id);
  assert.equal(p.client.getQueryData(KEY), known);
  p.client.removeQueries({ queryKey: KEY });
  answerInList(p.client, KEY, 22);
  assert.equal(p.client.getQueryData(KEY), undefined);
});

test('a request that ran out on a dead line does not end "No signal": Home does not show it anyway', async () => {
  const p = phone();
  p.server({ ...ride(23, "matched"), matchedAt: "offer 23", offerSecondsLeft: 10 } as Trip);
  await p.pass(1);
  p.line("down");
  await p.pass(12);
  assert.deepEqual(p.flips.map((f) => f.lost), [true]);
  const known = p.home().data;
  answerInList(p.client, KEY, 23);
  await p.pass(1);
  assert.equal(p.client.getQueryData(KEY), known);
  assert.deepEqual(p.flips.map((f) => f.lost), [true]);
});

test("wiring: declined, accepted or ended, the request leaves the list before the list is read again", () => {
  const page = read("../app/trip/[id].tsx");
  const part = (from: string, to: string) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));
  const decline = part("const onDecline =", "onError:");
  assert.match(decline, /offerAnswered\.current = true;\s*answerInList\(queryClient, offerTripsQueryKey\(\), tripId\);\s*invalidate\(\);/);
  const accept = part("const sendAccept =", "if (left.current) return;");
  assert.match(accept, /offerAnswered\.current = true;\s*answerInList\(queryClient, offerTripsQueryKey\(\), tripId, true\);\s*invalidate\(\);/);
  // Taken by someone else, or refused: also by the ride's own answer, before the list shows it.
  const ended = part("const closeEndedOffer =", "const readErrorStatus =");
  assert.match(ended, /answerInList\(queryClient, offerTripsQueryKey\(\), tripId\);\s*invalidate\(\);/);
});

/** Seconds from when the line went dead until Home says so, over every moment between two questions. */
async function slowest(how: { before: boolean; isOnline?: boolean }, dead: "down" | "silent") {
  let worst = 0;
  const until = how.isOnline === false ? 51 : 24;
  for (let at = 20; at < until; at += 0.5) {
    const p = await phone(how).pass(at);
    p.line(dead);
    await p.pass(30);
    assert.equal(p.flips[0]?.lost, true, `${dead} at ${at}`);
    worst = Math.max(worst, p.flips[0]!.at - at);
    closeAll();
  }
  return worst;
}

for (const dead of ["down", "silent"] as const) {
  test(`Home only reads, and says "No signal" as soon as when it asked itself: ${dead}`, async () => {
    const now = await slowest({ before: false }, dead);
    assert.ok(now <= (await slowest({ before: true }, dead)), `${now}`);
    assert.ok(now <= (OFFER_POLL_MS + NO_ANSWER_MS) / 1000 + 1, `${now}`);
  });
}

test('"No signal" ends with the first answer, as soon as before', async () => {
  const back = async (before: boolean) => {
    const p = await phone({ before }).pass(20);
    p.line("down");
    await p.pass(40);
    p.line("up");
    await p.pass(20);
    assert.deepEqual(p.flips.map((f) => f.lost), [true, false]);
    return p.flips[1]!.at - 60;
  };
  assert.ok((await back(false)) <= (await back(true)));
});

test('back from the ride\'s page on a dead line: Home says "No signal" at the latest NO_ANSWER_MS later', async () => {
  for (const dead of ["down", "silent"] as const) {
    for (let since = 1; since < 28; since += 3) {
      const p = phone();
      p.server(ride(7, "accepted"));
      p.page("/trip/7");
      await p.pass(32);
      p.line(dead);
      await p.pass(since);
      p.backHome();
      await p.pass((NO_ANSWER_MS + STEP_MS) / 1000);
      assert.equal(p.flips.at(-1)?.lost, true, `${dead} for ${since} s`);
      closeAll();
    }
  }
});

for (const dead of ["down", "silent"] as const) {
  test(`off duty "No signal" comes as soon as before, 15 s and the wait for an answer at the latest: ${dead}`, async () => {
    const now = await slowest({ before: false, isOnline: false }, dead);
    assert.ok(now <= (await slowest({ before: true, isOnline: false }, dead)), `${now}`);
    // Not the 30 s of the gate's list.
    assert.ok(now <= (15_000 + NO_ANSWER_MS) / 1000 + 1, `${now}`);
  });
}

test("the list is never saved on the phone", () => {
  for (const trips of [[], [ride(7, "matched")], [ride(7, "completed")]]) {
    assert.equal(shouldPersistQuery({ queryKey: KEY, state: { status: "success", data: list(...trips) } }), false);
  }
});

test("wiring: one list for all three, and only the watcher and the gate ask", () => {
  const watcher = read("../components/RideOfferWatcher.tsx");
  const key = "[...getListTripsQueryKey(OFFER_TRIPS_PARAMS), LIVE_QUERY_TAG]";
  assert.ok(watcher.includes(`export const offerTripsQueryKey = () => ${key};`));
  assert.match(
    watcher,
    /useListTrips\(OFFER_TRIPS_PARAMS, \{\s*query: \{[^}]*queryKey: offerTripsQueryKey\(\),\s*enabled: isOnline,\s*refetchInterval: \(query\) => offerPollMs\(query\.state\.data\?\.trips, pathname\),\s*\},/,
  );
  // The ride's own answer closes it in the list; this reader asks for nothing.
  assert.match(watcher, /const openId = openRide\(data\?\.trips\)\?\.id \?\? 0;/);
  assert.match(watcher, /queryKey: getGetTripQueryKey\(openId\), enabled: false/);
  assert.match(watcher, /if \(ride\) closeInList\(queryClient, offerTripsQueryKey\(\), ride\);/);

  const gate = read("../contexts/DriverGateContext.tsx");
  assert.match(gate, /ACTIVE_WORK_POLL_MS = 30_000;/);
  const trips = gate.slice(gate.indexOf("const trips = useListTrips("), gate.indexOf("const runsToday"));
  assert.ok(trips.includes("useListTrips(OFFER_TRIPS_PARAMS, {"));
  assert.ok(trips.includes(`queryKey: ${key},`));
  assert.match(trips, /enabled: tripsOn,\s*refetchInterval: ACTIVE_WORK_POLL_MS,/);
  const walkUp = gate.slice(gate.indexOf("const walkUp = useGetCurrentWalkUpTrip("), gate.indexOf("const walkUpData"));
  assert.match(walkUp, /enabled: tripsOn,\s*refetchInterval: WALK_UP_POLL_MS,/);

  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /const offers = useListTrips\(OFFER_TRIPS_PARAMS, \{\s*query: \{ queryKey: offerTripsQueryKey\(\), enabled: false \},\s*\}\);/);
  assert.match(home, /useMemo\(\(\) => openRide\(data\?\.trips\), \[data\]\)/);
  assert.doesNotMatch(home, /OFFER_POLL_MS/);
});

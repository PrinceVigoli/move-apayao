/** After "Cash received, finish trip": Home says it once, also when the server's answer got lost. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { TripStatus } from "@workspace/api-client-react";
import {
  finishPressed,
  finishRefused,
  finishedInList,
  forgetFinishPress,
  noteFinishPress,
  pressEnd,
  pressesToRead,
  takeFinishPress,
  unansweredPresses,
} from "./finish-press";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const hook = read("../hooks/useFinishTrip.ts");
const page = read("../app/trip/[id].tsx");
const directions = read("../app/trip/[id]/navigate.tsx");
const watcher = read("../components/RideOfferWatcher.tsx");
const apiError = (status: number, data: unknown = null) => Object.assign(new Error(`HTTP ${status}`), { status, data });

test("a ride that this driver finished is told once, with the cash he confirmed", () => {
  noteFinishPress(7, 67);
  assert.equal(finishPressed(7), true);
  assert.deepEqual(takeFinishPress(7), { cash: 67 });
  // The other page of the same ride, or the next read.
  assert.equal(takeFinishPress(7), null);
  assert.equal(finishPressed(7), false);

  noteFinishPress(8, null);
  assert.deepEqual(takeFinishPress(8), { cash: null }, "a ride without a fare is told too");
});

test("a ride that the office or another phone finished is not told", () => {
  noteFinishPress(7, 67);
  assert.equal(takeFinishPress(9), null);
  forgetFinishPress(7);
  assert.equal(takeFinishPress(7), null);
});

test("after a clear no from the server nothing is on its way any more", () => {
  const far = apiError(409, { error: "Move closer to the drop-off to finish the trip.", code: "TOO_FAR_FROM_DROPOFF" });
  assert.equal(finishRefused(far, "in_progress"), true);
  assert.equal(finishRefused(far, undefined), true, "its reason says it, also when the ride cannot be read");
  assert.equal(finishRefused(apiError(400, { error: "Trip cannot be completed" }), "in_progress"), true);
  assert.equal(finishRefused(apiError(400), "cancelled"), true);
  assert.equal(finishRefused(new TypeError("Network request failed"), "cancelled"), true);
});

test("an answer that got lost can still mean that the ride is finished", () => {
  const lost: [unknown, TripStatus | undefined][] = [
    [new TypeError("Network request failed"), undefined],
    // Read before the server came to it.
    [new Error("No answer in time"), "in_progress"],
    [apiError(502), "in_progress"],
    // "Trip cannot be completed" is also what a second press gets, after the first one worked.
    [apiError(400, { error: "Trip cannot be completed" }), undefined],
    [null, undefined],
  ];
  for (const [error, status] of lost) assert.equal(finishRefused(error, status), false, `${error} ${status}`);
});

test("Home does not offer the finished ride again until it reads its list", () => {
  const list = [
    { id: 8, status: "completed", fareAmount: 50 },
    { id: 7, status: "in_progress", fareAmount: 67 },
  ];
  assert.deepEqual(finishedInList(list, 7), [list[0], { id: 7, status: "completed", fareAmount: 67 }]);
  assert.deepEqual(finishedInList(list, 9), list);
  assert.deepEqual(finishedInList([], 7), []);

  const told = hook.slice(hook.indexOf("const press = takeFinishPress"), hook.indexOf("input.onFinished();"));
  assert.match(told, /trips: finishedInList\(list\.trips, tripId\)/);
  // The seconds of a ride request in the same list count from the server's answer.
  assert.match(told, /\{ updatedAt: queryClient\.getQueryState\(listKey\)\?\.dataUpdatedAt \}/);
  // Then the list is read again, and that answer stays.
  assert.ok(told.indexOf("setQueryData") < told.indexOf("refresh();"));
});

test("the presses without an answer, the newest first", () => {
  assert.deepEqual(unansweredPresses(), []);
  noteFinishPress(7, 67);
  noteFinishPress(8, 50);
  assert.deepEqual(unansweredPresses(), [8, 7]);
  takeFinishPress(8);
  forgetFinishPress(7);
  assert.deepEqual(unansweredPresses(), []);
});

test("he went Home himself: the ride is read when the list no longer has it in progress", () => {
  const list = (status: string) => [{ id: 9, status: "matched" }, { id: 7, status }];
  const home = { presses: [7], pathname: "/" };
  // Today's server still sends the finished ride, a new one leaves it out.
  assert.deepEqual(pressesToRead({ ...home, trips: list("completed") }), [7]);
  assert.deepEqual(pressesToRead({ ...home, trips: [] }), [7]);
  assert.deepEqual(pressesToRead({ ...home, trips: list("cancelled") }), [7]);
  // Another tab is not a ride's page.
  for (const pathname of ["/trips", "/earnings", "/profile"]) {
    assert.deepEqual(pressesToRead({ presses: [7], pathname, trips: [] }), [7], pathname);
  }
  assert.deepEqual(pressesToRead({ ...home, trips: list("in_progress") }), []);
  assert.deepEqual(pressesToRead({ ...home, trips: undefined }), [], "never read");
  assert.deepEqual(pressesToRead({ ...home, presses: [], trips: [] }), []);
  assert.deepEqual(pressesToRead({ presses: [8, 7], pathname: "/", trips: [{ id: 8, status: "in_progress" }] }), [7]);
  // A page of a ride in front tells it itself, and a request is not disturbed.
  for (const pathname of ["/trip/7", "/trip/7/navigate", "/trip/7/chat", "/trip/9"]) {
    assert.deepEqual(pressesToRead({ presses: [7], pathname, trips: [] }), [], pathname);
  }
});

test("what the ride reads as decides: told, only counted, forgotten or kept", () => {
  const base = { tripId: 7, status: "completed", trips: [], pathname: "/", onHome: null } as const;
  assert.equal(pressEnd(base), "tell");
  assert.equal(pressEnd({ ...base, trips: undefined }), "tell");
  assert.equal(pressEnd({ ...base, status: "cancelled" }), "forget");
  for (const status of ["in_progress", "arrived"] as const) assert.equal(pressEnd({ ...base, status }), "keep", status);
  // A page came in front while the ride was read.
  for (const status of ["completed", "cancelled"] as const) {
    assert.equal(pressEnd({ ...base, status, pathname: "/trip/9" }), "keep", status);
  }
});

test("a ride of before says nothing over the next one", () => {
  const base = { tripId: 7, status: "completed", trips: [], pathname: "/", onHome: null } as const;
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(pressEnd({ ...base, trips: [{ id: 8, status }] }), "count", status);
    // An answer from before this ride was finished may still have it open as well.
    assert.equal(pressEnd({ ...base, trips: [{ id: 7, status: "in_progress" }, { id: 8, status }] }), "count", status);
  }
  assert.equal(pressEnd({ ...base, trips: [{ id: 7, status: "in_progress" }] }), "tell");
  for (const status of ["completed", "cancelled", "matched"]) {
    assert.equal(pressEnd({ ...base, trips: [{ id: 8, status }] }), "tell", status);
  }
  // "₱50 received" of the next ride is on Home.
  assert.equal(pressEnd({ ...base, onHome: 8 }), "count");
});

test("wiring: RideOfferWatcher reads the ride once at a time and says it on Home", () => {
  const ask = watcher.slice(watcher.indexOf("async function readFinish("), watcher.indexOf("export function RideOfferWatcher"));
  assert.match(ask, /if \(asking\.has\(tripId\)\) return;\s*asking\.add\(tripId\);/);
  assert.match(ask, /finally \{\s*asking\.delete\(tripId\);/);
  // Decided on what is there when the answer comes, not when it was asked for.
  assert.ok(ask.indexOf("await client.fetchQuery") < ask.indexOf("pressEnd({"));
  assert.match(ask, /pathname: front\.current,\s*onHome: getFinishedRide\(\)\?\.tripId \?\? null,/);
  // Never this driver's ride again: do not ask with every answer of the list. No signal: the next one asks.
  assert.match(ask, /catch \(error\) \{[^}]*if \(!retryTripRead\(0, error\)\) forgetFinishPress\(tripId\);/);
  const told = ask.slice(ask.indexOf("const press = takeFinishPress(tripId);"));
  assert.match(told, /^const press = takeFinishPress\(tripId\);\s*if \(!press\) return;\s*closeInList\(/);
  assert.ok(told.includes("queryKey: getGetEarningsQueryKey()") && told.includes("queryKey: getGetMyEarningsQueryKey()"));
  assert.match(told, /if \(end === "tell"\) showFinishedRide\(\{ tripId, fareAmount: press\.cash, finishedAt: Date\.now\(\) \}\);/);
  // Each answer of the list, also one that says the same.
  assert.match(watcher, /pressesToRead\(\{ presses: unansweredPresses\(\), trips: data\?\.trips, pathname \}\)[\s\S]*?\}, \[data, dataUpdatedAt, pathname, queryClient\]\);/);
});

test("wiring: noted before the ride is sent, forgotten after a no, told by the page the driver looks at", () => {
  const confirm = hook.slice(hook.indexOf("const confirm ="));
  assert.match(confirm, /noteFinishPress\(tripId, input\.trip\?\.fareAmount \?\? null\);[\s\S]*await sendTripStep\(/);
  assert.match(confirm, /if \(finishRefused\(result\.error, result\.status\)\) forgetFinishPress\(tripId\);/);
  const told = hook.slice(hook.indexOf("useEffect("), hook.indexOf("const confirm ="));
  // Not under the chat or a new ride request: they are not taken away.
  assert.match(told, /if \(!visible \|\| !\(answered \|\| status === "completed"\)\) return;\s*const press = takeFinishPress\(tripId\);\s*if \(!press\) return;/);
  assert.match(
    told,
    /showFinishedRide\(\{ tripId, fareAmount: press\.cash, finishedAt: Date\.now\(\) \}\);[\s\S]*input\.onFinished\(\);/,
  );
  assert.match(told, /\}, \[status, answered, visible\]\);/);
  assert.match(hook, /const visible = useScreenVisible\(\);/);
});

test("wiring: from both pages to Home, with nothing of the ride left behind it", () => {
  assert.match(page, /onFinished: \(\) => router\.dismissTo\("\/"\),/);
  assert.match(directions, /onFinished: goHome,/);
  assert.match(
    directions,
    /const goHome = useCallback\(\(\) => \{\s*exited\.current = true;\s*void forgetActiveNavigation\(tripId\);\s*router\.dismissTo\("\/"\);\s*\}, /,
  );
  // The directions do not first step back to the ride's page.
  assert.match(directions, /if \(phase\.kind === "close" && !finishPressed\(tripId\)\) exitScreen\(\);/);
});

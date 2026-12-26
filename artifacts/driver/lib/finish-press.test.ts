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
  takeFinishPress,
} from "./finish-press";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const hook = read("../hooks/useFinishTrip.ts");
const page = read("../app/trip/[id].tsx");
const directions = read("../app/trip/[id]/navigate.tsx");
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

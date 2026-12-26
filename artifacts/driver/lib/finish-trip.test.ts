/** The Finish step: the cash to collect, one step on both trip screens (release 2, D10). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TripStatus } from "@workspace/api-client-react";
import { collectCashText, finishFailure, sendTripStep } from "./trip-stage";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const FILES = {
  trip: read("../app/trip/[id].tsx"),
  navigate: read("../app/trip/[id]/navigate.tsx"),
  sheet: read("../components/FinishTripSheet.tsx"),
  hook: read("../hooks/useFinishTrip.ts"),
};
const apiError = (status: number, data: unknown = null) => Object.assign(new Error(`HTTP ${status}`), { status, data });

test("how much cash to take", () => {
  assert.equal(collectCashText(67), "Collect ₱67 cash");
  assert.equal(collectCashText(67.5), "Collect ₱67.50 cash");
  assert.equal(collectCashText(1234), "Collect ₱1,234 cash");
  assert.equal(collectCashText(null), "Collect the cash fare");
  assert.equal(collectCashText(undefined), "Collect the cash fare");
});

test("too far or too early: the server's own words, and the driver can try again", async () => {
  const far = apiError(409, { error: "Move closer to the drop-off to finish the trip." });
  const result = await sendTripStep({
    send: () => Promise.reject(far),
    readAgain: async () => "in_progress",
    wanted: "completed",
  });
  assert.deepEqual(result, { done: false, error: far, status: "in_progress" });
  assert.equal(finishFailure(far, "in_progress"), "Move closer to the drop-off to finish the trip.");
  assert.equal(finishFailure(far, undefined), "Move closer to the drop-off to finish the trip.");
  assert.equal(finishFailure(new TypeError("Network request failed"), undefined), "No signal. Try again when it's back.");
});

test("a trip that ended another way closes the step: the screen shows what happened", () => {
  assert.equal(finishFailure(apiError(409), "cancelled" as TripStatus), null);
});

test("a lost answer: a trip that is completed counts as finished", async () => {
  const result = await sendTripStep({
    send: () => Promise.reject(new TypeError("Network request failed")),
    readAgain: async () => "completed",
    wanted: "completed",
  });
  assert.deepEqual(result, { done: true });
});

test("the sheet's words", () => {
  assert.match(FILES.sheet, /title=\{collectCashText\(fareAmount\)\}/);
  assert.match(FILES.sheet, /subtitle="Take the cash, then tap below\."/);
  assert.match(FILES.sheet, /title="Cash received, finish trip"/);
  assert.match(FILES.sheet, /title="Not yet"/);
  assert.match(FILES.sheet, /loading=\{busy\}/);
  assert.match(FILES.sheet, /accessibilityLiveRegion="polite"/);
});

test("one helper: one send at a time, and both earnings views count the trip", () => {
  assert.match(FILES.hook, /if \(inFlight\.current \|\| !inProgress\) return;/);
  assert.match(FILES.hook, /wanted: "completed"/);
  assert.match(FILES.hook, /known: \(\) =>/);
  for (const key of [
    "getGetTripQueryKey(tripId)",
    "getListTripsQueryKey()",
    "getGetEarningsQueryKey()",
    "getGetMyEarningsQueryKey()",
  ]) {
    assert.ok(FILES.hook.includes(`queryKey: ${key}`), key);
  }
});

test("a trip that reads as completed only later still updates the earnings", () => {
  const later = FILES.hook.slice(FILES.hook.indexOf("useEffect("), FILES.hook.indexOf("const confirm ="));
  assert.match(later, /was === "in_progress" && status === "completed"/);
  assert.match(later, /refreshEarnings\(\)/);
});

test("both screens finish through it, and nowhere else", () => {
  for (const [name, src] of [["trip", FILES.trip], ["navigate", FILES.navigate]] as const) {
    assert.match(src, /useFinishTrip\(tripId, \{/, name);
    assert.match(src, /<FinishTripSheet \{\.\.\.finish\.sheet\} \/>/, name);
    assert.match(src, /title="Finish trip"/, name);
    assert.doesNotMatch(src, /useCompleteTrip|Complete trip/, name);
  }
  // Home follows, from both (finish-press.test.ts); the rating waits there (passenger-rating.test.ts).
  assert.match(FILES.trip, /onFinished: \(\) => router\.dismissTo\("\/"\)/);
  assert.match(FILES.navigate, /onFinished: goHome/);
});

test("no pilot and no expected fare anywhere in the step", () => {
  for (const [name, src] of Object.entries(FILES)) assert.doesNotMatch(src, /\bpilot\b|\bexpected\b/i, name);
});

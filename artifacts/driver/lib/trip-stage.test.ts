/** The main button of each trip stage, Start, and the wait for the new fare (release 2, D09). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { TripStatus } from "@workspace/api-client-react";
import { navigationPhase } from "./navigation";
import { startBody } from "./old-server";
import {
  FARE_DECLINED_MESSAGE,
  FARE_DECLINED_TITLE,
  fareDeclined,
  fareWaitText,
  rereadAfterStart,
  sendTripStep,
  startFailure,
  tripMainAction,
  tripSecondAction,
} from "./trip-stage";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const at = (status: TripStatus, more: Partial<Parameters<typeof tripMainAction>[0]> = {}) =>
  tripMainAction({ status, fareWaiting: false, nearPickup: false, nearDropoff: false, ...more });
const apiError = (status: number, data: unknown = null) => Object.assign(new Error(`HTTP ${status}`), { status, data });

test("one main button per stage, and what sits beside it", () => {
  assert.equal(at("matched"), "accept");
  assert.equal(at("accepted"), "navigate_pickup");
  assert.equal(at("accepted", { nearPickup: true }), "arrive");
  // Only the place the trip is heading to counts.
  assert.equal(at("accepted", { nearDropoff: true }), "navigate_pickup");
  assert.equal(at("arrived"), "start");
  assert.equal(at("in_progress"), "navigate_dropoff");
  assert.equal(at("in_progress", { nearPickup: true }), "navigate_dropoff");
  assert.equal(at("in_progress", { nearDropoff: true }), "complete");
  for (const status of ["requested", "completed", "cancelled", "expired", "no_driver"] as TripStatus[]) {
    assert.equal(at(status), "none", status);
  }
  assert.equal(tripSecondAction("navigate_pickup"), "arrive");
  assert.equal(tripSecondAction("arrive"), "navigate_pickup");
  assert.equal(tripSecondAction("start"), "no_show");
  assert.equal(tripSecondAction("navigate_dropoff"), "complete");
  assert.equal(tripSecondAction("complete"), "navigate_dropoff");
  assert.equal(tripSecondAction("accept"), "none");
  assert.equal(tripSecondAction("none"), "none");
});

test("while the passenger decides: no navigate, no arrive, no start", () => {
  for (const status of ["accepted", "arrived"] as const) {
    for (const nearPickup of [false, true]) {
      const main = at(status, { fareWaiting: true, nearPickup });
      assert.equal(main, "wait_fare");
      assert.equal(tripSecondAction(main), "none");
    }
    // The navigation screen has no leg then: no route, no voice, no button.
    assert.deepEqual(navigationPhase(status, true), { kind: "wait_fare" });
  }
  assert.deepEqual(navigationPhase("accepted", false), { kind: "navigate", leg: "to_pickup" });
  // Too late to ask: the trip runs, or is over.
  assert.equal(at("in_progress", { fareWaiting: true }), "navigate_dropoff");
  assert.deepEqual(navigationPhase("in_progress", true), { kind: "navigate", leg: "to_dropoff" });
  assert.deepEqual(navigationPhase("cancelled", true), { kind: "cancelled" });
});

test("the waiting words: the new fare, and No signal when there is none", () => {
  const asked = { fareAmount: 67, fareConfirm: { newFareAmount: 82 } };
  assert.deepEqual(fareWaitText(asked, false), {
    title: "Waiting for the passenger to OK the new fare",
    body: "₱82 · This takes up to 30 seconds.",
  });
  assert.equal(fareWaitText(asked, true).body, "₱82 · No signal");
  assert.equal(fareWaitText({ fareAmount: null }, false).body, "This takes up to 30 seconds.");
});

test("a declined fare is told as the passenger's choice, never as the driver's fault", () => {
  assert.equal(fareDeclined({ status: "cancelled", cancelReasonCode: "fare_change_declined" }), true);
  assert.equal(fareDeclined({ status: "cancelled", cancelReasonCode: "changed_mind" }), false);
  assert.equal(fareDeclined({ status: "accepted", cancelReasonCode: "fare_change_declined" }), false);
  assert.equal(fareDeclined(undefined), false);
  assert.equal(FARE_DECLINED_TITLE, "Ride cancelled");
  assert.equal(FARE_DECLINED_MESSAGE, "The passenger did not OK the new fare. This does not count against you.");
});

test("Start sends an empty body, and a code only when an old server asked", () => {
  assert.deepEqual(startBody(), {});
  assert.deepEqual(startBody("1234"), { pickupCode: "1234" });
});

test("Start refused: what the driver sees", () => {
  // An old server.
  assert.deepEqual(startFailure(apiError(400, { error: "x" }), { sentCode: false, status: undefined }), { kind: "code" });
  assert.deepEqual(
    startFailure(apiError(400, { code: "PICKUP_PIN_INCORRECT", attemptsRemaining: 3 }), { sentCode: true, status: undefined }),
    { kind: "code", message: "That code is not right. 3 tries left." },
  );
  assert.equal(
    startFailure(apiError(429, { code: "PICKUP_PIN_LOCKED" }), { sentCode: true, status: undefined }).kind,
    "code",
  );
  // The new one: the waiting card or the trip itself says it, so no alert.
  assert.deepEqual(
    startFailure(apiError(409, { error: "x", code: "FARE_CONFIRM_PENDING" }), { sentCode: false, status: "arrived" }),
    { kind: "quiet" },
  );
  for (const status of ["cancelled", "completed"] as const) {
    assert.deepEqual(startFailure(apiError(409, { code: "TRIP_CHANGED" }), { sentCode: false, status }), { kind: "quiet" });
  }
  assert.deepEqual(
    startFailure(apiError(409, { error: "Mark that you have arrived first.", code: "NOT_ARRIVED" }), {
      sentCode: false,
      status: "accepted",
    }),
    { kind: "alert", message: "Mark that you have arrived first." },
  );
  assert.deepEqual(startFailure(apiError(429), { sentCode: false, status: undefined }), {
    kind: "alert",
    message: "Try again in a minute.",
  });
  assert.deepEqual(startFailure(new TypeError("Network request failed"), { sentCode: false, status: undefined }), {
    kind: "alert",
    message: "No signal. Try again when it's back.",
  });
  // An old server, code sent, but the trip had moved on.
  assert.deepEqual(startFailure(apiError(400, { error: "x" }), { sentCode: true, status: "arrived" }), {
    kind: "alert",
    message: "This trip already changed. Refresh and try again.",
  });
});

test("the trip is read again only when the answer leaves it open", () => {
  assert.equal(rereadAfterStart(apiError(400), false), false);
  assert.equal(rereadAfterStart(apiError(400, { code: "PICKUP_PIN_INCORRECT" }), true), false);
  assert.equal(rereadAfterStart(apiError(429), false), false);
  assert.equal(rereadAfterStart(apiError(400), true), true);
  assert.equal(rereadAfterStart(apiError(409, { code: "TRIP_CHANGED" }), false), true);
  assert.equal(rereadAfterStart(new TypeError("Network request failed"), false), true);
});

test("a lost answer: the trip is read again, and the wanted status counts as done", async () => {
  const lost = new TypeError("Network request failed");
  const fail = () => Promise.reject(lost);
  const step = (send: () => Promise<unknown>, now: TripStatus | undefined, reread?: (e: unknown) => boolean) => {
    let reads = 0;
    const readAgain = async () => {
      reads += 1;
      return now;
    };
    return sendTripStep({ send, readAgain, wanted: "in_progress", reread }).then((r) => ({ r, reads }));
  };
  assert.deepEqual(await step(async () => "ok", "arrived"), { r: { done: true }, reads: 0 });
  assert.deepEqual(await step(fail, "in_progress"), { r: { done: true }, reads: 1 });
  assert.deepEqual(await step(fail, "arrived"), { r: { done: false, error: lost, status: "arrived" }, reads: 1 });
  assert.deepEqual(await step(fail, undefined), { r: { done: false, error: lost, status: undefined }, reads: 1 });
  assert.deepEqual(await step(fail, "in_progress", () => false), {
    r: { done: false, error: lost, status: undefined },
    reads: 0,
  });
});

test("source: no PIN and no pickup code on any screen; only the old-server files know it", () => {
  for (const dir of ["../app/", "../components/"]) {
    for (const file of readdirSync(new URL(dir, import.meta.url), { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file)) continue;
      const src = read(dir + file.replace(/\\/g, "/"));
      // The comment-free text; the Feather icon is "map-pin".
      assert.doesNotMatch(src, /\bPIN\b/, file);
      if (!file.endsWith("PickupCodeSheet.tsx")) assert.doesNotMatch(src, /pickupCode/, file);
    }
  }
});

test("wiring: the trip panel pins the main button above the phone's bar, and Start asks once", () => {
  const screen = read("../app/trip/[id].tsx");
  assert.match(screen, /tripMainAction\(\{/);
  assert.match(screen, /fareWaiting: waitingFare/);
  // The pinned part sits after the scroll area and clears the navigation bar.
  const footer = screen.slice(screen.lastIndexOf("</ScrollView>"));
  assert.match(footer, /styles\.footer/);
  assert.match(footer, /paddingBottom: insets\.bottom \+ space\.md/);
  assert.match(footer, /mainAction === "wait_fare"/);
  // Google Maps is a way to navigate too: not while waiting.
  assert.match(screen, /IN_APP_NAVIGATION &&\s*!waitingFare &&/);
  assert.match(screen, /"Start the trip\?"/);
  assert.match(screen, /"Only start when your passenger is on board\."/);
  assert.match(screen, /"Passenger on board · Start trip"/);
  assert.match(screen, /if \(startInFlight\.current\) return;/);
  assert.match(screen, /visible=\{codeAsked && isArrived\}/);
  // One SOS per screen: the button on the map.
  assert.doesNotMatch(screen, /Emergency|useSos/);
  assert.match(screen, /<SosButton/);
  // Told once, and only by the screen in front.
  assert.match(screen, /if \(!screenVisible \|\| !wasLive\.current \|\| !fareDeclined\(sessionTrip\)\) return;/);
});

test("wiring: the navigation screen during the wait", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /navigationPhase\(status, waitingFare\)/);
  assert.match(nav, /fareConfirmPollMs\(query\.state\.data\?\.trip\)/);
  assert.match(nav, /phase\.kind === "wait_fare"/);
  assert.match(nav, /const showNudge =\s*phase\.kind === "navigate" &&/);
  assert.match(nav, /if \(phase\.kind !== "navigate" \|\| status !== "accepted"/);
  assert.match(nav, /You're at the pickup\. Wait for your passenger\./);
  assert.match(nav, /FARE_DECLINED_TITLE, FARE_DECLINED_MESSAGE/);
});

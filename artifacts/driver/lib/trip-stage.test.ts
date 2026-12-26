/** The main button of each trip stage, Start, and the wait for the new fare (release 2, D09). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { TripStatus } from "@workspace/api-client-react";
import { navigationPhase } from "./navigation";
import { offlineAwareErrorMessage } from "./offline-errors";
import { startBody } from "./old-server";
import {
  FARE_DECLINED_MESSAGE,
  FARE_DECLINED_TITLE,
  alreadyRated,
  arriveFailure,
  fareDeclined,
  fareWaitText,
  rereadAfterArrive,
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
  // The server may keep the passenger's reason from the driver: the question's own answer tells too.
  const answer = (status: "pending" | "kept" | "declined") => ({
    status,
    estimateFareAmount: 67,
    newFareAmount: 82,
    expiresAt: "2026-12-24T00:00:30.000Z",
    secondsLeft: 0,
  });
  assert.equal(fareDeclined({ status: "cancelled", cancelReasonCode: null, fareConfirm: answer("declined") }), true);
  assert.equal(fareDeclined({ status: "cancelled", cancelReasonCode: null, fareConfirm: answer("kept") }), false);
  assert.equal(fareDeclined({ status: "cancelled", cancelReasonCode: null, fareConfirm: null }), false);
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
  const waiting = apiError(409, { error: "Waiting for the passenger. Try again in a few seconds.", code: "FARE_CONFIRM_PENDING" });
  assert.deepEqual(startFailure(waiting, { sentCode: false, status: "arrived", waitingShown: true }), { kind: "quiet" });
  // No waiting card (the trip could not be read, or the time just ended): the tap must not go unanswered.
  for (const status of ["arrived", undefined] as const) {
    assert.deepEqual(startFailure(waiting, { sentCode: false, status, waitingShown: false }), {
      kind: "alert",
      message: "Waiting for the passenger. Try again in a few seconds.",
    });
  }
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

test("no answer at all: the step ends by itself, so the driver is never held on a spinner", async () => {
  const never = () => new Promise<never>(() => {});
  const limits = { sendMs: 5, readMs: 5 };
  const stuck = await sendTripStep({ send: never, readAgain: never, wanted: "completed", limits });
  assert.ok(!stuck.done);
  assert.equal(stuck.status, undefined);
  assert.equal(offlineAwareErrorMessage(stuck.error), "No answer yet. Check your signal and try again.");
  assert.equal(startFailure(stuck.error, { sentCode: false, status: undefined }).kind, "alert");
  // The server did it, only its answer is missing.
  assert.deepEqual(
    await sendTripStep({ send: never, readAgain: async () => "completed", wanted: "completed", limits }),
    { done: true },
  );
  // A read that hangs does not hide why the step was refused.
  const far = apiError(409, { error: "Move closer." });
  assert.deepEqual(
    await sendTripStep({ send: () => Promise.reject(far), readAgain: never, wanted: "completed", limits }),
    { done: false, error: far, status: undefined },
  );
});

test("the screen's own poll saw it done while the answer was awaited: done, whatever the answer", async () => {
  let known: TripStatus = "arrived";
  let reads = 0;
  const step = (send: () => Promise<unknown>, reread?: (e: unknown) => boolean) =>
    sendTripStep({
      send,
      known: () => known,
      readAgain: async () => {
        reads += 1;
        return undefined;
      },
      wanted: "in_progress",
      reread,
    });
  const refused = apiError(400);
  assert.deepEqual(await step(() => Promise.reject(refused)), { done: false, error: refused, status: undefined });
  known = "in_progress";
  reads = 0;
  assert.deepEqual(await step(() => Promise.reject(refused), () => false), { done: true });
  assert.equal(reads, 0);
  // Seen while the read itself failed.
  known = "arrived";
  const late = await sendTripStep({
    send: () => Promise.reject(refused),
    known: () => known,
    readAgain: async () => {
      known = "in_progress";
      return undefined;
    },
    wanted: "in_progress",
  });
  assert.deepEqual(late, { done: true });
});

test("Arrived with a lost answer counts as done, and so does a second tap", async () => {
  // "Trip is not ready for arrival": also the server's answer when it has the arrival already.
  for (const error of [new TypeError("Network request failed"), apiError(400, { error: "x" }), apiError(502)]) {
    assert.equal(rereadAfterArrive(error), true);
    assert.deepEqual(
      await sendTripStep({
        send: () => Promise.reject(error),
        readAgain: async () => "arrived",
        wanted: "arrived",
        reread: rereadAfterArrive,
      }),
      { done: true },
    );
  }
});

test("Arrived refused with a reason: the driver reads it at once", async () => {
  const far = apiError(409, { code: "TOO_FAR_FROM_PICKUP", error: "You are about 900 m from the pickup point." });
  let reads = 0;
  const result = await sendTripStep({
    send: () => Promise.reject(far),
    readAgain: async () => {
      reads += 1;
      return "accepted";
    },
    wanted: "arrived",
    reread: rereadAfterArrive,
  });
  assert.deepEqual(result, { done: false, error: far, status: undefined });
  assert.equal(reads, 0);
  assert.equal(arriveFailure(far, undefined), "You are about 900 m from the pickup point.");
  // "Not ready for arrival" and the trip cannot be read: the server may have it already.
  assert.equal(
    arriveFailure(apiError(400, { error: "Trip is not ready for arrival" }), undefined),
    "This trip already changed. Refresh and try again.",
  );
  // Without a reason of its own it is read again.
  assert.equal(rereadAfterArrive(apiError(409)), true);
  // Cancelled meanwhile: the screen shows that, not a second message.
  assert.equal(arriveFailure(apiError(400, { error: "x" }), "cancelled"), null);
  assert.equal(arriveFailure(new TypeError("Network request failed"), "accepted"), "No signal. Try again when it's back.");
});

test("wiring: both screens send Arrived as a step with a limit, and read the trip after it", () => {
  const hook = read("../hooks/useArriveStep.ts");
  assert.match(hook, /if \(inFlight\.current\) return;/);
  assert.match(hook, /sendTripStep\(\{/);
  assert.match(hook, /wanted: "arrived"/);
  assert.match(hook, /known: \(\) =>/);
  assert.match(hook, /reread: rereadAfterArrive/);
  // In every case, before anything is said.
  const refresh = hook.indexOf("invalidateQueries({ queryKey: getGetTripQueryKey(tripId) })");
  assert.ok(refresh > 0 && refresh < hook.indexOf("if (result.done || left.current) return;"));
  for (const path of ["../app/trip/[id].tsx", "../app/trip/[id]/navigate.tsx"]) {
    const screen = read(path);
    assert.match(screen, /useArriveStep\(tripId, readTripAgain\)/, path);
    assert.match(screen, /title="I've arrived at pickup"[\s\S]{0,120}loading=\{arrival\.busy\}/, path);
    assert.doesNotMatch(screen, /useArriveTrip/, path);
  }
});

test("wiring: at the pickup the directions go back to the ride's page, where Start trip is, and open again after it", () => {
  const directions = read("../app/trip/[id]/navigate.tsx");
  // As the trip reads: an arrival whose answer got lost counts too, and after a refusal it still says "accepted".
  assert.match(directions, /if \(status === "arrived"\) exitScreen\(\);/);
  assert.match(directions, /\}, \[phase\.kind, status, sessionTrip, exitScreen, goHome, queryClient, tripId\]\);/);
  const leave = directions.slice(directions.indexOf("const exitScreen ="), directions.indexOf("const goHome ="));
  assert.match(leave, /if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\(`\/trip\/\$\{tripId\}` as never\);/);
  const page = read("../app/trip/[id].tsx");
  assert.match(page, /if \(IN_APP_NAVIGATION && wasNavigationUsed\(tripId\)\) openNavigation\(\);/);
});

test("wiring: an answer that comes after the driver left the screen moves nothing", () => {
  const screen = read("../app/trip/[id].tsx");
  for (const [from, to, moves] of [
    ["const sendAccept =", "const onAccept =", "closeEndedOffer()"],
    ["const sendStart =", "const onStart =", "openNavigation()"],
  ] as const) {
    const part = screen.slice(screen.indexOf(from), screen.indexOf(to));
    const left = part.indexOf("if (left.current) return;");
    assert.ok(left > 0 && left < part.indexOf(moves), from);
    assert.match(part, /known: knownStatus/, from);
  }
});

test("wiring: Accept with a lost answer is read again, and a second tap cannot end a taken ride", () => {
  const screen = read("../app/trip/[id].tsx");
  const accept = screen.slice(screen.indexOf("const sendAccept ="), screen.indexOf("const onDecline ="));
  assert.match(accept, /sendTripStep\(\{/);
  assert.match(accept, /wanted: "accepted"/);
  assert.match(accept, /if \(offerAnswered\.current\) return;/);
  assert.match(screen, /accepting=\{accepting\}/);
  // Taken, also when only a later read said so: a cancel after that is not "Ride request ended".
  const ended = screen.slice(screen.indexOf("const readErrorStatus ="), screen.indexOf("const ended = offerEnded("));
  assert.match(ended, /"accepted", "arrived", "in_progress"[\s\S]*offerAnswered\.current = true/);
  // Answered: coming back to the screen neither buzzes nor rings again.
  assert.equal(screen.match(/if \(!buzzing \|\| .*answered\(\)\) return;/g)?.length, 2);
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

test("a rating whose answer got lost counts as given when it is sent again", () => {
  assert.equal(alreadyRated(apiError(409, { error: "You have already rated this trip" })), true);
  for (const error of [apiError(400), apiError(403), apiError(500), new TypeError("Network request failed"), null]) {
    assert.equal(alreadyRated(error), false);
  }
  const screen = read("../app/trip/[id].tsx");
  const submit = screen.slice(screen.indexOf("const submitPassengerRating"), screen.indexOf("if (!trip) {"));
  // The same end as a rating that was answered.
  assert.match(submit, /onSuccess: rated,/);
  assert.match(submit, /if \(alreadyRated\(e\)\) return rated\(\);\s*Alert\.alert\("Could not submit rating"/);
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

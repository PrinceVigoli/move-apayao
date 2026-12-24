import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import type { Trip, TripFareConfirm } from "@workspace/api-client-react";
import {
  fareQuestionKey,
  fareQuestionView,
  fareWatchPollMs,
  fareWatchTripId,
  nextFareDeadline,
  secondsUntil,
  sendFareAnswer,
} from "./fare-confirm";
import { setDeviceOffline } from "./offline-errors";

const question = (over: Partial<TripFareConfirm> = {}): TripFareConfirm => ({
  status: "pending",
  estimateFareAmount: 68,
  newFareAmount: 82,
  expiresAt: "2026-12-24T00:01:30.000Z",
  secondsLeft: 24,
  ...over,
});
const trip = (over: Partial<Trip> = {}): Trip => ({
  id: 7,
  passengerId: "p-1",
  pickupLat: 18.2,
  pickupLon: 121.3,
  dropoffLat: 18.3,
  dropoffLon: 121.4,
  requestedClass: "ctrike",
  status: "accepted",
  driverId: "d-2",
  fareAmount: 82,
  estimatedFareAmount: 68,
  estimatedPickupLegKm: 1.5,
  pickupLegKm: 3.2,
  pickupLegApproximate: false,
  fareConfirm: question(),
  createdAt: "2026-12-24T00:00:00.000Z",
  ...over,
});
const serverSays = (status: number, code?: string) =>
  Object.assign(new Error(`HTTP ${status}`), { status, data: { error: "Words that may change", code } });

afterEach(() => setDeviceOffline(false));

describe("when the question is asked", () => {
  it("only while it is pending", () => {
    assert.ok(fareQuestionKey(trip()));
    assert.equal(fareQuestionKey(trip({ fareConfirm: question({ status: "kept" }) })), null);
    assert.equal(fareQuestionKey(trip({ fareConfirm: question({ status: "declined" }) })), null);
    assert.equal(fareQuestionKey(trip({ fareConfirm: null })), null);
    // An older server.
    assert.equal(fareQuestionKey(trip({ fareConfirm: undefined })), null);
    assert.equal(fareQuestionKey(undefined), null);
    // The driver cancelled, or the ride is over: nothing left to answer.
    assert.equal(fareQuestionKey(trip({ status: "requested" })), null);
    assert.equal(fareQuestionKey(trip({ status: "cancelled" })), null);
  });

  it("another driver's question on the same ride is a new one", () => {
    assert.notEqual(fareQuestionKey(trip()), fareQuestionKey(trip({ fareConfirm: question({ expiresAt: "later" }) })));
  });

  it("watches the ride that can still get one, every 3 s until a driver accepted", () => {
    assert.equal(fareWatchTripId([{ id: 9, status: "completed" }, { id: 8, status: "requested" }]), 8);
    assert.equal(fareWatchTripId([{ id: 8, status: "matched" }]), 8);
    assert.equal(fareWatchTripId([{ id: 8, status: "accepted" }]), 8);
    for (const status of ["arrived", "in_progress", "completed", "cancelled"]) {
      assert.equal(fareWatchTripId([{ id: 8, status }]), 0, status);
    }
    assert.equal(fareWatchTripId(undefined), 0);

    assert.equal(fareWatchPollMs(trip({ status: "requested", fareConfirm: null })), 3000);
    assert.equal(fareWatchPollMs(trip()), 3000);
    assert.equal(fareWatchPollMs(trip({ fareConfirm: null })), 5000);
    assert.equal(fareWatchPollMs(trip({ status: "in_progress", fareConfirm: null })), false);
    assert.equal(fareWatchPollMs(trip({ status: "cancelled" })), false);
    // Not loaded yet, for example after a failed first try.
    assert.equal(fareWatchPollMs(undefined), 3000);
  });
});

describe("what it says", () => {
  it("the words of the contract", () => {
    assert.deepEqual(fareQuestionView(trip()), {
      title: "A driver accepted, but from farther away",
      why: "The nearby c-trike was busy, so a driver 3.2 km away took your ride.",
      estimate: "₱68",
      newFare: "₱82",
      keep: "Keep ride · ₱82",
      cancel: "Cancel, no charge",
    });
  });

  it("the trip-only sentence, only when the estimate had no driver distance", () => {
    const tripOnly = "Your estimate did not include the driver's distance to you. This driver is 3.2 km away.";
    assert.equal(fareQuestionView(trip({ estimatedPickupLegKm: null }))?.why, tripOnly);
    for (const estimatedPickupLegKm of [undefined, 0, 1.5]) {
      assert.match(fareQuestionView(trip({ estimatedPickupLegKm }))?.why ?? "", /^The nearby c-trike was busy/);
    }
  });

  it("says 'about' for a rough distance and leaves out one it does not know", () => {
    assert.match(fareQuestionView(trip({ pickupLegApproximate: true }))?.why ?? "", /a driver about 3\.2 km away/);
    assert.equal(
      fareQuestionView(trip({ pickupLegKm: null }))?.why,
      "The nearby c-trike was busy, so a driver farther away took your ride.",
    );
    assert.equal(
      fareQuestionView(trip({ pickupLegKm: null, estimatedPickupLegKm: null }))?.why,
      "Your estimate did not include the driver's distance to you.",
    );
  });
});

describe("the countdown", () => {
  it("runs from secondsLeft on the phone's running clock", () => {
    const at = nextFareDeadline(null, "7:a", 24, 1_000);
    assert.equal(secondsUntil(at, 1_000), 24);
    assert.equal(secondsUntil(at, 11_500), 14);
    assert.equal(secondsUntil(at, 60_000), 0);
  });

  it("a slow answer never adds time; a new question starts again", () => {
    const first = nextFareDeadline(null, "7:a", 24, 0);
    // Asked again 3 s later, but the answer took 2 s and still says 22.
    assert.equal(secondsUntil(nextFareDeadline(first, "7:a", 22, 5_000), 5_000), 19);
    // The phone slept: its clock stood still, the server's did not.
    assert.equal(secondsUntil(nextFareDeadline(first, "7:a", 6, 5_000), 5_000), 6);
    assert.equal(secondsUntil(nextFareDeadline(first, "7:b", 30, 5_000), 5_000), 30);
  });
});

describe("the answer", () => {
  it("kept and cancelled come from the server's 200", async () => {
    const asked: unknown[] = [];
    const kept = trip({ fareConfirm: question({ status: "kept" }) });
    const keep = await sendFareAnswer("keep", async (body) => {
      asked.push(body);
      return { trip: kept, result: "kept" };
    });
    assert.deepEqual(keep, { kind: "kept", trip: kept });
    assert.deepEqual(asked, [{ decision: "keep" }]);
    const gone = trip({ status: "cancelled", cancelReasonCode: "fare_change_declined" });
    assert.deepEqual(await sendFareAnswer("cancel", async () => ({ trip: gone, result: "cancelled" })), {
      kind: "cancelled",
      trip: gone,
    });
  });

  it("409 FARE_CONFIRM_CLOSED: the ride was kept", async () => {
    assert.deepEqual(
      await sendFareAnswer("cancel", () => Promise.reject(serverSays(409, "FARE_CONFIRM_CLOSED"))),
      { kind: "closed", message: "Time ran out, so the ride was kept." },
    );
  });

  it("409 TRIP_CHANGED: ask for the trip again", async () => {
    assert.deepEqual(await sendFareAnswer("keep", () => Promise.reject(serverSays(409, "TRIP_CHANGED"))), {
      kind: "changed",
      message: "This trip already changed. Refresh and try again.",
    });
  });

  it("no signal is never 'cancelled'", async () => {
    const lost = { kind: "failed", message: "No signal. Your ride is kept unless you cancel in time." };
    assert.deepEqual(
      await sendFareAnswer("cancel", () => Promise.reject(new TypeError("Network request failed"))),
      lost,
    );
    // The server never answers.
    assert.deepEqual(await sendFareAnswer("cancel", () => new Promise(() => undefined), 5), lost);
    setDeviceOffline(true);
    assert.deepEqual(await sendFareAnswer("cancel", () => Promise.reject(new Error("aborted"))), lost);
  });

  it("any other error leaves the buttons and says so", async () => {
    assert.deepEqual(await sendFareAnswer("keep", () => Promise.reject(serverSays(500))), {
      kind: "failed",
      message: "Could not send your answer. Please try again.",
    });
  });
});

describe("the screen", () => {
  const read = (path: string) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

  it("full screen, Android Back does nothing, vibrates once", () => {
    const prompt = read("components/FareConfirmPrompt.tsx");
    assert.match(prompt, /presentationStyle="fullScreen"/);
    assert.match(prompt, /onRequestClose=\{\(\) => \{\}\}/);
    assert.match(prompt, /useEffect\(\(\) => \{\s*Vibration\.vibrate\(\d+\);\s*\}, \[\]\)/);
    assert.match(prompt, /If you do nothing, your ride is kept\./);
  });

  it("no phone date in the countdown", () => {
    for (const path of ["components/FareConfirmPrompt.tsx", "hooks/useFareQuestion.ts", "lib/fare-confirm.ts"]) {
      assert.doesNotMatch(read(path), /Date\.now\(|new Date\(/, path);
    }
    assert.match(read("hooks/useFareQuestion.ts"), /performance\.now\(\)/);
  });

  it("is mounted once, at the root, by the gate order", () => {
    const layout = read("app/_layout.tsx");
    assert.equal(layout.match(/<FareConfirmPrompt/g)?.length, 1);
    assert.match(layout, /decision\.gate === "fare_confirm" && fareQuestion\.question && \(\s*<FareConfirmPrompt/);
    assert.match(layout, /fareConfirmPending: fareQuestion\.question !== null/);
  });
});

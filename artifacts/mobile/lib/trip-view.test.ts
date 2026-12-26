import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Trip, TripDriver } from "@workspace/api-client-react";
import { oldServerCodeText } from "./old-server";
import {
  alreadyRated,
  colourSwatch,
  fareText,
  spokenPlate,
  tripListFare,
  tripPollMs,
  tripScreenView,
  withNewerStatus,
} from "./trip-view";

const trip = (over: Partial<Trip> = {}): Trip => ({
  id: 7,
  passengerId: "p-1",
  pickupLat: 18.2,
  pickupLon: 121.3,
  dropoffLat: 18.3,
  dropoffLon: 121.4,
  dropoffAddress: "8F5G+2X, Luna Plaza, Luna",
  requestedClass: "ctrike",
  status: "requested",
  offerPending: false,
  fareAmount: 68,
  estimatedFareAmount: 68,
  distanceKm: 2,
  createdAt: "2026-12-24T00:00:00.000Z",
  ...over,
});
const driver = (over: Partial<TripDriver> = {}): TripDriver => ({
  id: "d-1",
  fullName: "Ramon Santos",
  phone: "0917",
  vehicleType: "c-trike",
  vehicleColor: "Blue",
  plateNumber: "ABC 123",
  rating: 4.93,
  totalTrips: 12,
  ...over,
});
const ACCEPTED_AT = "2026-12-24T00:01:00.000Z";
const taken = (status: Trip["status"], over: Partial<Trip> = {}) =>
  trip({ status, driverId: "d-1", acceptedAt: ACCEPTED_AT, pickupLegKm: 1.5, pickupLegApproximate: false, ...over });
const everyWord = (value: unknown) => JSON.stringify(value);

describe("before a driver accepts", () => {
  it("searching", () => {
    const view = tripScreenView(trip(), null);
    assert.equal(view.title, "Finding a c-trike…");
    assert.deepEqual(view.fare, { label: "Fare estimate", value: "₱68" });
    assert.equal(view.cancelLabel, "Cancel request");
    assert.equal(view.canTrack, false);
  });

  it("how long we search has its own place under the title; an older server's ride keeps the old sentence", () => {
    const old = "We keep searching for up to 5 minutes as drivers come online nearby.";
    assert.deepEqual(tripScreenView(trip(), null).lines, [old]);
    assert.deepEqual(tripScreenView(trip({ searchElapsedSeconds: null, searchLimitSeconds: null }), null).lines, [old]);
    const timed = { searchElapsedSeconds: 70, searchLimitSeconds: 300 };
    assert.deepEqual(tripScreenView(trip(timed), null).lines, []);
    assert.deepEqual(tripScreenView(trip({ ...timed, offerPending: true }), null).lines, [
      "We've sent your ride to a nearby c-trike.",
    ]);
  });

  it("an offer is out: the waiting words, and never the driver, even when it is sent", () => {
    // `matched`: an older server, or a copy saved by an older app.
    for (const out of [
      trip({ offerPending: true }),
      trip({ offerPending: true, driverId: "d-1", pickupLegKm: 1.5 }),
      trip({ status: "matched", offerPending: undefined, driverId: "d-1", vehicleId: "v-1", pickupLegKm: 1.5 }),
    ]) {
      const view = tripScreenView(out, driver(), 200);
      assert.equal(view.stage, "offered");
      assert.equal(view.title, "Waiting for a driver to accept…");
      assert.deepEqual(view.lines, ["We've sent your ride to a nearby c-trike."]);
      assert.deepEqual(view.fare, { label: "Fare estimate", value: "₱68" });
      assert.equal(view.cancelLabel, "Cancel request");
      assert.equal(view.driver, null);
      assert.equal(view.canTrack, false);
      assert.doesNotMatch(everyWord(view), /Ramon|ABC|Blue|0917|1\.5 km|min away/);
    }
  });

  it("a request that ended before anyone accepted names nobody", () => {
    const view = tripScreenView(trip({ status: "cancelled", driverId: "d-1", acceptedAt: null }), driver());
    assert.equal(view.driver, null);
    assert.doesNotMatch(everyWord(view), /Ramon|ABC/);
  });
});

describe("after a driver accepted", () => {
  it("on the way", () => {
    const view = tripScreenView(taken("accepted"), driver(), 230);
    assert.equal(view.title, "Ramon is on the way");
    assert.deepEqual(view.lines, ["4 min away"]);
    assert.deepEqual(view.fare, { label: "Fare, pay cash to the driver", value: "₱68" });
    assert.deepEqual(view.distances, [
      { label: "Driver to you", value: "1.5 km" },
      { label: "Your trip", value: "2.0 km" },
    ]);
    assert.equal(view.cancelLabel, "Cancel ride");
    assert.equal(view.canTrack, true);
    assert.equal(view.driver?.phone, "0917");
    assert.deepEqual(tripScreenView(taken("accepted"), driver()).lines, []);
    assert.deepEqual(tripScreenView(taken("accepted"), driver(), 10).lines, ["1 min away"]);
    assert.equal(tripScreenView(taken("accepted"), driver({ fullName: " " })).title, "Your driver is on the way");
  });

  it("a kept higher fare is explained", () => {
    const kept = { status: "kept", estimateFareAmount: 68, newFareAmount: 82, expiresAt: "", secondsLeft: 0 } as const;
    assert.deepEqual(tripScreenView(taken("accepted", { fareAmount: 82, fareConfirm: kept }), driver(), 230).lines, [
      "4 min away",
      "The fare is ₱82. A driver came from farther away.",
    ]);
  });

  it("arrived: plate and colour to check", () => {
    const view = tripScreenView(taken("arrived"), driver());
    assert.equal(view.title, "Your c-trike is here");
    assert.deepEqual(view.lines, ["Check the plate before you get in."]);
    assert.deepEqual(view.fare, { label: "Fare (cash)", value: "₱68" });
    assert.equal(view.driver?.plate, "ABC 123");
    assert.equal(view.driver?.colour, "Blue");
    assert.ok(view.driver?.swatch);
    assert.equal(view.cancelLabel, "Cancel ride");
    assert.deepEqual(tripScreenView(taken("arrived"), driver({ plateNumber: " " })).lines, [
      "Plate not set. Ask the driver's name first.",
    ]);
  });

  it("riding and finished", () => {
    const riding = tripScreenView(taken("in_progress"), driver());
    assert.equal(riding.title, "On the way to Luna Plaza, Luna");
    assert.equal(riding.cancelLabel, null);
    assert.equal(riding.canTrack, true);
    const done = tripScreenView(taken("completed", { fareAmount: 67.5 }), driver());
    assert.equal(done.title, "Ride finished");
    assert.deepEqual(done.fare, { label: "Total fare, paid in cash", value: "₱67.50" });
    assert.equal(done.canTrack, false);
    assert.equal(done.driver?.phone, null);
  });

  it("no word 'estimate' from accepted on", () => {
    for (const status of ["accepted", "arrived", "in_progress", "completing", "completed", "cancelled"] as const) {
      assert.doesNotMatch(everyWord(tripScreenView(taken(status), driver(), 60)), /estimate/i, status);
      assert.doesNotMatch(tripListFare(taken(status)), /est/i, status);
    }
  });

  it("an older server that sends no driver distance: that row is left out", () => {
    const view = tripScreenView(taken("accepted", { pickupLegKm: undefined }), driver());
    assert.deepEqual(view.distances.map((row) => row.label), ["Your trip"]);
    const about = tripScreenView(taken("accepted", { pickupLegApproximate: true }), driver());
    assert.equal(about.distances[0]?.value, "about 1.5 km");
  });

  it("a driver who is beside them is not 0.0 km away", () => {
    const beside = tripScreenView(taken("arrived", { pickupLegKm: 0.02, pickupLegApproximate: true, distanceKm: 0 }), driver());
    assert.deepEqual(beside.distances, [
      { label: "Driver to you", value: "under 0.1 km" },
      { label: "Your trip", value: "under 0.1 km" },
    ]);
  });

  it("the first name for short words, or none", () => {
    const first = (fullName: string | null) => tripScreenView(taken("accepted"), driver({ fullName })).driver?.firstName;
    assert.equal(first("Ramon Santos"), "Ramon");
    assert.equal(first("  Ramon  "), "Ramon");
    for (const none of [" ", "", null]) assert.equal(first(none), null, String(none));
  });

  it("new drivers and one trip read well", () => {
    const rating = (over: Partial<TripDriver>) => tripScreenView(taken("accepted"), driver(over)).driver?.ratingText;
    assert.equal(rating({}), "★ 4.9 · 12 trips");
    assert.equal(rating({ totalTrips: 1 }), "★ 4.9 · 1 trip");
    assert.equal(rating({ totalTrips: 0 }), "New driver");
    assert.equal(rating({ rating: 0 }), "New driver");
  });
});

describe("cancelled", () => {
  it("says why, and that nothing is charged", () => {
    const view = tripScreenView(taken("cancelled", { cancelReasonLabel: "Your driver cancelled the trip" }), driver());
    assert.equal(view.title, "Ride cancelled");
    assert.deepEqual(view.lines, ["Your driver cancelled the trip", "No charge"]);
    assert.equal(view.fare, null);
    assert.equal(tripListFare(taken("cancelled")), "No charge");
    const declined = taken("cancelled", { cancelReasonCode: "fare_change_declined", cancelReasonLabel: null });
    assert.deepEqual(tripScreenView(declined, null).lines, ["You did not take the new fare.", "No charge"]);
  });

  it("a ride stopped on the road does not promise 'No charge'", () => {
    const stopped = taken("cancelled", { cancelStage: "in_progress", cancelReasonLabel: "x" });
    assert.deepEqual(tripScreenView(stopped, null).lines, ["x"]);
    assert.equal(tripListFare(stopped), "—");
  });
});

describe("Book again", () => {
  it("on every finished c-trike ride; not the main button after a safety concern", () => {
    const again = (over: Partial<Trip>) => tripScreenView(trip(over), null).bookAgain;
    assert.equal(again({ status: "cancelled", cancelReasonCode: "wrong_pickup" }), "main");
    assert.equal(again({ status: "cancelled", cancelReasonCode: "no_driver_found" }), "main");
    assert.equal(again({ status: "cancelled", cancelReasonCode: "safety_concern" }), "second");
    assert.equal(again({ status: "completed" }), "second");
    assert.equal(again({ status: "completed", requestedClass: "etrike" }), null);
    for (const status of ["requested", "matched", "accepted", "arrived", "in_progress"] as const) {
      assert.equal(again({ status }), null, status);
    }
  });
});

describe("small parts", () => {
  it("fareText", () => {
    assert.equal(fareText(68), "₱68");
    assert.equal(fareText(67.5), "₱67.50");
    assert.equal(fareText(null), "—");
    assert.equal(fareText(undefined), "—");
    assert.equal(tripListFare(trip()), "Estimate ₱68");
    assert.equal(tripListFare(trip({ fareAmount: null, estimatedFareAmount: null })), "—");
  });

  it("a swatch only for one known colour", () => {
    assert.ok(colourSwatch("Dark blue"));
    assert.equal(colourSwatch("Blue and white"), null);
    assert.equal(colourSwatch("Checkered"), null);
    assert.equal(colourSwatch(null), null);
  });

  it("the plate is read out letter by letter", () => {
    assert.equal(spokenPlate("ABC 123"), "A B C 1 2 3");
    assert.equal(spokenPlate("TEST-LC1"), "T E S T L C 1");
  });

  it("asks every 3 s while something is about to change, 5 s on the way, then stops", () => {
    const pending = { status: "pending", estimateFareAmount: 68, newFareAmount: 82, expiresAt: "", secondsLeft: 20 } as const;
    assert.equal(tripPollMs(trip()), 3000);
    assert.equal(tripPollMs(trip({ status: "matched" })), 3000);
    assert.equal(tripPollMs(taken("accepted", { fareConfirm: pending })), 3000);
    assert.equal(tripPollMs(taken("accepted", { fareConfirm: { ...pending, status: "kept" } })), 5000);
    assert.equal(tripPollMs(taken("arrived")), 5000);
    assert.equal(tripPollMs(taken("in_progress")), 5000);
    assert.equal(tripPollMs(taken("completed")), false);
    assert.equal(tripPollMs(taken("cancelled")), false);
    assert.equal(tripPollMs(undefined), false);
  });
});

describe("the code of an old server", () => {
  it("one row, only while a driver could ask for it", () => {
    assert.equal(oldServerCodeText(taken("arrived", { pickupCode: "1234" })), "Code for your driver: 1234");
    assert.equal(oldServerCodeText(taken("accepted", { pickupCode: "1234" })), "Code for your driver: 1234");
    assert.equal(oldServerCodeText(taken("arrived", { pickupCode: null })), null);
    assert.equal(oldServerCodeText(taken("arrived")), null);
    assert.equal(oldServerCodeText(trip({ status: "matched", pickupCode: "1234" })), null);
    assert.equal(oldServerCodeText(taken("in_progress", { pickupCode: "1234" })), null);
  });

  it("only old-server.ts reads it", () => {
    const root = new URL("..", import.meta.url);
    const users = ["app", "components", "hooks", "lib"].flatMap((dir) =>
      readdirSync(new URL(`${dir}/`, root), { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts"))
        .map((name) => `${dir}/${name.replaceAll("\\", "/")}`)
        .filter((path) => /pickupCode/.test(readFileSync(new URL(path, root), "utf8"))),
    );
    assert.deepEqual(users, ["lib/old-server.ts"]);
  });
});

it("cancelled by the live stream's word: nothing about a charge until the trip itself says it", () => {
  const riding = trip({ status: "in_progress" });
  const cancelled = tripScreenView(withNewerStatus(riding, "cancelled"), null);
  assert.equal(cancelled.title, "Ride cancelled");
  assert.ok(!cancelled.lines.includes("No charge"));
  // The trip itself: cancelled before the ride began.
  const known = trip({ status: "cancelled", cancelStage: "accepted" });
  assert.equal(withNewerStatus(known, "cancelled"), known);
  assert.ok(tripScreenView(known, null).lines.includes("No charge"));
  assert.equal(withNewerStatus(trip({ status: "accepted" }), "arrived").status, "arrived");
});

describe("the trip screen", () => {
  const screen = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

  it("draws the view, never the raw driver of the answer", () => {
    assert.match(screen, /tripScreenView\(trip, data\?\.driver, pickupEta\)/);
    assert.equal(screen.match(/data\??\.driver/g)?.length, 1);
    // The id alone may match a position to the driver; it never means "has a driver".
    assert.doesNotMatch(screen, /!!trip\??\.driverId|trip\??\.driverId (&&|\?)/);
  });

  it("stays open after a cancel, so 'Book again' can be tapped", () => {
    const cancel = screen.match(/const submitCancel = [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.ok(cancel);
    assert.doesNotMatch(cancel, /closeTrip\(\)/);
    assert.match(cancel, /setQueryData/);
    assert.match(screen, /title="Close"[\s\S]{0,80}onPress=\{closeTrip\}/);
  });

  it("polls by tripPollMs, and only while it is the screen in front", () => {
    // Under the tracking screen it would keep asking every 5 s instead of 10.
    const poll = /refetchInterval: \(query\) => \((\w+) \? tripPollMs\(query\.state\.data\?\.trip\) : false\)/;
    assert.equal(screen.match(poll)?.[1], "tripScreenVisible");
    // The chat shows the status of the ride too, with the trip screen asleep under it.
    const chat = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8");
    assert.equal(chat.match(poll)?.[1], "visible");
  });
});

it("the rating question says what was paid", () => {
  const prompt = readFileSync(new URL("../components/RequiredRatingPrompt.tsx", import.meta.url), "utf8");
  assert.match(prompt, /typeof item\.fareAmount === "number"/);
  assert.match(prompt, /You paid \{fareText\(item\.fareAmount\)\} in cash/);
});

describe("rating a ride", () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const screen = source("../app/trip/[id].tsx");
  const prompt = source("../components/RequiredRatingPrompt.tsx");

  it("only the server's 409 means the rating is already saved", () => {
    assert.equal(alreadyRated({ status: 409, data: { error: "You have already rated this trip" } }), true);
    for (const error of [{ status: 400 }, { status: 500 }, new TypeError("Network request failed"), null, undefined]) {
      assert.equal(alreadyRated(error), false, JSON.stringify(error));
    }
  });

  it("a rating whose answer was lost is not called failed when it is sent again", () => {
    const submit = screen.match(/const submitRating = [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(submit, /onError: \(err: unknown\) => \{\s*if \(alreadyRated\(err\)\) return ratingSaved\(\);\s*Alert\.alert\(/);
    const saved = screen.match(/const ratingSaved = [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(saved, /queryKey: getGetTripQueryKey\(tripId\)/);
    assert.match(saved, /queryKey: getGetPendingRatingQueryKey\(\)/);
    assert.match(saved, /setRateVisible\(false\);\s*setRating\(0\);\s*setComment\(""\);\s*setRatingTags\(\[\]\);/);
    assert.match(prompt, /if \(alreadyRated\(err\)\) \{\s*done\(\);/);
  });

  it("the rating page closes when the rating is saved, also when the signal is gone right after", () => {
    // Without an answer the old one stays, and with it a page that nothing closes.
    const done = prompt.match(/const done = [\s\S]*?\n  \};/)?.[0] ?? "";
    assert.match(
      done,
      /setQueryData<PendingRatingResponse>\(getGetPendingRatingQueryKey\(\), \{ item: null \}\);\s*queryClient\.invalidateQueries\(\{ queryKey: getGetPendingRatingQueryKey\(\) \}\);/,
    );
  });

  it("a ride under way says when MOVE does not answer though the phone has a network", () => {
    // Like the e-jeep reservation. A ride that is over does not change any more. After two tries of up to
    // half a minute each: the error itself comes only after the last of them, minutes later.
    assert.match(
      screen,
      /\{\(tripQuery\.isError \|\| tripQuery\.failureCount > 1\) && !offline && tripPollMs\(trip\) !== false && \(\s*<InlineNotice tone="warning">\s*\{`Can't update right now\. \$\{updatedText\(tripQuery\.dataUpdatedAt, Date\.now\(\)\)\}`\}/,
    );
  });

  it("the rating page says what is wrong above its button, until a star is tapped", () => {
    // Under the last button of the page it can be out of sight.
    assert.match(prompt, /\{!!error && \(\s*<InlineNotice tone="error"[^>]*>\s*\{error\}\s*<\/InlineNotice>\s*\)\}\s*<Button\s+title="Submit rating"/);
    const stars = prompt.match(/<StarRating[\s\S]*?\/>/)?.[0] ?? "";
    assert.match(stars, /setRating\(star\);\s*setError\(null\);/);
  });

  it("a comment stops at the 500 characters the server takes", () => {
    for (const [name, text] of Object.entries({ screen, prompt })) {
      const boxes = text.match(/<TextInput[\s\S]*?\/>/g)?.filter((box) => box.includes('placeholder="Add a comment (optional)"')) ?? [];
      assert.equal(boxes.length, 1, name);
      assert.match(boxes[0]!, /maxLength=\{500\}/, name);
    }
  });
});

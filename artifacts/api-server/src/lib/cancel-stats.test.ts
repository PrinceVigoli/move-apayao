import assert from "node:assert/strict";
import { test } from "node:test";
import { CANCEL_STATS_WINDOW_DAYS, summarizeDriverCancellations, summarizePassengerCancellations } from "./cancel-stats";

const at = new Date("2026-12-10T00:00:00Z");
const row = (over: Partial<Parameters<typeof summarizeDriverCancellations>[0][number]>) => ({
  status: "completed",
  acceptedAt: at as Date | null,
  cancelledByRole: null as string | null,
  cancelReasonCode: null as string | null,
  fareConfirmStatus: null as string | null,
  ...over,
});

test("the stats window is 30 days", () => {
  assert.equal(CANCEL_STATS_WINDOW_DAYS, 30);
});

test("driver: own cancels counted and rated over accepted trips; passenger cancels kept separate", () => {
  const rows = [
    row({}),
    row({}),
    row({}),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "vehicle_problem" }),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "vehicle_problem" }),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "cannot_reach_pickup" }),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "passenger_no_show" }),
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "changed_mind" }),
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "driver_not_moving" }),
    // An offer the driver never accepted: not in the rate's denominator.
    row({ acceptedAt: null, status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "waited_too_long_for_match" }),
    row({ acceptedAt: null, status: "cancelled", cancelledByRole: "system", cancelReasonCode: "no_driver_found" }),
  ];
  const s = summarizeDriverCancellations(rows);
  assert.equal(s.acceptedTrips, 9);
  // A no-show is the passenger's: never counted against the driver.
  assert.equal(s.driverCancellations.total, 3);
  assert.deepEqual(s.driverCancellations.byReason, [
    { reason: "vehicle_problem", count: 2 },
    { reason: "cannot_reach_pickup", count: 1 },
  ]);
  assert.equal(s.driverCancelRate, 0.3333);
  assert.equal(s.passengerNoShows, 1);
  assert.equal(s.passengerCancellations.total, 3);
  assert.deepEqual(s.passengerCancellations.byReason, [
    { reason: "changed_mind", count: 1 },
    { reason: "driver_not_moving", count: 1 },
    { reason: "waited_too_long_for_match", count: 1 },
  ]);
});

test("driver with no accepted trips has rate 0, not NaN", () => {
  const s = summarizeDriverCancellations([]);
  assert.equal(s.driverCancelRate, 0);
  assert.equal(s.driverCancellations.total, 0);
});

test("passenger: own cancel count over the window, by reason", () => {
  const s = summarizePassengerCancellations([
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "changed_mind" }),
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "changed_mind" }),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "passenger_no_show" }),
    row({ status: "completed" }),
  ]);
  assert.equal(s.trips, 4);
  assert.equal(s.passengerCancellations.total, 2);
  assert.deepEqual(s.passengerCancellations.byReason, [{ reason: "changed_mind", count: 2 }]);
  assert.equal(s.noShows, 1);
});

test("a declined fare counts for nobody, whatever reason the passenger gave (release 2)", () => {
  const declined = [
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "fare_change_declined", fareConfirmStatus: "declined" }),
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "safety_concern", fareConfirmStatus: "declined" }),
  ];
  // Kept, or the time ran out: an ordinary cancel.
  const counted = [
    row({ fareConfirmStatus: "kept" }),
    row({ status: "cancelled", cancelledByRole: "passenger", cancelReasonCode: "changed_mind", fareConfirmStatus: "pending" }),
    row({ status: "cancelled", cancelledByRole: "driver", cancelReasonCode: "vehicle_problem", fareConfirmStatus: "pending" }),
  ];
  assert.deepEqual(summarizeDriverCancellations([...declined, ...counted]), summarizeDriverCancellations(counted));
  assert.deepEqual(summarizePassengerCancellations([...declined, ...counted]), summarizePassengerCancellations(counted));
  assert.equal(summarizeDriverCancellations(counted).acceptedTrips, 3);
  assert.equal(summarizePassengerCancellations(counted).passengerCancellations.total, 1);
});

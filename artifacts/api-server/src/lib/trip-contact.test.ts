import assert from "node:assert/strict";
import test from "node:test";
import { isTripContactVisible, passengerPhotoRefusal, passengerPhotoVisible } from "./trip-contact";
import { TRIP_STATUSES } from "./trip-status";

test("passenger photo: a trip answer carries it for staff only", () => {
  assert.equal(passengerPhotoVisible("admin"), true);
  assert.equal(passengerPhotoVisible("driver"), false);
  assert.equal(passengerPhotoVisible("passenger"), false);
});

const ME = "driver-1";
const refusal = (status: string, ride: { driverId?: string | null; acceptedAt?: Date | null } = {}) =>
  passengerPhotoRefusal({ status, driverId: ME, acceptedAt: new Date("2026-12-26T02:00:00Z"), ...ride }, ME);

test("passenger photo: the driver of the ride reads it from acceptance until the ride ends", () => {
  for (const status of ["accepted", "arrived", "in_progress"]) assert.equal(refusal(status), null, status);
  assert.equal(refusal("matched", { acceptedAt: null })?.status, 409, "not accepted yet");
  for (const status of ["completed", "cancelled"]) assert.equal(refusal(status)?.status, 409, `${status}: over`);
});

test("passenger photo: never for another driver, nor for one who was only asked", () => {
  for (const status of TRIP_STATUSES) {
    assert.equal(refusal(status, { driverId: "driver-2" })?.status, 403, status);
    assert.equal(refusal(status, { driverId: null })?.status, 403, status);
  }
  assert.equal(refusal("cancelled", { acceptedAt: null })?.status, 403, "the ride ended before this driver answered");
});

test("trip contact is hidden before acceptance and after the ride", () => {
  for (const status of ["requested", "matched", "completed", "cancelled"]) {
    assert.equal(isTripContactVisible(status), false, status);
  }
});

test("trip contact is visible only during an accepted active ride", () => {
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(isTripContactVisible(status), true, status);
  }
});

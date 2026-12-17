import assert from "node:assert/strict";
import test from "node:test";
import { isTripContactVisible, passengerPhotoVisible } from "./trip-contact";

test("passenger photo: the driver sees it only during an accepted active trip", () => {
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(passengerPhotoVisible("driver", status), true, status);
  }
  for (const status of ["requested", "matched", "completed", "cancelled"]) {
    assert.equal(passengerPhotoVisible("driver", status), false, status);
    assert.equal(passengerPhotoVisible("passenger", status), true, status);
    assert.equal(passengerPhotoVisible("admin", status), true, status);
  }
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

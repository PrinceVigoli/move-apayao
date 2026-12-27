import test from "node:test";
import assert from "node:assert/strict";
import { clearFinishedRide, getFinishedRide, ratePassengerPath, showFinishedRide, subscribeFinishedRide } from "./finished-ride";

test("the finished ride is told to who listens, until it is cleared", () => {
  let told = 0;
  const stop = subscribeFinishedRide(() => {
    told += 1;
  });
  assert.equal(getFinishedRide(), null);
  clearFinishedRide();
  assert.equal(told, 0);

  const ride = { tripId: 7, fareAmount: 67, finishedAt: 1_000 };
  showFinishedRide(ride);
  assert.equal(getFinishedRide(), ride);
  assert.equal(told, 1);
  clearFinishedRide();
  assert.equal(getFinishedRide(), null);
  assert.equal(told, 2);

  stop();
  showFinishedRide(ride);
  assert.equal(told, 2);
  clearFinishedRide();
});

test("ratePassengerPath opens the trip with its rating", () => {
  assert.equal(ratePassengerPath(7), "/trip/7?rate=1");
});

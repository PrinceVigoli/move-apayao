import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRebookParams, rebookParams } from "./rebook";

const trip = {
  id: 7,
  pickupLat: 18.2851,
  pickupLon: 121.3712,
  pickupAddress: " 69RF+R25, San Luis Amado Boundary Road, Apayao ",
  dropoffLat: 18.2799,
  dropoffLon: 121.3689,
  dropoffAddress: "Pudtol Municipal Hall",
  passengerCount: 2,
};

test("Book again carries the same pickup, drop-off and passengers", () => {
  const params = rebookParams(trip, 1000);
  assert.deepEqual(params, {
    rebook: "7-1000",
    pickupLat: "18.2851",
    pickupLon: "121.3712",
    pickupLabel: "69RF+R25, San Luis Amado Boundary Road, Apayao",
    dropoffLat: "18.2799",
    dropoffLon: "121.3689",
    dropoffLabel: "Pudtol Municipal Hall",
    passengers: "2",
  });
  assert.deepEqual(parseRebookParams({ ...params }), {
    key: "7-1000",
    pickup: { latitude: 18.2851, longitude: 121.3712, label: "69RF+R25, San Luis Amado Boundary Road, Apayao" },
    dropoff: { latitude: 18.2799, longitude: 121.3689, label: "Pudtol Municipal Hall" },
    passengerCount: 2,
  });
});

test("each tap has its own key, so the same trip can be booked again twice", () => {
  assert.notEqual(rebookParams(trip, 1000).rebook, rebookParams(trip, 2000).rebook);
});

test("a missing address falls back to the coordinates", () => {
  const params = rebookParams({ ...trip, pickupAddress: null, dropoffAddress: "  " }, 1);
  const parsed = parseRebookParams({ ...params });
  assert.equal(parsed?.pickup.label, "18.28510, 121.37120");
  assert.equal(parsed?.dropoff.label, "18.27990, 121.36890");
});

test("the passenger count stays within the stepper's 1 to 15", () => {
  assert.equal(rebookParams({ ...trip, passengerCount: null }, 1).passengers, "1");
  assert.equal(rebookParams({ ...trip, passengerCount: 40 }, 1).passengers, "15");
  const params = { ...rebookParams(trip, 1), passengers: "abc" };
  assert.equal(parseRebookParams(params)?.passengerCount, 1);
});

test("no or bad params fill in nothing", () => {
  assert.equal(parseRebookParams({}), null);
  const good = rebookParams(trip, 1);
  assert.equal(parseRebookParams({ ...good, rebook: "" }), null);
  assert.equal(parseRebookParams({ ...good, pickupLat: "north" }), null);
  assert.equal(parseRebookParams({ ...good, dropoffLon: "200" }), null);
  assert.equal(parseRebookParams({ ...good, dropoffLat: undefined }), null);
  // expo-router may hand an array for a repeated param: the first wins.
  assert.equal(parseRebookParams({ ...good, rebook: ["k1", "k2"] })?.key, "k1");
});

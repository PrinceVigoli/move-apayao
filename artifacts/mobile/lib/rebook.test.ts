import { test } from "node:test";
import assert from "node:assert/strict";
import { noteToFillIn, parseBookingStart, parseRebookParams, rebookParams } from "./rebook";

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
    pickup: { latitude: 18.2851, longitude: 121.3712, label: "San Luis Amado Boundary Road, Apayao" },
    dropoff: { latitude: 18.2799, longitude: 121.3689, label: "Pudtol Municipal Hall" },
    passengerCount: 2,
  });
});

test("each tap has its own key, so the same trip can be booked again twice", () => {
  assert.notEqual(rebookParams(trip, 1000).rebook, rebookParams(trip, 2000).rebook);
});

test("a missing address is a pinned spot, never numbers", () => {
  const params = rebookParams({ ...trip, pickupAddress: null, dropoffAddress: "  " }, 1);
  const parsed = parseRebookParams({ ...params });
  assert.equal(parsed?.pickup.label, "Pinned spot");
  assert.equal(parsed?.dropoff.label, "Pinned spot");
});

test("a ride saved with \"Unnamed Road\" goes again to a spot in that town, not to the town", () => {
  const params = rebookParams({ ...trip, pickupAddress: "Unnamed Road, Luna", dropoffAddress: "8F5G+2X Unnamed Road, Pudtol" }, 1);
  const parsed = parseRebookParams({ ...params });
  assert.equal(parsed?.pickup?.label, "Pinned spot in Luna");
  assert.equal(parsed?.dropoff.label, "Pinned spot in Pudtol");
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

test("after a wrong pickup, Book again asks for the pickup", () => {
  const params = rebookParams({ ...trip, cancelReasonCode: "wrong_pickup" }, 5);
  const parsed = parseRebookParams({ ...params });
  assert.equal(parsed?.pickup, null);
  assert.equal(parsed?.dropoff.label, "Pudtol Municipal Hall");
  assert.equal(parsed?.passengerCount, 2);
  assert.ok(parseRebookParams({ ...rebookParams({ ...trip, cancelReasonCode: "changed_mind" }, 5) })?.pickup);
});

test("Book again fills in the note for the driver of that ride, while the pickup is the same", () => {
  const pickup = { latitude: 18.2851, longitude: 121.3712 };
  const rebook = parseRebookParams({ ...rebookParams(trip, 1000) });
  const note = { tripId: 7, text: "Beside the blue store" };
  assert.equal(noteToFillIn(note, rebook, pickup), "Beside the blue store");
  // Moved or emptied: the note is about another spot. Put back: it is there again.
  assert.equal(noteToFillIn(note, rebook, { ...pickup, latitude: 18.2852 }), "");
  assert.equal(noteToFillIn(note, rebook, null), "");
  // The note of another ride, or none.
  assert.equal(noteToFillIn({ ...note, tripId: 70 }, rebook, pickup), "");
  assert.equal(noteToFillIn(null, rebook, pickup), "");
  assert.equal(noteToFillIn(undefined, rebook, pickup), "", "not read from the phone yet");
  // A plain booking, and one whose last pickup was wrong.
  assert.equal(noteToFillIn(note, null, pickup), "");
  const wrong = parseRebookParams({ ...rebookParams({ ...trip, cancelReasonCode: "wrong_pickup" }, 5) });
  assert.equal(noteToFillIn(note, wrong, pickup), "");
});

test("'Where to?' on Home opens the destination field", () => {
  assert.deepEqual(parseBookingStart({ focus: "dropoff" }), { key: "focus", focusDropoff: true, destination: null });
});

test("'Go here by c-trike' brings the place, once per tap", () => {
  const params = { destLat: "18.28", destLon: "121.37", destLabel: " Pudtol Market ", key: "171" };
  assert.deepEqual(parseBookingStart(params), {
    key: "171",
    focusDropoff: false,
    destination: { latitude: 18.28, longitude: 121.37, label: "Pudtol Market" },
  });
  // Without a name the booking screen looks it up.
  assert.equal(parseBookingStart({ ...params, destLabel: undefined })?.destination?.label, null);
  assert.equal(parseBookingStart({ ...params, key: undefined })?.key, "18.28,121.37");
});

test("no start, or a bad one, changes nothing", () => {
  assert.equal(parseBookingStart({}), null);
  assert.equal(parseBookingStart({ focus: "pickup" }), null);
  assert.equal(parseBookingStart({ destLat: "18.28" }), null);
  assert.equal(parseBookingStart({ destLat: "north", destLon: "121.37", key: "1" }), null);
  assert.equal(parseBookingStart({ ...rebookParams(trip, 1) }), null, "Book again has its own");
});

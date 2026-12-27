import assert from "node:assert/strict";
import test from "node:test";
import { arrivedNotice } from "./trip-safety";

test("arrivedNotice: colour and plate when known, plain words without a plate, never a PIN", () => {
  const plain = { title: "Your driver has arrived", body: "Check the plate and colour, then get in." };
  assert.deepEqual(arrivedNotice({ vehicleColor: "Green", plateNumber: "ABC 123" }), {
    title: "Your driver has arrived",
    body: "Look for Green ABC 123, then get in.",
  });
  assert.equal(arrivedNotice({ vehicleColor: " ", plateNumber: " ABC 123 " }).body, "Look for ABC 123, then get in.");
  assert.deepEqual(arrivedNotice({ vehicleColor: "Green", plateNumber: null }), plain);
  assert.deepEqual(arrivedNotice({ vehicleColor: "Green", plateNumber: "  " }), plain);
  assert.deepEqual(arrivedNotice(null), plain);
});

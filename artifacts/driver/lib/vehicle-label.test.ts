import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { vehicleTypeLabel } from "./vehicle-label";

describe("vehicleTypeLabel", () => {
  it("maps API codes to the house style", () => {
    assert.equal(vehicleTypeLabel("e-trike"), "E-trike");
    assert.equal(vehicleTypeLabel("c-trike"), "C-trike");
    assert.equal(vehicleTypeLabel("e-jeepney"), "E-jeep");
    assert.equal(vehicleTypeLabel("jeepney"), "Jeepney");
    assert.equal(vehicleTypeLabel("E-TRIKE"), "E-trike");
  });

  it("shows unknown codes as given and a dash for none", () => {
    assert.equal(vehicleTypeLabel("bus"), "bus");
    assert.equal(vehicleTypeLabel(""), "—");
    assert.equal(vehicleTypeLabel(null), "—");
    assert.equal(vehicleTypeLabel(undefined), "—");
  });
});

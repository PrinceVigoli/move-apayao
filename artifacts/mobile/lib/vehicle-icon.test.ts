import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";
import { vehicleIconName, vehicleKind, vehicleKindLabel } from "./vehicle-icon";

describe("vehicleIconName", () => {
  it("gives each service class its own icon", () => {
    assert.equal(vehicleIconName({ serviceClass: "ejeep" }), "jeepney");
    assert.equal(vehicleIconName({ serviceClass: "etrike" }), "lightning-bolt");
    assert.equal(vehicleIconName({ serviceClass: "ctrike" }), "rickshaw");
  });

  it("maps vehicle type codes", () => {
    assert.equal(vehicleIconName({ vehicleType: "e-jeepney" }), "jeepney");
    assert.equal(vehicleIconName({ vehicleType: "jeepney" }), "jeepney");
    assert.equal(vehicleIconName({ vehicleType: "e-trike" }), "lightning-bolt");
    assert.equal(vehicleIconName({ vehicleType: "c-trike" }), "rickshaw");
    assert.equal(vehicleIconName({ vehicleType: "tricycle" }), "rickshaw");
  });

  it("ignores case, whitespace, hyphens and underscores", () => {
    assert.equal(vehicleIconName({ vehicleType: "  E-TRIKE " }), "lightning-bolt");
    assert.equal(vehicleIconName({ vehicleType: "e trike" }), "lightning-bolt");
    assert.equal(vehicleIconName({ vehicleType: "E_Jeepney" }), "jeepney");
    assert.equal(vehicleIconName({ vehicleType: "\tC-Trike\n" }), "rickshaw");
    assert.equal(vehicleIconName({ serviceClass: " ETRIKE " }), "lightning-bolt");
  });

  it("prefers the service class over the vehicle type", () => {
    assert.equal(vehicleIconName({ serviceClass: "etrike", vehicleType: "c-trike" }), "lightning-bolt");
    assert.equal(vehicleIconName({ serviceClass: "bogus", vehicleType: "c-trike" }), "rickshaw");
  });

  it("uses the plain trike icon for any trike and a neutral icon otherwise", () => {
    assert.equal(vehicleIconName({ vehicleType: "trike" }), "rickshaw");
    assert.equal(vehicleIconName({ variant: "trike" }), "rickshaw");
    assert.equal(vehicleIconName({ vehicleType: "bus", variant: "trike" }), "rickshaw");
    assert.equal(vehicleIconName({ variant: "ejeep" }), "jeepney");
    assert.equal(vehicleIconName({ vehicleType: "bus" }), "car");
    assert.equal(vehicleIconName({}), "car");
  });

  it("treats null, undefined and empty as unknown", () => {
    assert.equal(vehicleIconName({ serviceClass: null, vehicleType: null, variant: null }), "car");
    assert.equal(vehicleIconName({ serviceClass: undefined, vehicleType: undefined }), "car");
    assert.equal(vehicleIconName({ serviceClass: "", vehicleType: "   " }), "car");
    assert.equal(vehicleIconName({ serviceClass: null, variant: "trike" }), "rickshaw");
  });
});

describe("vehicleKind and vehicleKindLabel", () => {
  it("names each kind", () => {
    assert.equal(vehicleKind({ serviceClass: "ejeep" }), "ejeep");
    assert.equal(vehicleKind({ vehicleType: "tricycle" }), "ctrike");
    assert.equal(vehicleKind({}), "unknown");
    assert.equal(vehicleKindLabel({ serviceClass: "ejeep" }), "E-jeep");
    assert.equal(vehicleKindLabel({ vehicleType: "e-trike" }), "E-trike");
    assert.equal(vehicleKindLabel({ vehicleType: "c-trike" }), "C-trike");
    assert.equal(vehicleKindLabel({ variant: "trike" }), "Trike");
    assert.equal(vehicleKindLabel({ vehicleType: null }), "Vehicle");
  });
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
test("the bolt means e-trike only: quick bookings on the sign-up page have a clock", () => {
  const signUp = read("../app/(auth)/signup.tsx");
  assert.match(signUp, /\["clock", "Quick bookings"\]/);
  assert.doesNotMatch(signUp, /"zap"/);
});

test("matches the driver app's mapping", () => {
  assert.equal(read("./vehicle-icon.ts"), read("../../driver/lib/vehicle-icon.ts"));
});

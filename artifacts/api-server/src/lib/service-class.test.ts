import assert from "node:assert/strict";
import test from "node:test";
import {
  REQUESTED_CLASSES,
  SERVICE_CLASSES,
  allowedClassesFor,
  serviceClassForVehicleType,
} from "./service-class";

test("jeepney vehicle types map to ejeep in any case", () => {
  assert.equal(serviceClassForVehicleType("Jeepney"), "ejeep");
  assert.equal(serviceClassForVehicleType("e-jeepney"), "ejeep");
});

test("other or missing vehicle types map to etrike", () => {
  assert.equal(serviceClassForVehicleType("e-trike"), "etrike");
  assert.equal(serviceClassForVehicleType("tricycle"), "etrike");
  assert.equal(serviceClassForVehicleType(undefined), "etrike");
  assert.equal(serviceClassForVehicleType(null), "etrike");
});

test("allowedClassesFor maps requested classes", () => {
  assert.deepEqual(allowedClassesFor(undefined), ["ctrike", "etrike"]);
  assert.deepEqual(allowedClassesFor(null), ["ctrike", "etrike"]);
  assert.deepEqual(allowedClassesFor("any"), ["ctrike", "etrike"]);
  assert.deepEqual(allowedClassesFor("etrike"), ["etrike"]);
  assert.deepEqual(allowedClassesFor("ctrike"), ["ctrike"]);
});

test("allowedClassesFor never includes ejeep", () => {
  for (const requested of [...REQUESTED_CLASSES, null, undefined]) {
    assert.ok(!allowedClassesFor(requested).includes("ejeep"));
  }
  assert.deepEqual([...SERVICE_CLASSES], ["ejeep", "ctrike", "etrike"]);
});

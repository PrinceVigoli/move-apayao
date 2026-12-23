import assert from "node:assert/strict";
import test from "node:test";
import {
  ETRIKE_HOP_ON_BODY,
  ON_DEMAND_CLASSES,
  REQUESTED_CLASSES,
  SERVICE_CLASSES,
  allowedClassesFor,
  isOnDemandClass,
  serviceClassForVehicleType,
} from "./service-class";

test("only an explicit e-trike is etrike; tricycle and unknown are ctrike", () => {
  for (const t of ["Jeepney", "e-jeepney", " E-JEEPNEY "]) assert.equal(serviceClassForVehicleType(t), "ejeep");
  assert.equal(serviceClassForVehicleType(" E-Trike "), "etrike");
  for (const t of ["c-trike", "C-Trike", "tricycle", "Tricycle", "bao-bao", "", null, undefined])
    assert.equal(serviceClassForVehicleType(t), "ctrike");
});

test("on-demand is c-trike only", () => {
  assert.deepEqual([...ON_DEMAND_CLASSES], ["ctrike"]);
  assert.deepEqual(allowedClassesFor("ctrike"), ["ctrike"]);
  for (const r of ["any", null, undefined] as const) assert.deepEqual(allowedClassesFor(r), ["ctrike"]);
  assert.deepEqual(allowedClassesFor("etrike"), []);
  assert.equal(isOnDemandClass("etrike"), false);
  assert.equal(isOnDemandClass("ctrike"), true);
});

test("the hop-on refusal body is exact", () => {
  assert.deepEqual(ETRIKE_HOP_ON_BODY, {
    code: "ETRIKE_HOP_ON",
    error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them.",
  });
});

test("allowedClassesFor never includes ejeep", () => {
  for (const requested of [...REQUESTED_CLASSES, null, undefined]) {
    assert.ok(!allowedClassesFor(requested).includes("ejeep"));
  }
  assert.deepEqual([...SERVICE_CLASSES], ["ejeep", "ctrike", "etrike"]);
});

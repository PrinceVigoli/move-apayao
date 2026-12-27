import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { signupVehiclesFor } from "./signup-vehicles";

test("LGU build offers E-jeepney, Jeepney and E-trike; the first stays the default", () => {
  assert.deepEqual(signupVehiclesFor("ejeep"), [
    { value: "e-jeepney", label: "E-jeep", seats: 20 },
    { value: "jeepney", label: "Jeepney", seats: 12 },
    { value: "e-trike", label: "E-trike", seats: 4 },
  ]);
});

test("C-trike build offers C-trike only", () => {
  assert.deepEqual(signupVehiclesFor("trike"), [{ value: "c-trike", label: "C-trike (converted)", seats: 4 }]);
});

test("wiring: the sign-up screen uses the build's list", () => {
  const src = readFileSync(new URL("../app/(auth)/signup.tsx", import.meta.url), "utf8");
  assert.match(src, /const VEHICLES = signupVehiclesFor\(APP_VARIANT\)/);
});

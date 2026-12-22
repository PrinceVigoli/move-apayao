import assert from "node:assert/strict"
import test from "node:test"
import { Bus, Motorbike, Truck } from "lucide-react"
import {
  VEHICLE_KINDS,
  VEHICLE_KIND_ICON,
  VEHICLE_KIND_LABEL,
  chargeBadge,
  vehicleKind,
  vehicleMarkerGlyph,
} from "./vehicle-icon"

test("each service class maps to its own kind", () => {
  assert.equal(vehicleKind("ejeep"), "ejeep")
  assert.equal(vehicleKind("etrike"), "etrike")
  assert.equal(vehicleKind("ctrike"), "ctrike")
})

test("vehicle-type strings map to a kind in any case or spacing", () => {
  for (const value of ["jeepney", "e-jeepney", "E-Jeepney", "  E-JEEPNEY  ", "e jeepney", "E-jeep"]) {
    assert.equal(vehicleKind(value), "ejeep", value)
  }
  for (const value of ["e-trike", "E-Trike", " e-trike ", "E TRIKE", "e_trike"]) {
    assert.equal(vehicleKind(value), "etrike", value)
  }
  for (const value of ["c-trike", "C-Trike", "  c-trike", "tricycle", "Tricycle ", "TRICYCLE"]) {
    assert.equal(vehicleKind(value), "ctrike", value)
  }
})

test("an unspecified trike gets the plain trike", () => {
  assert.equal(vehicleKind("any"), "trike")
  assert.equal(vehicleKind("Any"), "trike")
  assert.equal(vehicleKind("trike"), "trike")
  assert.equal(vehicleKind("motor tricycle"), "trike")
})

test("null, undefined, empty and unknown values get the neutral vehicle", () => {
  assert.equal(vehicleKind(), "vehicle")
  assert.equal(vehicleKind(null), "vehicle")
  assert.equal(vehicleKind(undefined), "vehicle")
  assert.equal(vehicleKind(""), "vehicle")
  assert.equal(vehicleKind("   "), "vehicle")
  assert.equal(vehicleKind("van"), "vehicle")
  assert.equal(vehicleKind(null, undefined, "bus"), "vehicle")
})

test("the first value naming a class wins; a trike hint is the fallback", () => {
  // Service class first, free-text vehicle type second.
  assert.equal(vehicleKind("etrike", "tricycle"), "etrike")
  assert.equal(vehicleKind("ctrike", "e-trike"), "ctrike")
  assert.equal(vehicleKind(null, "e-jeepney"), "ejeep")
  assert.equal(vehicleKind("unknown", "c-trike"), "ctrike")
  assert.equal(vehicleKind("any", "e-trike"), "etrike")
  assert.equal(vehicleKind("van", "any"), "trike")
  assert.equal(vehicleKind("any", "van"), "trike")
})

test("icons: e-jeep is a bus, trikes a motorbike, e-trike adds the charge badge", () => {
  assert.equal(VEHICLE_KIND_ICON.ejeep, Bus)
  assert.equal(VEHICLE_KIND_ICON.etrike, Motorbike)
  assert.equal(VEHICLE_KIND_ICON.ctrike, Motorbike)
  assert.equal(VEHICLE_KIND_ICON.trike, Motorbike)
  assert.equal(VEHICLE_KIND_ICON.vehicle, Truck)
  assert.deepEqual(
    VEHICLE_KINDS.filter((kind) => chargeBadge(kind)),
    ["etrike"],
  )
})

test("the three classes look different: glyph plus badge are unique", () => {
  const kinds = ["ejeep", "etrike", "ctrike"] as const
  for (const a of kinds) {
    for (const b of kinds) {
      if (a === b) continue
      const same = VEHICLE_KIND_ICON[a] === VEHICLE_KIND_ICON[b] && chargeBadge(a) === chargeBadge(b)
      assert.equal(same, false, `${a} and ${b} must not look the same`)
    }
  }
})

test("labels are meaningful and use the agreed spelling", () => {
  assert.deepEqual(VEHICLE_KIND_LABEL, {
    ejeep: "E-jeep",
    etrike: "E-trike",
    ctrike: "C-trike",
    trike: "Trike",
    vehicle: "Vehicle",
  })
})

test("map-marker glyphs differ for the three classes and are valid fragments", () => {
  const ejeep = vehicleMarkerGlyph("ejeep")
  const etrike = vehicleMarkerGlyph("etrike")
  const ctrike = vehicleMarkerGlyph("ctrike")
  const neutral = vehicleMarkerGlyph("vehicle")
  assert.equal(new Set([ejeep, etrike, ctrike, neutral]).size, 4)
  assert.equal(vehicleMarkerGlyph("trike"), ctrike)
  // The e-trike is the c-trike glyph plus the badge.
  assert.ok(etrike.startsWith(ctrike))
  for (const glyph of [ejeep, etrike, ctrike, neutral]) {
    assert.ok(!glyph.includes("undefined"))
    assert.match(glyph, /^<(g|path)\b/)
  }
})

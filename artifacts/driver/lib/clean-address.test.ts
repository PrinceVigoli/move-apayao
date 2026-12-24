import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanAddress } from "./clean-address";

test("plus codes are removed, wherever they stand", () => {
  assert.equal(cleanAddress("7Q2X+3F, Pudtol"), "Pudtol");
  assert.equal(cleanAddress("7Q2X+3F Pudtol, Apayao"), "Pudtol, Apayao");
  assert.equal(cleanAddress("Purok 1, 7Q2X+3F, Pudtol"), "Purok 1, Pudtol");
  assert.equal(cleanAddress("Pudtol, 7Q2X+3F"), "Pudtol");
  assert.equal(cleanAddress("Pudtol 7Q2X+3FG"), "Pudtol");
  assert.equal(cleanAddress("7q2x+3f, Luna"), "Luna");
  // The full code, with its area digits.
  assert.equal(cleanAddress("7Q637Q2X+3F Luna"), "Luna");
});

test("only a code: Pinned location", () => {
  assert.equal(cleanAddress("7Q2X+3F"), "Pinned location");
  assert.equal(cleanAddress(" 7Q2X+3F, "), "Pinned location");
});

test("a normal address is untouched", () => {
  for (const a of [
    "Pudtol Public Market",
    "Apayao State College, Luna, Apayao",
    "Purok 7, Brgy. San Jose + Annex",
    "Tindahan ni Aling Nena (tapat ng Gym)",
    "Km 5+200 National Road",
  ]) {
    assert.equal(cleanAddress(a), a);
  }
});

test("no address: the screen's own words", () => {
  for (const none of [null, undefined, "", "  "]) {
    assert.equal(cleanAddress(none), "Pinned location");
    assert.equal(cleanAddress(none, "Pickup point"), "Pickup point");
  }
  // A code is a real, pinned place, not a missing one.
  assert.equal(cleanAddress("7Q2X+3F", "Pickup point"), "Pinned location");
});

test("wiring: every pickup and drop-off a driver reads goes through cleanAddress", () => {
  for (const [file, fields] of [
    ["../app/(tabs)/index.tsx", ["incoming?.pickupAddress", "incoming?.dropoffAddress"]],
    ["../app/(tabs)/trips.tsx", ["trip.dropoffAddress"]],
    ["../app/trip/[id].tsx", ["trip.pickupAddress", "trip.dropoffAddress"]],
  ] as const) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    for (const f of fields) assert.ok(src.includes(`cleanAddress(${f},`), `${file} ${f}`);
    assert.doesNotMatch(src, /(pickup|dropoff)Address \|\|/, file);
  }
  const earnings = readFileSync(new URL("../app/(tabs)/earnings.tsx", import.meta.url), "utf8");
  assert.match(earnings, /\[trip\.pickupLabel, trip\.dropoffLabel\]\s*\.filter\(Boolean\)\s*\.map\(\(label\) => cleanAddress\(label\)\)/);
});

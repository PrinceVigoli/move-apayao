import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { earningsPill, ratingText } from "./home-pill";
import { pesoText } from "./earnings-view";

test("pesoText: no decimals when whole, two when not, -- when unknown", () => {
  assert.equal(pesoText(67), "₱67");
  assert.equal(pesoText(67.5), "₱67.50");
  assert.equal(pesoText(1234), "₱1,234");
  assert.equal(pesoText(0), "₱0");
  assert.equal(pesoText(66.999), "₱67");
  assert.equal(pesoText(null), "--");
  assert.equal(pesoText(undefined), "--");
});

test("pill: loading is not ₱0", () => {
  const off = earningsPill({ state: "loading", online: false });
  assert.deepEqual([off.text, off.dot, off.retry], ["-- today", "off", false]);
  const on = earningsPill({ state: "loading", online: true });
  assert.deepEqual([on.text, on.dot, on.retry], ["Online · -- today", "on", false]);
  assert.doesNotMatch(off.text + on.text + off.a11y + on.a11y, /₱|0/);
});

test("pill: an error says so and offers a retry, online or not", () => {
  for (const online of [false, true]) {
    const p = earningsPill({ state: "error", online });
    assert.equal(p.text, "Couldn't load. Tap to retry");
    assert.equal(p.retry, true);
    assert.equal(p.dot, online ? "on" : "off");
    assert.doesNotMatch(p.a11y, /pesos/);
  }
});

test("pill: a loaded zero is a true ₱0; one trip, two trips", () => {
  const pill = (pesos: number, trips: number, online = false) =>
    earningsPill({ state: "ready", pesos, trips, online });
  assert.equal(pill(0, 0).text, "₱0 today · 0 trips");
  assert.equal(pill(42, 1).text, "₱42 today · 1 trip");
  assert.equal(pill(84.5, 2).text, "₱84.50 today · 2 trips");
  assert.equal(pill(42, 1, true).text, "Online · ₱42 today");
  assert.match(pill(42, 1, true).a11y, /^Online\. Earned today: 42\.00 pesos, 1 trip/);
});

test("pill: no signal comes first, in amber, with the last known earnings", () => {
  const today = { state: "ready", pesos: 134, trips: 3 } as const;
  const on = earningsPill({ ...today, online: true, noSignal: true });
  assert.deepEqual([on.text, on.tone, on.dot, on.retry], ["No signal · ₱134 today", "warning", "on", false]);
  assert.equal(on.a11y, "No signal. Online. Earned today: 134.00 pesos, 3 trips.");
  const off = earningsPill({ ...today, online: false, noSignal: true });
  assert.deepEqual([off.text, off.tone, off.dot], ["No signal · ₱134 today", "warning", "off"]);
  assert.match(off.a11y, /^No signal\. Offline\. /);
  // Nothing loads without signal, and nobody knows the amount.
  const unknown = earningsPill({ state: "loading", online: true, noSignal: true });
  assert.deepEqual([unknown.text, unknown.tone, unknown.retry], ["No signal · -- today", "warning", false]);
  assert.equal(unknown.a11y, "No signal. Online. Today's earnings show when it's back.");
  // A tap still tries again.
  const failed = earningsPill({ state: "error", online: true, noSignal: true });
  assert.deepEqual([failed.text, failed.tone, failed.retry], ["No signal · -- today", "warning", true]);
  assert.match(failed.a11y, /^No signal\. Online\. .*Tap to retry\.$/);
  // With signal nothing is amber.
  for (const state of [today, { state: "loading" }, { state: "error" }] as const) {
    assert.equal(earningsPill({ ...state, online: true }).tone, "normal");
    assert.doesNotMatch(earningsPill({ ...state, online: true }).text, /No signal/);
  }
});

test("rating: none yet is not 0.0", () => {
  assert.equal(ratingText(0), "No ratings yet");
  assert.equal(ratingText(null), "No ratings yet");
  assert.equal(ratingText(4.75), "4.8");
  assert.equal(ratingText(5), "5.0");
});

test("wiring: Profile and Home never show an unknown number as a number", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const profile = read("../app/(tabs)/profile.tsx");
  // Not loaded yet (or no driver profile): "--", not "No ratings yet" or 0 trips.
  assert.match(profile, /value=\{dp \? ratingText\(dp\.rating\) : "--"\}/);
  assert.match(profile, /value=\{dp \? String\(dp\.totalTrips\) : "--"\}/);
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /pesoText\(earnings \? \(todayRow\?\.totalEarnings \?\? 0\) : null\)/);
  // The offer's fare is the one the driver will collect: never rounded, never "₱--".
  assert.match(home, /const fareText = pesoText\(incoming\?\.fareAmount\);/);
  assert.doesNotMatch(home, /toFixed\(0\)/);
});

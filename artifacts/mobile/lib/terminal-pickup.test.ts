import { test } from "node:test";
import assert from "node:assert/strict";
import {
  distanceMeters,
  nearestTerminalForPickup,
  terminalAccessibilityLabel,
  waitingFor,
  waitingLabel,
  type TerminalLike,
} from "./terminal-pickup";

const NOW = 1_000_000_000_000;
const T1: TerminalLike = {
  id: 1, name: "Luna Plaza", lat: 18.3, lon: 121.3, radiusM: 100,
  waitingCount: 3, waitingByClass: { ctrike: 2, etrike: 1 },
};
// ~55 m north of T1
const T2: TerminalLike = {
  id: 2, name: "Pudtol Market", lat: 18.3005, lon: 121.3, radiusM: 100,
  waitingCount: 0, waitingByClass: { ctrike: 0, etrike: 0 },
};
const goodOpts = { nowMs: NOW, terminalsFetchedAtMs: NOW - 5_000 };
const fixAt = (lat: number, lon: number, over: Record<string, unknown> = {}) => ({
  lat, lon, accuracyM: 10, fixedAtMs: NOW - 2_000, ...over,
});

test("distanceMeters is roughly right", () => {
  const d = distanceMeters(T1, T2);
  assert.ok(d > 50 && d < 60, String(d));
});

test("picks the nearest terminal when inside its radius", () => {
  const r = nearestTerminalForPickup([T1, T2], fixAt(18.3001, 121.3), goodOpts);
  assert.equal(r?.terminal.id, 1);
  // Closer to T2 while inside both radii.
  const r2 = nearestTerminalForPickup([T1, T2], fixAt(18.3004, 121.3), goodOpts);
  assert.equal(r2?.terminal.id, 2);
});

test("null when outside every radius", () => {
  assert.equal(nearestTerminalForPickup([T1, T2], fixAt(18.31, 121.3), goodOpts), null);
});

test("null on empty, null or undefined terminal lists", () => {
  assert.equal(nearestTerminalForPickup([], fixAt(18.3, 121.3), goodOpts), null);
  assert.equal(nearestTerminalForPickup(null, fixAt(18.3, 121.3), goodOpts), null);
  assert.equal(nearestTerminalForPickup(undefined, fixAt(18.3, 121.3), goodOpts), null);
});

test("poor, unknown or invalid accuracy keeps the confirm-pin behaviour", () => {
  for (const accuracyM of [51, 500, null, undefined, NaN, -1]) {
    assert.equal(
      nearestTerminalForPickup([T1], fixAt(18.3, 121.3, { accuracyM }), goodOpts),
      null,
      String(accuracyM),
    );
  }
  assert.ok(nearestTerminalForPickup([T1], fixAt(18.3, 121.3, { accuracyM: 50 }), goodOpts));
});

test("stale, unknown or future-dated fix is rejected", () => {
  for (const fixedAtMs of [NOW - 61_000, null, undefined, NOW + 5_000]) {
    assert.equal(
      nearestTerminalForPickup([T1], fixAt(18.3, 121.3, { fixedAtMs }), goodOpts),
      null,
      String(fixedAtMs),
    );
  }
});

test("terminal list must have been fetched recently in this session", () => {
  const fix = fixAt(18.3, 121.3);
  for (const terminalsFetchedAtMs of [null, undefined, 0, NOW - 121_000, NOW + 1_000]) {
    assert.equal(
      nearestTerminalForPickup([T1], fix, { nowMs: NOW, terminalsFetchedAtMs }),
      null,
      String(terminalsFetchedAtMs),
    );
  }
});

test("a terminal absent from the fresh list (closed) is never chosen", () => {
  // The server only lists open terminals, so a closed one is simply missing.
  assert.equal(nearestTerminalForPickup([T2], fixAt(18.2995, 121.3), goodOpts), null);
});

test("non-finite coordinates are ignored", () => {
  assert.equal(nearestTerminalForPickup([T1], fixAt(NaN, 121.3), goodOpts), null);
  const bad = { ...T1, lat: NaN };
  assert.equal(nearestTerminalForPickup([bad], fixAt(18.3, 121.3), goodOpts), null);
});

test("waiting counts and labels", () => {
  assert.equal(waitingFor(T1, "any"), 3);
  assert.equal(waitingFor(T1, "ctrike"), 2);
  assert.equal(waitingFor(T1, "etrike"), 1);
  assert.equal(waitingLabel(T1, "any"), "3 trikes waiting");
  assert.equal(waitingLabel(T1, "etrike"), "1 e-trike waiting");
  assert.equal(waitingLabel(T2, "any"), "0 trikes waiting");
  const noClass = { ...T1, waitingByClass: undefined };
  assert.equal(waitingFor(noClass, "ctrike"), 3);
  assert.equal(terminalAccessibilityLabel(T1, "any"), "Luna Plaza terminal, 3 trikes waiting");
});

import { mayApplyTerminalDefault } from "./terminal-pickup";

test("terminal default guards: once-only, touched, committed", () => {
  const open = { alreadyApplied: false, pinTouched: false, committed: false };
  assert.equal(mayApplyTerminalDefault(open), true);
  assert.equal(mayApplyTerminalDefault({ ...open, alreadyApplied: true }), false);
  assert.equal(mayApplyTerminalDefault({ ...open, pinTouched: true }), false);
  assert.equal(mayApplyTerminalDefault({ ...open, committed: true }), false);
});

test("closed terminals: the server lists open terminals only, so a closed one is absent from a fresh list and cannot match", () => {
  // The public list carries no status field; a terminal closed since the list
  // was fetched is caught by the 120 s list age and the 30 s refetch.
  assert.equal(nearestTerminalForPickup([], fixAt(18.3, 121.3), goodOpts), null);
});

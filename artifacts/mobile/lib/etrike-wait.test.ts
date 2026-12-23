import assert from "node:assert/strict";
import { test } from "node:test";
import type { EtrikeWait } from "@workspace/api-client-react";
import { createWaitFailure, etrikeWaitView, waitAnnouncement, waitRequestId } from "./etrike-wait";

const NOW = Date.parse("2026-12-22T08:00:00Z");
const w = (o: Partial<EtrikeWait>): EtrikeWait => ({ id: 4, routeId: 1, stopId: 3, status: "waiting", createdAt: "2026-12-22T07:50:00Z", expiresAt: new Date(NOW + 12.5 * 60_000).toISOString(), endedAt: null, endedReason: null, ...o });
const names = (id: number) => (id === 3 ? "Plaza" : undefined);

test("waiting shows stop and minutes left, never below 1", () => {
  assert.deepEqual(etrikeWaitView(w({}), 1, names, NOW), { state: "waiting", text: "Waiting at Plaza · 13 min left", canStartWait: false, canCancel: true });
  assert.equal(etrikeWaitView(w({ expiresAt: new Date(NOW + 20_000).toISOString() }), 1, names, NOW).text, "Waiting at Plaza · 1 min left");
  assert.equal(etrikeWaitView(w({ expiresAt: new Date(NOW - 5_000).toISOString() }), 1, names, NOW).text, "Waiting at Plaza · 1 min left");
});

test("waiting at a stop with no known name says your stop", () => {
  assert.equal(etrikeWaitView(w({ stopId: 9 }), 1, names, NOW).text, "Waiting at your stop · 13 min left");
});

test("ended states", () => {
  for (const [status, text] of [["served", "An e-trike reached your stop"], ["expired", "Your wait ended after 20 minutes"], ["cancelled", "Wait cancelled"]] as const)
    assert.deepEqual(etrikeWaitView(w({ status }), 1, names, NOW), { state: status, text, canStartWait: true, canCancel: false });
  assert.deepEqual(etrikeWaitView(null, 1, names, NOW), { state: "none", text: null, canStartWait: true, canCancel: false });
});

test("a wait on another route", () => {
  assert.deepEqual(etrikeWaitView(w({ routeId: 2 }), 1, names, NOW), { state: "other_route", text: "You are waiting on another e-trike route.", canStartWait: false, canCancel: false });
  assert.equal(etrikeWaitView(w({ routeId: 2, status: "served" }), 1, names, NOW).state, "none");
});

test("waitRequestId reuses the id only for the same stop", () => {
  let n = 0; const make = () => `id-${++n}`;
  const a = waitRequestId(null, 3, make);
  assert.deepEqual(a, { stopId: 3, id: "id-1" });
  assert.equal(waitRequestId(a, 3, make), a);
  assert.deepEqual(waitRequestId(a, 4, make), { stopId: 4, id: "id-2" });
});

test("createWaitFailure", () => {
  const wait = w({});
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING", wait } }), { kind: "already_waiting", wait });
  assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ACTIVE_TRIP" } }), { kind: "active_trip" });
  assert.deepEqual(createWaitFailure({ status: 500, data: { error: "Server down" } }), { kind: "error", message: "Server down" });
  assert.deepEqual(createWaitFailure({}), { kind: "error", message: "Could not save your wait. Try again." });
});

test("waitAnnouncement only on the same wait leaving waiting", () => {
  assert.equal(waitAnnouncement(w({}), w({ status: "served" })), "An e-trike reached your stop");
  assert.equal(waitAnnouncement(w({}), w({ status: "expired" })), "Your wait ended after 20 minutes");
  assert.equal(waitAnnouncement(w({}), null), null);
  assert.equal(waitAnnouncement(null, w({})), null);
  assert.equal(waitAnnouncement(w({}), w({ id: 5, status: "served" })), null);
});

// Final review fix (Task 4 minors): a 409 ALREADY_WAITING without the wait
// is an ordinary error, and a cancel (by the passenger or a c-trike booking)
// is never announced as an arrival.
test("createWaitFailure: 409 ALREADY_WAITING without a wait is an error", () => {
  assert.equal(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING" } }).kind, "error");
  assert.equal(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING", wait: null } }).kind, "error");
});

test("waitAnnouncement: waiting to cancelled announces nothing", () => {
  assert.equal(waitAnnouncement(w({}), w({ status: "cancelled" })), null);
});

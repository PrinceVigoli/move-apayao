import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CompleteWalkUpBody,
  StartWalkUpBody,
  WALK_UP_OPEN,
  WALK_UP_SERVICE_LABEL,
  walkUpReplayOutcome,
  walkUpStartDecision,
} from "./walk-up";
import { FORCE_CLOSABLE, forceCloseAllowed, forceCloseOutcomeAllowed } from "./trip-status";
import { readFileSync } from "node:fs";

/* ------------------------------------------------------------------ */
/* Start (A5)                                                          */
/* ------------------------------------------------------------------ */

test("no active trip and no open walk-up → start", () => {
  assert.equal(walkUpStartDecision({ tripStatus: null, openWalkUp: false }), "start");
});

test("an unanswered offer is released, then the walk-up starts", () => {
  assert.equal(walkUpStartDecision({ tripStatus: "matched", openWalkUp: false }), "release_offer_then_start");
});

test("you can't start a walk-up while on an active trip", () => {
  for (const tripStatus of ["accepted", "arrived", "in_progress"]) {
    assert.equal(walkUpStartDecision({ tripStatus, openWalkUp: false }), "reject", tripStatus);
  }
});

test("you can't start a second walk-up", () => {
  assert.equal(walkUpStartDecision({ tripStatus: null, openWalkUp: true }), "reject");
  assert.equal(walkUpStartDecision({ tripStatus: "matched", openWalkUp: true }), "reject");
});

/* ------------------------------------------------------------------ */
/* Complete / cancel replay (A5, rule 1)                               */
/* ------------------------------------------------------------------ */

const completed = { id: 9, driverId: "d1", status: "completed", fare: 40 };

test("complete twice → the second call returns the same row", () => {
  // The conditional UPDATE … WHERE status='in_progress' returned nothing;
  // the re-read row is already completed by the same driver.
  assert.deepEqual(walkUpReplayOutcome(completed, "d1", "completed"), { kind: "replay", row: completed });
});

test("completing a cancelled walk-up, or someone else's, is refused", () => {
  assert.equal(walkUpReplayOutcome({ ...completed, status: "cancelled" }, "d1", "completed").kind, "conflict");
  assert.equal(walkUpReplayOutcome(completed, "d2", "completed").kind, "not_found");
  assert.equal(walkUpReplayOutcome(null, "d1", "completed").kind, "not_found");
});

test("cancel twice → replay; cancelling a completed walk-up → conflict", () => {
  const cancelled = { ...completed, status: "cancelled" };
  assert.equal(walkUpReplayOutcome(cancelled, "d1", "cancelled").kind, "replay");
  assert.equal(walkUpReplayOutcome(completed, "d1", "cancelled").kind, "conflict");
});

test("an in-progress row seen after a failed transition is a conflict, never a replay", () => {
  assert.equal(walkUpReplayOutcome({ ...completed, status: "in_progress" }, "d1", "completed").kind, "conflict");
});

/* ------------------------------------------------------------------ */
/* Bodies, sets, labels                                                */
/* ------------------------------------------------------------------ */

test("start body: 1–6 passengers and a client request id", () => {
  assert.ok(StartWalkUpBody.safeParse({ passengerCount: 1, clientRequestId: "walkup-0001" }).success);
  assert.ok(StartWalkUpBody.safeParse({ passengerCount: 6, clientRequestId: "walkup-0001" }).success);
  assert.ok(!StartWalkUpBody.safeParse({ passengerCount: 0, clientRequestId: "walkup-0001" }).success);
  assert.ok(!StartWalkUpBody.safeParse({ passengerCount: 7, clientRequestId: "walkup-0001" }).success);
  assert.ok(!StartWalkUpBody.safeParse({ passengerCount: 2 }).success);
});

test("complete body: a non-negative fare, rounded to centavos", () => {
  assert.equal(CompleteWalkUpBody.parse({ fare: 35.004 }).fare, 35);
  assert.equal(CompleteWalkUpBody.parse({ fare: 0 }).fare, 0);
  assert.ok(!CompleteWalkUpBody.safeParse({ fare: -1 }).success);
  assert.ok(!CompleteWalkUpBody.safeParse({}).success);
  assert.ok(!CompleteWalkUpBody.safeParse({ fare: 100_000 }).success);
});

test("walk-ups are their own reporting source", () => {
  assert.equal(WALK_UP_SERVICE_LABEL, "C-Trike/E-Trike (walk-up)");
  assert.deepEqual([...WALK_UP_OPEN], ["in_progress"]);
});

/* ------------------------------------------------------------------ */
/* Force-close (D3)                                                    */
/* ------------------------------------------------------------------ */

test("forceCloseAllowed: any active status, never a finished one", () => {
  for (const status of ["requested", "matched", "accepted", "arrived", "in_progress"]) {
    assert.equal(forceCloseAllowed(status), true, status);
  }
  for (const status of ["completed", "cancelled", "completing", "bogus"]) {
    assert.equal(forceCloseAllowed(status), false, status);
  }
  assert.ok(FORCE_CLOSABLE.includes("in_progress"));
});

test("force-close as completed only after a driver accepted; requested or matched can only be cancelled (M2)", () => {
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(forceCloseOutcomeAllowed(status, "completed"), true, status);
    assert.equal(forceCloseOutcomeAllowed(status, "cancelled"), true, status);
  }
  for (const status of ["requested", "matched"]) {
    assert.equal(forceCloseOutcomeAllowed(status, "completed"), false, status);
    assert.equal(forceCloseOutcomeAllowed(status, "cancelled"), true, status);
  }
  for (const status of ["completed", "cancelled"]) {
    assert.equal(forceCloseOutcomeAllowed(status, "completed"), false, status);
    assert.equal(forceCloseOutcomeAllowed(status, "cancelled"), false, status);
  }
});

test("walk-up positions are written with SRID 4326 (M1)", () => {
  const source = readFileSync(new URL("./walk-up-db.ts", import.meta.url), "utf8");
  assert.match(source, /ST_SetSRID\(ST_MakePoint\([^)]*\), 4326\)/);
  assert.match(source, /startPosition: pointSql\(/);
  assert.match(source, /endPosition: pointSql\(/);
});

import { z } from "zod";
import { WALK_UP_MAX_PASSENGERS, type WalkUpStatus } from "@workspace/db/schema";

/**
 * Pure rules for walk-up trips (Part 11, race review A5). Database work lives
 * in lib/walk-up-db.ts. This module must not import the eligibility or
 * dispatch modules: they import it.
 */

/** Walk-up statuses during which the driver is busy (rule 2: sets live in one place). */
export const WALK_UP_OPEN = ["in_progress"] as const satisfies readonly WalkUpStatus[];

/** Earnings and reports show walk-ups as their own source (Part 11, Task 18). */
export const WALK_UP_SERVICE_LABEL = "C-Trike/E-Trike (walk-up)";

/** Upper bound on a driver-entered cash fare, against typos. */
export const WALK_UP_MAX_FARE = 10_000;

export const StartWalkUpBody = z.object({
  passengerCount: z.number().int().min(1).max(WALK_UP_MAX_PASSENGERS),
  // Made when the driver taps "Walk-up trip" and kept until success (rule 6).
  clientRequestId: z.string().trim().min(8).max(120),
});

export const CompleteWalkUpBody = z.object({
  fare: z
    .number()
    .finite()
    .min(0)
    .max(WALK_UP_MAX_FARE)
    .transform((fare) => Math.round(fare * 100) / 100),
});

export type WalkUpStartDecision = "start" | "release_offer_then_start" | "reject";

/**
 * What a walk-up start does, read under the driver lock (A5):
 * - an open walk-up already exists → reject;
 * - a ride offer (`matched`) is waiting → release it to the next driver
 *   (outcome `walk_up`), then start;
 * - the driver accepted a ride (`accepted` or later) → reject;
 * - otherwise start.
 */
export function walkUpStartDecision(input: {
  tripStatus: string | null;
  openWalkUp: boolean;
}): WalkUpStartDecision {
  if (input.openWalkUp) return "reject";
  if (input.tripStatus === null) return "start";
  if (input.tripStatus === "matched") return "release_offer_then_start";
  return "reject";
}

export type WalkUpReplayOutcome<T> =
  | { kind: "replay"; row: T }
  | { kind: "conflict"; row: T }
  | { kind: "not_found" };

/**
 * After a conditional `UPDATE … WHERE status = 'in_progress' RETURNING`
 * returned no row, decides from the re-read row (rule 1): the same driver's
 * walk-up already in the target status is a replay (200 with the stored
 * row); any other state is a conflict; another driver's walk-up, or none,
 * is not found.
 */
export function walkUpReplayOutcome<T extends { driverId: string; status: string }>(
  row: T | null,
  driverId: string,
  target: "completed" | "cancelled",
): WalkUpReplayOutcome<T> {
  if (!row || row.driverId !== driverId) return { kind: "not_found" };
  if (row.status === target) return { kind: "replay", row };
  return { kind: "conflict", row };
}

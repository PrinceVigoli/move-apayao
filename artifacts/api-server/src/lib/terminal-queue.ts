import type { TerminalQueueClass } from "@workspace/db/schema";
import { haversineMeters } from "./trail-distance";

/**
 * Pure rules for trike terminals and their queues (Part 11, Part 22, A4).
 * Database work lives in lib/terminal-queue-db.ts.
 */

/** A driver outside the terminal radius this long (server clock) leaves the queue. */
export const QUEUE_OUT_OF_RADIUS_DROP_MS = 3 * 60_000;

/** The queue sweeper's period. */
export const QUEUE_SWEEP_INTERVAL_MS = 30_000;

/** TTL of the `queue:out:<driverId>` mark, so it can never leak (A4 e). */
export const QUEUE_OUT_KEY_TTL_S = 3600;

/** Redis key holding the server time (ms) of the first ping outside the radius. */
export function queueOutKey(driverId: string): string {
  return `queue:out:${driverId}`;
}

export interface QueueRules {
  /** A missed or declined offer keeps the driver's place (C11). */
  keepPlaceOnMissedOffer: boolean;
  /** Consecutive expired offers before the driver leaves with `offer_timeout` (C11). */
  maxConsecutiveExpiredOffers: number;
}

/**
 * Per-line settings. The e-trike line is LGU-run and stays on the defaults
 * until the LGU decides; changing its rules is a one-line edit here.
 */
export const QUEUE_RULES: Record<TerminalQueueClass, QueueRules> = {
  etrike: { keepPlaceOnMissedOffer: true, maxConsecutiveExpiredOffers: 3 },
  ctrike: { keepPlaceOnMissedOffer: true, maxConsecutiveExpiredOffers: 3 },
};

export type QueueOfferOutcome =
  | { action: "keep"; consecutiveExpired: number }
  | { action: "leave"; reason: "offer_timeout" | "left"; consecutiveExpired: number };

/**
 * What a missed (expired) or declined ride offer does to the driver's open
 * queue entry (C11). With the default rules the driver keeps their place
 * either way (the trip itself excludes them, A3). Expiries in a row are
 * counted; reaching `maxConsecutiveExpiredOffers` removes the driver with
 * `offer_timeout`, so a phone left in a pocket cannot block a line. A decline
 * is an answer: it does not count and it ends the run of expiries.
 *
 * A line with `keepPlaceOnMissedOffer: false` drops the driver on any missed
 * (`offer_timeout`) or declined (`left`) offer.
 */
export function queueAfterOfferOutcome(
  state: { consecutiveExpired: number },
  outcome: "expired" | "declined",
  rules: QueueRules,
): QueueOfferOutcome {
  if (outcome === "declined") {
    return rules.keepPlaceOnMissedOffer
      ? { action: "keep", consecutiveExpired: 0 }
      : { action: "leave", reason: "left", consecutiveExpired: 0 };
  }
  const consecutiveExpired = state.consecutiveExpired + 1;
  if (!rules.keepPlaceOnMissedOffer || consecutiveExpired >= rules.maxConsecutiveExpiredOffers) {
    return { action: "leave", reason: "offer_timeout", consecutiveExpired };
  }
  return { action: "keep", consecutiveExpired };
}

export interface LatLon {
  lat: number;
  lon: number;
}

export interface TerminalArea extends LatLon {
  radiusM: number;
}

/** Inside means haversine distance <= radius (the edge counts as inside). */
export function isInsideTerminal(point: LatLon, terminal: TerminalArea): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return false;
  return haversineMeters(point, terminal) <= terminal.radiusM;
}

export interface QueueOrderEntry {
  id: number;
  driverId: string;
  joinedAt: Date;
}

/** Queue order: by joined_at, ties broken by id so the order is stable (A4 d). */
export function orderQueue<T extends QueueOrderEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id - b.id,
  );
}

/** The driver's place in one line's open entries, counting from 1; null if absent. */
export function placeInQueue(entries: readonly QueueOrderEntry[], driverId: string): number | null {
  const index = orderQueue(entries).findIndex((e) => e.driverId === driverId);
  return index === -1 ? null : index + 1;
}

/**
 * True once a driver has been outside the radius for 3 minutes or more.
 * `firstOutsideAt` is the server time (ms) of the first outside ping, never
 * a device time. A mark in the future (server clock stepped back) or a
 * corrupt value is treated as not yet due.
 */
export function shouldDropForRadius(firstOutsideAt: number | null, now: number): boolean {
  if (firstOutsideAt === null || !Number.isFinite(firstOutsideAt)) return false;
  const outFor = now - firstOutsideAt;
  return outFor >= QUEUE_OUT_OF_RADIUS_DROP_MS;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Adds `distanceM` (rounded to the metre) and `insideRadius`, nearest first.
 * Without an origin the distance is null, nobody is inside, and the order is
 * by name. Does not mutate the input.
 */
export function sortTerminalsByDistance<T extends TerminalArea & { name: string }>(
  terminals: readonly T[],
  origin: LatLon | null,
): Array<T & { distanceM: number | null; insideRadius: boolean }> {
  if (!origin) {
    return [...terminals]
      .sort(byName)
      .map((t) => ({ ...t, distanceM: null, insideRadius: false }));
  }
  return terminals
    .map((t) => ({ terminal: t, meters: haversineMeters(origin, t) }))
    .sort((a, b) => a.meters - b.meters || byName(a.terminal, b.terminal))
    .map(({ terminal, meters }) => ({
      ...terminal,
      distanceM: Math.round(meters),
      insideRadius: isInsideTerminal(origin, terminal),
    }));
}

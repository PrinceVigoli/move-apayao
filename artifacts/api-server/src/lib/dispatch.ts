import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  farePoliciesTable,
  tripOfferAttemptsTable,
  tripsTable,
  trikeTerminalQueueTable,
  trikeTerminalsTable,
  walkUpTripsTable,
  TERMINAL_QUEUE_CLASSES,
  type OfferMode,
  type TerminalQueueClass,
  type Trip,
} from "@workspace/db";
import { claimDriver, publishTripUpdate } from "./redis";
import { logger } from "./logger";
import { getEligibleDriverProfiles } from "./driver-eligibility";
import { findNearestCandidates } from "./matching";
import { markDriverAvailable, markDriverUnavailable } from "./driver-availability";
import { withDriverLock, type Transaction } from "./driver-lock";
import { clearQueueOutMarks, closeOpenQueueEntry, type ClosedEntry } from "./terminal-queue-db";
import { QUEUE_RULES, orderQueue, queueAfterOfferOutcome } from "./terminal-queue";
import { allowedClassesFor, type RequestedClass, type ServiceClass } from "./service-class";
import { getAssignedVehicleId } from "./vehicles";
import { sendPushToUser } from "./push";
import { isUniqueViolation, uniqueConstraint } from "./pg-errors";
import { WALK_UP_OPEN } from "./walk-up";
import { LEGACY_DEFAULT_FARE_POLICY, chargedKm, estimateFare, pesos, type FarePolicyParts } from "./fare";
import { freshDriverPositions, quotePickupLegs, type PickupLeg } from "./pickup-leg";
import { haversineKm } from "./service-area";

/**
 * Trike dispatch: terminal-first offers, then nearest-driver matching
 * (Part 11, race review A1, A2, A3, A5, C11, C12).
 *
 * - A booking whose pickup lies inside an open terminal's radius records the
 *   terminal on `trips.terminal_id`. Its offers go to that terminal's queued
 *   drivers first, in queue order, with a 30 s TTL.
 * - Every offer writes a `trip_offer_attempts` row in the same transaction as
 *   the transition to `matched`. Every rematch excludes every attempted
 *   driver, so an offer never ping-pongs (A3, D2), and "queue exhausted"
 *   means every eligible open entry has been attempted.
 * - Once the queue is exhausted (or empty) the trip falls back to ordinary
 *   nearest-driver matching with the same 30 s TTL. Nearest matching may
 *   claim a queued driver like anyone else (C12).
 * - Decline, sweeper expiry and walk-up start all release an offer through
 *   `rematchTrip` (A2), never through a private copy.
 * - Every assignment goes Redis claim → conditional write under the driver
 *   lock → 23505 handling (A1); the partial unique index on active trips per
 *   driver stays the only authority. Side effects run after commit (rule 22).
 * - Each offer has its own fare (release 2): the driver's road to the pickup
 *   plus the trip. It is worked out between the claim and the commit, outside
 *   every lock, and accepting the offer fixes it.
 */

/**
 * Ordinary (nearest-driver) offer TTL. The one definition (A2). 30 s, as
 * in the mockups the owner approved on 2026-12-24: the offer now opens full
 * screen with a ringtone, so a driver can use the whole time to answer.
 */
export const OFFER_TTL_MS = 30_000;

/**
 * Terminal-queue offer TTL (Part 11), raised from 20 s to 30 s, the same
 * as the ordinary TTL. The driver app's countdown reads the server's
 * `offerExpiresAt`, so it follows this without an app update.
 */
export const TERMINAL_OFFER_TTL_MS = 30_000;

/**
 * How long a trip may search for a driver (5 minutes). No new offer starts
 * once a trip is this old (`commitOffer`); the trip sweeper then cancels it
 * as `system` (`no_driver_found` / `offer_timeouts_exhausted`). An offer made
 * just before the limit still runs its full TTL, so the passenger's worst
 * case is this + OFFER_TTL_MS + one sweep interval (about 5 min 35 s).
 */
export const REQUEST_TTL_MS = 5 * 60 * 1000;

/**
 * Search radius of nearest-driver matching, and the farthest any driver may be
 * from the pickup to be offered the ride, also from a terminal line: the fare
 * pays for the road to the pickup.
 */
export const MATCH_RADIUS_KM = 10;

/** How long the passenger can answer a higher fare; no answer keeps the ride. */
export const FARE_CONFIRM_MS = 30_000;

/** The driver app's ringing channel. A phone without it falls back to its default channel. */
const RIDE_OFFER_CHANNEL = "ride-offers-v1";

export function ttlFor(mode: OfferMode): number {
  return mode === "terminal" ? TERMINAL_OFFER_TTL_MS : OFFER_TTL_MS;
}

/* ------------------------------------------------------------------ */
/* Pure selection                                                      */
/* ------------------------------------------------------------------ */

export interface QueueCandidate {
  id: number;
  driverId: string;
  serviceClass: TerminalQueueClass;
  joinedAt: Date;
}

export interface CandidateProfile {
  userId: string;
  capacity: number;
  serviceClass: ServiceClass;
}

/**
 * Queued drivers to offer a trip to, in offer order (Part 11, Part 22).
 *
 * Applies the same filters as `pickCandidate`: an eligible profile (callers
 * pass only eligible profiles), an allowed class and enough seats. A driver
 * whose current class no longer matches their line is skipped. `excluded`
 * drivers (already offered this trip) are never returned; an empty result
 * means the queue is exhausted.
 *
 * Lines are per class. A class request uses that class's line. With no class
 * preference, the line whose head has waited longest goes first and the
 * other line follows. The head is taken before exclusions: an attempted
 * driver keeps their place (C11), so the passenger stays on the same line.
 */
export function pickFromQueue(
  queue: readonly QueueCandidate[],
  profiles: readonly CandidateProfile[],
  passengerCount: number,
  allowed: readonly ServiceClass[],
  excluded: ReadonlySet<string>,
): string[] {
  const byDriver = new Map(profiles.map((p) => [p.userId, p]));
  const fits = orderQueue(queue).filter((entry) => {
    const profile = byDriver.get(entry.driverId);
    if (!profile) return false;
    if (profile.serviceClass !== entry.serviceClass) return false;
    if (!allowed.includes(profile.serviceClass)) return false;
    return profile.capacity >= passengerCount;
  });

  const lines = new Map<TerminalQueueClass, QueueCandidate[]>();
  for (const entry of fits) {
    const line = lines.get(entry.serviceClass) ?? [];
    line.push(entry);
    lines.set(entry.serviceClass, line);
  }
  // Lines are already in queue order, so line[0] is the head.
  const lineOrder = [...lines.values()].sort((a, b) => {
    const [headA, headB] = [a[0]!, b[0]!];
    return headA.joinedAt.getTime() - headB.joinedAt.getTime() || headA.id - headB.id;
  });
  return lineOrder.flat().map((e) => e.driverId).filter((id) => !excluded.has(id));
}

export interface OfferTarget {
  driverId: string;
  ttlMs: number;
  mode: OfferMode;
}

export interface OfferPlanInput {
  /** `trips.terminal_id`: null for a booking outside every terminal. */
  terminalId: number | null;
  /** Eligible queued drivers in offer order (`pickFromQueue`). */
  queue: readonly string[];
  /** Drivers already offered this trip (`trip_offer_attempts`). */
  attempted: ReadonlySet<string>;
  /** Eligible nearest drivers, nearest first. */
  nearest: readonly string[];
}

/**
 * Every target to try, in order: un-attempted queued drivers while in
 * terminal mode (30 s), then un-attempted nearest drivers (30 s). Each driver
 * appears once. The claim loop walks it because a claim can lose a race.
 */
export function offerPlan(input: OfferPlanInput): OfferTarget[] {
  const seen = new Set(input.attempted);
  const plan: OfferTarget[] = [];
  const add = (driverId: string, mode: OfferMode) => {
    if (seen.has(driverId)) return;
    seen.add(driverId);
    plan.push({ driverId, ttlMs: ttlFor(mode), mode });
  };
  if (input.terminalId !== null) for (const id of input.queue) add(id, "terminal");
  for (const id of input.nearest) add(id, "nearest");
  return plan;
}

/** The next driver to offer a trip to, or null when nobody is left (A2, A3). */
export function nextOfferTarget(input: OfferPlanInput): OfferTarget | null {
  return offerPlan(input)[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Push copy                                                           */
/* ------------------------------------------------------------------ */

type OfferNoticeTrip = Pick<
  Trip,
  "pickupLegKm" | "pickupLegSource" | "distanceKm" | "fareAmount" | "pickupAddress" | "dropoffAddress"
>;

/** What the asked driver reads. A ride booked before release 2 has no pickup leg to name. */
export function offerNotice(trip: OfferNoticeTrip): { title: string; body: string } {
  const about = trip.pickupLegSource === "straight_line" ? "about " : "";
  const figures = [
    trip.pickupLegKm === null ? null : `To pickup ${about}${trip.pickupLegKm.toFixed(1)} km`,
    trip.distanceKm === null ? null : `Trip ${trip.distanceKm.toFixed(1)} km`,
    trip.fareAmount === null ? null : pesos(trip.fareAmount),
  ].filter((part) => part !== null);
  const places = `${trip.pickupAddress ?? "Pickup"} → ${trip.dropoffAddress ?? "Destination"}`;
  return { title: "New ride request", body: figures.length > 0 ? `${figures.join(" · ")}\n${places}` : places };
}

/** What the passenger reads when a driver accepts: the fixed fare, or the question about a higher one. */
export function acceptedNotice(trip: Pick<Trip, "fareAmount" | "fareConfirmStatus">): { title: string; body: string } {
  if (trip.fareConfirmStatus === "pending" && trip.fareAmount !== null) {
    return {
      title: `New fare ${pesos(trip.fareAmount)}`,
      body: `Your driver is farther away. Keep the ride or cancel for free within ${FARE_CONFIRM_MS / 1000} seconds.`,
    };
  }
  return {
    title: "Your driver accepted",
    body: `Your driver is on the way.${trip.fareAmount === null ? "" : ` Fare ${pesos(trip.fareAmount)}.`}`,
  };
}

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

/** The open terminal whose radius contains the pickup (nearest wins), or null. */
export async function findTerminalForPickup(lat: number, lon: number): Promise<number | null> {
  const point = sql`ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)`;
  const distance = sql`ST_DistanceSphere(${trikeTerminalsTable.position}, ${point})`;
  const [terminal] = await db
    .select({ id: trikeTerminalsTable.id })
    .from(trikeTerminalsTable)
    .where(and(eq(trikeTerminalsTable.status, "open"), lte(distance, trikeTerminalsTable.radiusM)))
    .orderBy(distance, asc(trikeTerminalsTable.id))
    .limit(1);
  return terminal?.id ?? null;
}

async function loadAttemptedDrivers(tripId: number): Promise<Set<string>> {
  const rows = await db
    .select({ driverId: tripOfferAttemptsTable.driverId })
    .from(tripOfferAttemptsTable)
    .where(eq(tripOfferAttemptsTable.tripId, tripId));
  return new Set(rows.map((r) => r.driverId));
}

/** Open entries of the trip's terminal lines (only while the terminal is open). */
async function loadQueueCandidates(
  terminalId: number,
  allowed: readonly ServiceClass[],
): Promise<QueueCandidate[]> {
  const classes = TERMINAL_QUEUE_CLASSES.filter((c) => allowed.includes(c));
  if (classes.length === 0) return [];
  const rows = await db
    .select({
      id: trikeTerminalQueueTable.id,
      driverId: trikeTerminalQueueTable.driverId,
      serviceClass: trikeTerminalQueueTable.serviceClass,
      joinedAt: trikeTerminalQueueTable.joinedAt,
    })
    .from(trikeTerminalQueueTable)
    .innerJoin(trikeTerminalsTable, eq(trikeTerminalsTable.id, trikeTerminalQueueTable.terminalId))
    .where(
      and(
        eq(trikeTerminalQueueTable.terminalId, terminalId),
        isNull(trikeTerminalQueueTable.leftAt),
        eq(trikeTerminalsTable.status, "open"),
        inArray(trikeTerminalQueueTable.serviceClass, classes),
      ),
    );
  return rows.map((r) => ({ ...r, serviceClass: r.serviceClass as TerminalQueueClass }));
}

/** What one driver is offered: their road to the pickup, and the fare with it. */
export interface OfferQuote {
  pickupLegKm: number;
  pickupLegSource: PickupLeg["source"];
  fareAmount: number;
}

/** The policy the ride was booked with, also when the active one changed since. */
async function bookedFarePolicy(farePolicyId: number | null): Promise<FarePolicyParts> {
  if (farePolicyId === null) return LEGACY_DEFAULT_FARE_POLICY;
  const [policy] = await db.select().from(farePoliciesTable).where(eq(farePoliciesTable.id, farePolicyId)).limit(1);
  return policy ?? LEGACY_DEFAULT_FARE_POLICY;
}

/**
 * Prices `trip` for one driver at a time, for one `offerTrip` run. Once OSRM
 * fails, the rest of the run does not wait for it again. `not_near`: it is not
 * known where the driver is now, or they are too far away, so they cannot get a
 * fair fare. They are passed over as busy and keep their place in a terminal
 * line. A null quote is a ride booked before release 2, which keeps its fare.
 */
function offerPricer(trip: Trip): (driverId: string) => Promise<OfferQuote | null | "not_near"> {
  let policy: FarePolicyParts | undefined;
  let osrmDown = false;
  const pickup = { lat: trip.pickupLat, lon: trip.pickupLon };
  return async (driverId) => {
    const position = (await freshDriverPositions([driverId])).get(driverId);
    if (!position || haversineKm(position, pickup) > MATCH_RADIUS_KM) return "not_near";
    if (trip.estimatedFareAmount === null) return null;
    policy ??= await bookedFarePolicy(trip.farePolicyId);
    const legs = await quotePickupLegs(pickup, [position], {
      skipOsrm: osrmDown,
      onOsrmFailure: () => {
        osrmDown = true;
      },
    });
    const { km, source } = legs.get(driverId)!;
    const charged = chargedKm({ distanceKm: trip.distanceKm, pickupLegKm: km });
    return { pickupLegKm: km, pickupLegSource: source, fareAmount: estimateFare(charged, trip.passengerCount, policy) };
  };
}

export type CommitOfferResult =
  | { kind: "matched"; trip: Trip }
  /**
   * The trip is no longer `requested` (another offer, a cancel), or its
   * search window (REQUEST_TTL_MS) is over. Stop.
   */
  | { kind: "trip_changed" }
  /** The driver has an active trip or an open walk-up, or was already offered. */
  | { kind: "driver_busy" };

/**
 * The match commit (A1, A5): under the driver lock, refuses a driver with an
 * open walk-up, moves the trip `requested → matched` with a conditional
 * UPDATE (only inside its search window, by DB time), and records the offer
 * attempt. The `quote` (null for a ride booked before release 2, which keeps
 * its fare) goes on both rows. `trips_active_driver_unique_idx`
 * and the attempt's unique (trip, driver) turn a lost race into a 23505,
 * which rolls the whole transaction back.
 */
export async function commitOffer(
  tripId: number,
  target: OfferTarget & { serviceClass: string },
  vehicleId: string | null,
  quote: OfferQuote | null,
): Promise<CommitOfferResult> {
  try {
    return await db.transaction(async (trx): Promise<CommitOfferResult> => {
      await withDriverLock(trx, target.driverId);
      // Round 2 (B): the candidate read ran before the lock; a shift ended
      // meanwhile must not get the offer.
      const [profile] = await trx
        .select({ onShift: driverProfilesTable.isOnShift })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, target.driverId));
      if (profile?.onShift !== true) return { kind: "driver_busy" };
      const [walkUp] = await trx
        .select({ id: walkUpTripsTable.id })
        .from(walkUpTripsTable)
        .where(
          and(eq(walkUpTripsTable.driverId, target.driverId), inArray(walkUpTripsTable.status, [...WALK_UP_OPEN])),
        )
        .limit(1);
      if (walkUp) return { kind: "driver_busy" };

      const now = new Date();
      const [trip] = await trx
        .update(tripsTable)
        .set({
          status: "matched",
          driverId: target.driverId,
          vehicleId,
          vehicleClass: target.serviceClass,
          matchedAt: now,
          offerExpiresAt: new Date(now.getTime() + target.ttlMs),
          ...quote,
        })
        .where(
          and(
            eq(tripsTable.id, tripId),
            eq(tripsTable.status, "requested"),
            // A released offer past the search window is not re-offered: the
            // sweeper cancels the trip, so the passenger gets an answer.
            sql`${tripsTable.createdAt} > now() - make_interval(secs => ${REQUEST_TTL_MS / 1000})`,
          ),
        )
        .returning();
      if (!trip) return { kind: "trip_changed" };
      await trx
        .insert(tripOfferAttemptsTable)
        .values({ tripId, driverId: target.driverId, mode: target.mode, offeredAt: now, ...quote });
      return { kind: "matched", trip };
    });
  } catch (err) {
    const constraint = uniqueConstraint(err);
    if (
      isUniqueViolation(err) &&
      (constraint === "trips_active_driver_unique_idx" ||
        constraint === "trip_offer_attempts_trip_driver_unique_idx")
    ) {
      return { kind: "driver_busy" };
    }
    throw err;
  }
}

async function safePublish(tripId: number, payload: object): Promise<void> {
  try {
    await publishTripUpdate(tripId, payload);
  } catch (err) {
    logger.warn({ err, tripId }, "Redis publish failed (non-fatal)");
  }
}

/** Claims and commits the first target that works. Returns the matched trip. */
async function offerToTargets(
  trip: Trip,
  targets: readonly OfferTarget[],
  classOf: (driverId: string) => string,
  tried: Set<string>,
  priceFor: ReturnType<typeof offerPricer>,
): Promise<{ trip: Trip | null; stop: boolean }> {
  for (const target of targets) {
    tried.add(target.driverId);
    if (!(await claimDriver(target.driverId))) continue;
    let result: CommitOfferResult;
    try {
      const vehicleId = await getAssignedVehicleId(target.driverId);
      const quote = await priceFor(target.driverId);
      result =
        quote === "not_near"
          ? { kind: "driver_busy" }
          : await commitOffer(trip.id, { ...target, serviceClass: classOf(target.driverId) }, vehicleId, quote);
    } catch (err) {
      // The claim removed the driver from the geo index; hand them back.
      await markDriverAvailable(target.driverId);
      throw err;
    }
    if (result.kind === "matched") {
      await markDriverUnavailable(target.driverId);
      await safePublish(trip.id, { event: "matched", trip: result.trip, driverId: target.driverId });
      void sendPushToUser(target.driverId, {
        ...offerNotice(result.trip),
        data: { type: "trip_offer", tripId: trip.id, ttlMs: target.ttlMs },
        channelId: RIDE_OFFER_CHANNEL,
        ttl: target.ttlMs / 1000,
      });
      return { trip: result.trip, stop: true };
    }
    // markDriverAvailable re-checks eligibility before re-adding them.
    await markDriverAvailable(target.driverId);
    if (result.kind === "trip_changed") return { trip: null, stop: true };
  }
  return { trip: null, stop: false };
}

/**
 * Offers a `requested` trip to the next driver: un-attempted queued drivers
 * while the trip is in terminal mode, then nearest drivers. Returns the
 * matched trip, or null (the trip stays `requested` for the sweeper).
 * Never call inside a transaction: it takes other drivers' locks.
 */
export async function offerTrip(tripId: number): Promise<Trip | null> {
  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId)).limit(1);
  if (!trip || trip.status !== "requested") return null;

  const attempted = await loadAttemptedDrivers(trip.id);
  const requested = trip.requestedClass as RequestedClass;
  const allowed = allowedClassesFor(requested);
  const tried = new Set<string>();
  const priceFor = offerPricer(trip);

  // 1. Terminal mode: the queue first, in queue order (30 s offers).
  if (trip.terminalId !== null) {
    const entries = await loadQueueCandidates(trip.terminalId, allowed);
    if (entries.length > 0) {
      const profiles = (
        await getEligibleDriverProfiles(entries.map((e) => e.driverId), { classes: allowed })
      ).map((p) => ({ ...p, serviceClass: p.serviceClass as ServiceClass }));
      const classByDriver = new Map(profiles.map((p) => [p.userId, p.serviceClass as string]));
      const queue = pickFromQueue(entries, profiles, trip.passengerCount, allowed, attempted);
      const targets = offerPlan({ terminalId: trip.terminalId, queue, attempted, nearest: [] });
      const outcome = await offerToTargets(trip, targets, (id) => classByDriver.get(id)!, tried, priceFor);
      if (outcome.stop) return outcome.trip;
    }
  }

  // 2. Queue exhausted, empty, or no terminal: nearest drivers (30 s offers).
  const excluded = new Set([...attempted, ...tried]);
  const nearest = await findNearestCandidates(
    trip.pickupLat,
    trip.pickupLon,
    trip.passengerCount,
    MATCH_RADIUS_KM,
    excluded,
    requested,
  );
  const classByDriver = new Map(nearest.map((n) => [n.driverId, n.serviceClass as string]));
  const targets = offerPlan({
    terminalId: trip.terminalId,
    queue: [],
    attempted: excluded,
    nearest: nearest.map((n) => n.driverId),
  });
  const outcome = await offerToTargets(trip, targets, (id) => classByDriver.get(id)!, tried, priceFor);
  return outcome.trip;
}

/** `offerTrip` that never throws: a failed offer leaves the trip `requested`. */
export async function dispatchTrip(tripId: number): Promise<Trip | null> {
  try {
    return await offerTrip(tripId);
  } catch (err) {
    logger.warn({ err, tripId }, "Trip dispatch failed (non-fatal)");
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Release and rematch (A2)                                            */
/* ------------------------------------------------------------------ */

/**
 * The old `shift_check` outcome (a failed pre-shift check withdrew the
 * offer) is no longer produced (owner decision 2026-12-23); stored rows keep it.
 */
export type ReleaseReason = "declined" | "expired" | "walk_up";

const RELEASE_EVENT: Record<ReleaseReason, string> = {
  declined: "declined",
  expired: "offer_expired",
  walk_up: "offer_withdrawn",
};

/** Releases the driver didn't cause by missing the offer: no queue strike, no return to dispatch. */
const WITHDRAWN: ReadonlySet<ReleaseReason> = new Set(["walk_up"]);

export interface Rematch {
  /** The trip as released (`requested`, no driver). */
  released: Trip;
  /** Post-commit: hand the driver back, publish, and offer the next driver. */
  after: (extra?: Record<string, unknown>) => Promise<Trip | null>;
}

/**
 * Updates the released driver's open queue entry after a missed or declined
 * offer (C11). Returns the entry when this closed it (`offer_timeout`).
 */
async function applyQueueOfferOutcome(
  trx: Transaction,
  driverId: string,
  outcome: "expired" | "declined",
): Promise<ClosedEntry | null> {
  const [entry] = await trx
    .select({
      id: trikeTerminalQueueTable.id,
      serviceClass: trikeTerminalQueueTable.serviceClass,
      consecutiveExpiredOffers: trikeTerminalQueueTable.consecutiveExpiredOffers,
    })
    .from(trikeTerminalQueueTable)
    .where(and(eq(trikeTerminalQueueTable.driverId, driverId), isNull(trikeTerminalQueueTable.leftAt)))
    .limit(1);
  if (!entry) return null;
  const rules = QUEUE_RULES[entry.serviceClass as TerminalQueueClass];
  if (!rules) return null;
  const next = queueAfterOfferOutcome({ consecutiveExpired: entry.consecutiveExpiredOffers }, outcome, rules);
  if (next.action === "leave") return closeOpenQueueEntry(trx, driverId, next.reason);
  await trx
    .update(trikeTerminalQueueTable)
    .set({ consecutiveExpiredOffers: next.consecutiveExpired })
    .where(and(eq(trikeTerminalQueueTable.id, entry.id), isNull(trikeTerminalQueueTable.leftAt)));
  return null;
}

/**
 * The one release path for an offer (A2): decline, sweeper expiry and
 * walk-up start. Inside `trx`, under the released driver's lock:
 * - moves the trip `matched → requested` with a conditional UPDATE (for an
 *   expiry, only once the offer really expired, so a racing accept wins);
 * - puts the fare back to the passenger's estimate: the offered one was this
 *   driver's alone;
 * - records the attempt's outcome;
 * - updates the driver's queue entry (C11).
 * Returns null when the offer was no longer this driver's to release.
 *
 * The next offer happens in `after()`, after commit, because it takes
 * another driver's lock (lock order: one driver per transaction).
 */
export async function rematchTrip(
  trx: Transaction,
  tripId: number,
  driverId: string,
  reason: ReleaseReason,
): Promise<Rematch | null> {
  await withDriverLock(trx, driverId);
  const now = new Date();
  const stillOffered = and(
    eq(tripsTable.id, tripId),
    eq(tripsTable.status, "matched"),
    eq(tripsTable.driverId, driverId),
  );
  const expired = or(
    lt(tripsTable.offerExpiresAt, now),
    and(isNull(tripsTable.offerExpiresAt), lt(tripsTable.matchedAt, new Date(now.getTime() - OFFER_TTL_MS))),
  );
  const [released] = await trx
    .update(tripsTable)
    .set({
      status: "requested",
      driverId: null,
      vehicleId: null,
      vehicleClass: null,
      matchedAt: null,
      offerExpiresAt: null,
      pickupLegKm: null,
      pickupLegSource: null,
      fareAmount: sql`coalesce(${tripsTable.estimatedFareAmount}, ${tripsTable.fareAmount})`,
    })
    .where(reason === "expired" ? and(stillOffered, expired) : stillOffered)
    .returning();
  if (!released) return null;

  await trx
    .update(tripOfferAttemptsTable)
    .set({ outcome: reason, respondedAt: now })
    .where(
      and(
        eq(tripOfferAttemptsTable.tripId, tripId),
        eq(tripOfferAttemptsTable.driverId, driverId),
        isNull(tripOfferAttemptsTable.outcome),
      ),
    );

  // A walk-up start closes the queue entry itself (`walk_up`).
  const closedQueue =
    reason === "declined" || reason === "expired" ? await applyQueueOfferOutcome(trx, driverId, reason) : null;

  return {
    released,
    after: async (extra = {}) => {
      if (closedQueue) await clearQueueOutMarks([closedQueue.driverId]);
      // The walk-up driver is busy now; everyone else is free again
      // (markDriverAvailable re-checks eligibility first).
      if (!WITHDRAWN.has(reason)) await markDriverAvailable(driverId);
      await safePublish(tripId, {
        event: RELEASE_EVENT[reason],
        trip: released,
        previousDriverId: driverId,
        ...extra,
      });
      return dispatchTrip(tripId);
    },
  };
}

/** How the driver was offered the trip; decides the queue leave reason on accept. */
export async function offerModeFor(
  trx: Transaction,
  tripId: number,
  driverId: string,
): Promise<OfferMode | null> {
  const [attempt] = await trx
    .select({ mode: tripOfferAttemptsTable.mode })
    .from(tripOfferAttemptsTable)
    .where(and(eq(tripOfferAttemptsTable.tripId, tripId), eq(tripOfferAttemptsTable.driverId, driverId)))
    .limit(1);
  return (attempt?.mode as OfferMode | undefined) ?? null;
}

/**
 * Records an accepted offer (inside the accept transaction), with the queue
 * entry it closed, so a declined fare can give the driver their place back.
 */
export async function markOfferAccepted(
  trx: Transaction,
  tripId: number,
  driverId: string,
  closedQueueEntryId: number | null,
): Promise<void> {
  await trx
    .update(tripOfferAttemptsTable)
    .set({ outcome: "accepted", respondedAt: new Date(), closedQueueEntryId })
    .where(
      and(
        eq(tripOfferAttemptsTable.tripId, tripId),
        eq(tripOfferAttemptsTable.driverId, driverId),
        isNull(tripOfferAttemptsTable.outcome),
      ),
    );
}

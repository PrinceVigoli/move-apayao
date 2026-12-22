import { Router, type IRouter } from "express";
import { eq, and, desc, inArray, sql, getTableColumns, gt, isNull, lt, or } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  tripsTable,
  tripRatingsTable,
  driverProfilesTable,
  usersTable,
  auditLogsTable,
  type Trip,
} from "@workspace/db";
import {
  hasProvincialAdminAccess,
  requireAuth,
  requireRole,
  type AuthenticatedRequest,
} from "../middlewares/auth";
import { publishTripUpdate } from "../lib/redis";
import { ETRIKE_HOP_ON_BODY, REQUESTED_CLASSES } from "../lib/service-class";
import { endWaits } from "../lib/etrike-waits-db";
import { requireDriverApp } from "../lib/app-variant";
import { markDriverAvailable } from "../lib/driver-availability";
import { shiftCheckStillValid } from "../lib/driver-eligibility";
import { shiftCheckRequiredBody } from "../lib/shift-check";
import { withDriverLock } from "../lib/driver-lock";
import { clearQueueOutMarks, closeOpenQueueEntry } from "../lib/terminal-queue-db";
import {
  OFFER_TTL_MS,
  dispatchTrip,
  findTerminalForPickup,
  markOfferAccepted,
  offerModeFor,
  rematchTrip,
} from "../lib/dispatch";
import { ADMIN_FORCE_CLOSE_REASON, DRIVER_OFFLINE_NOTICE, cancelFieldsForViewer } from "../lib/cancel-reasons";
import { cancelTripAs } from "../lib/trip-cancel";
import {
  FORCE_CLOSABLE,
  FORCE_COMPLETABLE,
  PASSENGER_ACTIVE,
  forceCloseAllowed,
  forceCloseOutcomeAllowed,
} from "../lib/trip-status";
import { uniqueConstraint } from "../lib/pg-errors";
import { walkUpTripsTable } from "@workspace/db";
import { WALK_UP_OPEN } from "../lib/walk-up";
import { STUCK_ACTIVE_WORK_MS } from "../lib/freshness";
import { logger } from "../lib/logger";
import { recordTripDistance } from "../lib/trail-distance-db";
import { sendPushToUser } from "../lib/push";
import { z } from "zod";
import { parseIdParam, parsePagination } from "../lib/http";
import { computeDrivingRoute } from "../lib/google-routes";
import { randomInt } from "node:crypto";
import { sensitiveActionLimiter } from "../lib/rate-limit";
import { getActiveFarePolicy } from "./fare-policy";
// C7: the single fare function, shared with the earnings breakdown.
import { estimateFare } from "../lib/fare";
import { validatePilotEndpoints, validatePilotTripDistance } from "../lib/service-area";
import { getAssignedVehicleId } from "../lib/vehicles";
import { driverReceiptSnapshot } from "../lib/receipt-snapshot";
import { isTripContactVisible, passengerPhotoVisible } from "../lib/trip-contact";
import {
  clearPickupPinFailures,
  getPickupPinFailures,
  recordPickupPinFailure,
  verifyDriverProximity,
} from "../lib/trip-safety";

const router: IRouter = Router();

async function safePublishTripUpdate(tripId: number, payload: object): Promise<void> {
  try {
    await publishTripUpdate(tripId, payload);
  } catch (err) {
    logger.warn({ err, tripId }, "Redis publish failed (non-fatal)");
  }
}

async function getTripParticipants(trip: Trip, viewer: "passenger" | "driver" | "admin") {
  const passengerPromise = db
    .select({
      id: usersTable.id,
      fullName: usersTable.fullName,
      phone: usersTable.phone,
      avatarUrl: usersTable.avatarUrl,
    })
    .from(usersTable)
    .where(eq(usersTable.id, trip.passengerId))
    .limit(1);
  const driverPromise = trip.driverId
    ? db
        .select({
          id: usersTable.id,
          fullName: usersTable.fullName,
          phone: usersTable.phone,
          avatarUrl: usersTable.avatarUrl,
          vehicleType: driverProfilesTable.vehicleType,
          vehicleColor: driverProfilesTable.vehicleColor,
          plateNumber: driverProfilesTable.plateNumber,
          rating: driverProfilesTable.rating,
          totalTrips: driverProfilesTable.totalTrips,
        })
        .from(usersTable)
        .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
        .where(eq(usersTable.id, trip.driverId))
        .limit(1)
    : Promise.resolve([]);
  const [[passenger], [driver]] = await Promise.all([passengerPromise, driverPromise]);
  // Phone numbers are available only while an accepted ride is active. Trip
  // history must not become a permanent passenger/driver phone directory.
  const contactVisible = isTripContactVisible(trip.status);
  return {
    passenger: passenger
      ? {
          ...passenger,
          phone: contactVisible ? passenger.phone : null,
          avatarUrl: passengerPhotoVisible(viewer, trip.status) ? passenger.avatarUrl : null,
        }
      : null,
    driver: driver ? { ...driver, phone: contactVisible ? driver.phone : null } : null,
  };
}

/** The open terminal around the pickup, or null; never fails a booking. */
async function safeFindTerminalForPickup(lat: number, lon: number): Promise<number | null> {
  try {
    return await findTerminalForPickup(lat, lon);
  } catch (err) {
    logger.warn({ err }, "Terminal lookup failed (non-fatal); booking dispatches without terminal mode");
    return null;
  }
}

export const TripRouteBodySchema = z.object({
  pickupLat: z.number().min(-90).max(90),
  pickupLon: z.number().min(-180).max(180),
  pickupAddress: z.string().trim().max(300).optional(),
  dropoffLat: z.number().min(-90).max(90),
  dropoffLon: z.number().min(-180).max(180),
  dropoffAddress: z.string().trim().max(300).optional(),
  // Seats requested for this booking (group booking). Defaults to 1 for
  // backward compatibility with existing clients. Capped at 16 — anything
  // bigger than the largest vehicle type (van, 15) can never be matched
  // anyway, so reject it up front with a clear error instead of leaving the
  // trip stuck unmatched forever.
  passengerCount: z.number().int().min(1).max(15).default(1),
  // Trike class the passenger wants. Old app builds omit it and get "any".
  vehicleClass: z.enum(REQUESTED_CLASSES).default("any"),
});

const CreateTripBody = TripRouteBodySchema.extend({
  clientRequestId: z.string().trim().min(8).max(120),
  // Part 24: how precise the pickup is. Optional; older apps send neither.
  pickupAccuracyM: z.number().min(0).max(10_000).nullish(),
  pickupSource: z.enum(["gps", "pin_adjusted", "terminal"]).nullish(),
});

/**
 * POST /api/trips/fare-estimate
 * Uses the same road route and fare function as final trip creation so the
 * passenger never confirms a straight-line estimate and receives a different
 * server fare afterward.
 */
router.post(
  "/trips/fare-estimate",
  requireAuth,
  requireRole("passenger"),
  async (req, res): Promise<void> => {
    const parsed = TripRouteBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const body = parsed.data;
    const endpointCheck = validatePilotEndpoints(
      { lat: body.pickupLat, lon: body.pickupLon },
      { lat: body.dropoffLat, lon: body.dropoffLon },
    );
    if (!endpointCheck.ok) {
      res.status(400).json({
        error: endpointCheck.message,
        code: "OUTSIDE_PILOT_SERVICE_AREA",
        field: endpointCheck.field,
      });
      return;
    }
    const route = await computeDrivingRoute([
      { lat: body.pickupLat, lon: body.pickupLon },
      { lat: body.dropoffLat, lon: body.dropoffLon },
    ]);
    if (route.source !== "google_routes") {
      res.status(503).json({
        error: "Road-distance pricing is temporarily unavailable. Please try again shortly.",
      });
      return;
    }
    const distanceCheck = validatePilotTripDistance(route.distanceKm);
    if (!distanceCheck.ok) {
      res.status(400).json({ error: distanceCheck.message, code: "TRIP_TOO_SHORT" });
      return;
    }
    const policy = await getActiveFarePolicy();
    res.json({
      route,
      fareAmount: estimateFare(route.distanceKm, body.passengerCount, policy),
    });
  },
);

/**
 * POST /api/trips
 */
router.post("/trips", requireAuth, requireRole("passenger"), async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = CreateTripBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;

  const [retry] = await db
    .select()
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.passengerId, authReq.user.id),
        eq(tripsTable.clientRequestId, body.clientRequestId),
      ),
    )
    .limit(1);
  if (retry) {
    res.status(200).json({ trip: retry, idempotentReplay: true });
    return;
  }

  // E-trikes are hop-on routes now: an old passenger app asking for one is
  // told to update, and no trip is created.
  if (body.vehicleClass === "etrike") {
    res.status(409).json(ETRIKE_HOP_ON_BODY);
    return;
  }

  const endpointCheck = validatePilotEndpoints(
    { lat: body.pickupLat, lon: body.pickupLon },
    { lat: body.dropoffLat, lon: body.dropoffLon },
  );
  if (!endpointCheck.ok) {
    res.status(400).json({
      error: endpointCheck.message,
      code: "OUTSIDE_PILOT_SERVICE_AREA",
      field: endpointCheck.field,
    });
    return;
  }

  const [activeTrip] = await db
    .select({ id: tripsTable.id })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.passengerId, authReq.user.id),
        inArray(tripsTable.status, [...PASSENGER_ACTIVE]),
      ),
    )
    .limit(1);
  if (activeTrip) {
    res.status(409).json({
      error: "You already have an active booking",
      activeTripId: activeTrip.id,
    });
    return;
  }

  const drivingRoute = await computeDrivingRoute([
    { lat: body.pickupLat, lon: body.pickupLon },
    { lat: body.dropoffLat, lon: body.dropoffLon },
  ]);
  if (drivingRoute.source !== "google_routes") {
    res.status(503).json({
      error: "Road-distance pricing is temporarily unavailable. No booking was created.",
    });
    return;
  }
  const distanceCheck = validatePilotTripDistance(drivingRoute.distanceKm);
  if (!distanceCheck.ok) {
    res.status(400).json({ error: distanceCheck.message, code: "TRIP_TOO_SHORT" });
    return;
  }
  const distanceKm = drivingRoute.distanceKm;
  const farePolicy = await getActiveFarePolicy();
  const fareAmount = estimateFare(distanceKm, body.passengerCount, farePolicy);

  // Terminal mode (Part 11): a pickup inside an open terminal's radius offers
  // the trip to that terminal's queue first.
  const terminalId = await safeFindTerminalForPickup(body.pickupLat, body.pickupLon);

  const tripValues = {
    passengerId: authReq.user.id,
    pickupLat: body.pickupLat,
    pickupLon: body.pickupLon,
    pickupAddress: body.pickupAddress,
    // Part 24: optional; older apps send neither.
    pickupAccuracyM: body.pickupAccuracyM ?? null,
    pickupSource: body.pickupSource ?? null,
    dropoffLat: body.dropoffLat,
    dropoffLon: body.dropoffLon,
    dropoffAddress: body.dropoffAddress,
    passengerCount: body.passengerCount,
    requestedClass: body.vehicleClass,
    clientRequestId: body.clientRequestId,
    pickupCode: String(randomInt(0, 10_000)).padStart(4, "0"),
    distanceKm: drivingRoute.distanceKm,
    fareAmount,
    farePolicyId: farePolicy.id,
    routeDurationSeconds: drivingRoute.durationSeconds,
    routePolyline: drivingRoute.encodedPolyline,
    distanceSource: drivingRoute.source,
    terminalId,
  };

  // The trip is created `requested`; the offer to a driver is a separate
  // match commit under that driver's lock (lib/dispatch.ts, A1). An e-trike
  // wait never runs alongside a c-trike trip (spec §5.3): the passenger's live
  // wait ends with the booking, so no e-trike stops for them.
  let trip: Trip;
  try {
    trip = await db.transaction(async (trx) => {
      const [created] = await trx
        .insert(tripsTable)
        .values({ ...tripValues, status: "requested" })
        .returning();
      await endWaits(trx, { passengerId: authReq.user.id }, "passenger_cancelled");
      return created!;
    });
  } catch (err) {
    const constraint = uniqueConstraint(err);
    if (constraint === "trips_client_request_id_unique_idx") {
      const [existing] = await db
        .select()
        .from(tripsTable)
        .where(eq(tripsTable.clientRequestId, body.clientRequestId))
        .limit(1);
      if (existing?.passengerId === authReq.user.id) {
        res.status(200).json({ trip: existing, idempotentReplay: true });
        return;
      }
      throw err;
    }
    if (constraint === "trips_active_passenger_unique_idx") {
      const [existing] = await db
        .select({ id: tripsTable.id })
        .from(tripsTable)
        .where(
          and(
            eq(tripsTable.passengerId, authReq.user.id),
            inArray(tripsTable.status, [...PASSENGER_ACTIVE]),
          ),
        )
        .limit(1);
      res.status(409).json({ error: "You already have an active booking", activeTripId: existing?.id });
      return;
    }
    throw err;
  }

  // Terminal queue first, then nearest drivers. No driver yet is fine: the
  // trip stays `requested` and the sweeper keeps trying.
  trip = (await dispatchTrip(trip.id)) ?? trip;

  res.status(201).json({
    trip: {
      ...trip,
      distanceKm: drivingRoute.distanceKm,
      routeDurationSeconds: drivingRoute.durationSeconds,
      routePolyline: drivingRoute.encodedPolyline,
      distanceSource: drivingRoute.source,
    },
  });
});

/**
 * GET /api/trips
 */
router.get("/trips", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });

  // Admins see every trip (the dashboard's Trips page); drivers see trips
  // assigned to them; passengers see trips they booked.
  const whereClause =
    hasProvincialAdminAccess(authReq.user.role)
      ? undefined
      : authReq.user.role === "driver"
        ? eq(tripsTable.driverId, authReq.user.id)
        : eq(tripsTable.passengerId, authReq.user.id);

  // Attach the passenger→driver rating (if given) to each row so lists can
  // show it without N follow-up requests.
  const baseQuery = db
    .select({
      ...getTableColumns(tripsTable),
      driverRating: tripRatingsTable.rating,
      driverRatingComment: tripRatingsTable.comment,
      driverRatingTags: tripRatingsTable.tags,
    })
    .from(tripsTable)
    .leftJoin(
      tripRatingsTable,
      and(
        eq(tripRatingsTable.tripId, tripsTable.id),
        eq(tripRatingsTable.raterId, tripsTable.passengerId),
      ),
    );

  const trips = await (whereClause ? baseQuery.where(whereClause) : baseQuery)
    .orderBy(desc(tripsTable.createdAt))
    .limit(limit)
    .offset(offset);

  const viewer = hasProvincialAdminAccess(authReq.user.role)
    ? "admin"
    : authReq.user.role === "driver"
      ? "driver"
      : "passenger";
  res.json({
    trips: trips.map((trip) => ({
      // The other party never sees free-text cancel details or blame (Part 23).
      ...cancelFieldsForViewer(trip, viewer),
      pickupCode:
        authReq.user.role === "passenger" || hasProvincialAdminAccess(authReq.user.role)
          ? trip.pickupCode
          : null,
    })),
    limit,
    offset,
  });
});

/**
 * GET /api/trips/:id
 */
router.get("/trips/:id", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) {
    res.status(400).json({ error: "Invalid trip ID" });
    return;
  }

  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
  if (!trip) {
    res.status(404).json({ error: "Trip not found" });
    return;
  }

  const isInvolved = trip.passengerId === authReq.user.id || trip.driverId === authReq.user.id;
  if (!isInvolved && !hasProvincialAdminAccess(authReq.user.role)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // For a participant: their OWN rating, so the app knows whether to offer the
  // rate button or show what they already gave.
  // For an admin: the passenger's rating of the driver — an admin never rates
  // a trip themselves, so scoping to raterId would always return null and the
  // feedback comment would be invisible in the dashboard.
  const ratingWhere =
    hasProvincialAdminAccess(authReq.user.role) && !isInvolved
      ? and(eq(tripRatingsTable.tripId, tripId), eq(tripRatingsTable.raterId, trip.passengerId))
      : and(eq(tripRatingsTable.tripId, tripId), eq(tripRatingsTable.raterId, authReq.user.id));

  const [myRating] = await db
    .select({
      rating: tripRatingsTable.rating,
      comment: tripRatingsTable.comment,
      tags: tripRatingsTable.tags,
    })
    .from(tripRatingsTable)
    .where(ratingWhere);

  const viewer =
    trip.passengerId === authReq.user.id ? "passenger" : trip.driverId === authReq.user.id ? "driver" : "admin";
  const participants = await getTripParticipants(trip, viewer);
  res.json({
    trip: {
      // The other party never sees free-text cancel details or blame (Part 23).
      ...cancelFieldsForViewer(trip, viewer),
      // The pickup code is a passenger proof-of-presence. Drivers must enter
      // it and therefore must never receive it in a trip response.
      pickupCode:
        trip.passengerId === authReq.user.id || hasProvincialAdminAccess(authReq.user.role)
          ? trip.pickupCode
          : null,
    },
    myRating: myRating ?? null,
    ...participants,
  });
});

/**
 * POST /api/trips/:id/accept
 *
 * Uses a single conditional UPDATE (status = 'matched' AND driver_id = me)
 * as the concurrency guard instead of "read status, then write" — that
 * read-then-write pattern lets two concurrent accepts both pass the check
 * and race to overwrite each other. The UPDATE's WHERE clause makes the
 * transition itself atomic: at most one caller can ever flip a given trip
 * from 'matched' to 'accepted'.
 */
router.post(
  "/trips/:id/accept",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    if (tripId === null) {
      res.status(400).json({ error: "Invalid trip ID" });
      return;
    }

    const vehicleId = await getAssignedVehicleId(authReq.user.id);

    // The accept and the queue close commit together (A4 b), under the
    // per-driver lock (rule 4), so a ghost queue entry can never survive an
    // accepted trip.
    const { trip: updated, leftQueue, checkRequired } = await db.transaction(async (trx) => {
      await withDriverLock(trx, authReq.user.id);
      // Round 2 (A): second guard behind the shift-check release. Only a
      // driver on shift with a valid check may accept; read under the lock.
      const [shift] = await trx
        .select({ onShift: driverProfilesTable.isOnShift, checkValid: shiftCheckStillValid })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, authReq.user.id));
      if (shift?.onShift !== true) return { trip: undefined, leftQueue: null, checkRequired: false };
      if (shift.checkValid !== true) return { trip: undefined, leftQueue: null, checkRequired: true };
      const [trip] = await trx
        .update(tripsTable)
        .set({
          status: "accepted",
          acceptedAt: new Date(),
          offerExpiresAt: null,
          vehicleId,
        })
        .where(
          and(
            eq(tripsTable.id, tripId),
            eq(tripsTable.driverId, authReq.user.id),
            eq(tripsTable.status, "matched"),
            or(
              gt(tripsTable.offerExpiresAt, new Date()),
              and(
                isNull(tripsTable.offerExpiresAt),
                gt(tripsTable.matchedAt, new Date(Date.now() - OFFER_TTL_MS)),
              ),
            ),
          ),
        )
        .returning();
      if (!trip) return { trip: undefined, leftQueue: null, checkRequired: false };
      // A terminal-queue offer closes the entry with `accepted`; an ordinary
      // (nearest-driver) booking that claimed a queued driver with `trip` (C12).
      const mode = await offerModeFor(trx, tripId, authReq.user.id);
      await markOfferAccepted(trx, tripId, authReq.user.id);
      const closed = await closeOpenQueueEntry(
        trx,
        authReq.user.id,
        mode === "terminal" ? "accepted" : "trip",
      );
      return { trip, leftQueue: closed, checkRequired: false };
    });

    if (checkRequired) {
      res.status(409).json(shiftCheckRequiredBody());
      return;
    }
    if (!updated) {
      res.status(400).json({ error: "Trip not available to accept" });
      return;
    }
    if (leftQueue) await clearQueueOutMarks([leftQueue.driverId]);

    await safePublishTripUpdate(tripId, { event: "accepted", trip: updated });
    void sendPushToUser(updated.passengerId, {
      title: "Your driver accepted",
      body: "Your driver is heading to the pickup point.",
      data: { type: "trip_status", tripId, status: "accepted" },
    });
    res.json({ trip: updated });
  },
);

/**
 * POST /api/trips/:id/decline
 */
const DeclineTripBody = z.object({
  reason: z.enum(["too_far", "vehicle_issue", "unsafe_pickup", "personal_emergency", "other"]),
});

router.post(
  "/trips/:id/decline",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    if (tripId === null) {
      res.status(400).json({ error: "Invalid trip ID" });
      return;
    }
    const parsed = DeclineTripBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Select a reason for declining this ride" });
      return;
    }

    // The same release-and-rematch path as sweeper expiry (A2): conditional
    // release under the driver lock, the attempt recorded so this driver is
    // never offered the trip again (A3), the queue place kept (C11). The
    // next offer goes out after commit.
    const rematch = await db.transaction((trx) =>
      rematchTrip(trx, tripId, authReq.user.id, "declined"),
    );
    if (!rematch) {
      res.status(400).json({ error: "Trip not available to decline" });
      return;
    }
    await rematch.after({ reason: parsed.data.reason });
    res.json({ trip: rematch.released });
  },
);

/** Driver has reached the pickup point; the passenger can now share the PIN. */
router.post(
  "/trips/:id/arrive",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    if (tripId === null) {
      res.status(400).json({ error: "Invalid trip ID" });
      return;
    }
    const [trip] = await db
      .select()
      .from(tripsTable)
      .where(
        and(
          eq(tripsTable.id, tripId),
          eq(tripsTable.driverId, authReq.user.id),
          eq(tripsTable.status, "accepted"),
        ),
      )
      .limit(1);
    if (!trip) {
      res.status(400).json({ error: "Trip is not ready for arrival" });
      return;
    }
    const proximity = await verifyDriverProximity(
      authReq.user.id,
      { lat: trip.pickupLat, lon: trip.pickupLon },
      "pickup",
    );
    if (!proximity.ok) {
      res.status(409).json({ error: proximity.message, code: proximity.code });
      return;
    }
    const [updated] = await db
      .update(tripsTable)
      .set({ status: "arrived", arrivedAt: new Date() })
      .where(
        and(
          eq(tripsTable.id, tripId),
          eq(tripsTable.driverId, authReq.user.id),
          eq(tripsTable.status, "accepted"),
        ),
      )
      .returning();
    if (!updated) {
      res.status(400).json({ error: "Trip is not ready for arrival" });
      return;
    }
    await safePublishTripUpdate(tripId, { event: "arrived", trip: updated });
    void sendPushToUser(updated.passengerId, {
      title: "Your driver has arrived",
      body: "Meet your driver and share the pickup PIN shown in the app.",
      data: { type: "trip_status", tripId, status: "arrived" },
    });
    res.json({ trip: updated });
  },
);

const StartTripBody = z.object({ pickupCode: z.string().regex(/^\d{4}$/) });

router.post(
  "/trips/:id/start",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    const parsed = StartTripBody.safeParse(req.body);
    if (tripId === null || !parsed.success) {
      res.status(400).json({ error: "Enter the passenger's 4-digit pickup PIN" });
      return;
    }
    const [trip] = await db
      .select()
      .from(tripsTable)
      .where(
        and(
          eq(tripsTable.id, tripId),
          eq(tripsTable.driverId, authReq.user.id),
          eq(tripsTable.status, "arrived"),
        ),
      );
    if (!trip) {
      res.status(400).json({ error: "Pickup PIN is incorrect" });
      return;
    }
    const failedAttempts = await getPickupPinFailures(tripId, authReq.user.id);
    if (failedAttempts >= 5) {
      res.status(429).json({
        error: "Too many incorrect PIN attempts. Wait 15 minutes or contact operations.",
        code: "PICKUP_PIN_LOCKED",
      });
      return;
    }
    if (trip.pickupCode !== parsed.data.pickupCode) {
      const attempts = await recordPickupPinFailure(tripId, authReq.user.id);
      res.status(attempts >= 5 ? 429 : 400).json({
        error: attempts >= 5
          ? "Too many incorrect PIN attempts. Wait 15 minutes or contact operations."
          : "Pickup PIN is incorrect",
        code: attempts >= 5 ? "PICKUP_PIN_LOCKED" : "PICKUP_PIN_INCORRECT",
        attemptsRemaining: Math.max(0, 5 - attempts),
      });
      return;
    }
    await clearPickupPinFailures(tripId, authReq.user.id);
    const [updated] = await db
      .update(tripsTable)
      .set({ status: "in_progress", startedAt: new Date() })
      .where(and(eq(tripsTable.id, tripId), eq(tripsTable.status, "arrived")))
      .returning();
    if (!updated) {
      res.status(409).json({ error: "Trip has already changed" });
      return;
    }
    await safePublishTripUpdate(tripId, { event: "started", trip: updated });
    void sendPushToUser(updated.passengerId, {
      title: "Trip started",
      body: "Your MOVE trip is now in progress.",
      data: { type: "trip_status", tripId, status: "in_progress" },
    });
    res.json({ trip: updated });
  },
);

/**
 * POST /api/trips/:id/complete
 *
 * CASH FARE MODEL: the driver collects the fare in cash at drop-off. This
 * endpoint only records the completion — it does NOT move money. The digital
 * wallet / QR-NFC tap-to-pay flow is deferred until reader hardware is
 * procured (see POST /wallet/tap, feature-flagged off).
 *
 * The in_progress -> completed transition is still claimed with a conditional
 * UPDATE so a double-tap or client retry can't complete the same trip twice
 * (the second caller gets zero rows back and fails cleanly).
 */
router.post(
  "/trips/:id/complete",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("trike-driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    if (tripId === null) {
      res.status(400).json({ error: "Invalid trip ID" });
      return;
    }

    const [tripToComplete] = await db
      .select({
        driverId: tripsTable.driverId,
        status: tripsTable.status,
        startedAt: tripsTable.startedAt,
        dropoffLat: tripsTable.dropoffLat,
        dropoffLon: tripsTable.dropoffLon,
      })
      .from(tripsTable)
      .where(eq(tripsTable.id, tripId))
      .limit(1);
    if (
      !tripToComplete ||
      tripToComplete.driverId !== authReq.user.id ||
      tripToComplete.status !== "in_progress"
    ) {
      res.status(400).json({ error: "Trip cannot be completed" });
      return;
    }
    const minimumTripSeconds = Math.min(
      15 * 60,
      Math.max(0, Number(process.env.TRIP_MIN_DURATION_SECONDS ?? 30)),
    );
    if (
      tripToComplete.startedAt &&
      Date.now() - tripToComplete.startedAt.getTime() < minimumTripSeconds * 1000
    ) {
      res.status(409).json({
        error: "The trip was started too recently to complete. Continue to the destination.",
        code: "TRIP_DURATION_TOO_SHORT",
      });
      return;
    }
    const proximity = await verifyDriverProximity(
      authReq.user.id,
      { lat: tripToComplete.dropoffLat, lon: tripToComplete.dropoffLon },
      "dropoff",
    );
    if (!proximity.ok) {
      res.status(409).json({ error: proximity.message, code: proximity.code });
      return;
    }

    try {
      const updated = await db.transaction(async (trx) => {
        // Atomic claim: exactly one concurrent caller can ever win this update.
        const [claimedTrip] = await trx
          .update(tripsTable)
          .set({ status: "completing" })
          .where(
            and(
              eq(tripsTable.id, tripId),
              eq(tripsTable.driverId, authReq.user.id),
              eq(tripsTable.status, "in_progress"),
            ),
          )
          .returning();

        if (!claimedTrip) {
          throw Object.assign(new Error("Trip cannot be completed"), { status: 400 });
        }

        // Fare is collected in cash by the driver — nothing to debit here.
        // trips.fareAmount stays as the recorded amount, which is what all
        // revenue reporting in analytics.ts reads from.
        const [completedTrip] = await trx
          .update(tripsTable)
          .set({ status: "completed", completedAt: new Date(), ...(await driverReceiptSnapshot(trx, authReq.user.id)) })
          .where(eq(tripsTable.id, tripId))
          .returning();

        await trx
          .update(driverProfilesTable)
          .set({
            totalTrips: sql`${driverProfilesTable.totalTrips} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(driverProfilesTable.userId, authReq.user.id));

        return completedTrip;
      });

      void recordTripDistance(tripId);
      await markDriverAvailable(authReq.user.id);
      await safePublishTripUpdate(tripId, { event: "completed", trip: updated });
      void sendPushToUser(updated.passengerId, {
        title: "You have arrived",
        body: "Trip complete. Please rate your experience.",
        data: { type: "trip_status", tripId, status: "completed" },
      });
      res.json({ trip: updated });
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e.status === 400) {
        res.status(400).json({ error: "Trip cannot be completed" });
        return;
      }
      logger.error({ err, tripId }, "Trip completion failed");
      res.status(500).json({ error: "Failed to complete trip" });
    }
  },
);

/**
 * POST /api/trips/:id/cancel
 *
 * Actor-aware (Part 23): passengers cancel requested..arrived, drivers
 * accepted or arrived (an offer is declined instead), admins any live
 * status. The reason must belong to the caller's set for the trip's stage
 * (lib/cancel-reasons.ts). A same-actor replay returns 200; a cancel that
 * lost a race with accept, arrive, start or dispatch returns 409.
 *
 * `clientRequestId` marks a current build: without it (builds from before
 * Part 23) the old single reason list is still accepted at any passenger
 * stage. Idempotency itself is the same-actor replay (C18).
 */
const CancelTripBody = z.object({
  reason: z.string().trim().min(1).max(64),
  details: z.string().max(1000).nullish(),
  clientRequestId: z.string().trim().min(8).max(100).optional(),
});

router.post("/trips/:id/cancel", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) {
    res.status(400).json({ error: "Invalid trip ID" });
    return;
  }

  const parsedBody = CancelTripBody.safeParse(req.body ?? {});
  if (!parsedBody.success) {
    res.status(400).json({ error: "Choose a reason for cancelling this trip" });
    return;
  }

  const result = await cancelTripAs({
    tripId,
    user: authReq.user,
    reason: parsedBody.data.reason,
    details: parsedBody.data.details,
    legacy: parsedBody.data.clientRequestId === undefined,
  });

  if (result.kind === "error") {
    res.status(result.status).json(result.body);
    return;
  }
  if (result.kind === "replay") {
    res.json({ trip: cancelFieldsForViewer(result.trip, result.actor), idempotentReplay: true });
    return;
  }
  await result.after();
  res.json({
    trip: cancelFieldsForViewer(result.trip, result.actor),
    driverOffline: result.driverOffline,
    ...(result.driverOffline ? { notice: DRIVER_OFFLINE_NOTICE } : {}),
  });
});

/**
 * POST /api/trips/:id/rate
 */
const RateTripBody = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(5).default([]),
});
export const DRIVER_FEEDBACK_TAGS = new Set([
  "Safe driving",
  "Polite",
  "Clean vehicle",
  "Easy pickup",
  "Good route",
  "Unsafe driving",
]);
const PASSENGER_FEEDBACK_TAGS = new Set([
  "Ready at pickup",
  "Polite",
  "Clear directions",
  "Late pickup",
  "Unsafe behavior",
]);

router.post("/trips/:id/rate", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) {
    res.status(400).json({ error: "Invalid trip ID" });
    return;
  }

  const parsed = RateTripBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
  if (!trip || trip.status !== "completed") {
    res.status(400).json({ error: "Trip not available for rating" });
    return;
  }

  const isPassenger = trip.passengerId === authReq.user.id;
  const isDriver = trip.driverId === authReq.user.id;
  if (!isPassenger && !isDriver) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const allowedTags = isPassenger ? DRIVER_FEEDBACK_TAGS : PASSENGER_FEEDBACK_TAGS;
  if (parsed.data.tags.some((tag) => !allowedTags.has(tag))) {
    res.status(400).json({ error: "One or more feedback tags are invalid" });
    return;
  }

  const rateeId = isPassenger ? trip.driverId! : trip.passengerId;

  // One rating per rater per trip — without this guard, re-submitting
  // inserts duplicates and skews the driver's average.
  const [existing] = await db
    .select({ id: tripRatingsTable.id })
    .from(tripRatingsTable)
    .where(and(eq(tripRatingsTable.tripId, tripId), eq(tripRatingsTable.raterId, authReq.user.id)));
  if (existing) {
    res.status(409).json({ error: "You have already rated this trip" });
    return;
  }

  const [rating] = await db
    .insert(tripRatingsTable)
    .values({
      tripId,
      raterId: authReq.user.id,
      rateeId,
      rating: parsed.data.rating,
      comment: parsed.data.comment,
      tags: parsed.data.tags,
    })
    .onConflictDoNothing({
      target: [tripRatingsTable.tripId, tripRatingsTable.raterId],
    })
    .returning();

  if (!rating) {
    res.status(409).json({ error: "You have already rated this trip" });
    return;
  }

  if (isPassenger && trip.driverId) {
    await db
      .update(driverProfilesTable)
      .set({
        rating: sql`(
          SELECT COALESCE(AVG(r.rating), 0)
          FROM trip_ratings r
          WHERE r.ratee_id = ${trip.driverId}
        )`,
        updatedAt: new Date(),
      })
      .where(eq(driverProfilesTable.userId, trip.driverId));
  }

  res.status(201).json({ rating });
});

/* ------------------------------------------------------------------ */
/* Admin: stuck trips (race review D3)                                 */
/* ------------------------------------------------------------------ */

export const ForceCloseBody = z.object({
  outcome: z.enum(["completed", "cancelled"]),
  reason: z.string().trim().min(5).max(300),
});

/**
 * POST /api/admin/trips/:id/force-close
 *
 * Ends a trip stuck in a live status (a dead phone mid-trip blocks both the
 * driver and the passenger through the active-trip indexes). A conditional
 * update on the live statuses, under the driver lock, audited. A replay of
 * the same outcome returns the stored trip (rule 1).
 */
router.post(
  "/admin/trips/:id/force-close",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const tripId = parseIdParam(req.params.id);
    const parsed = ForceCloseBody.safeParse(req.body);
    if (tripId === null || !parsed.success) {
      res.status(400).json({ error: "Choose an outcome and give a reason (5–300 characters)." });
      return;
    }
    const { outcome, reason } = parsed.data;

    const [current] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId)).limit(1);
    if (!current) {
      res.status(404).json({ error: "Trip not found" });
      return;
    }
    if (!forceCloseAllowed(current.status)) {
      if (current.status === outcome) {
        res.json({ trip: current, idempotentReplay: true });
        return;
      }
      res.status(409).json({ error: "Trip is already finished" });
      return;
    }
    if (!forceCloseOutcomeAllowed(current.status, outcome)) {
      res.status(409).json({ error: "Only a trip a driver accepted can be closed as completed; cancel it instead." });
      return;
    }

    const now = new Date();
    const closed = await db.transaction(async (trx) => {
      // Driver lock first (rule 4); the update re-checks the driver it locked.
      if (current.driverId) await withDriverLock(trx, current.driverId);
      const [trip] = await trx
        .update(tripsTable)
        .set(
          outcome === "completed"
            ? { status: "completed", completedAt: now, offerExpiresAt: null, ...(await driverReceiptSnapshot(trx, current.driverId)) }
            : {
                status: "cancelled",
                cancelledAt: now,
                cancelReason: `${ADMIN_FORCE_CLOSE_REASON}: ${reason}`,
                cancelReasonCode: ADMIN_FORCE_CLOSE_REASON,
                cancelDetails: reason,
                cancelledBy: authReq.user.id,
                cancelledByRole: "admin",
                // The status this update replaces (SET reads the old row).
                cancelStage: sql`${tripsTable.status}`,
                offerExpiresAt: null,
              },
        )
        .where(
          and(
            eq(tripsTable.id, tripId),
            // Re-checked in the update: a trip that fell back to matched meanwhile is never completed.
            inArray(tripsTable.status, outcome === "completed" ? [...FORCE_COMPLETABLE] : [...FORCE_CLOSABLE]),
            current.driverId ? eq(tripsTable.driverId, current.driverId) : isNull(tripsTable.driverId),
          ),
        )
        .returning();
      if (!trip) return null;
      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        action: "trip.force_closed",
        targetUserId: trip.driverId ?? trip.passengerId,
        metadata: { tripId, from: current.status, outcome, reason },
      });
      return trip;
    });

    if (!closed) {
      const [latest] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId)).limit(1);
      if (latest?.status === outcome) {
        res.json({ trip: latest, idempotentReplay: true });
        return;
      }
      res.status(409).json({ error: "Trip changed while closing it. Reload and try again." });
      return;
    }

    if (closed.driverId) await markDriverAvailable(closed.driverId);
    if (outcome === "completed" && closed.startedAt) void recordTripDistance(tripId);
    // Participants listen on this channel: never the admin's free-text reason.
    await safePublishTripUpdate(tripId, {
      event: outcome,
      trip: cancelFieldsForViewer(closed, "passenger"),
      forceClosed: true,
    });
    res.json({ trip: closed });
  },
);

/**
 * GET /api/admin/trips/stuck
 *
 * Trips in a live status and walk-ups in progress whose work began more than
 * STUCK_ACTIVE_WORK_MS ago, oldest first, for the dashboard's force-close list.
 */
router.get(
  "/admin/trips/stuck",
  requireAuth,
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const cutoff = new Date(Date.now() - STUCK_ACTIVE_WORK_MS);
    const since = sql<Date>`coalesce(${tripsTable.startedAt}, ${tripsTable.arrivedAt}, ${tripsTable.acceptedAt}, ${tripsTable.matchedAt}, ${tripsTable.createdAt})`;
    const trips = await db
      .select({
        id: tripsTable.id,
        status: tripsTable.status,
        passengerId: tripsTable.passengerId,
        driverId: tripsTable.driverId,
        since: since.mapWith(tripsTable.createdAt),
      })
      .from(tripsTable)
      .where(and(inArray(tripsTable.status, [...FORCE_CLOSABLE]), lt(since, cutoff)))
      .orderBy(since)
      .limit(200);
    const walkUps = await db
      .select({
        id: walkUpTripsTable.id,
        status: walkUpTripsTable.status,
        driverId: walkUpTripsTable.driverId,
        since: walkUpTripsTable.startedAt,
      })
      .from(walkUpTripsTable)
      .where(and(inArray(walkUpTripsTable.status, [...WALK_UP_OPEN]), lt(walkUpTripsTable.startedAt, cutoff)))
      .orderBy(walkUpTripsTable.startedAt)
      .limit(200);
    res.json({ trips, walkUps, stuckAfterMinutes: STUCK_ACTIVE_WORK_MS / 60_000 });
  },
);

export default router;

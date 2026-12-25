import { Router, type IRouter } from "express";
import { eq, and, inArray, desc, gte, gt, lte, isNull, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  fixedLoopRunsTable,
  auditLogsTable,
  driverProfilesTable,
  usersTable,
  tripsTable,
  subscriptionsTable,
  driverLocationPointsTable,
  fleetVehiclesTable,
  vehicleDriverAssignmentsTable,
  walkUpTripsTable,
  tripRatingsTable,
  APAYAO_MUNICIPALITIES,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import {
  canActOnDriver,
  driverScopeCondition,
  municipalitySetOutcome,
  requireAdminScope,
  scopeForAudit,
  type AdminScope,
  type ScopedRequest,
} from "../lib/admin-scope";
import { liveDriversHandler, type LiveDriverRow } from "../lib/fleet-live";
import { WALK_UP_OPEN } from "../lib/walk-up";
import {
  updateDriverGeo,
  removeDriverGeo,
  findNearestDrivers,
  publishDriverLocation,
  getRedis,
} from "../lib/redis";
import {
  afterDriverShiftEnded,
  endDriverShift,
  goOffline,
  goOnline,
  markDriverAvailable,
  type EndShiftResult,
} from "../lib/driver-availability";
import { withDriverLock } from "../lib/driver-lock";
import { appForServiceClass, signInText } from "../lib/app-variant";
import {
  applyQueueRadiusPing,
  clearQueueOutMarks,
  closeOpenQueueEntry,
} from "../lib/terminal-queue-db";
import { LIVE_POSITION_MAX_AGE_MS } from "../lib/freshness";
import { DRIVER_BUSY_TRIP_STATUSES, getEligibleDriverProfiles } from "../lib/driver-eligibility";
import { RUN_ACTIVE } from "../lib/run-status";
import { CAPTURE as TRIP_CAPTURE, DRIVER_ACTIVE } from "../lib/trip-status";
import {
  REQUESTED_CLASSES,
  SERVICE_CLASSES,
  allowedClassesFor,
  isOnDemandClass,
  type ServiceClass,
} from "../lib/service-class";
import { getActiveFarePolicy } from "./fare-policy";
import { logger } from "../lib/logger";
import {
  batchCaptureTime,
  classifyPoint,
  runsForCaptures,
  tripForCapture,
} from "../lib/location-batch";
import { recordRunDistance, recordTripDistance } from "../lib/trail-distance-db";
import { noteEtrikePosition } from "../lib/etrike-position";
import { remeasureDutySessions, syncDutySession } from "../lib/etrike-duty-db";
import { removeEtrikeAssignment } from "../lib/etrike-routes-db";
import { clearEtrikeLiveState } from "../lib/etrike-live";
import { revokeAllUserSessions } from "../lib/tokens";
import { sendPushToUser } from "../lib/push";
import { sendDriverApplicationDecisionEmail } from "../lib/mailer";
import { z } from "zod";
import { readIntensiveLimiter } from "../lib/rate-limit";
import { nearbyDriverView, type NearbyFareEstimate } from "../lib/nearby-driver";
import { chargedKm, estimateFare, type FarePolicyParts } from "../lib/fare";
import { freshDriverPositions, quotePickupLegs, type LatLon } from "../lib/pickup-leg";

const router: IRouter = Router();

// Safe wrappers — Redis failures must not crash driver operations
async function safeUpdateDriverGeo(driverId: string, lat: number, lon: number): Promise<void> {
  try {
    await updateDriverGeo(driverId, lat, lon);
  } catch (err) {
    logger.warn({ err, driverId }, "Redis geo update failed (non-fatal)");
  }
}

async function safePublishDriverLocation(
  driverId: string,
  lat: number,
  lon: number,
): Promise<void> {
  try {
    await publishDriverLocation(driverId, lat, lon);
  } catch (err) {
    logger.warn({ err, driverId }, "Redis location publish failed (non-fatal)");
  }
}

async function safeRemoveDriverGeo(driverId: string): Promise<void> {
  try {
    await removeDriverGeo(driverId);
  } catch (err) {
    logger.warn({ err, driverId }, "Redis geo remove failed (non-fatal)");
  }
}

async function safeFindNearestDrivers(
  lat: number,
  lon: number,
  radiusKm: number,
  count: number,
) {
  try {
    return await findNearestDrivers(lat, lon, radiusKm, count);
  } catch (err) {
    logger.warn({ err }, "Redis geo query failed (non-fatal)");
    return null;
  }
}

const UpdateLocationBody = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  capturedAt: z.string().datetime().optional(),
  accuracyM: z.number().min(0).max(10_000).nullable().optional(),
  speedMps: z.number().min(0).max(100).nullable().optional(),
  headingDegrees: z.number().min(0).max(360).nullable().optional(),
  devicePointId: z.string().trim().min(8).max(160).optional(),
  isMocked: z.boolean().optional(),
});

/**
 * The driver's trips whose capture window overlaps [from, to]: started (or
 * accepted) at or before `to`, and still active or completed at or after
 * `from`. One query serves a whole batch.
 */
async function loadCaptureTrips(driverId: string, from: Date, to: Date) {
  const windowStart = sql`coalesce(${tripsTable.startedAt}, ${tripsTable.acceptedAt})`;
  return db
    .select({
      id: tripsTable.id,
      status: tripsTable.status,
      acceptedAt: tripsTable.acceptedAt,
      startedAt: tripsTable.startedAt,
      completedAt: tripsTable.completedAt,
    })
    .from(tripsTable)
    .where(
      and(
        eq(tripsTable.driverId, driverId),
        // Cancelled trips never count; they have no completed_at and would
        // otherwise look active forever.
        inArray(tripsTable.status, [...TRIP_CAPTURE]),
        sql`${windowStart} is not null`,
        sql`${windowStart} <= ${to}`,
        or(isNull(tripsTable.completedAt), gte(tripsTable.completedAt, from)),
      ),
    );
}

async function safeStoreGisPoint(
  driverId: string,
  point: z.infer<typeof UpdateLocationBody>,
): Promise<void> {
  try {
    // Live tracking can update every few seconds, but route intelligence does
    // not need every sample. Keep durable history to at most one point per
    // driver every 15 seconds while Redis is available. A mocked (fake-GPS)
    // point is always stored: the no-show check reads it from here.
    if (process.env.REDIS_URL && !point.isMocked) {
      try {
        const accepted = await getRedis().set(`gis:sample:${driverId}`, "1", "EX", 15, "NX");
        if (accepted !== "OK") return;
      } catch (err) {
        logger.warn({ err, driverId }, "GIS sampling throttle unavailable; storing sample");
      }
    }
    const suppliedTime = point.capturedAt ? new Date(point.capturedAt) : new Date();
    if (suppliedTime.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
      logger.warn({ driverId, capturedAt: suppliedTime }, "Discarded stale GIS location sample");
      return;
    }
    const capturedAt =
      suppliedTime.getTime() <= Date.now() + 5 * 60 * 1000 ? suppliedTime : new Date();

    const now = new Date();
    const trips = await loadCaptureTrips(driverId, capturedAt, capturedAt);
    const linkedTrip = tripForCapture(trips, capturedAt, now);

    await db
      .insert(driverLocationPointsTable)
      .values({
        driverId,
        tripId: linkedTrip?.id,
        capturedAt,
        // PostGIS uses x=longitude and y=latitude.
        position: { x: point.lon, y: point.lat },
        accuracyM: point.accuracyM,
        speedMps: point.speedMps,
        headingDegrees: point.headingDegrees,
        devicePointId: point.devicePointId,
        isMocked: point.isMocked ?? false,
      })
      .onConflictDoNothing();
  } catch (err) {
    // Live tracking remains operational if the separate GIS history store is
    // temporarily unavailable or PostGIS has not been provisioned yet.
    logger.warn({ err, driverId }, "GIS location history write failed (non-fatal)");
  }
}

/**
 * PUT /api/drivers/location
 * Driver pushes their current GPS coordinates.
 */
router.put(
  "/drivers/location",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = UpdateLocationBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { lat, lon } = parsed.data;
    const driverId = authReq.user.id;

    const [profile] = await db
      .update(driverProfilesTable)
      .set({ currentLat: lat, currentLon: lon, lastLocationAt: new Date(), updatedAt: new Date() })
      .where(eq(driverProfilesTable.userId, driverId))
      .returning({
        isAvailable: driverProfilesTable.isAvailable,
        serviceClass: driverProfilesTable.serviceClass,
      });

    // Location pings keep flowing while a driver is mid-trip (that's what
    // feeds the passenger's live tracking map) — but this geo index is what
    // NEW-trip matching reads from. Only an available driver should be
    // discoverable there; a busy driver's ping must not re-add them (and
    // actively removes them if they're somehow still present), otherwise
    // they'd be matchable to a second trip while already driving one.
    const geoUpdate = applyDispatchGeo(driverId, lat, lon, profile?.isAvailable);

    // Terminal queue radius rule (A4 c): only this live route drives it, and
    // only for a point captured under 2 minutes ago. A future capturedAt
    // (device clock ahead) counts as now. Only c-trike drivers can be queued,
    // so e-jeep and e-trike pings skip the lookup.
    const now = new Date();
    const supplied = parsed.data.capturedAt ? new Date(parsed.data.capturedAt) : now;
    const capturedAt = supplied > now ? now : supplied;
    const mayBeQueued = profile?.serviceClass !== undefined && isOnDemandClass(profile.serviceClass);

    await Promise.all([
      geoUpdate,
      safePublishDriverLocation(driverId, lat, lon),
      safeStoreGisPoint(driverId, parsed.data),
      mayBeQueued ? applyQueueRadiusPing(driverId, { lat, lon }, capturedAt, now) : undefined,
      // E-trike reached stops at the clamped capture time: a last-known fix (old capturedAt) reaches nothing.
      profile?.serviceClass === "etrike" ? noteEtrikePosition(driverId, parsed.data, capturedAt) : undefined,
    ]);

    res.json({ ok: true });
  },
);

/** Adds an available, dispatch-eligible driver to the geo index; removes anyone else. */
async function applyDispatchGeo(
  driverId: string,
  lat: number,
  lon: number,
  isAvailable: boolean | undefined,
): Promise<void> {
  const dispatchEligible = isAvailable
    ? (await getEligibleDriverProfiles([driverId])).length > 0
    : false;
  await (dispatchEligible
    ? safeUpdateDriverGeo(driverId, lat, lon)
    : safeRemoveDriverGeo(driverId));
}

const BatchLocationPoint = UpdateLocationBody.extend({
  capturedAt: z.string().datetime(),
  devicePointId: z.string().trim().min(8).max(160),
});
const BatchLocationsBody = z.object({
  points: z.array(BatchLocationPoint).min(1).max(200),
  // The device clock at send (race review C5). Optional: older builds omit it.
  sentAt: z.string().datetime().optional(),
});

/**
 * POST /api/drivers/locations/batch
 * Uploads GPS points the phone queued while offline. Each point is linked to
 * the trip active when it was captured; finished trips/runs are re-measured.
 */
router.post(
  "/drivers/locations/batch",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = BatchLocationsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const driverId = authReq.user.id;
    const now = new Date();

    const accepted: { point: (typeof parsed.data.points)[number]; capturedAt: Date }[] = [];
    let discarded = 0;
    for (const point of parsed.data.points) {
      // A phone whose clock is minutes off would otherwise have every point
      // discarded (in the future) and then deleted by the client.
      const capturedAt = batchCaptureTime(point.capturedAt, parsed.data.sentAt, now);
      if (classifyPoint(capturedAt, now) === "ok") accepted.push({ point, capturedAt });
      else discarded += 1;
    }

    let stored = 0;
    let duplicates = 0;
    const touchedTripIds = new Set<number>();
    const storedCaptures: Date[] = [];

    if (accepted.length > 0) {
      try {
        const times = accepted.map((a) => a.capturedAt.getTime());
        const minAt = new Date(Math.min(...times));
        const maxAt = new Date(Math.max(...times));
        const trips = await loadCaptureTrips(driverId, minAt, maxAt);
        const statusById = new Map(trips.map((t) => [t.id, t.status]));

        const values = accepted.map(({ point, capturedAt }) => ({
          driverId,
          tripId: tripForCapture(trips, capturedAt, now)?.id ?? null,
          capturedAt,
          position: { x: point.lon, y: point.lat },
          accuracyM: point.accuracyM,
          speedMps: point.speedMps,
          headingDegrees: point.headingDegrees,
          devicePointId: point.devicePointId,
          source: "driver_app_queue",
          isMocked: point.isMocked ?? false,
        }));
        const inserted = await db
          .insert(driverLocationPointsTable)
          .values(values)
          .onConflictDoNothing()
          .returning({
            tripId: driverLocationPointsTable.tripId,
            capturedAt: driverLocationPointsTable.capturedAt,
          });
        stored = inserted.length;
        duplicates = accepted.length - stored;
        for (const row of inserted) {
          storedCaptures.push(row.capturedAt);
          if (row.tripId !== null && statusById.get(row.tripId) === "completed") {
            touchedTripIds.add(row.tripId);
          }
        }
      } catch (err) {
        logger.error({ err, driverId }, "Batch location insert failed");
        res.status(500).json({ error: "Could not store location points" });
        return;
      }

      await updateLivePositionFromBatch(driverId, accepted, now);
    }

    res.json({ stored, duplicates, discarded });

    if (storedCaptures.length > 0) {
      void remeasureAfterBatch(driverId, storedCaptures, touchedTripIds);
    }
  },
);

/**
 * Moves the live position only when the batch's newest point is newer and under 2 minutes old. That point alone also
 * runs e-trike reached-stop detection, so points queued offline never serve waits.
 */
async function updateLivePositionFromBatch(
  driverId: string,
  accepted: { point: { lat: number; lon: number; accuracyM?: number | null; isMocked?: boolean }; capturedAt: Date }[],
  now: Date,
): Promise<void> {
  try {
    const newest = accepted.reduce((a, b) => (b.capturedAt > a.capturedAt ? b : a));
    if (now.getTime() - newest.capturedAt.getTime() >= LIVE_POSITION_MAX_AGE_MS) return;
    const [current] = await db
      .select({ lastLocationAt: driverProfilesTable.lastLocationAt })
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, driverId));
    if (current?.lastLocationAt && newest.capturedAt <= current.lastLocationAt) return;

    const { lat, lon } = newest.point;
    const [profile] = await db
      .update(driverProfilesTable)
      .set({ currentLat: lat, currentLon: lon, lastLocationAt: newest.capturedAt, updatedAt: new Date() })
      .where(eq(driverProfilesTable.userId, driverId))
      .returning({ isAvailable: driverProfilesTable.isAvailable, serviceClass: driverProfilesTable.serviceClass });
    await Promise.all([
      applyDispatchGeo(driverId, lat, lon, profile?.isAvailable),
      safePublishDriverLocation(driverId, lat, lon),
      profile?.serviceClass === "etrike" ? noteEtrikePosition(driverId, newest.point, newest.capturedAt) : undefined,
    ]);
  } catch (err) {
    logger.warn({ err, driverId }, "Batch live position update failed (non-fatal)");
  }
}

/** Re-measures each finished trip/run and closed e-trike duty session that received points, once per batch. */
async function remeasureAfterBatch(
  driverId: string,
  captures: Date[],
  tripIds: Set<number>,
): Promise<void> {
  try {
    const times = captures.map((c) => c.getTime());
    const from = new Date(Math.min(...times));
    const to = new Date(Math.max(...times));
    const runs = await db
      .select({
        id: fixedLoopRunsTable.id,
        status: fixedLoopRunsTable.status,
        startedAt: fixedLoopRunsTable.startedAt,
        endedAt: fixedLoopRunsTable.endedAt,
      })
      .from(fixedLoopRunsTable)
      .where(
        and(
          eq(fixedLoopRunsTable.driverId, driverId),
          eq(fixedLoopRunsTable.status, "completed"),
          lte(fixedLoopRunsTable.startedAt, to),
          gte(fixedLoopRunsTable.endedAt, from),
        ),
      );
    for (const tripId of tripIds) void recordTripDistance(tripId);
    for (const runId of runsForCaptures(runs, captures)) void recordRunDistance(runId);
    void remeasureDutySessions(driverId, from, to);
  } catch (err) {
    logger.warn({ err, driverId }, "Could not queue distance re-measure after batch");
  }
}

/**
 * GET /api/drivers/nearby?lat=&lon=&radius=5
 */
const NearbyDriversQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  radius: z.coerce.number().positive().max(25).default(5),
  // Omitted means any on-demand trike (c-trikes only; e-jeep and e-trike
  // drivers are never listed here).
  vehicleClass: z.enum(REQUESTED_CLASSES).default("any"),
  // Release 2: the road km of the passenger's own trip. With it, each card
  // shows what the ride would cost with that driver.
  tripKm: z.coerce.number().min(0).max(200).optional(),
  passengerCount: z.coerce.number().int().min(1).max(15).default(1),
});

/** Each driver's fare for the passenger's trip; a driver without a fresh position has none. */
async function nearbyFareEstimates(
  pickup: LatLon,
  driverIds: string[],
  tripKm: number,
  passengerCount: number,
  policy: FarePolicyParts,
): Promise<Map<string, NearbyFareEstimate>> {
  const positions = await freshDriverPositions(driverIds);
  const legs = await quotePickupLegs(pickup, [...positions.values()]);
  return new Map(
    [...legs].map(([driverId, leg]) => [
      driverId,
      {
        fareAmount: estimateFare(chargedKm({ distanceKm: tripKm, pickupLegKm: leg.km }), passengerCount, policy),
        pickupLegKm: leg.km,
        approximate: leg.source === "straight_line",
      },
    ]),
  );
}

// Passengers only: the passenger app's booking map is the only caller (the
// dashboard and the driver apps never call it). It returns exact positions,
// which the fleet map keeps provincial, so staff and driver roles get 403.
router.get("/drivers/nearby", requireAuth, requireRole("passenger"), readIntensiveLimiter, async (req, res): Promise<void> => {
  const parsed = NearbyDriversQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Valid lat, lon, and radius (up to 25 km) are required" });
    return;
  }
  const { lat, lon, radius: radiusKm, vehicleClass, tripKm, passengerCount } = parsed.data;
  const allowedClasses = allowedClassesFor(vehicleClass);
  // The passenger's "from ₱X" line (Plan D ruling D-1), on every 200 below.
  const farePolicy = await getActiveFarePolicy();
  const { minimumFare } = farePolicy;

  // E-trikes run fixed LGU routes now: an old app asking for them gets an
  // empty list without touching the geo index.
  if (vehicleClass === "etrike") {
    res.json({ drivers: [], source: "redis_geo", minimumFare });
    return;
  }

  const nearby = await safeFindNearestDrivers(lat, lon, radiusKm, 20);
  if (nearby === null) {
    res.status(503).json({ error: "Nearby-driver service is temporarily unavailable" });
    return;
  }
  if (nearby.length === 0) {
    res.json({ drivers: [], source: "redis_geo", minimumFare });
    return;
  }

  const nearbyIds = nearby.map((n) => n.driverId);
  const eligibleProfiles = await getEligibleDriverProfiles(nearbyIds);
  // Scrub against the unfiltered eligibility set: a driver of another class
  // is still a valid geo member, just not one to list for this request.
  const allEligibleIds = eligibleProfiles.map((profile) => profile.userId);
  const staleIds = nearbyIds.filter((id) => !allEligibleIds.includes(id));
  const eligibleIds = eligibleProfiles
    .filter((profile) => allowedClasses.includes(profile.serviceClass as ServiceClass))
    .map((profile) => profile.userId);
  await Promise.all(staleIds.map((id) => safeRemoveDriverGeo(id)));

  if (eligibleIds.length === 0) {
    res.json({ drivers: [], source: "redis_geo", minimumFare });
    return;
  }

  const profiles = await db
    .select({
      userId: driverProfilesTable.userId,
      vehicleType: driverProfilesTable.vehicleType,
      serviceClass: driverProfilesTable.serviceClass,
      vehicleColor: driverProfilesTable.vehicleColor,
      plateNumber: driverProfilesTable.plateNumber,
      isAvailable: driverProfilesTable.isAvailable,
      currentLat: driverProfilesTable.currentLat,
      currentLon: driverProfilesTable.currentLon,
      rating: driverProfilesTable.rating,
      totalTrips: driverProfilesTable.totalTrips,
      fullName: usersTable.fullName,
      avatarUrl: usersTable.avatarUrl,
    })
    .from(driverProfilesTable)
    .innerJoin(usersTable, eq(driverProfilesTable.userId, usersTable.id))
    .where(inArray(driverProfilesTable.userId, eligibleIds));

  const profileMap = new Map(profiles.map((p) => [p.userId, p]));
  const fares =
    tripKm === undefined
      ? new Map<string, NearbyFareEstimate>()
      : await nearbyFareEstimates({ lat, lon }, eligibleIds, tripKm, passengerCount, farePolicy);
  // Before a booking a passenger sees the first name, photo, rating and plate
  // only (Privacy Notice): never the full name or the trip count.
  const drivers = nearbyIds
    .filter((id) => profileMap.has(id))
    .map((id) =>
      nearbyDriverView(
        profileMap.get(id)!,
        nearby.find((n) => n.driverId === id)?.distanceKm ?? 0,
        fares.get(id) ?? null,
      ),
    );

  res.json({ drivers, source: "redis_geo", minimumFare });
});

/**
 * PUT /api/drivers/availability
 */
const AvailabilityBody = z.object({ isAvailable: z.boolean() });

router.put(
  "/drivers/availability",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = AvailabilityBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    // Going offline also closes any terminal queue entry (reason `offline`),
    // and is never blocked. Going online never needs a pre-shift check
    // (owner decision 2026-12-23), from any app or build.
    if (parsed.data.isAvailable) {
      await goOnline(authReq.user.id);
    } else {
      await goOffline(authReq.user.id);
    }

    const [profile] = await db
      .select()
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, authReq.user.id));

    res.json({ profile });
  },
);

/**
 * GET /api/drivers/me
 */
router.get(
  "/drivers/me",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;

    const [profile] = await db
      .select()
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, authReq.user.id));

    if (!profile) {
      res.status(404).json({ error: "Driver profile not found" });
      return;
    }

    res.json({ profile });
  },
);

const MunicipalityBody = z.object({ municipality: z.enum(APAYAO_MUNICIPALITIES) });

export const MUNICIPALITY_LOCKED_MESSAGE = "Ask the MOVE Apayao office to change your municipality.";

/**
 * PATCH /api/drivers/me/municipality
 *
 * Part 14: a driver (or applicant) sets their municipality once, while it is
 * null. One conditional UPDATE (A12): a double-tapped Save or a retry with
 * the same town is a 200; any other value after it is set is a 409, and only
 * the provincial office can change it (PATCH /admin/drivers/:id/municipality).
 */
router.patch(
  "/drivers/me/municipality",
  requireAuth,
  requireRole("driver", "driver_applicant"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = MunicipalityBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Choose one of the municipalities of Apayao." });
      return;
    }
    const { municipality } = parsed.data;
    const [updated] = await db
      .update(driverProfilesTable)
      .set({ municipality, updatedAt: new Date() })
      .where(and(eq(driverProfilesTable.userId, authReq.user.id), isNull(driverProfilesTable.municipality)))
      .returning();
    if (updated) {
      res.json({ profile: updated });
      return;
    }
    const [current] = await db
      .select()
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, authReq.user.id));
    if (!current) {
      res.status(404).json({ error: "Driver profile not found" });
      return;
    }
    // The UPDATE matched nothing, so it is set: the same town is a retry (200),
    // anything else a conflict. Nothing ever clears it back to null.
    if (municipalitySetOutcome(current.municipality, municipality) === "unchanged") {
      res.json({ profile: current });
      return;
    }
    res.status(409).json({ error: MUNICIPALITY_LOCKED_MESSAGE, code: "MUNICIPALITY_LOCKED" });
  },
);

/**
 * PATCH /api/admin/drivers/:id/municipality
 *
 * Provincial admins only. Takes the driver lock and then the profile row lock,
 * the same order as approval, so a municipal approval and this change
 * serialise and the approval's scope check sees the committed town (A13).
 * Audits the before and after values read under the lock.
 */
router.patch(
  "/admin/drivers/:id/municipality",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const userId = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(userId).success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }
    const parsed = MunicipalityBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Choose one of the municipalities of Apayao." });
      return;
    }
    const to = parsed.data.municipality;

    const result = await db.transaction(async (trx) => {
      await withDriverLock(trx, userId);
      const [profile] = await trx
        .select({ municipality: driverProfilesTable.municipality })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, userId))
        .for("update");
      if (!profile) return null;
      // The deleted-account guard trigger rejects writes to a deleted user's profile.
      const [account] = await trx
        .select({ deletedAt: usersTable.deletedAt })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1);
      if (!account || account.deletedAt) return null;

      const from = profile.municipality;
      if (from !== to) {
        await trx
          .update(driverProfilesTable)
          .set({ municipality: to, updatedAt: new Date() })
          .where(eq(driverProfilesTable.userId, userId));
        await trx.insert(auditLogsTable).values({
          actorUserId: authReq.user.id,
          action: "driver.municipality_changed",
          targetUserId: userId,
          metadata: { driverId: userId, from, to },
        });
      }
      return { municipality: to };
    });

    if (!result) {
      res.status(404).json({ error: "Driver not found" });
      return;
    }
    res.json({ userId, municipality: result.municipality });
  },
);

/**
 * Part 14 audit of a municipal admin's driver views. Provincial admins are not
 * audited here (unchanged behaviour). The list is polled by the dashboard, so
 * a list view is written at most once per 10 minutes per admin and list;
 * every detail open is written. Also used by the shift-check list (Part 15)
 * and the SOS views (Part 17: list `sos`, polled every 10 s, so the detail
 * and trail views are throttled with it).
 */
export async function auditMunicipalView(
  req: ScopedRequest,
  view: { kind: "list"; list: "applications" | "live" | "shift_checks" | "sos" | "incidents" } | { kind: "detail"; driverId: string },
): Promise<void> {
  const scope = req.adminScope;
  if (scope.kind !== "municipality") return;
  const actor = req.user.id;
  if (view.kind === "detail") {
    await db.insert(auditLogsTable).values({
      actorUserId: actor,
      action: "municipal_admin.viewed_driver",
      targetUserId: view.driverId,
      metadata: { municipality: scope.municipality },
    });
    return;
  }
  const metadata = JSON.stringify({ municipality: scope.municipality, list: view.list });
  await db.execute(sql`
    insert into audit_logs (actor_user_id, action, metadata)
    select ${actor}, 'municipal_admin.viewed_drivers', ${metadata}::jsonb
    where not exists (
      select 1 from audit_logs
      where actor_user_id = ${actor}
        and action = 'municipal_admin.viewed_drivers'
        and metadata->>'list' = ${view.list}
        and created_at > now() - interval '10 minutes'
    )`);
}

/**
 * PATCH /api/admin/drivers/:id/approval
 *
 * Public registration creates a driver_applicant. This is the only route
 * that can promote that account to the privileged driver role.
 */
/**
 * The approval response, column by column (OpenAPI `User` and
 * `DriverProfile`). Never the password hash; the caller may be a municipal
 * admin, whose target is always in their own town, so its position is kept
 * (owner ruling 2026-12-17, "Allow map positions").
 */
export const APPROVAL_USER_COLUMNS = {
  id: usersTable.id,
  email: usersTable.email,
  fullName: usersTable.fullName,
  phone: usersTable.phone,
  role: usersTable.role,
  municipality: usersTable.municipality,
  avatarUrl: usersTable.avatarUrl,
  isActive: usersTable.isActive,
  termsVersion: usersTable.termsVersion,
  termsAcceptedAt: usersTable.termsAcceptedAt,
  privacyVersion: usersTable.privacyVersion,
  privacyAcceptedAt: usersTable.privacyAcceptedAt,
  ageConfirmedAt: usersTable.ageConfirmedAt,
  createdAt: usersTable.createdAt,
  updatedAt: usersTable.updatedAt,
};

export const APPROVAL_PROFILE_COLUMNS = {
  id: driverProfilesTable.id,
  userId: driverProfilesTable.userId,
  vehicleType: driverProfilesTable.vehicleType,
  capacity: driverProfilesTable.capacity,
  licenseNumber: driverProfilesTable.licenseNumber,
  plateNumber: driverProfilesTable.plateNumber,
  vehicleColor: driverProfilesTable.vehicleColor,
  approvalStatus: driverProfilesTable.approvalStatus,
  serviceClass: driverProfilesTable.serviceClass,
  municipality: driverProfilesTable.municipality,
  reviewReason: driverProfilesTable.reviewReason,
  reviewedBy: driverProfilesTable.reviewedBy,
  reviewedAt: driverProfilesTable.reviewedAt,
  isAvailable: driverProfilesTable.isAvailable,
  isOnShift: driverProfilesTable.isOnShift,
  currentLat: driverProfilesTable.currentLat,
  currentLon: driverProfilesTable.currentLon,
  rating: driverProfilesTable.rating,
  totalTrips: driverProfilesTable.totalTrips,
};

const DriverApprovalBody = z
  .object({
    status: z.enum(["approved", "rejected", "revoked"]),
    reason: z.string().trim().min(10).max(500).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.status !== "approved" && !body.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "A reason of at least 10 characters is required",
      });
    }
  });

/**
 * GET /api/admin/drivers/applications
 *
 * Admin review queue and history. The dashboard filters this response into
 * pending / approved / rejected / revoked views without needing to join public user
 * data and private driver-profile data in the browser.
 *
 * Part 14: a municipal admin gets only drivers of their own municipality
 * (counts included); a provincial admin gets everyone.
 */
router.get(
  "/admin/drivers/applications",
  requireAuth,
  requireAdminScope(),
  async (req, res): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    const applications = await db
      .select({
        userId: driverProfilesTable.userId,
        fullName: usersTable.fullName,
        email: usersTable.email,
        phone: usersTable.phone,
        avatarUrl: usersTable.avatarUrl,
        isActive: usersTable.isActive,
        vehicleType: driverProfilesTable.vehicleType,
        vehicleColor: driverProfilesTable.vehicleColor,
        capacity: driverProfilesTable.capacity,
        plateNumber: driverProfilesTable.plateNumber,
        licenseNumber: driverProfilesTable.licenseNumber,
        approvalStatus: driverProfilesTable.approvalStatus,
        serviceClass: driverProfilesTable.serviceClass,
        municipality: driverProfilesTable.municipality,
        reviewReason: driverProfilesTable.reviewReason,
        reviewedBy: driverProfilesTable.reviewedBy,
        reviewedAt: driverProfilesTable.reviewedAt,
        createdAt: driverProfilesTable.createdAt,
        updatedAt: driverProfilesTable.updatedAt,
      })
      .from(driverProfilesTable)
      .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
      .where(driverScopeCondition(scopedReq.adminScope, driverProfilesTable.municipality))
      .orderBy(desc(driverProfilesTable.createdAt));

    const counts = applications.reduce(
      (totals, application) => {
        if (application.approvalStatus === "pending") totals.pending += 1;
        if (application.approvalStatus === "approved") totals.approved += 1;
        if (application.approvalStatus === "rejected") totals.rejected += 1;
        if (application.approvalStatus === "revoked") totals.revoked += 1;
        return totals;
      },
      { pending: 0, approved: 0, rejected: 0, revoked: 0 },
    );

    await auditMunicipalView(scopedReq, { kind: "list", list: "applications" });
    res.json({ applications, counts });
  },
);

router.patch(
  "/admin/drivers/:id/approval",
  requireAuth,
  requireAdminScope(),
  async (req, res): Promise<void> => {
    const authReq = req as ScopedRequest;
    const scope = authReq.adminScope;
    const userId = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(userId).success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }

    const parsed = DriverApprovalBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const result = await db.transaction(async (trx) => {
      // Driver lock before the profile row lock: endDriverShift below takes
      // it too, and every other path takes the driver lock first (rule 4).
      await withDriverLock(trx, userId);
      const [profile] = await trx
        .select()
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, userId))
        .for("update");
      if (!profile) return null;
      // Scope is checked on the row read under the lock (rule 21, A13): a
      // concurrent municipality change has either committed (and is seen
      // here) or waits behind this transaction. Out of scope looks like
      // not found, so a municipal admin can't probe other towns.
      if (!canActOnDriver(scope, profile.municipality)) return null;

      if (parsed.data.status === profile.approvalStatus) {
        return { kind: "invalid" as const, message: `Driver is already ${parsed.data.status}` };
      }
      if (parsed.data.status === "rejected" && profile.approvalStatus !== "pending") {
        return {
          kind: "invalid" as const,
          message: "Only a pending application can be rejected",
        };
      }
      if (parsed.data.status === "revoked" && profile.approvalStatus !== "approved") {
        return {
          kind: "invalid" as const,
          message: "Only an approved driver can have access revoked",
        };
      }
      if (parsed.data.status === "revoked") {
        const [activeTrip] = await trx
          .select({ id: tripsTable.id })
          .from(tripsTable)
          .where(
            and(
              eq(tripsTable.driverId, userId),
              inArray(tripsTable.status, [...DRIVER_ACTIVE]),
            ),
          )
          .limit(1);
        if (activeTrip) {
          return {
            kind: "active_trip" as const,
            tripId: activeTrip.id,
          };
        }
        // An open walk-up is active work too (A13, rule 13): it is never
        // ended by a revoke, so the revoke waits for it instead.
        const [openWalkUp] = await trx
          .select({ id: walkUpTripsTable.id })
          .from(walkUpTripsTable)
          .where(
            and(
              eq(walkUpTripsTable.driverId, userId),
              inArray(walkUpTripsTable.status, [...WALK_UP_OPEN]),
            ),
          )
          .limit(1);
        if (openWalkUp) {
          return { kind: "active_walk_up" as const, walkUpId: openWalkUp.id };
        }
        // So is an e-jeep run in boarding or on route: a revoked operator
        // could no longer control it (rule 13, as C20 for the class change).
        const [activeRun] = await trx
          .select({ id: fixedLoopRunsTable.id })
          .from(fixedLoopRunsTable)
          .where(
            and(
              eq(fixedLoopRunsTable.driverId, userId),
              inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE]),
            ),
          )
          .limit(1);
        if (activeRun) {
          return { kind: "active_run" as const, runId: activeRun.id };
        }
      }

      const approved = parsed.data.status === "approved";
      const reviewedAt = new Date();
      const [updatedUser] = await trx
        .update(usersTable)
        .set({
          role: approved ? "driver" : "driver_applicant",
          updatedAt: new Date(),
        })
        .where(eq(usersTable.id, userId))
        .returning(APPROVAL_USER_COLUMNS);
      const shiftEnded = await endDriverShift(trx, userId);
      const [updatedProfile] = await trx
        .update(driverProfilesTable)
        .set({
          approvalStatus: parsed.data.status,
          reviewReason: approved ? null : parsed.data.reason,
          reviewedBy: authReq.user.id,
          reviewedAt,
          updatedAt: reviewedAt,
        })
        .where(eq(driverProfilesTable.userId, userId))
        .returning(APPROVAL_PROFILE_COLUMNS);

      if (approved && profile.approvalStatus !== "approved") {
        await trx
          .update(subscriptionsTable)
          .set({ status: "expired" })
          .where(
            and(
              eq(subscriptionsTable.userId, userId),
              eq(subscriptionsTable.status, "active"),
              lte(subscriptionsTable.expiresAt, reviewedAt),
            ),
          );
        const [subscription] = await trx
          .select({ id: subscriptionsTable.id })
          .from(subscriptionsTable)
          .where(
            and(
              eq(subscriptionsTable.userId, userId),
              eq(subscriptionsTable.status, "active"),
              gt(subscriptionsTable.expiresAt, reviewedAt),
            ),
          )
          .limit(1);
        if (!subscription) {
          const startsAt = new Date();
          const expiresAt = new Date(startsAt);
          expiresAt.setFullYear(expiresAt.getFullYear() + 1);
          await trx.insert(subscriptionsTable).values({
            userId,
            plan: "annual",
            status: "active",
            startsAt,
            expiresAt,
          });
        }
      }

      const action =
        parsed.data.status === "approved"
          ? "driver.application.approved"
          : parsed.data.status === "rejected"
            ? "driver.application.rejected"
            : "driver.access.revoked";

      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        action,
        targetUserId: userId,
        metadata: {
          previousStatus: profile.approvalStatus,
          newStatus: parsed.data.status,
          reason: parsed.data.reason ?? null,
          scope: scopeForAudit(scope),
        },
      });

      return { kind: "updated" as const, user: updatedUser!, profile: updatedProfile!, shiftEnded };
    });

    if (!result) {
      res.status(404).json({ error: "Driver application not found" });
      return;
    }
    if (result.kind === "invalid") {
      res.status(409).json({ error: result.message });
      return;
    }
    if (result.kind === "active_trip") {
      res.status(409).json({
        error: "Driver access cannot be revoked during an active trip. Resolve or cancel the trip first.",
        activeTripId: result.tripId,
      });
      return;
    }
    if (result.kind === "active_walk_up") {
      res.status(409).json({
        error: "Driver access cannot be revoked during an open walk-up trip. Wait for it to end or force-close it first.",
        activeWalkUpId: result.walkUpId,
      });
      return;
    }
    if (result.kind === "active_run") {
      res.status(409).json({
        error: "Driver access cannot be revoked during an e-jeep run in progress. Wait for the run to end first.",
        activeRunId: result.runId,
      });
      return;
    }

    // Approval changes are security-sensitive; end old sessions so the next
    // login receives a token carrying the current role as well.
    await revokeAllUserSessions(userId);
    await afterDriverShiftEnded(userId, result.shiftEnded);
    void sendPushToUser(userId, {
      title:
        parsed.data.status === "approved"
          ? "Driver application approved"
          : parsed.data.status === "rejected"
            ? "Driver application update"
            : "Driver access revoked",
      body:
        parsed.data.status === "approved"
          ? signInText(result.profile.serviceClass)
          : parsed.data.reason ?? "Open the app for details.",
      data: { type: "driver_application", status: parsed.data.status },
    });
    void sendDriverApplicationDecisionEmail(
      result.user.email,
      parsed.data.status,
      result.profile.serviceClass,
      parsed.data.reason,
    ).catch((err) => logger.warn({ err, userId }, "Driver decision email failed"));
    // The target is in scope here (out of scope was 404 above), so a municipal
    // admin may see its position too: the owner's 2026-12-17 ruling ("Allow
    // map positions") lets them see their own town's drivers on the map. The
    // re-check is defence in depth: never a position outside the scope.
    const profile = canActOnDriver(scope, result.profile.municipality)
      ? result.profile
      : { ...result.profile, currentLat: null, currentLon: null };
    res.json({ user: result.user, profile });
  },
);

/**
 * PATCH /api/admin/drivers/:id/service-class
 *
 * Admin sets which service (e-jeep, c-trike, e-trike) a driver works. Blocked
 * while the driver has an active trip or e-jeep run so neither changes class
 * mid-ride. A driver leaving e-trike loses their route. When the new class
 * belongs to the other driver app, an open shift ends (R12): the installed
 * app cannot serve it. Within one app the shift stays and availability is
 * re-checked, so the driver is never offered a ride their app cannot show.
 */
const DriverServiceClassBody = z.object({ serviceClass: z.enum(SERVICE_CLASSES) });

router.patch(
  "/admin/drivers/:id/service-class",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const userId = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(userId).success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }

    const parsed = DriverServiceClassBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const to = parsed.data.serviceClass;

    const result = await db.transaction(async (trx) => {
      // Driver lock before the profile row lock, as in approval (rule 4).
      await withDriverLock(trx, userId);
      const [profile] = await trx
        .select({ serviceClass: driverProfilesTable.serviceClass, isOnShift: driverProfilesTable.isOnShift })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, userId))
        .for("update");
      if (!profile) return { kind: "not_found" as const };

      // The deleted-account guard trigger rejects writes to a deleted user's profile.
      const [account] = await trx
        .select({ deletedAt: usersTable.deletedAt })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .limit(1);
      if (!account || account.deletedAt) return { kind: "not_found" as const };

      // Best-effort courtesy check, not a hard guarantee. Only this profile row is
      // locked; matching, decline-rematch and the sweeper deliberately do not lock
      // driver_profiles (hot paths), so a trip matched an instant before this commit
      // can keep the old class. That is acceptable: trips.vehicle_class is a snapshot
      // of the driver's class at match time and a later reclass never rewrites past
      // trips (docs/superpowers/specs/2026-12-15-passenger-trikes-ejeep-km-design.md).
      const [activeTrip] = await trx
        .select({ id: tripsTable.id })
        .from(tripsTable)
        .where(
          and(
            eq(tripsTable.driverId, userId),
            inArray(tripsTable.status, [...DRIVER_BUSY_TRIP_STATUSES]),
          ),
        )
        .limit(1);
      if (activeTrip) return { kind: "active_trip" as const };

      // Same courtesy check for an e-jeep run in progress, so the wrong-app
      // gate never appears mid-run (review B1).
      const [activeRun] = await trx
        .select({ id: fixedLoopRunsTable.id })
        .from(fixedLoopRunsTable)
        .where(
          and(
            eq(fixedLoopRunsTable.driverId, userId),
            inArray(fixedLoopRunsTable.status, [...RUN_ACTIVE]),
          ),
        )
        .limit(1);
      if (activeRun) return { kind: "active_run" as const };

      const from = profile.serviceClass as ServiceClass;
      let leftQueue = false;
      let endShift: EndShiftResult | null = null;
      if (from !== to) {
        await trx
          .update(driverProfilesTable)
          .set({ serviceClass: to, updatedAt: new Date() })
          .where(eq(driverProfilesTable.userId, userId));
        // The queue entry belongs to the old class line (and an e-jeep
        // driver could no longer leave it), so it closes with the reclass.
        leftQueue = (await closeOpenQueueEntry(trx, userId, "reclassed")) !== null;
        const unassignedRouteId = from === "etrike" ? await removeEtrikeAssignment(trx, userId) : null;
        // The driver's installed app can no longer serve the new class; this
        // also closes the e-trike duty session.
        if (profile.isOnShift && appForServiceClass(from) !== appForServiceClass(to)) {
          endShift = await endDriverShift(trx, userId);
        }
        await syncDutySession(trx, userId);
        await trx.insert(auditLogsTable).values({
          actorUserId: authReq.user.id,
          action: "driver.service_class_changed",
          targetUserId: userId,
          metadata: {
            driverId: userId,
            from,
            to,
            ...(leftQueue ? { leftQueue: true } : {}),
            ...(unassignedRouteId !== null ? { unassignedRouteId } : {}),
            ...(endShift ? { endedShift: true } : {}),
          },
        });
      }
      return { kind: "updated" as const, from, changed: from !== to, onShift: profile.isOnShift, leftQueue, endShift };
    });

    if (result.kind === "not_found") {
      res.status(404).json({ error: "Driver not found" });
      return;
    }
    if (result.kind === "active_trip") {
      res.status(409).json({ error: "Driver has an active trip" });
      return;
    }
    if (result.kind === "active_run") {
      res.status(409).json({ error: "Driver has an e-jeep run in progress" });
      return;
    }
    if (result.leftQueue) await clearQueueOutMarks([userId]);
    if (result.endShift) await afterDriverShiftEnded(userId, result.endShift);
    // Same app: re-checks eligibility, so a driver whose new class is not
    // on-demand leaves is_available and the geo index at once.
    else if (result.changed && result.onShift) await markDriverAvailable(userId);
    if (result.changed && result.from === "etrike") await clearEtrikeLiveState(userId);
    res.json({ userId, serviceClass: to });
  },
);

/**
 * GET /api/admin/drivers/live
 *
 * Admin-only fleet view: EVERY driver (not just available ones, no radius
 * filter — unlike /drivers/nearby which serves passenger matching). Includes
 * last-known position, availability, how stale the last GPS ping is, and the
 * driver's current active trip if they're mid-ride, so the dashboard map can
 * distinguish idle-available / busy-on-trip / offline at a glance.
 *
 * Part 14: this is also the Drivers page list. A municipal admin gets only
 * their own town's drivers. Since the owner's 2026-12-17 ruling ("Allow map
 * positions") that includes their live positions, so the Fleet Map works for
 * that scope; an active trip's drop-off (the passenger's position) stays
 * null for it. Shaping and the scope checks live in lib/fleet-live.ts.
 */
async function loadLiveDriverRows(scope: AdminScope): Promise<LiveDriverRow[]> {
  return db
      .select({
        userId: driverProfilesTable.userId,
        fullName: usersTable.fullName,
        phone: usersTable.phone,
        vehicleType: driverProfilesTable.vehicleType,
        capacity: driverProfilesTable.capacity,
        plateNumber: driverProfilesTable.plateNumber,
        serviceClass: driverProfilesTable.serviceClass,
        municipality: driverProfilesTable.municipality,
        isOnShift: driverProfilesTable.isOnShift,
        isAvailable: driverProfilesTable.isAvailable,
        currentLat: driverProfilesTable.currentLat,
        currentLon: driverProfilesTable.currentLon,
        lastLocationAt: driverProfilesTable.lastLocationAt,
        vehicleId: fleetVehiclesTable.id,
        vehicleLat: fleetVehiclesTable.currentLat,
        vehicleLon: fleetVehiclesTable.currentLon,
        vehicleLastLocationAt: fleetVehiclesTable.lastLocationAt,
        rating: driverProfilesTable.rating,
        totalTrips: driverProfilesTable.totalTrips,
        activeTripId: tripsTable.id,
        activeTripStatus: tripsTable.status,
        activeTripDropoff: tripsTable.dropoffAddress,
      })
      .from(driverProfilesTable)
      .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
      .leftJoin(
        vehicleDriverAssignmentsTable,
        and(
          eq(vehicleDriverAssignmentsTable.driverId, driverProfilesTable.userId),
          isNull(vehicleDriverAssignmentsTable.unassignedAt),
        ),
      )
      .leftJoin(
        fleetVehiclesTable,
        eq(fleetVehiclesTable.id, vehicleDriverAssignmentsTable.vehicleId),
      )
      .leftJoin(
        tripsTable,
        and(
          eq(tripsTable.driverId, driverProfilesTable.userId),
          inArray(tripsTable.status, [...DRIVER_ACTIVE]),
        ),
      )
      .where(
        and(
          eq(driverProfilesTable.approvalStatus, "approved"),
          eq(usersTable.role, "driver"),
          driverScopeCondition(scope, driverProfilesTable.municipality),
        ),
      );
}

router.get(
  "/admin/drivers/live",
  requireAuth,
  requireAdminScope(),
  liveDriversHandler({
    load: loadLiveDriverRows,
    audit: (req) => auditMunicipalView(req, { kind: "list", list: "live" }),
  }),
);

/**
 * GET /api/admin/drivers/:id
 *
 * Part 14 driver detail for the Drivers page: the profile, the rating
 * summary and the latest trips with the passenger's rating of the driver.
 * Passengers are never identified here. Out of scope (or not a driver
 * profile) is 404. Every open by a municipal admin is audited.
 */
export const DRIVER_DETAIL_TRIP_LIMIT = 50;

router.get(
  "/admin/drivers/:id",
  requireAuth,
  requireAdminScope(),
  async (req, res): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    const userId = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(userId).success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }
    const [driver] = await db
      .select({
        userId: driverProfilesTable.userId,
        fullName: usersTable.fullName,
        email: usersTable.email,
        phone: usersTable.phone,
        avatarUrl: usersTable.avatarUrl,
        role: usersTable.role,
        isActive: usersTable.isActive,
        vehicleType: driverProfilesTable.vehicleType,
        vehicleColor: driverProfilesTable.vehicleColor,
        capacity: driverProfilesTable.capacity,
        plateNumber: driverProfilesTable.plateNumber,
        licenseNumber: driverProfilesTable.licenseNumber,
        serviceClass: driverProfilesTable.serviceClass,
        municipality: driverProfilesTable.municipality,
        approvalStatus: driverProfilesTable.approvalStatus,
        reviewReason: driverProfilesTable.reviewReason,
        reviewedAt: driverProfilesTable.reviewedAt,
        isOnShift: driverProfilesTable.isOnShift,
        isAvailable: driverProfilesTable.isAvailable,
        rating: driverProfilesTable.rating,
        totalTrips: driverProfilesTable.totalTrips,
        createdAt: driverProfilesTable.createdAt,
      })
      .from(driverProfilesTable)
      .innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
      .where(
        and(
          eq(driverProfilesTable.userId, userId),
          // Scope in SQL; the JS check below is defence in depth.
          driverScopeCondition(scopedReq.adminScope, driverProfilesTable.municipality),
        ),
      );
    if (!driver || !canActOnDriver(scopedReq.adminScope, driver.municipality)) {
      res.status(404).json({ error: "Driver not found" });
      return;
    }

    const passengerRating = and(
      eq(tripRatingsTable.tripId, tripsTable.id),
      eq(tripRatingsTable.raterId, tripsTable.passengerId),
      eq(tripRatingsTable.rateeId, userId),
    );
    const [trips, [ratings]] = await Promise.all([
      db
        .select({
          id: tripsTable.id,
          status: tripsTable.status,
          vehicleClass: tripsTable.vehicleClass,
          fareAmount: tripsTable.fareAmount,
          distanceKm: tripsTable.distanceKm,
          travelledKm: tripsTable.travelledKm,
          createdAt: tripsTable.createdAt,
          completedAt: tripsTable.completedAt,
          cancelledAt: tripsTable.cancelledAt,
          cancelledByRole: tripsTable.cancelledByRole,
          cancelReasonCode: tripsTable.cancelReasonCode,
          rating: tripRatingsTable.rating,
          ratingComment: tripRatingsTable.comment,
          ratingTags: tripRatingsTable.tags,
        })
        .from(tripsTable)
        .leftJoin(tripRatingsTable, passengerRating)
        .where(eq(tripsTable.driverId, userId))
        .orderBy(desc(tripsTable.createdAt), desc(tripsTable.id))
        .limit(DRIVER_DETAIL_TRIP_LIMIT),
      db
        .select({
          count: sql<number>`count(*)::int`,
          average: sql<number | null>`avg(${tripRatingsTable.rating})::float8`,
        })
        .from(tripRatingsTable)
        .innerJoin(tripsTable, eq(tripsTable.id, tripRatingsTable.tripId))
        .where(
          and(
            eq(tripRatingsTable.rateeId, userId),
            eq(tripsTable.driverId, userId),
            eq(tripRatingsTable.raterId, tripsTable.passengerId),
          ),
        ),
    ]);

    await auditMunicipalView(scopedReq, { kind: "detail", driverId: userId });
    res.json({
      driver,
      ratings: { count: ratings?.count ?? 0, average: ratings?.average ?? null },
      trips,
    });
  },
);

export default router;

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  driverLocationPointsTable,
  driverProfilesTable,
  fleetVehiclesTable,
  tripShareLinksTable,
  tripsTable,
  usersTable,
  vehicleLocationPointsTable,
  type Trip,
} from "@workspace/db";
import { logger } from "./logger";
import { POSITION_VISIBLE } from "./trip-status";
import {
  SHARE_NOT_SHAREABLE_BODY,
  canShareTrip,
  hashShareToken,
  isShareLinkLive,
  isShareTokenFormat,
  newShareToken,
  publicTripView,
  shareExpiry,
  shareUrl,
  type PublicTripView,
  type SharePosition,
} from "./trip-share";
import { getTripPosition } from "../routes/tracking";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ShareFailure = { ok: false; status: number; body: { error: string; code?: string } };
export type ShareStatus = { active: boolean; expiresAt: string | null };

const NOT_FOUND: ShareFailure = { ok: false, status: 404, body: { error: "Trip not found" } };
const NOT_PASSENGER: ShareFailure = {
  ok: false,
  status: 403,
  body: { error: "Only the trip's passenger can share it.", code: "NOT_TRIP_PASSENGER" },
};

/** DB now() as a Date (rule 9: server time decides expiry). */
const dbNow = sql<string>`now()`.mapWith(tripShareLinksTable.createdAt);

async function lockPassengerTrip(tx: Tx, tripId: number, userId: string): Promise<Trip | ShareFailure> {
  const [trip] = await tx.select().from(tripsTable).where(eq(tripsTable.id, tripId)).for("update");
  if (!trip) return NOT_FOUND;
  if (trip.passengerId !== userId) return NOT_PASSENGER;
  return trip;
}

const isFailure = (value: Trip | ShareFailure): value is ShareFailure => "ok" in value && value.ok === false;

/**
 * POST /trips/:id/share (A10). One transaction: lock the trip row, check the
 * caller and the status, revoke the live link, insert the new one. Two
 * concurrent creates serialise on the trip lock, so exactly one link is live
 * (and the partial unique index `trip_share_links_one_live` backs it up).
 */
export async function createShareLink(
  tripId: number,
  userId: string,
  origin: string,
): Promise<{ ok: true; url: string; expiresAt: string } | ShareFailure> {
  return db.transaction(async (tx): Promise<{ ok: true; url: string; expiresAt: string } | ShareFailure> => {
    const trip = await lockPassengerTrip(tx, tripId, userId);
    if (isFailure(trip)) return trip;
    if (!canShareTrip(trip.status)) return { ok: false, status: 409, body: { ...SHARE_NOT_SHAREABLE_BODY } };

    const revoked = await tx
      .update(tripShareLinksTable)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(tripShareLinksTable.tripId, tripId), isNull(tripShareLinksTable.revokedAt)))
      .returning({ id: tripShareLinksTable.id });
    const { token, tokenHash } = newShareToken();
    const [link] = await tx
      .insert(tripShareLinksTable)
      .values({ tripId, createdBy: userId, tokenHash, expiresAt: sql`now() + interval '6 hours'` })
      .returning();
    const expiresAt = shareExpiry(trip, link!.createdAt);
    await tx.insert(auditLogsTable).values({
      actorUserId: userId,
      action: "trip.share_created",
      metadata: { tripId, linkId: link!.id, revokedLinkIds: revoked.map((r) => r.id), expiresAt: expiresAt.toISOString() },
    });
    return { ok: true, url: shareUrl(origin, token), expiresAt: expiresAt.toISOString() };
  });
}

/**
 * DELETE /trips/:id/share. Locks the trip like create, so a Stop that races a
 * create never leaves the new link live. Idempotent: no live link is still a
 * success, and only a real revoke is audited.
 */
export async function revokeShareLink(tripId: number, userId: string): Promise<{ ok: true; status: ShareStatus } | ShareFailure> {
  return db.transaction(async (tx): Promise<{ ok: true; status: ShareStatus } | ShareFailure> => {
    const trip = await lockPassengerTrip(tx, tripId, userId);
    if (isFailure(trip)) return trip;
    const revoked = await tx
      .update(tripShareLinksTable)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(tripShareLinksTable.tripId, tripId), isNull(tripShareLinksTable.revokedAt)))
      .returning({ id: tripShareLinksTable.id });
    for (const row of revoked) {
      await tx.insert(auditLogsTable).values({
        actorUserId: userId,
        action: "trip.share_revoked",
        metadata: { tripId, linkId: row.id },
      });
    }
    return { ok: true, status: { active: false, expiresAt: null } };
  });
}

/** GET /trips/:id/share: is a link live for this trip right now (passenger only)? */
export async function getShareStatus(tripId: number, userId: string): Promise<{ ok: true; status: ShareStatus } | ShareFailure> {
  const [row] = await db
    .select({ trip: tripsTable, link: tripShareLinksTable, now: dbNow })
    .from(tripsTable)
    .leftJoin(
      tripShareLinksTable,
      and(eq(tripShareLinksTable.tripId, tripsTable.id), isNull(tripShareLinksTable.revokedAt)),
    )
    .where(eq(tripsTable.id, tripId));
  if (!row) return NOT_FOUND;
  if (row.trip.passengerId !== userId) return NOT_PASSENGER;
  if (!row.link || !isShareLinkLive(row.link, row.trip, row.now)) {
    return { ok: true, status: { active: false, expiresAt: null } };
  }
  return { ok: true, status: { active: true, expiresAt: shareExpiry(row.trip, row.link.createdAt).toISOString() } };
}

/** A heading is shown only from a point taken within this of the shown fix. */
const HEADING_MATCH_MS = 60_000;

async function headingFor(source: string, driverId: string, vehicleId: string | null, fixAtMs: number): Promise<number | null> {
  try {
    const [point] =
      source === "iot_gps" && vehicleId
        ? await db
            .select({ heading: vehicleLocationPointsTable.headingDegrees, capturedAt: vehicleLocationPointsTable.capturedAt })
            .from(vehicleLocationPointsTable)
            .where(eq(vehicleLocationPointsTable.vehicleId, vehicleId))
            .orderBy(desc(vehicleLocationPointsTable.capturedAt))
            .limit(1)
        : await db
            .select({ heading: driverLocationPointsTable.headingDegrees, capturedAt: driverLocationPointsTable.capturedAt })
            .from(driverLocationPointsTable)
            .where(eq(driverLocationPointsTable.driverId, driverId))
            .orderBy(desc(driverLocationPointsTable.capturedAt))
            .limit(1);
    if (!point || point.heading == null) return null;
    return Math.abs(point.capturedAt.getTime() - fixAtMs) <= HEADING_MATCH_MS ? point.heading : null;
  } catch (err) {
    // The GIS history store is optional (see routes/drivers.ts); no heading then.
    logger.warn({ err }, "Share page heading lookup failed (non-fatal)");
    return null;
  }
}

/**
 * Viewer counting (A10): at most one write a minute per link, so it counts
 * viewer-minutes, not views. A conditional UPDATE, never read-then-write.
 */
async function recordView(linkId: string): Promise<void> {
  try {
    await db.execute(sql`update trip_share_links set view_count=view_count+1, last_viewed_at=now()
      where id=${linkId} and (last_viewed_at is null or last_viewed_at < now()-interval '1 minute')`);
  } catch (err) {
    logger.warn({ err }, "Share link view count update failed (non-fatal)");
  }
}

/**
 * GET /public/trip-share/:token. Null for a malformed, unknown, revoked or
 * expired token: the route answers all of them with the same 404. The lookup
 * is by the token's hash (an indexed equality), never by comparing raw tokens.
 */
export async function readPublicShare(token: unknown): Promise<PublicTripView | null> {
  if (!isShareTokenFormat(token)) return null;
  const [row] = await db
    .select({
      link: tripShareLinksTable,
      trip: tripsTable,
      passengerName: usersTable.fullName,
      now: dbNow,
    })
    .from(tripShareLinksTable)
    .innerJoin(tripsTable, eq(tripsTable.id, tripShareLinksTable.tripId))
    .innerJoin(usersTable, eq(usersTable.id, tripsTable.passengerId))
    .where(eq(tripShareLinksTable.tokenHash, hashShareToken(token)));
  if (!row || !isShareLinkLive(row.link, row.trip, row.now)) return null;
  const { trip } = row;

  let driver: { fullName: string | null; vehicleClass: string | null; plate: string | null } | null = null;
  if (trip.driverId) {
    const [found] = await db
      .select({
        fullName: usersTable.fullName,
        vehicleClass: driverProfilesTable.serviceClass,
        profilePlate: driverProfilesTable.plateNumber,
        fleetPlate: fleetVehiclesTable.plateNumber,
      })
      .from(usersTable)
      .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
      .leftJoin(fleetVehiclesTable, trip.vehicleId ? eq(fleetVehiclesTable.id, trip.vehicleId) : sql`false`)
      .where(eq(usersTable.id, trip.driverId));
    if (found) driver = { fullName: found.fullName, vehicleClass: found.vehicleClass, plate: found.fleetPlate ?? found.profilePlate };
  }

  let position: SharePosition | null = null;
  if (trip.driverId && (POSITION_VISIBLE as readonly string[]).includes(trip.status)) {
    const best = await getTripPosition(trip.driverId, trip.vehicleId);
    if (best) {
      const { location, capturedAt } = best;
      position = {
        lat: location.lat,
        lon: location.lon,
        // No stored fix time: no heading match, and the age is unknown (review M3).
        headingDegrees: capturedAt
          ? await headingFor(location.source, trip.driverId, trip.vehicleId, capturedAt.getTime())
          : null,
        capturedAt,
      };
    }
  }

  await recordView(row.link.id);
  return publicTripView(trip, driver, position, { passenger: { fullName: row.passengerName }, now: row.now });
}

/**
 * Account deletion (rule 23, C17): the user's own links, and every link on a
 * trip they rode or drove, go. A deleted link answers 404 like a revoked one.
 */
export async function deleteShareLinksForAccount(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`delete from trip_share_links where created_by=${userId} or trip_id in (select id from trips where passenger_id=${userId} or driver_id=${userId})`);
}

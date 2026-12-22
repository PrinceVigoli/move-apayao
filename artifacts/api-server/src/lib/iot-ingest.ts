import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  db,
  driverLocationPointsTable,
  fleetVehiclesTable,
  gpsDevicesTable,
  trackerAlertsTable,
  tripsTable,
  vehicleDriverAssignmentsTable,
  vehicleLocationPointsTable,
} from "@workspace/db";
import { noteEtrikePosition } from "./etrike-position";
import { getRedis, publishVehicleLocation } from "./redis";
import { logger } from "./logger";
import { powerAction, type PowerAction } from "./tracker-health";

/**
 * Shared storage for hardware tracker positions, used by the hardware-neutral
 * endpoint (POST /iot/v1/locations) and the Traccar bridge
 * (POST /iot/traccar/positions). Every valid position goes through the same
 * point storage, live vehicle update, GIS sampling and Redis publish.
 */

/** One observation in the hardware-neutral shape. */
export interface DevicePoint {
  eventId: string;
  capturedAt: Date;
  lat: number;
  lon: number;
  accuracyM?: number | null;
  speedMps?: number | null;
  headingDegrees?: number | null;
  batteryPercent?: number | null;
  signalDbm?: number | null;
}

export interface IngestDevice {
  id: string;
  externalId: string;
  vehicleId: string;
}

export interface IngestResult {
  duplicate: boolean;
  liveUpdated: boolean;
  assignedDriverId: string | null;
}

const configuredBackfillHours = Number(process.env.IOT_MAX_BACKFILL_AGE_HOURS ?? 168);
export const IOT_MAX_BACKFILL_AGE_MS =
  (Number.isFinite(configuredBackfillHours) && configuredBackfillHours > 0
    ? Math.min(configuredBackfillHours, 24 * 30)
    : 168) * 60 * 60_000;
export const IOT_MAX_FUTURE_SKEW_MS = 5 * 60_000;

export type CaptureWindow = "ok" | "future" | "too_old";

/** Whether a capture time is inside the accepted backfill window. */
export function captureWindow(capturedAt: Date, now: Date): CaptureWindow {
  if (capturedAt.getTime() > now.getTime() + IOT_MAX_FUTURE_SKEW_MS) return "future";
  if (capturedAt.getTime() < now.getTime() - IOT_MAX_BACKFILL_AGE_MS) return "too_old";
  return "ok";
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Records that the device reported (server receive time) and closes its open
 * `silent` alert. Both run in one transaction that holds the device row lock,
 * so the tracker sweeper (which locks the row with SKIP LOCKED before opening
 * `silent`) can never open a stale alert around it (race review A14 (a)).
 */
export async function markDeviceSeen(
  deviceId: string,
  telemetry: { batteryPercent?: number | null; signalDbm?: number | null },
  now: Date,
): Promise<void> {
  await db.transaction(async (trx) => {
    await touchDevice(trx, deviceId, telemetry, now);
  });
}

async function touchDevice(
  trx: Transaction,
  deviceId: string,
  telemetry: { batteryPercent?: number | null; signalDbm?: number | null },
  now: Date,
): Promise<void> {
  await trx
    .update(gpsDevicesTable)
    .set({
      lastSeenAt: now,
      lastBatteryPercent: telemetry.batteryPercent,
      lastSignalDbm: telemetry.signalDbm,
      updatedAt: now,
    })
    .where(eq(gpsDevicesTable.id, deviceId));
  await trx
    .update(trackerAlertsTable)
    .set({ endedAt: now })
    .where(
      and(
        eq(trackerAlertsTable.deviceId, deviceId),
        eq(trackerAlertsTable.kind, "silent"),
        isNull(trackerAlertsTable.endedAt),
      ),
    );
}

export interface HealthReadingResult {
  /** False when nothing was reported or a newer reading was already stored (out-of-order position). */
  applied: boolean;
  action: PowerAction;
  /** True only for the request whose insert opened a new `power_cut` alert. */
  opened: boolean;
  /** True only for the request whose update closed the open `power_cut` alert. */
  closed: boolean;
}

export interface HealthReading {
  externalVoltage: number | null;
  batteryPercent: number | null;
  fixTime: Date;
}

/**
 * Applies a tracker health reading (external voltage and/or battery). The
 * health columns move only forward by fix time (conditional UPDATE), so late,
 * buffered positions can't overwrite a newer reading or reopen/close
 * `power_cut` (A14 (b)). The stored time is `least(fixTime, now())`, so a
 * future-skewed fix can't block correct readings after it. A value missing
 * from the packet never overwrites a stored one with null. The alert uses
 * hysteresis: it opens below 9.0 V and closes at or above 9.5 V (A14 (c)).
 */
export async function recordHealthReading(
  device: IngestDevice,
  reading: HealthReading,
  now: Date,
): Promise<HealthReadingResult> {
  const voltage = reading.externalVoltage;
  const battery = reading.batteryPercent;
  if (voltage == null && battery == null) return { applied: false, action: "hold", opened: false, closed: false };
  const readingTime = sql`least(${reading.fixTime.toISOString()}::timestamptz, now())`;
  return db.transaction(async (trx) => {
    const [applied] = await trx
      .update(gpsDevicesTable)
      .set({
        // undefined leaves the column as it is.
        lastExternalVoltage: voltage ?? undefined,
        lastBatteryPercent: battery ?? undefined,
        lastPowerAt: readingTime,
        updatedAt: now,
      })
      .where(
        and(
          eq(gpsDevicesTable.id, device.id),
          eq(gpsDevicesTable.isActive, true),
          or(isNull(gpsDevicesTable.lastPowerAt), lte(gpsDevicesTable.lastPowerAt, readingTime)),
        ),
      )
      .returning({ id: gpsDevicesTable.id });
    const action = powerAction(voltage);
    if (!applied) return { applied: false, action, opened: false, closed: false };
    if (action === "open") {
      const opened = await trx
        .insert(trackerAlertsTable)
        .values({ deviceId: device.id, vehicleId: device.vehicleId, kind: "power_cut", startedAt: now })
        .onConflictDoNothing()
        .returning({ id: trackerAlertsTable.id });
      return { applied: true, action, opened: opened.length > 0, closed: false };
    }
    if (action === "close") {
      const closed = await trx
        .update(trackerAlertsTable)
        .set({ endedAt: now })
        .where(
          and(
            eq(trackerAlertsTable.deviceId, device.id),
            eq(trackerAlertsTable.kind, "power_cut"),
            isNull(trackerAlertsTable.endedAt),
          ),
        )
        .returning({ id: trackerAlertsTable.id });
      return { applied: true, action, opened: false, closed: closed.length > 0 };
    }
    return { applied: true, action, opened: false, closed: false };
  });
}

/**
 * Stores one valid position: raw vehicle point, device last-seen (closing any
 * `silent` alert), the live vehicle position (newest capture only), the
 * assigned driver's GIS stream and the Redis live publish. The caller has
 * already authenticated the device and checked the capture window.
 *
 * `deviceTelemetry: false` leaves the device's battery/signal columns alone;
 * the Traccar bridge stores those through recordHealthReading, ordered by
 * fix time. /iot/v1/locations keeps its original behaviour (the default).
 */
export async function ingestDevicePoint(
  device: IngestDevice,
  point: DevicePoint,
  now: Date,
  options: { deviceTelemetry?: boolean } = {},
): Promise<IngestResult> {
  const capturedAt = point.capturedAt;
  const headingDegrees = point.headingDegrees === 360 ? 0 : point.headingDegrees;

  const [assignment] = await db
    .select({ driverId: vehicleDriverAssignmentsTable.driverId })
    .from(vehicleDriverAssignmentsTable)
    .where(
      and(
        eq(vehicleDriverAssignmentsTable.vehicleId, device.vehicleId),
        isNull(vehicleDriverAssignmentsTable.unassignedAt),
      ),
    )
    .limit(1);

  const [stored] = await db
    .insert(vehicleLocationPointsTable)
    .values({
      vehicleId: device.vehicleId,
      deviceId: device.id,
      driverId: assignment?.driverId,
      eventId: point.eventId,
      capturedAt,
      position: { x: point.lon, y: point.lat },
      accuracyM: point.accuracyM,
      speedMps: point.speedMps,
      headingDegrees,
      batteryPercent: point.batteryPercent,
      signalDbm: point.signalDbm,
    })
    .onConflictDoNothing()
    .returning({ id: vehicleLocationPointsTable.id });

  await markDeviceSeen(
    device.id,
    options.deviceTelemetry === false
      ? {}
      : { batteryPercent: point.batteryPercent, signalDbm: point.signalDbm },
    now,
  );

  if (!stored) return { duplicate: true, liveUpdated: false, assignedDriverId: assignment?.driverId ?? null };

  // Store every valid observation, but only the newest capture may become
  // the live position. This prevents delayed cellular packets moving a car
  // backwards on the passenger map.
  const [liveVehicle] = await db
    .update(fleetVehiclesTable)
    .set({
      currentLat: point.lat,
      currentLon: point.lon,
      lastLocationAt: capturedAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(fleetVehiclesTable.id, device.vehicleId),
        eq(fleetVehiclesTable.isActive, true),
        or(isNull(fleetVehiclesTable.lastLocationAt), lte(fleetVehiclesTable.lastLocationAt, capturedAt)),
      ),
    )
    .returning({ id: fleetVehiclesTable.id });

  if (liveVehicle && assignment?.driverId) {
    const driverId = assignment.driverId;
    const [activeTrip] = await db
      .select({ id: tripsTable.id })
      .from(tripsTable)
      .where(
        and(
          eq(tripsTable.driverId, driverId),
          inArray(tripsTable.status, ["matched", "accepted", "arrived", "in_progress"]),
        ),
      )
      .limit(1);

    // Feed the existing GIS intelligence stream at a controlled sampling
    // rate while retaining all raw vehicle observations above.
    const isBufferedBackfill = capturedAt.getTime() < now.getTime() - 60_000;
    let keepGisSample = true;
    if (!isBufferedBackfill && process.env.REDIS_URL) {
      try {
        keepGisSample =
          (await getRedis().set(`gis:sample:${driverId}`, "1", "EX", 15, "NX")) === "OK";
      } catch (err) {
        logger.warn({ err, driverId }, "IoT GIS sampling throttle unavailable");
      }
    }
    if (keepGisSample) {
      await db
        .insert(driverLocationPointsTable)
        .values({
          driverId,
          tripId: activeTrip?.id,
          capturedAt,
          position: { x: point.lon, y: point.lat },
          accuracyM: point.accuracyM,
          speedMps: point.speedMps,
          headingDegrees,
          devicePointId: `${device.externalId}:${point.eventId}`,
          source: "iot_gps",
          isMocked: false,
        })
        .onConflictDoNothing();
    }
    // E-trike reached stops from the vehicle's tracker; a buffered backfill never serves waits.
    if (!isBufferedBackfill) {
      await noteEtrikePosition(driverId, { lat: point.lat, lon: point.lon, accuracyM: point.accuracyM }, capturedAt);
    }
  }

  if (liveVehicle) {
    try {
      await publishVehicleLocation(
        device.vehicleId,
        assignment?.driverId ?? null,
        point.lat,
        point.lon,
        capturedAt,
      );
    } catch (err) {
      logger.warn({ err, vehicleId: device.vehicleId, deviceId: device.id }, "IoT Redis live update failed");
    }
  }

  return { duplicate: false, liveUpdated: !!liveVehicle, assignedDriverId: assignment?.driverId ?? null };
}

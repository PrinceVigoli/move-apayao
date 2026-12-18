import { Router, type IRouter } from "express";
import { and, asc, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogsTable,
  db,
  fleetVehiclesTable,
  gpsDevicesTable,
  trackerAlertsTable,
  usersTable,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { sensitiveActionLimiter } from "../lib/rate-limit";
import { hashToken } from "../lib/tokens";
import { issueDeviceToken } from "../lib/device-auth";
import { captureWindow, ingestDevicePoint, markDeviceSeen, recordHealthReading } from "../lib/iot-ingest";
import {
  configuredTraccarSecret,
  createWarnLimiter,
  mapTraccarPosition,
  traccarSecretMatches,
} from "../lib/traccar";
import { TRACCAR_PROTOCOL, trackerStatus } from "../lib/tracker-health";
import { logger } from "../lib/logger";
import { listFleetVehicles, parseWithoutTracker } from "../lib/fleet-vehicles";

/**
 * Hardware trackers on e-trikes (Part 8):
 * - POST /iot/traccar/positions — Traccar JSON forwarding bridge;
 * - /admin/trackers and /admin/tracker-alerts — the dashboard's Trackers page.
 */
const router: IRouter = Router();
const admin = [requireAuth, requireRole("admin")] as const;

const ALERT_LIST_LIMIT = 200;

// An unregistered tracker forwards every few seconds; warn once per IMEI per 10 min.
const UNKNOWN_DEVICE_WARN_INTERVAL_MS = 10 * 60_000;
const mayWarnUnknownDevice = createWarnLimiter(UNKNOWN_DEVICE_WARN_INTERVAL_MS);

// ---------------------------------------------------------------------------
// Traccar bridge
// ---------------------------------------------------------------------------

router.post("/iot/traccar/positions", async (req, res): Promise<void> => {
  // A secret shorter than 24 characters counts as unconfigured (warned at startup).
  const secret = configuredTraccarSecret(process.env.TRACCAR_FORWARD_SECRET);
  if (!secret) {
    res.status(503).json({ error: "Traccar bridge not configured" });
    return;
  }
  if (!traccarSecretMatches(secret, req.header("x-traccar-secret") ?? undefined)) {
    res.status(401).json({ error: "Invalid Traccar forwarding secret" });
    return;
  }

  const mapped = mapTraccarPosition(req.body);
  if (mapped.kind === "error") {
    res.status(400).json({ error: mapped.error });
    return;
  }

  const [device] = await db
    .select({
      id: gpsDevicesTable.id,
      externalId: gpsDevicesTable.externalId,
      vehicleId: gpsDevicesTable.vehicleId,
      isActive: gpsDevicesTable.isActive,
      protocol: gpsDevicesTable.protocol,
    })
    .from(gpsDevicesTable)
    .where(eq(gpsDevicesTable.externalId, mapped.uniqueId))
    .limit(1);
  // 202, not 4xx, so Traccar doesn't retry the position forever. The shared
  // secret only speaks for devices registered as Traccar trackers, never for
  // devices that authenticate with their own token on /iot/v1/locations.
  if (!device?.isActive || device.protocol !== TRACCAR_PROTOCOL) {
    if (mayWarnUnknownDevice(mapped.uniqueId, Date.now())) {
      logger.warn(
        { uniqueId: mapped.uniqueId, reason: !device ? "unregistered" : !device.isActive ? "inactive" : "not_traccar" },
        "Traccar position for an unknown, inactive or non-Traccar tracker (next warning for this IMEI in 10 min)",
      );
    }
    res.status(202).json({ accepted: false, reason: "unknown_device" });
    return;
  }

  const now = new Date();
  if (captureWindow(mapped.health.fixTime, now) !== "ok") {
    // The tracker is talking, so it is not silent, but a fix time this far
    // off is not trusted for health (voltage, battery) or the location history.
    await markDeviceSeen(device.id, {}, now);
    res.status(202).json({ accepted: false, reason: "out_of_window" });
    return;
  }

  if (mapped.kind === "invalid") {
    await markDeviceSeen(device.id, {}, now);
    const power = await recordHealthReading(device, mapped.health, now);
    logPowerChange(device.id, power);
    res.status(202).json({ accepted: true, stored: false, reason: "invalid_fix" });
    return;
  }

  // Battery and voltage go through recordHealthReading (fix-time ordered,
  // never overwritten with null), not the device telemetry columns.
  const result = await ingestDevicePoint(device, mapped.point, now, { deviceTelemetry: false });
  const power = await recordHealthReading(device, mapped.health, now);
  logPowerChange(device.id, power);
  res.status(202).json({
    accepted: true,
    stored: !result.duplicate,
    duplicate: result.duplicate,
    liveUpdated: result.liveUpdated,
  });
});

function logPowerChange(deviceId: string, power: { opened: boolean; closed: boolean }): void {
  if (power.opened) logger.warn({ deviceId }, "Tracker external power cut");
  else if (power.closed) logger.info({ deviceId }, "Tracker external power restored");
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------

const alertColumns = {
  id: trackerAlertsTable.id,
  kind: trackerAlertsTable.kind,
  deviceId: trackerAlertsTable.deviceId,
  vehicleId: trackerAlertsTable.vehicleId,
  externalId: gpsDevicesTable.externalId,
  deviceLabel: gpsDevicesTable.label,
  plateNumber: fleetVehiclesTable.plateNumber,
  startedAt: trackerAlertsTable.startedAt,
  endedAt: trackerAlertsTable.endedAt,
  acknowledgedAt: trackerAlertsTable.acknowledgedAt,
  acknowledgedById: trackerAlertsTable.acknowledgedBy,
  acknowledgedByName: usersTable.fullName,
};

async function loadAlerts(where: SQL | undefined, limit = ALERT_LIST_LIMIT) {
  return db
    .select(alertColumns)
    .from(trackerAlertsTable)
    .innerJoin(gpsDevicesTable, eq(gpsDevicesTable.id, trackerAlertsTable.deviceId))
    .innerJoin(fleetVehiclesTable, eq(fleetVehiclesTable.id, trackerAlertsTable.vehicleId))
    .leftJoin(usersTable, eq(usersTable.id, trackerAlertsTable.acknowledgedBy))
    .where(where)
    .orderBy(desc(trackerAlertsTable.startedAt), desc(trackerAlertsTable.id))
    .limit(limit);
}

async function dbNow(): Promise<Date> {
  const result = await db.execute<{ now: Date | string }>(sql`select now() as now`);
  return new Date(result.rows[0]!.now);
}

async function loadTrackers(deviceId?: string) {
  const [rows, openAlerts, now] = await Promise.all([
    db
      .select({
        id: gpsDevicesTable.id,
        externalId: gpsDevicesTable.externalId,
        label: gpsDevicesTable.label,
        protocol: gpsDevicesTable.protocol,
        isActive: gpsDevicesTable.isActive,
        lastSeenAt: gpsDevicesTable.lastSeenAt,
        lastExternalVoltage: gpsDevicesTable.lastExternalVoltage,
        lastPowerAt: gpsDevicesTable.lastPowerAt,
        lastBatteryPercent: gpsDevicesTable.lastBatteryPercent,
        createdAt: gpsDevicesTable.createdAt,
        vehicleId: fleetVehiclesTable.id,
        plateNumber: fleetVehiclesTable.plateNumber,
        vehicleLabel: fleetVehiclesTable.label,
        vehicleType: fleetVehiclesTable.vehicleType,
        currentLat: fleetVehiclesTable.currentLat,
        currentLon: fleetVehiclesTable.currentLon,
        lastLocationAt: fleetVehiclesTable.lastLocationAt,
      })
      .from(gpsDevicesTable)
      .innerJoin(fleetVehiclesTable, eq(fleetVehiclesTable.id, gpsDevicesTable.vehicleId))
      .where(deviceId ? eq(gpsDevicesTable.id, deviceId) : undefined)
      .orderBy(desc(gpsDevicesTable.isActive), asc(fleetVehiclesTable.plateNumber), desc(gpsDevicesTable.createdAt)),
    loadAlerts(
      deviceId
        ? and(isNull(trackerAlertsTable.endedAt), eq(trackerAlertsTable.deviceId, deviceId))
        : isNull(trackerAlertsTable.endedAt),
      10_000,
    ),
    dbNow(),
  ]);
  const alertsByDevice = new Map<string, typeof openAlerts>();
  for (const alert of openAlerts) {
    const list = alertsByDevice.get(alert.deviceId) ?? [];
    list.push(alert);
    alertsByDevice.set(alert.deviceId, list);
  }
  return rows.map((row) => {
    const alerts = alertsByDevice.get(row.id) ?? [];
    const status = trackerStatus(row, now, alerts.some((alert) => alert.kind === "power_cut"));
    return { ...row, status, openAlerts: alerts };
  });
}

router.get("/admin/trackers", ...admin, async (_req, res): Promise<void> => {
  res.json({ trackers: await loadTrackers() });
});

router.get("/admin/fleet-vehicles", ...admin, async (req, res): Promise<void> => {
  const parsed = parseWithoutTracker(req.query.withoutTracker);
  if (!parsed.ok) {
    res.status(400).json({ error: "withoutTracker must be true or false" });
    return;
  }
  res.json({ vehicles: await listFleetVehicles(parsed.value) });
});

const AlertListQuery = z.object({ status: z.enum(["open", "all"]).default("open") });

router.get("/admin/tracker-alerts", ...admin, async (req, res): Promise<void> => {
  const parsed = AlertListQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "status must be open or all" });
    return;
  }
  const [alerts, [counts]] = await Promise.all([
    loadAlerts(parsed.data.status === "open" ? isNull(trackerAlertsTable.endedAt) : undefined),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(trackerAlertsTable)
      .where(and(isNull(trackerAlertsTable.endedAt), isNull(trackerAlertsTable.acknowledgedAt))),
  ]);
  res.json({ alerts, unacknowledgedOpenCount: counts?.count ?? 0 });
});

router.post("/admin/tracker-alerts/:id/acknowledge", ...admin, async (req, res): Promise<void> => {
  const parsedId = z.coerce.number().int().positive().max(2_147_483_647).safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid alert ID" });
    return;
  }
  const alertId = parsedId.data;
  const actor = (req as AuthenticatedRequest).user;

  // Rule 1: one conditional UPDATE decides the winner; the audit row is
  // written only by the request that won.
  const outcome = await db.transaction(async (trx) => {
    const [won] = await trx
      .update(trackerAlertsTable)
      .set({ acknowledgedBy: actor.id, acknowledgedAt: sql`now()` })
      .where(
        and(
          eq(trackerAlertsTable.id, alertId),
          isNull(trackerAlertsTable.acknowledgedAt),
          isNull(trackerAlertsTable.endedAt),
        ),
      )
      .returning({ id: trackerAlertsTable.id, deviceId: trackerAlertsTable.deviceId, kind: trackerAlertsTable.kind });
    if (won) {
      await trx.insert(auditLogsTable).values({
        actorUserId: actor.id,
        action: "tracker_alert.acknowledged",
        metadata: { alertId: won.id, deviceId: won.deviceId, kind: won.kind },
      });
      return "acknowledged" as const;
    }
    const [existing] = await trx
      .select({
        acknowledgedBy: trackerAlertsTable.acknowledgedBy,
        acknowledgedAt: trackerAlertsTable.acknowledgedAt,
        endedAt: trackerAlertsTable.endedAt,
      })
      .from(trackerAlertsTable)
      .where(eq(trackerAlertsTable.id, alertId));
    if (!existing) return "not_found" as const;
    // Same admin repeating the call: replay, even if the alert has since closed.
    if (existing.acknowledgedAt && existing.acknowledgedBy === actor.id) return "replay" as const;
    if (existing.acknowledgedAt) return "taken" as const;
    return "closed" as const;
  });

  if (outcome === "not_found") {
    res.status(404).json({ error: "Alert not found" });
    return;
  }
  if (outcome === "closed") {
    res.status(409).json({ error: "This alert has already closed." });
    return;
  }
  if (outcome === "taken") {
    res.status(409).json({ error: "Another administrator already acknowledged this alert." });
    return;
  }
  const [alert] = await loadAlerts(eq(trackerAlertsTable.id, alertId), 1);
  res.json({ alert });
});

const RegisterTrackerBody = z.object({
  vehicleId: z.string().uuid(),
  imei: z
    .string()
    .trim()
    .regex(/^\d{15}$/, "IMEI must be exactly 15 digits"),
  label: z.string().trim().min(2).max(100).optional(),
});

function pgError(err: unknown): { code?: string; constraint?: string } {
  if (typeof err !== "object" || err === null) return {};
  const value = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: value.code ?? value.cause?.code, constraint: value.constraint ?? value.cause?.constraint };
}

router.post("/admin/trackers", ...admin, sensitiveActionLimiter, async (req, res): Promise<void> => {
  const parsed = RegisterTrackerBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid tracker" });
    return;
  }
  const actor = (req as AuthenticatedRequest).user;
  const [vehicle] = await db
    .select({ id: fleetVehiclesTable.id })
    .from(fleetVehiclesTable)
    .where(and(eq(fleetVehiclesTable.id, parsed.data.vehicleId), eq(fleetVehiclesTable.isActive, true)));
  if (!vehicle) {
    res.status(404).json({ error: "Active vehicle not found" });
    return;
  }

  let deviceId: string;
  try {
    deviceId = await db.transaction(async (trx) => {
      // Traccar trackers authenticate through the bridge's shared secret.
      // The device row still needs a token hash, so it gets one for a random
      // token that is never returned or used.
      const [created] = await trx
        .insert(gpsDevicesTable)
        .values({
          externalId: parsed.data.imei,
          vehicleId: vehicle.id,
          label: parsed.data.label,
          protocol: TRACCAR_PROTOCOL,
          tokenHash: hashToken(issueDeviceToken()),
        })
        .returning({ id: gpsDevicesTable.id });
      await trx.insert(auditLogsTable).values({
        actorUserId: actor.id,
        action: "tracker.registered",
        metadata: { deviceId: created!.id, imei: parsed.data.imei, vehicleId: vehicle.id },
      });
      return created!.id;
    });
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === "23505" && constraint === "gps_devices_active_vehicle_idx") {
      res.status(409).json({ error: "This vehicle already has an active tracker." });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "A tracker with this IMEI is already registered." });
      return;
    }
    throw err;
  }

  const [tracker] = await loadTrackers(deviceId);
  res.status(201).json({ tracker });
});

export default router;

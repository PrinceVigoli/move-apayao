import { Router, type IRouter } from "express";
import { eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { tripsTable, driverProfilesTable, fleetVehiclesTable } from "@workspace/db";
import { signTrackingTicket, verifyTrackingTicket } from "../lib/tokens";
import { usersTable } from "@workspace/db";
import { openSubscriber } from "../lib/redis";
import { parseIdParam } from "../lib/http";
import { logger } from "../lib/logger";
import { canWatchTripStream } from "../lib/fleet-live";
import { passengerAssignment } from "../lib/trip-view";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";

const router: IRouter = Router();

const REDIS_URL = process.env.REDIS_URL;
const DB_POLL_INTERVAL_MS = 4000;
const HEARTBEAT_INTERVAL_MS = 25000;
const configuredIotPrimaryTtlMs = Number(process.env.IOT_PRIMARY_TTL_MS ?? 45_000);
const IOT_PRIMARY_TTL_MS = Number.isFinite(configuredIotPrimaryTtlMs)
  ? Math.min(5 * 60_000, Math.max(10_000, configuredIotPrimaryTtlMs))
  : 45_000;

/** The trip's vehicle position: fresh IoT first, then the driver's phone (the SSE payload). */
export async function getBestTripLocation(driverId: string, vehicleId: string | null) {
  return (await getTripPosition(driverId, vehicleId))?.location ?? null;
}

/**
 * The same position plus the stored fix time, which is null when the row has
 * none. The SSE stream keeps its `ts` fallback to now; the share page (Part 21,
 * review M3) uses `capturedAt` so an untimed fix shows as of unknown age,
 * never as fresh.
 */
export async function getTripPosition(driverId: string, vehicleId: string | null) {
  const [driverRows, vehicleRows] = await Promise.all([
    db
      .select({
        lat: driverProfilesTable.currentLat,
        lon: driverProfilesTable.currentLon,
        capturedAt: driverProfilesTable.lastLocationAt,
      })
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, driverId))
      .limit(1),
    vehicleId
      ? db
          .select({
            lat: fleetVehiclesTable.currentLat,
            lon: fleetVehiclesTable.currentLon,
            capturedAt: fleetVehiclesTable.lastLocationAt,
          })
          .from(fleetVehiclesTable)
          .where(eq(fleetVehiclesTable.id, vehicleId))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const [phone] = driverRows;
  const [vehicle] = vehicleRows;
  const vehicleTs = vehicle?.capturedAt?.getTime() ?? 0;
  const iotIsFresh =
    vehicle?.lat != null &&
    vehicle?.lon != null &&
    vehicleTs > Date.now() - IOT_PRIMARY_TTL_MS;

  if (iotIsFresh) {
    return {
      location: {
        driverId,
        vehicleId,
        lat: vehicle.lat!,
        lon: vehicle.lon!,
        ts: vehicleTs,
        source: "iot_gps" as const,
      },
      capturedAt: vehicle.capturedAt,
    };
  }
  if (phone?.lat != null && phone?.lon != null) {
    return {
      location: {
        driverId,
        vehicleId,
        lat: phone.lat,
        lon: phone.lon,
        ts: phone.capturedAt?.getTime() ?? Date.now(),
        source: "smartphone_gps" as const,
      },
      capturedAt: phone.capturedAt,
    };
  }
  if (vehicle?.lat != null && vehicle?.lon != null) {
    return {
      location: {
        driverId,
        vehicleId,
        lat: vehicle.lat,
        lon: vehicle.lon,
        ts: vehicleTs || Date.now(),
        source: "iot_gps" as const,
        stale: true,
      },
      capturedAt: vehicle.capturedAt,
    };
  }
  return null;
}

router.post("/trips/:id/track/ticket", requireAuth, async (req, res): Promise<void> => {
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
  // A municipal admin is refused even for their own town's driver: the
  // stream follows a passenger's ride (lib/fleet-live.ts).
  if (!canWatchTripStream(authReq.user, trip)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  res.json({ ticket:await signTrackingTicket(authReq.user.id, tripId), expiresIn: 120 });
});

/**
 * GET /api/trips/:id/track/stream?ticket=<short-lived-ticket>
 *
 * Server-Sent Events stream of the assigned vehicle/driver position for a trip.
 *
 * Auth: the browser/native EventSource API can't attach an Authorization
 * header, so an authenticated endpoint first exchanges the access token for
 * a two-minute, trip-scoped ticket. The long-lived access token never appears
 * in a URL, proxy log, or browser history.
 *
 * Transport: Redis streams both vehicle IoT and driver smartphone updates.
 * Fresh vehicle IoT is preferred and the phone remains a fallback. When Redis
 * is absent, the same source selection is made from Postgres, so the feature
 * still works — just with slightly higher latency.
 *
 * Events emitted:
 *   event: location  data: { driverId, vehicleId, lat, lon, ts, source }
 *   event: status    data: { status }              (when the trip state changes)
 *   event: ping      data: {}                       (heartbeat / keep-alive)
 *   event: end       data: { reason }               (stream closing)
 *
 * While an offer is out the passenger's stream says `requested` and holds no
 * position: they never follow a driver who was only asked (lib/trip-view.ts).
 * Once the ride is over they get its status and the end, and no position.
 */
router.get("/trips/:id/track/stream", async (req, res): Promise<void> => {
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) {
    res.status(400).json({ error: "Invalid trip ID" });
    return;
  }

  const ticket = String(req.query.ticket ?? "");
  if (!ticket) {
    res.status(401).json({ error: "Missing tracking ticket" });
    return;
  }

  // The close handler exists before the first await: a client that leaves
  // while the ticket or trip is being checked must not leave the heartbeat,
  // the DB poll or a Redis connection running (Task 66 review I1).
  let clientGone = false;
  let teardown: () => void = () => {};
  res.on("close", () => {
    clientGone = true;
    teardown();
  });
  const gone = () => clientGone || res.destroyed || req.socket.destroyed;

  // --- Authenticate ---------------------------------------------------------
  let userId: string;
  let role: string;
  try {
    const claims = await verifyTrackingTicket(ticket);
    if (claims.tripId !== tripId) throw new Error("Ticket is for another trip");
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, claims.userId));
    if (gone()) return;
    if (!user || !user.isActive) {
      res.status(401).json({ error: "User not found or inactive" });
      return;
    }
    userId = user.id;
    role = user.role;
  } catch {
    if (gone()) return;
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // --- Authorize against this trip -----------------------------------------
  const [trip] = await db.select().from(tripsTable).where(eq(tripsTable.id, tripId));
  if (gone()) return;
  if (!trip) {
    res.status(404).json({ error: "Trip not found" });
    return;
  }
  if (!canWatchTripStream({ id: userId, role }, trip)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const isPassenger = trip.passengerId === userId;
  const shown = (row: Parameters<typeof passengerAssignment>[0]) => (isPassenger ? passengerAssignment(row) : row);
  const opened = shown(trip);
  let currentDriverId = opened.driverId;
  let currentVehicleId = opened.vehicleId;
  let lastStatus = opened.status;
  let lastIotAtMs = 0;

  // --- Open the SSE stream --------------------------------------------------
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  // Flush headers immediately so the client's onopen fires.
  res.write(": connected\n\n");

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // If there's nobody to follow yet (trip still 'requested'), tell the client
  // and keep the connection open — they'll get a status event once matched, and
  // can re-open to pick up the driver channel. A finished ride ends below.
  if (!currentDriverId) {
    send("status", { status: opened.status });
  } else {
    // Emit the last known position right away so the map isn't empty while we
    // wait for the first live update.
    const location = await getBestTripLocation(currentDriverId, currentVehicleId);
    if (location) {
      if (location.source === "iot_gps") lastIotAtMs = location.ts;
      send("location", location);
    }
  }
  if (gone()) return;

  // --- Heartbeat ------------------------------------------------------------
  const heartbeat = setInterval(() => {
    send("ping", {});
  }, HEARTBEAT_INTERVAL_MS);

  // --- Live source: Redis pub/sub, or DB polling fallback -------------------
  let redisSub: ReturnType<typeof openSubscriber> | null = null;
  let subscribedChannels: string[] = [];
  let pollTimer: NodeJS.Timeout | null = null;
  let closed = false;
  let polling = false;
  let lastLat: number | null = null;
  let lastLon: number | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    if (pollTimer) clearInterval(pollTimer);
    if (redisSub) {
      redisSub.removeListener("message", onMessage);
      const disconnect = subscribedChannels.length > 0
        ? redisSub.unsubscribe(...subscribedChannels)
        : Promise.resolve();
      disconnect
        .catch(() => {})
        .finally(() => redisSub?.disconnect());
    }
  };

  function onMessage(channel: string, message: string) {
    if (closed) return;
    if (!subscribedChannels.includes(channel)) return;
    try {
      const payload = JSON.parse(message) as {
        lat?: number;
        lon?: number;
        ts?: number;
      };
      if (typeof payload.lat !== "number" || typeof payload.lon !== "number") return;

      const isIot = channel.startsWith("vehicle:location:");
      if (isIot) {
        // Freshness here means the server just received an IoT event. Keep the
        // original capture timestamp in the payload for the passenger UI.
        lastIotAtMs = Date.now();
      } else if (Date.now() - lastIotAtMs <= IOT_PRIMARY_TTL_MS) {
        return;
      }

      lastLat = payload.lat;
      lastLon = payload.lon;
      send("location", {
        ...payload,
        driverId: currentDriverId,
        vehicleId: currentVehicleId,
        source: isIot ? "iot_gps" : "smartphone_gps",
      });
    } catch (err) {
      logger.warn({ err }, "Bad location payload on SSE");
    }
  }

  async function switchRedisSources(
    driverId: string | null,
    vehicleId: string | null,
  ): Promise<void> {
    if (!REDIS_URL || closed) return;
    try {
      if (!redisSub) {
        // Each stream gets a dedicated subscriber. Unsubscribing one client
        // must never silence another passenger watching the same driver.
        redisSub = openSubscriber(() => subscribedChannels);
        redisSub.on("message", onMessage);
      }
      // onMessage reads this list: from here on nothing of the driver before
      // is sent, also not what comes in while Redis is being told.
      const before = subscribedChannels;
      subscribedChannels = [
        ...(driverId ? [`driver:location:${driverId}`] : []),
        ...(vehicleId ? [`vehicle:location:${vehicleId}`] : []),
      ];
      if (before.length > 0) await redisSub.unsubscribe(...before);
      if (subscribedChannels.length > 0) {
        await redisSub.subscribe(...subscribedChannels);
      }
    } catch (err) {
      logger.warn({ err }, "SSE Redis subscribe failed; using DB poll");
      redisSub?.removeListener("message", onMessage);
      redisSub?.disconnect();
      redisSub = null;
      subscribedChannels = [];
    }
  }

  /** The stored position, once; nothing when a live one already came in. */
  async function sendStoredLocation(): Promise<void> {
    if (!currentDriverId) return;
    const location = await getBestTripLocation(currentDriverId, currentVehicleId);
    if (!location || closed || lastLat !== null) return;
    if (location.source === "iot_gps") lastIotAtMs = location.ts;
    lastLat = location.lat;
    lastLon = location.lon;
    send("location", location);
  }

  teardown = cleanup;
  await switchRedisSources(currentDriverId, currentVehicleId);
  if (gone()) {
    // Left during the subscribe: drop the heartbeat and the subscriber.
    cleanup();
    return;
  }

  // Always poll assignment and status. A stream may be opened while a trip is
  // still requested, and an offered driver may decline or time out later.
  // Redis supplies low-latency coordinates; PostgreSQL remains the authority
  // for which driver the passenger is allowed to track.
  pollTimer = setInterval(async () => {
    if (closed || polling) return;
    polling = true;
    try {
      const [row] = await db
        .select({
          status: tripsTable.status,
          passengerId: tripsTable.passengerId,
          acceptedAt: tripsTable.acceptedAt,
          driverId: tripsTable.driverId,
          vehicleId: tripsTable.vehicleId,
          viewerActive: sql<boolean>`exists (select 1 from users where id = ${userId} and is_active)`,
        })
        .from(tripsTable)
        .where(eq(tripsTable.id, tripId));

      if (closed) return;
      if (!row) {
        send("end", { reason: "trip_not_found" });
        cleanup();
        res.end();
        return;
      }
      // A driver who declined, or whose offer ran out, must not go on to the
      // next driver's channel: checked again each time, as the trip chat does.
      if (!canWatchTripStream({ id: userId, role }, row)) {
        send("end", { reason: "reassigned" });
        cleanup();
        res.end();
        return;
      }
      // The ticket was checked when the stream was opened, and an office account
      // can be switched off after that. The people of the ride keep their stream.
      if (!row.viewerActive && !isPassenger && row.driverId !== userId) {
        send("end", { reason: "signed_out" });
        cleanup();
        res.end();
        return;
      }
      const current = shown(row);

      let firstDriver = false;
      if (
        current.driverId !== currentDriverId ||
        current.vehicleId !== currentVehicleId
      ) {
        firstDriver = currentDriverId === null && current.driverId !== null;
        currentDriverId = current.driverId;
        currentVehicleId = current.vehicleId;
        lastIotAtMs = 0;
        lastLat = null;
        lastLon = null;
        await switchRedisSources(currentDriverId, currentVehicleId);
        if (closed) return;
      }

      if (current.status !== lastStatus) {
        lastStatus = current.status;
        send("status", { status: current.status });
      }

      if (["completed", "cancelled"].includes(current.status)) {
        send("end", { reason: current.status });
        cleanup();
        res.end();
        return;
      }

      if (currentDriverId && !redisSub) {
        try {
          const location = await getBestTripLocation(currentDriverId, currentVehicleId);
          if (location) {
            if (location.lat !== lastLat || location.lon !== lastLon) {
              lastLat = location.lat;
              lastLon = location.lon;
              if (location.source === "iot_gps") lastIotAtMs = location.ts;
              send("location", location);
            }
          }
        } catch (err) {
          logger.warn({ err }, "SSE location DB poll failed");
        }
      } else if (isPassenger && firstDriver) {
        // A driver just accepted: the passenger's map must not stay empty until
        // the driver next moves. After the status, so no app drops it.
        await sendStoredLocation().catch((err) => logger.warn({ err }, "SSE first location failed"));
      }
    } catch (err) {
      logger.warn({ err }, "SSE DB poll failed");
    } finally {
      polling = false;
    }
  }, DB_POLL_INTERVAL_MS);

  // --- Teardown on client disconnect ---------------------------------------
  req.on("close", () => {
    cleanup();
  });
});

export default router;

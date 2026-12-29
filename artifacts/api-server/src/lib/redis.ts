import Redis from "ioredis";
import { logger } from "./logger";

const REDIS_URL = process.env.REDIS_URL;

let _redis: Redis | null = null;
let _redisPub: Redis | null = null;
let _redisSub: Redis | null = null;

function createClient(): Redis {
  if (!REDIS_URL) {
    logger.warn("REDIS_URL not set — Redis features will be unavailable");
    // Return a no-op proxy so the app starts without Redis configured
    return new Proxy({} as Redis, {
      get: () => async () => null,
    });
  }
  const client = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 3 });
  client.on("error", (err) => logger.error({ err }, "Redis error"));
  client.on("connect", () => logger.info("Redis connected"));
  return client;
}

export function getRedis(): Redis {
  if (!_redis) _redis = createClient();
  return _redis;
}

// Separate clients for pub/sub (they can't do other commands while subscribed)
export function getRedisPub(): Redis {
  if (!_redisPub) _redisPub = createClient();
  return _redisPub;
}

export function getRedisSub(): Redis {
  if (!_redisSub) _redisSub = createClient();
  return _redisSub;
}

/**
 * A subscriber of its own for one open stream. It asks for its channels each
 * time Redis is back. The library does that only for channels that Redis had
 * confirmed: not when Redis goes away again in the moment in which it came
 * back. The stream would stay open then and never hear anything again.
 */
export function openSubscriber(channels: () => string[]): Redis {
  const sub = getRedisSub().duplicate();
  sub.on("ready", () => {
    const names = channels();
    // Away again: then there is a next "ready".
    if (names.length > 0) void sub.subscribe(...names).catch(() => {});
  });
  return sub;
}

// Redis Geo key for live driver positions
export const DRIVER_GEO_KEY = "driver:geo";
// Redis Geo key for loop vehicles
export const LOOP_GEO_KEY = "loop_vehicle:geo";

// Publish driver location update to a channel
export async function publishDriverLocation(
  driverId: string,
  lat: number,
  lon: number,
): Promise<void> {
  const pub = getRedisPub();
  await pub.publish(
    `driver:location:${driverId}`,
    JSON.stringify({ driverId, lat, lon, ts: Date.now(), source: "smartphone_gps" }),
  );
}

/** Publish a physical vehicle tracker fix without adding it to dispatch geo. */
export async function publishVehicleLocation(
  vehicleId: string,
  driverId: string | null,
  lat: number,
  lon: number,
  capturedAt: Date,
): Promise<void> {
  const pub = getRedisPub();
  await pub.publish(
    `vehicle:location:${vehicleId}`,
    JSON.stringify({
      vehicleId,
      driverId,
      lat,
      lon,
      ts: capturedAt.getTime(),
      source: "iot_gps",
    }),
  );
}

// Update driver position in Redis Geo index
export async function updateDriverGeo(driverId: string, lat: number, lon: number): Promise<void> {
  const redis = getRedis();
  await redis.geoadd(DRIVER_GEO_KEY, lon, lat, driverId);
}

// Find nearest available drivers within radiusKm
export async function findNearestDrivers(
  lat: number,
  lon: number,
  radiusKm = 5,
  count = 10,
): Promise<Array<{ driverId: string; distanceKm: number }>> {
  const redis = getRedis();
  const results = await redis.georadius(
    DRIVER_GEO_KEY,
    lon,
    lat,
    radiusKm,
    "km",
    "ASC",
    "COUNT",
    count,
    "WITHCOORD",
    "WITHDIST",
  );
  if (!results || !Array.isArray(results)) return [];

  return (results as Array<[string, string, [string, string]]>).map(
    ([driverId, distStr]) => ({
      driverId,
      distanceKm: parseFloat(distStr),
    }),
  );
}

// Remove driver from Geo index (when going offline)
export async function removeDriverGeo(driverId: string): Promise<void> {
  const redis = getRedis();
  await redis.zrem(DRIVER_GEO_KEY, driverId);
}

/**
 * Atomically attempts to claim a single driver (removes them from the geo
 * set). Returns true if this call was the one that removed them — false if
 * they'd already been claimed or removed by someone else. Used by the
 * capacity-aware matcher in lib/matching.ts, which needs to check a driver's
 * vehicle capacity (a Postgres read) before deciding whether to claim them,
 * so it can't reuse the all-in-one claimNearestAvailableDriver below.
 */
export async function claimDriver(driverId: string): Promise<boolean> {
  const redis = getRedis();
  const removed = await redis.zrem(DRIVER_GEO_KEY, driverId);
  return removed === 1;
}

/**
 * Atomically claim the nearest available driver for a trip.
 *
 * `findNearestDrivers` is a read — two concurrent callers (two passengers
 * requesting at nearly the same instant) can both read back the same
 * driver and both proceed to match them. This function closes that race:
 * ZREM on a sorted set is atomic and returns 1 only to the single caller
 * that actually removed the member, 0 to everyone else. So "did I remove
 * them" doubles as "did I win the claim" — at most one caller can ever get
 * a 1 for a given driver, even under concurrent requests.
 *
 * Walks candidates nearest-first and returns the first one successfully
 * claimed, or null if none of the top candidates could be claimed (all
 * taken concurrently, or none online within radiusKm).
 */
export async function claimNearestAvailableDriver(
  lat: number,
  lon: number,
  radiusKm = 10,
  excludeDriverId?: string,
): Promise<string | null> {
  const redis = getRedis();
  const candidates = await findNearestDrivers(lat, lon, radiusKm, 10);

  for (const { driverId } of candidates) {
    if (driverId === excludeDriverId) continue;
    const removed = await redis.zrem(DRIVER_GEO_KEY, driverId);
    if (removed === 1) return driverId;
    // removed === 0: someone else claimed (or removed) them between our
    // read and this write — move on to the next-nearest candidate.
  }

  return null;
}

// Publish trip status update
export async function publishTripUpdate(tripId: number, payload: object): Promise<void> {
  const pub = getRedisPub();
  await pub.publish(`trip:updates:${tripId}`, JSON.stringify(payload));
}

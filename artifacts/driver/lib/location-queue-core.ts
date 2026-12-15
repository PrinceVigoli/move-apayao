/**
 * Pure helpers for the offline location queue. No React Native or storage
 * imports, so they run under node:test.
 */

export const QUEUE_KEY = "moveapayao.locationQueue";
export const MAX_QUEUED_POINTS = 6000;
export const FLUSH_CHUNK_SIZE = 200;

/** Same shape the batch endpoint takes (capturedAt and devicePointId required). */
export interface QueuedPoint {
  lat: number;
  lon: number;
  capturedAt: string;
  devicePointId: string;
  accuracyM?: number | null;
  speedMps?: number | null;
  headingDegrees?: number | null;
  isMocked?: boolean;
}

/** The fields of an expo-location LocationObject that the queue needs. */
export interface RawLocation {
  timestamp: number;
  mocked?: boolean;
  coords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
    speed?: number | null;
    heading?: number | null;
  };
}

function inRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

/** Optional readings the server rejects (e.g. speed -1 on Android) become null instead of poisoning a batch. */
function optionalReading(v: unknown, min: number, max: number): number | null {
  return inRange(v, min, max) ? v : null;
}

/**
 * Builds a queue point from a device location. Returns null when the fix can
 * never be accepted by the server (bad lat/lon or timestamp), because one
 * malformed point makes the server reject its whole 200-point batch.
 */
export function toQueuePoint(loc: RawLocation): QueuedPoint | null {
  const { latitude, longitude } = loc.coords;
  if (!inRange(latitude, -90, 90) || !inRange(longitude, -180, 180)) return null;
  if (typeof loc.timestamp !== "number" || !Number.isFinite(loc.timestamp)) return null;
  const captured = new Date(loc.timestamp);
  if (Number.isNaN(captured.getTime())) return null;
  return {
    lat: latitude,
    lon: longitude,
    capturedAt: captured.toISOString(),
    devicePointId: `${Math.round(loc.timestamp)}:${latitude.toFixed(6)}:${longitude.toFixed(6)}`,
    accuracyM: optionalReading(loc.coords.accuracy, 0, 10_000),
    speedMps: optionalReading(loc.coords.speed, 0, 100),
    headingDegrees: optionalReading(loc.coords.heading, 0, 360),
    isMocked: loc.mocked ?? false,
  };
}

/** True when a stored value is safe to send (guards against a corrupt AsyncStorage blob). */
export function isValidQueuePoint(p: unknown): p is QueuedPoint {
  if (!p || typeof p !== "object") return false;
  const q = p as Partial<QueuedPoint>;
  return (
    inRange(q.lat, -90, 90) &&
    inRange(q.lon, -180, 180) &&
    typeof q.capturedAt === "string" &&
    !Number.isNaN(Date.parse(q.capturedAt)) &&
    typeof q.devicePointId === "string" &&
    q.devicePointId.length >= 8 &&
    q.devicePointId.length <= 160
  );
}

/** Parses the stored JSON, dropping anything unusable. Never throws. */
export function parseQueue(raw: string | null): QueuedPoint[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isValidQueuePoint) : [];
  } catch {
    return [];
  }
}

/** Appends points and keeps only the newest `max`, dropping the oldest first. */
export function appendCapped(
  queue: QueuedPoint[],
  points: QueuedPoint[],
  max: number = MAX_QUEUED_POINTS,
): QueuedPoint[] {
  const merged = queue.concat(points);
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

/** What a flush does with the chunk it just tried to send. */
export type ChunkOutcome = "sent" | "drop" | "keep-stop";

export function outcomeForStatus(status: number): ChunkOutcome {
  if (status >= 200 && status < 300) return "sent";
  // A 400 rejects the whole batch; retrying the same bytes can never succeed.
  if (status === 400) return "drop";
  // 401/403 (signed out / wrong app), 429, 5xx and anything else: try later.
  return "keep-stop";
}

/** Removes the given points (by devicePointId) from a queue, keeping order. */
export function removePoints(queue: QueuedPoint[], sent: QueuedPoint[]): QueuedPoint[] {
  const ids = new Set(sent.map((p) => p.devicePointId));
  return queue.filter((p) => !ids.has(p.devicePointId));
}

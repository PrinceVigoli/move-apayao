/**
 * Pure helpers for the offline location queue. No React Native or storage
 * imports, so they run under node:test.
 */

export const QUEUE_KEY = "moveapayao.locationQueue";
/** Set by an involuntary sign-out (session.ts); cleared by the next sign-in. */
export const SESSION_ENDED_KEY = "moveapayao.sessionEndedAt";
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

/** What is stored under QUEUE_KEY: the points plus the user who captured them. */
export interface QueueEnvelope {
  ownerId: string;
  points: QueuedPoint[];
}

/**
 * Parses the stored JSON, dropping anything unusable. Never throws. A queue
 * with no owner (a bare array, or an envelope without ownerId) is rejected:
 * nobody can be shown to own those points, so they are never uploaded.
 */
export function parseEnvelope(raw: string | null): QueueEnvelope | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QueueEnvelope> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (typeof parsed.ownerId !== "string" || !parsed.ownerId) return null;
    if (!Array.isArray(parsed.points)) return null;
    return { ownerId: parsed.ownerId, points: parsed.points.filter(isValidQueuePoint) };
  } catch {
    return null;
  }
}

/** Reads the `sub` claim of a JWT without verifying it (the server already did). */
export function jwtSubject(token: string | null | undefined): string | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const sub = (JSON.parse(globalThis.atob(padded)) as { sub?: unknown }).sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}

/** Minimal AsyncStorage surface, so the store can be tested with a fake. */
export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * The queue's stateful half. All reads and writes run one at a time, and the
 * owner is read INSIDE that lock, so a clear (sign-out) can never be undone by
 * an enqueue that started earlier: whichever runs second sees the other's result.
 */
export function createQueueStore(
  storage: KeyValueStorage,
  getOwnerId: () => Promise<string | null>,
) {
  let lock: Promise<unknown> = Promise.resolve();
  function locked<T>(work: () => Promise<T>): Promise<T> {
    const run = lock.then(work, work);
    lock = run.catch(() => undefined);
    return run;
  }

  /**
   * Points of the signed-in user; anyone else's (or untagged) points are
   * discarded, and so is anything captured after an involuntary sign-out.
   */
  async function readOwn(owner: string): Promise<QueuedPoint[]> {
    const env = parseEnvelope(await storage.getItem(QUEUE_KEY));
    if (env && env.ownerId === owner) {
      const kept = capturedBefore(env.points, await storage.getItem(SESSION_ENDED_KEY));
      // Prune for good, so they do not come back after the next sign-in.
      if (kept.length < env.points.length) await write(owner, kept);
      return kept;
    }
    await storage.removeItem(QUEUE_KEY);
    return [];
  }

  async function write(owner: string, points: QueuedPoint[]): Promise<void> {
    if (points.length === 0) await storage.removeItem(QUEUE_KEY);
    else await storage.setItem(QUEUE_KEY, JSON.stringify({ ownerId: owner, points }));
  }

  return {
    /**
     * Appends (capped). With nobody signed in the points are dropped, not
     * stored; after an involuntary sign-out, points captured later are too.
     */
    enqueue: (points: QueuedPoint[]) =>
      locked(async () => {
        const owner = await getOwnerId();
        if (!owner) return;
        const fresh = capturedBefore(points, await storage.getItem(SESSION_ENDED_KEY));
        if (fresh.length === 0) return;
        await write(owner, appendCapped(await readOwn(owner), fresh));
      }),
    /** The owner and their oldest `size` points, or null when nobody is signed in. */
    peek: (size: number) =>
      locked(async () => {
        const owner = await getOwnerId();
        if (!owner) return null;
        return { owner, chunk: (await readOwn(owner)).slice(0, size) };
      }),
    /** Removes uploaded points, only if the queue still belongs to `owner`. */
    remove: (owner: string, sent: QueuedPoint[]) =>
      locked(async () => {
        const env = parseEnvelope(await storage.getItem(QUEUE_KEY));
        if (!env || env.ownerId !== owner) return;
        await write(owner, removePoints(env.points, sent));
      }),
    size: () =>
      locked(async () => {
        const owner = await getOwnerId();
        return owner ? (await readOwn(owner)).length : 0;
      }),
    clear: () => locked(() => storage.removeItem(QUEUE_KEY)),
  };
}

/**
 * The points captured at or before `endedAt` (an involuntary sign-out). With
 * no end recorded, or an unreadable one, every point is kept.
 */
export function capturedBefore(points: QueuedPoint[], endedAt: string | null): QueuedPoint[] {
  const end = endedAt ? Date.parse(endedAt) : Number.NaN;
  if (Number.isNaN(end)) return points;
  return points.filter((p) => Date.parse(p.capturedAt) <= end);
}

/**
 * Appends points and keeps only the newest `max`, dropping the oldest first.
 * A point that is in the queue is not added again: while a task run lasts
 * longer than 5 s, Android hands its points over once more with every new one,
 * and those copies pushed the oldest of the trail out.
 */
export function appendCapped(
  queue: QueuedPoint[],
  points: QueuedPoint[],
  max: number = MAX_QUEUED_POINTS,
): QueuedPoint[] {
  const known = new Set(queue.map((p) => p.devicePointId));
  const merged = [...queue];
  for (const point of points) {
    if (known.has(point.devicePointId)) continue;
    known.add(point.devicePointId);
    merged.push(point);
  }
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

/**
 * The POST /drivers/locations/batch body. `sentAt` is the device clock at send
 * (race review C5): the server measures the phone's clock skew from it and
 * corrects every `capturedAt`, so a phone set minutes fast no longer has its
 * points discarded as "in the future" (and then deleted here after the 200).
 */
export function batchBody(points: QueuedPoint[], now: Date = new Date()): { points: QueuedPoint[]; sentAt: string } {
  return { points, sentAt: now.toISOString() };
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

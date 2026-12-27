import { z } from "zod";
import { etaToSpot, loopLine, spotsOnLoop, vehicleEtas, type EtrikeProgress, type EtrikeStopPoint, type EtrikeVehicle, type EtrikeWaitView } from "./etrike";
import { loadLiveEtrikeDrivers } from "./etrike-routes-db";
import { logger } from "./logger";
import { getRedis } from "./redis";

/**
 * Each e-trike driver's live state on their route (spec §5.4): the last stop
 * reached (progress) and the Full flag. Both live in Redis for 12 hours and
 * are cleared when the shift ends or the driver is unassigned, so a new duty
 * starts "starting soon" and not Full. Tests swap in the memory store.
 */

export const ETRIKE_LIVE_TTL_SECONDS = 12 * 60 * 60;

export interface EtrikeLiveStore {
  getProgress(driverId: string): Promise<EtrikeProgress | null>;
  setProgress(driverId: string, p: EtrikeProgress): Promise<void>;
  getFull(driverId: string): Promise<boolean>;
  setFull(driverId: string, full: boolean): Promise<void>;
  clear(driverId: string): Promise<void>;
}

const progressKey = (driverId: string) => `etrike:progress:${driverId}`;
const fullKey = (driverId: string) => `etrike:full:${driverId}`;

const StoredProgress = z.object({
  routeId: z.number().int(),
  stopsVersion: z.number().int(),
  lastStopId: z.number().int().nullable(),
  lastStopAtMs: z.number().nullable(),
  unsure: z.literal(true).optional(),
  startedAt: z.object({ lat: z.number(), lon: z.number(), nearMs: z.number(), atMs: z.number() }).optional(),
  seen: z.object({ lat: z.number(), lon: z.number(), atMs: z.number() }).optional(),
  wasFull: z.literal(true).optional(),
  newestAtMs: z.number().optional(),
  wayBack: z.object({
    leftM: z.object({ least: z.number(), most: z.number(), past: z.literal(true).optional() }).optional(),
    nearestM: z.number().optional(),
    turned: z.literal(true).optional(),
    pastThem: z.literal(true).optional(),
    atLast: z.literal(true).optional(),
    away: z.literal(true).optional(),
  }).optional(),
  openWay: z.object({
    lastStopId: z.number().int(),
    lastStopAtMs: z.number(),
    leftM: z.object({ least: z.number(), most: z.number(), shared: z.literal(true).optional() }).optional(),
    farthestM: z.number().optional(),
    farthest: z.object({ lat: z.number(), lon: z.number(), atMs: z.number(), leftM: z.number(), over: z.literal(true).optional() }).optional(),
    wasFull: z.literal(true).optional(),
    fromM: z.number().optional(),
  }).optional(),
});

/** A stored progress value, or null when it is missing or not one (a hand-edited key, an older shape). */
export function parseProgress(raw: string | null): EtrikeProgress | null {
  if (raw === null) return null;
  try {
    const parsed = StoredProgress.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Keys `etrike:progress:<driverId>` (JSON) and `etrike:full:<driverId>` ("1", absent when not Full), each EX 12 h. */
export function redisEtrikeLiveStore(): EtrikeLiveStore {
  return {
    async getProgress(driverId) {
      return parseProgress(await getRedis().get(progressKey(driverId)));
    },
    async setProgress(driverId, p) {
      await getRedis().set(progressKey(driverId), JSON.stringify(p), "EX", ETRIKE_LIVE_TTL_SECONDS);
    },
    async getFull(driverId) {
      return (await getRedis().get(fullKey(driverId))) === "1";
    },
    async setFull(driverId, full) {
      if (full) await getRedis().set(fullKey(driverId), "1", "EX", ETRIKE_LIVE_TTL_SECONDS);
      else await getRedis().del(fullKey(driverId));
    },
    async clear(driverId) {
      await getRedis().del(progressKey(driverId), fullKey(driverId));
    },
  };
}

/** The same contract in process memory (tests); no expiry. */
export function memoryEtrikeLiveStore(): EtrikeLiveStore {
  const progress = new Map<string, EtrikeProgress>();
  const full = new Set<string>();
  return {
    async getProgress(driverId) {
      const p = progress.get(driverId);
      return p ? { ...p } : null;
    },
    async setProgress(driverId, p) {
      progress.set(driverId, { ...p });
    },
    async getFull(driverId) {
      return full.has(driverId);
    },
    async setFull(driverId, isFull) {
      if (isFull) full.add(driverId);
      else full.delete(driverId);
    },
    async clear(driverId) {
      progress.delete(driverId);
      full.delete(driverId);
    },
  };
}

let testStore: EtrikeLiveStore | null = null;
let redisStore: EtrikeLiveStore | null = null;

export function getEtrikeLiveStore(): EtrikeLiveStore {
  return testStore ?? (redisStore ??= redisEtrikeLiveStore());
}

/** Replaces the store until called again with null (back to Redis). */
export function setEtrikeLiveStoreForTests(store: EtrikeLiveStore | null): void {
  testStore = store;
}

/** Forgets the driver's last stop and Full flag. Never throws. */
export async function clearEtrikeLiveState(driverId: string): Promise<void> {
  try {
    await getEtrikeLiveStore().clear(driverId);
  } catch (err) {
    logger.warn({ err, driverId }, "E-trike live state clear failed (non-fatal)");
  }
}

/** The driver's stored state; a store failure reads as none, so the route still shows the e-trike ("starting soon"). */
export async function readLiveState(driverId: string): Promise<{ progress: EtrikeProgress | null; full: boolean }> {
  const store = getEtrikeLiveStore();
  try {
    const [progress, full] = await Promise.all([store.getProgress(driverId), store.getFull(driverId)]);
    return { progress, full };
  } catch (err) {
    logger.warn({ err, driverId }, "E-trike live state read failed (non-fatal)");
    return { progress: null, full: false };
  }
}

/**
 * The route's live e-trikes (the one live rule, `loadLiveEtrikeDrivers`) as
 * contract `EtrikeVehicle`s: `loop_vehicles.id` and plate, never the driver.
 * Progress stored for another route or stops version gives no last stop and
 * no ETAs. `myWait` at a spot on this route gets its own ETA.
 */
export async function loadLiveEtrikeVehicles(route: { id: number; stopsVersion: number; routePolyline?: string | null }, stops: EtrikeStopPoint[],
  myWait: EtrikeWaitView | null = null, nowMs = Date.now()): Promise<EtrikeVehicle[]> {
  const drivers = await loadLiveEtrikeDrivers([route.id], nowMs);
  const mine = myWait?.status === "waiting" && myWait.routeId === route.id ? myWait.spot : null;
  const line = mine && loopLine(route.routePolyline ?? null, stops);
  // On the line as it is now: the stops may have been saved again since.
  const spot = line && spotsOnLoop(line, stops, mine).find(({ nextStopId }) => nextStopId === myWait!.stopId);
  return Promise.all(drivers.map(async (v) => {
    const { progress, full } = await readLiveState(v.driverId);
    const current = progress?.routeId === route.id && progress.stopsVersion === route.stopsVersion ? progress : null;
    return {
      id: v.vehicleId,
      plateNumber: v.plateNumber,
      lat: v.lat,
      lon: v.lon,
      lastStopId: current?.lastStopId ?? null,
      full,
      etas: vehicleEtas(stops, current, route, nowMs),
      etaToMySpotSeconds: spot ? etaToSpot(line, stops, current, route, spot, v, nowMs) : null,
    };
  }));
}

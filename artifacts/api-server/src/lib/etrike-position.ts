import { db } from "@workspace/db";
import { advanceProgress } from "./etrike";
import { getEtrikeLiveStore } from "./etrike-live";
import { loadDriverEtrikeAssignment, loadRouteStops } from "./etrike-routes-db";
import { serveWaitsAtStop } from "./etrike-waits-db";
import { LIVE_POSITION_MAX_AGE_MS } from "./freshness";
import { logger } from "./logger";
import { MAX_ACCURACY_M } from "./trail-distance";

const nothing = () => ({ reachedStopId: null, served: 0 });

/**
 * Runs reached-stop detection for one position of an e-trike driver, from
 * the phone, a phone batch or the vehicle's tracker (ruling R13). Only a
 * live, trustworthy fix counts: not mocked, accuracy at most MAX_ACCURACY_M,
 * captured under LIVE_POSITION_MAX_AGE_MS ago, not older than the stored
 * last stop, from a driver who is class etrike, on shift and assigned to an
 * active route. A reached stop serves its waits unless the stop is ambiguous
 * (ruling R2) or the driver is Full. Never throws: a failure is logged and
 * reaches nothing.
 */
export async function noteEtrikePosition(
  driverId: string,
  fix: { lat: number; lon: number; accuracyM?: number | null; isMocked?: boolean },
  at: Date,
): Promise<{ reachedStopId: number | null; served: number }> {
  if (fix.isMocked) return nothing();
  if (fix.accuracyM != null && fix.accuracyM > MAX_ACCURACY_M) return nothing();
  const nowMs = Date.now();
  if (nowMs - at.getTime() >= LIVE_POSITION_MAX_AGE_MS) return nothing();
  // A fix dated ahead of the server (device clock skew) counts as now, so it never stamps the future on the last stop.
  const atMs = Math.min(at.getTime(), nowMs);
  try {
    const assignment = await loadDriverEtrikeAssignment(driverId);
    if (!assignment || assignment.serviceClass !== "etrike" || !assignment.onShift || !assignment.routeActive) return nothing();

    const store = getEtrikeLiveStore();
    const stored = await store.getProgress(driverId);
    if (stored?.lastStopAtMs != null && stored.lastStopAtMs > atMs) return nothing();

    const route = { id: assignment.routeId, stopsVersion: assignment.stopsVersion };
    const stops = await loadRouteStops(db, assignment.routeId);
    const step = advanceProgress(stored, route, stops, fix, atMs);
    await store.setProgress(driverId, step.progress);
    if (step.reachedStopId === null) return nothing();
    if (!step.serve || (await store.getFull(driverId))) return { reachedStopId: step.reachedStopId, served: 0 };
    return { reachedStopId: step.reachedStopId, served: await serveWaitsAtStop(step.reachedStopId, driverId) };
  } catch (err) {
    logger.warn({ err, driverId }, "E-trike reached-stop detection failed (non-fatal)");
    return nothing();
  }
}

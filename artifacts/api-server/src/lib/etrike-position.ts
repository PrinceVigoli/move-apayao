import { db } from "@workspace/db";
import { advanceProgress, ETRIKE_STOP_RADIUS_M, isFresh, isLatePosition, loopLine } from "./etrike";
import { getEtrikeLiveStore } from "./etrike-live";
import { loadDriverEtrikeAssignment, loadRouteStops } from "./etrike-routes-db";
import { serveSpotsNear, serveSpotsPassed, serveWaitsAtStop, serveWaitsThen } from "./etrike-waits-db";
import { legAt, nextStopIds } from "./etrike-way-back";
import { LIVE_POSITION_MAX_AGE_MS } from "./freshness";
import { logger } from "./logger";
import { haversineMeters, MAX_ACCURACY_M } from "./trail-distance";

const nothing = () => ({ reachedStopId: null, served: 0 });

/**
 * Runs reached-stop detection for one position of an e-trike driver, from
 * the phone, a phone batch or the vehicle's tracker (ruling R13). Only a
 * live, trustworthy fix counts: not mocked, accuracy at most MAX_ACCURACY_M,
 * captured under LIVE_POSITION_MAX_AGE_MS ago, not older than the stored
 * last stop, from a driver who is class etrike, on shift and assigned to an
 * active route. A reached stop serves its waits, and so does every spot on the
 * way to the next stop as the driver passes it, also when a weak signal hid the
 * moment itself. Not while the direction is not known yet (ruling R2) or the
 * driver is Full; Full turned off at a stop serves the waits there. When the
 * driver turned and nobody saw them at the next stop, only the people they were
 * near are served. Whom they came to when they went back for someone, or where
 * they started, is served once it shows which way they drive on. Never throws: a
 * failure is logged and reaches nothing.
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
    const [stored, full] = await Promise.all([store.getProgress(driverId), store.getFull(driverId)]);
    if (stored?.lastStopAtMs != null && stored.lastStopAtMs > atMs) return nothing();

    const route = { id: assignment.routeId, stopsVersion: assignment.stopsVersion };
    const stops = await loadRouteStops(db, assignment.routeId);
    const line = loopLine(assignment.routePolyline, stops);
    const { reachedStopId, progress, nextUnseen, from, wentBackTo } = advanceProgress(stored, route, stops, fix, atMs, line, full);
    const came = isFresh(stored, route, stops, atMs) ? null : from ?? stored;
    // The phone and the vehicle's tracker both report: a fix older than the last one says nothing new.
    const isLate = came !== null && isLatePosition(came, atMs);
    const seen = isLate ? came.seen : { lat: fix.lat, lon: fix.lon, atMs };
    const newestAtMs = Math.max(atMs, stored?.newestAtMs ?? stored?.seen?.atMs ?? atMs);
    await store.setProgress(driverId, { ...progress, newestAtMs, ...(full ? { seen: undefined, wasFull: true as const } : { seen }) });
    const stopAfter = (stopId: number | null) => stops[(stops.findIndex((s) => s.id === stopId) + 1) % stops.length]!.id;
    let served = 0;
    // They went back for someone, or started here, and only now it shows which way they drive: they may be Full since then.
    if (from && wentBackTo) served += await serveWaitsThen(stops.find((s) => s.id === from.lastStopId)!, stopAfter(from.lastStopId), wentBackTo, driverId);
    if (progress.lastStopId === null || progress.unsure || full) return { reachedStopId, served };

    const nextIds = nextStopIds(isLate ? undefined : progress.wayBack, legAt(stops, line, progress.lastStopId));
    served += await serveSpotsNear(reachedStopId === null ? nextIds : [reachedStopId, ...nextIds], fix, driverId);
    if (came?.seen && !isLate && !nextUnseen) {
      served += await serveSpotsPassed(stopAfter(came.lastStopId), stops, came.seen, reachedStopId === null ? fix : null, driverId);
    }
    // They arrived Full, people got off, and now there is a place: the first position that is not Full serves this stop.
    if (reachedStopId === null && came?.wasFull && !came.seen && !isLate) {
      const stop = stops.find((s) => s.id === progress.lastStopId)!;
      if (haversineMeters(fix, stop) <= ETRIKE_STOP_RADIUS_M) served += await serveWaitsAtStop(stop.id, driverId);
    }
    // A driver who was Full on the way may have driven past people, and one who turned may not have come to them: then only the spots above count.
    if (reachedStopId !== null) served += await serveWaitsAtStop(reachedStopId, driverId, came && !came.wasFull && !nextUnseen ? new Date(came.lastStopAtMs!) : null);
    return { reachedStopId, served };
  } catch (err) {
    logger.warn({ err, driverId }, "E-trike reached-stop detection failed (non-fatal)");
    return nothing();
  }
}

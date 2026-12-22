import type { Request, Response } from "express";
import { hasProvincialAdminAccess } from "../middlewares/auth";
import { canActOnDriver, type AdminScope, type ScopedRequest } from "./admin-scope";
import { isOnDemandClass } from "./service-class";

/**
 * The fleet map and Drivers list feed (GET /admin/drivers/live), Part 14 as
 * changed by the project owner on 2026-12-17 ("Allow map positions"):
 *
 *  - Province (admin, superadmin): every approved driver, with positions and
 *    an active trip's drop-off address. Unchanged.
 *  - Municipality (municipal_admin): only approved drivers whose
 *    driver_profiles.municipality is the admin's own town, WITH their live
 *    position (the driver's phone or their vehicle's IoT tracker). A driver
 *    with no municipality or another town's is never returned, even if the
 *    query let one through (defence in depth). An active trip's drop-off
 *    address stays null: it is the passenger's position, not the driver's.
 *
 * The scope comes only from requireAdminScope() (the signed-in account).
 * Query parameters and the body are never read, so they can't widen it.
 */

/** One row of the live query (drivers.ts), before shaping. */
export interface LiveDriverRow {
  userId: string;
  fullName: string | null;
  phone: string | null;
  vehicleType: string;
  capacity: number;
  plateNumber: string | null;
  serviceClass: string;
  municipality: string | null;
  isOnShift: boolean;
  isAvailable: boolean;
  currentLat: number | null;
  currentLon: number | null;
  lastLocationAt: Date | null;
  vehicleId: string | null;
  vehicleLat: number | null;
  vehicleLon: number | null;
  vehicleLastLocationAt: Date | null;
  rating: number;
  totalTrips: number;
  activeTripId: number | null;
  activeTripStatus: string | null;
  activeTripDropoff: string | null;
}

export type LiveDriverStatus = "on_trip" | "available" | "offline";

/** A smartphone fix older than this makes an available driver show as offline. */
export const LIVE_STALE_MS = 3 * 60 * 1000;

export function shapeLiveDrivers(rows: readonly LiveDriverRow[], scope: AdminScope, nowMs: number) {
  const province = scope.kind === "province";
  return rows
    .filter((r) => canActOnDriver(scope, r.municipality))
    .map((r) => {
      // Dispatch availability deliberately uses only the smartphone heartbeat.
      // An installed vehicle tracker must never make a driver look bookable.
      const smartphoneLastSeenMs = r.lastLocationAt ? nowMs - new Date(r.lastLocationAt).getTime() : null;
      // Status precedence: on a trip > available > offline. "Offline" also
      // covers available-flagged drivers whose GPS has gone silent for over
      // 3 minutes — the app may have died mid-shift, and an operator should
      // see that as a stale/offline marker, not a healthy green one.
      const stale = smartphoneLastSeenMs == null || smartphoneLastSeenMs > LIVE_STALE_MS;
      // E-trikes and e-jeeps take no on-demand trips, so they are never
      // `is_available`: for them being on shift is being out on the road.
      const working = isOnDemandClass(r.serviceClass) ? r.isAvailable : true;
      const status: LiveDriverStatus = r.activeTripId != null
        ? "on_trip"
        : r.isOnShift && working && !stale
          ? "available"
          : "offline";
      const hasIotPosition = r.vehicleLat != null && r.vehicleLon != null;
      const displayedAt = hasIotPosition ? r.vehicleLastLocationAt : r.lastLocationAt;
      const displayedLastSeenMs = displayedAt ? nowMs - new Date(displayedAt).getTime() : null;
      return {
        userId: r.userId,
        fullName: r.fullName,
        phone: r.phone,
        vehicleType: r.vehicleType,
        capacity: r.capacity,
        plateNumber: r.plateNumber,
        serviceClass: r.serviceClass,
        municipality: r.municipality,
        rating: r.rating,
        totalTrips: r.totalTrips,
        vehicleId: r.vehicleId,
        // The driver's own position: in scope for both kinds (rows of other
        // towns were dropped above).
        lat: hasIotPosition ? r.vehicleLat : r.currentLat,
        lon: hasIotPosition ? r.vehicleLon : r.currentLon,
        lastLocationAt: displayedAt,
        lastSeenSecondsAgo: displayedLastSeenMs != null ? Math.round(displayedLastSeenMs / 1000) : null,
        locationSource: hasIotPosition
          ? ("iot_gps" as const)
          : r.currentLat != null && r.currentLon != null
            ? ("smartphone_gps" as const)
            : null,
        smartphoneLastLocationAt: r.lastLocationAt,
        smartphoneLastSeenSecondsAgo: smartphoneLastSeenMs != null ? Math.round(smartphoneLastSeenMs / 1000) : null,
        status,
        activeTrip:
          r.activeTripId != null
            ? {
                id: r.activeTripId,
                status: r.activeTripStatus,
                // A passenger's destination is the passenger's position:
                // provincial only.
                dropoffAddress: province ? r.activeTripDropoff : null,
              }
            : null,
      };
    });
}

export type LiveDriver = ReturnType<typeof shapeLiveDrivers>[number];

export interface LiveDriversDeps {
  /** The rows for `scope`, filtered in SQL with driverScopeCondition. */
  load: (scope: AdminScope) => Promise<LiveDriverRow[]>;
  /** auditMunicipalView(req, { kind: "list", list: "live" }) in production. */
  audit: (req: ScopedRequest) => Promise<void>;
  now?: () => number;
}

/** GET /admin/drivers/live, mounted after requireAuth and requireAdminScope(). */
export function liveDriversHandler(deps: LiveDriversDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const scopedReq = req as ScopedRequest;
    const scope = scopedReq.adminScope as AdminScope | undefined;
    // Fail closed if the route were ever mounted without requireAdminScope().
    if (!scope) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    const nowMs = (deps.now ?? Date.now)();
    const rows = await deps.load(scope);
    const drivers = shapeLiveDrivers(rows, scope, nowMs);
    await deps.audit(scopedReq);
    // Live positions: never cached by a proxy or the browser.
    res.setHeader("Cache-Control", "no-store");
    res.json({ drivers, generatedAt: new Date(nowMs).toISOString() });
  };
}

/**
 * Who may open a trip's live SSE stream (POST /trips/:id/track/ticket and
 * GET /trips/:id/track/stream): the trip's passenger or driver, or a
 * provincial admin. A municipal admin may not, even for their own town's
 * driver: the stream follows one passenger's ride (pickup to drop-off), and
 * trips stay provincial. Their town's driver positions come from the
 * scoped live list above.
 */
export function canWatchTripStream(
  viewer: { id: string; role: string },
  trip: { passengerId: string | null; driverId: string | null },
): boolean {
  if (trip.passengerId === viewer.id || (trip.driverId != null && trip.driverId === viewer.id)) return true;
  return hasProvincialAdminAccess(viewer.role);
}

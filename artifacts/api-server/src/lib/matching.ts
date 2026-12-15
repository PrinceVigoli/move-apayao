import { findNearestDrivers, claimDriver } from "./redis";
import { removeDriverGeo } from "./redis";
import { logger } from "./logger";
import { getEligibleDriverProfiles } from "./driver-eligibility";
import { allowedClassesFor, type RequestedClass, type ServiceClass } from "./service-class";

/**
 * Capacity-aware nearest-driver matching for group bookings.
 *
 * The Redis geo index (driver:geo) only knows WHERE drivers are — it has no
 * idea how many seats their vehicle has. So matching a group booking is a
 * two-step process:
 *
 *   1. Ask Redis for the nearest N online drivers (cheap, no DB hit).
 *   2. Batch-read their `capacity` from Postgres in ONE query, then walk the
 *      list nearest-first, skipping anyone whose vehicle is too small, and
 *      attempt to atomically claim (ZREM) the first one that fits.
 *
 * A driver who's skipped for being too small is NEVER removed from the geo
 * set — they stay matchable for a smaller party that comes along next. This
 * is what makes it "capacity-aware" rather than just "nearest available":
 * a 4-seat e-trike should never get claimed by a 10-person jeepney request,
 * and a 12-seat jeepney shouldn't get skipped over for a solo passenger just
 * because a smaller vehicle happened to be a few meters closer — the loop
 * below still prefers proximity FIRST, capacity is only a filter, not a
 * re-ranking.
 *
 * Widening note: we over-fetch more geo candidates than a plain nearest-one
 * match would need (see CANDIDATE_FETCH_COUNT), since some nearby drivers
 * may be filtered out for being too small before we ever get to attempt a
 * claim.
 */

const CANDIDATE_FETCH_COUNT = 20;

export interface MatchResult {
  driverId: string;
  distanceKm: number;
  serviceClass: ServiceClass;
}

/**
 * Pure candidate filter. Returns driver ids in claim order (the input is
 * already nearest-first): only drivers with an eligible profile, an allowed
 * service class and enough seats survive. "ejeep" is dropped unless the
 * caller explicitly allows it, which trike matching never does.
 */
export function pickCandidate(
  candidates: { driverId: string; distanceKm: number }[],
  profiles: { userId: string; capacity: number; serviceClass: ServiceClass }[],
  passengerCount: number,
  allowed: ServiceClass[],
): string[] {
  const byDriver = new Map(profiles.map((p) => [p.userId, p]));
  const order: string[] = [];
  for (const candidate of candidates) {
    const profile = byDriver.get(candidate.driverId);
    if (!profile) continue;
    if (!allowed.includes(profile.serviceClass)) continue;
    if (profile.capacity < passengerCount) continue;
    order.push(candidate.driverId);
  }
  return order;
}

export async function matchDriverForTrip(
  lat: number,
  lon: number,
  passengerCount: number,
  radiusKm = 10,
  excludeDriverId?: string,
  requested: RequestedClass = "any",
): Promise<MatchResult | null> {
  const candidates = await findNearestDrivers(lat, lon, radiusKm, CANDIDATE_FETCH_COUNT);
  if (candidates.length === 0) return null;

  const relevant = candidates.filter((c) => c.driverId !== excludeDriverId);
  if (relevant.length === 0) return null;

  // Redis is a disposable spatial accelerator, not an authorization source.
  // Revalidate every candidate against PostgreSQL before attempting a claim,
  // filtering by the service classes this request may be matched to.
  const allowed = allowedClassesFor(requested);
  const profiles = (
    await getEligibleDriverProfiles(relevant.map((c) => c.driverId), { classes: allowed })
  ).map((p) => ({ ...p, serviceClass: p.serviceClass as ServiceClass }));

  // Proactively scrub stale/ineligible Redis members. A driver that is only
  // missing because of the class filter is still a valid member for other
  // requests, so re-check those without the filter before scrubbing.
  const matchedIds = new Set(profiles.map((profile) => profile.userId));
  const unmatched = relevant.filter((c) => !matchedIds.has(c.driverId));
  if (unmatched.length > 0) {
    const otherClass = await getEligibleDriverProfiles(unmatched.map((c) => c.driverId));
    const stillEligible = new Set(otherClass.map((p) => p.userId));
    await Promise.all(
      unmatched
        .filter((c) => !stillEligible.has(c.driverId))
        .map((c) => removeDriverGeo(c.driverId).catch(() => undefined)),
    );
  }

  const profileByDriver = new Map(profiles.map((p) => [p.userId, p]));
  const distanceByDriver = new Map(relevant.map((c) => [c.driverId, c.distanceKm]));
  const claimOrder = pickCandidate(relevant, profiles, passengerCount, allowed);

  for (const driverId of claimOrder) {
    const claimed = await claimDriver(driverId);
    if (claimed) {
      return {
        driverId,
        distanceKm: distanceByDriver.get(driverId) ?? 0,
        serviceClass: profileByDriver.get(driverId)!.serviceClass,
      };
    }
    // Someone else claimed them between our read and this write — try the
    // next-nearest qualifying candidate.
  }

  return null;
}

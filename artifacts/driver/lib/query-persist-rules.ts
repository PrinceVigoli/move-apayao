/**
 * Which React Query entries may be saved to the device between app launches.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * The generated API client keys every query by its URL path, so the allowlist
 * is a list of URL path patterns. Anything not matched here is NOT persisted:
 * live availability and online state, pending trip offers, live locations,
 * wallet and payment data, admin data, per-run availability, and
 * /api/drivers/me (it carries availability).
 *
 * Trip offers arrive as "matched" trips. The Home tab polls the trips list for
 * them under a key tagged LIVE_QUERY_TAG, which is never persisted, and a
 * trip detail still in "matched" status is never persisted either, so a
 * restored cache cannot show an offer that has long since gone.
 *
 * The charging stations list is allowlisted too. The Charging tab keeps its
 * own AsyncStorage cache (CHARGING_CACHE_KEY) which stays as it is; this entry
 * only makes the list available at once on a cold start.
 */
import { getManilaDate, manilaDatePlus } from "@workspace/api-client-react";

export const LIVE_QUERY_TAG = "live";

/** An e-jeep run manifest: it names the passengers of that trip. */
const MANIFEST_PATH = /^\/api\/fixed-loop\/runs\/\d+\/manifest$/;

const ALLOWED_PATHS: RegExp[] = [
  // The profile is deliberately NOT persisted: its service class gates
  // broadcasting, so it must always be fetched fresh each app session.
  /^\/api\/trips(\/\d+)?$/, // trips and trip details
  /^\/api\/trips\/\d+\/messages$/, // trip chat (Part 26, Trike): readable offline
  /^\/api\/analytics\/earnings$/, // the driver's own earnings (older screen)
  /^\/api\/drivers\/me\/earnings$/, // Trike earnings breakdown (Part 18)
  /^\/api\/drivers\/me\/work-summary$/, // E-Jeep "My work" summary (Part 18)
  /^\/api\/fixed-loop\/operator\/runs$/, // e-jeep run list
  MANIFEST_PATH, // until the day after the trip, see shouldPersistQuery
  /^\/api\/drivers\/charging-stations$/, // charging stations
  // Road lines and stops: the same for everyone, no people and no positions.
  // /api/map/live is not here: it says where vehicles are now.
  /^\/api\/map\/routes$/,
  /^\/api\/public\/service-map$/, // the same from an older server
];

/**
 * Never persisted, even if a later allowlist entry would match (cross-cutting
 * rule 16): the driver's own profile and sub-resources, terminal queues, SOS,
 * walk-ups and trip offers. These drive actions, and a
 * copy restored from disk would offer actions on state that may be gone.
 * Listed ahead of the features that add them.
 *
 * Part 18 carve-out: the driver's own earnings and work-summary reports are
 * read-only (no action is offered on them) and Part 7 allowlists earnings,
 * so exactly those two paths are left out of the /drivers/me rule.
 */
const DENIED_PATHS: RegExp[] = [
  // profile, queue, SOS, walk-ups, offers
  /^\/api\/drivers\/me(?!\/(?:earnings|work-summary)$)(\/|$)/,
  /\/queues?(\/|$)/,
  /\/sos(\/|$)/,
  /\/walk-ups?(-trips?)?(\/|$)/, // includes /api/drivers/walk-up-trips/current
  /^\/api\/drivers\/terminals$/, // its insideRadius gates Join
  /\/offers?(\/|$)/,
  // Part 13 wellness (health data, Task 31): never on disk under any path,
  // including the Trike build's yes/no /drivers/me/wellness/leftover.
  // The /drivers/me rule already covers it; this keeps it out even if a
  // later carve-out or allowlist entry would match.
  /\/wellness(\/|$)/,
  // e-trike hop-on data: live only, contract §3. The driver's own
  // /api/drivers/me/etrike-* paths are already covered by the /drivers/me rule;
  // lib/etrike-saved-route.ts keeps the route itself, without counts.
  /^\/api\/etrike(\/|$)/,
];

export function isDeniedPersistPath(path: string): boolean {
  return DENIED_PATHS.some((re) => re.test(path));
}

export interface PersistableQueryLike {
  queryKey: readonly unknown[];
  state: { status: string; data?: unknown };
}

export function shouldPersistQuery(query: PersistableQueryLike, now = new Date()): boolean {
  if (query.state.status !== "success") return false;
  const head = query.queryKey[0];
  if (typeof head !== "string") return false;
  if (query.queryKey.includes(LIVE_QUERY_TAG)) return false;
  if (isDeniedPersistPath(head)) return false;
  if (!ALLOWED_PATHS.some((re) => re.test(head))) return false;
  if (MANIFEST_PATH.test(head)) {
    // As the server does it. Every app start restores the saved copy and gives
    // it a new day, so its age alone would never remove it.
    const day = (query.state.data as { run?: { serviceDate?: string } } | undefined)?.run?.serviceDate;
    return !!day && day >= manilaDatePlus(getManilaDate(now), -1);
  }
  // Response shapes: GET /trips/:id -> { trip }, GET /trips -> { trips: [] }.
  const data = query.state.data as
    | { trip?: { status?: unknown }; trips?: { status?: unknown }[] }
    | null
    | undefined;
  if (data && typeof data === "object") {
    if (data.trip?.status === "matched") return false;
    if (Array.isArray(data.trips) && data.trips.some((t) => t?.status === "matched")) {
      return false;
    }
  }
  return true;
}

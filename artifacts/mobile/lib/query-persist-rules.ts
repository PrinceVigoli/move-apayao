/**
 * Which React Query entries may be saved to the device between app launches.
 *
 * What is saved also passes stripLivePositions, because the e-jeep service
 * carries the e-jeep's position.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * The generated API client keys every query by its URL path, so the allowlist
 * is a list of URL path patterns. Anything not matched here is NOT persisted:
 * live positions (nearby drivers, loop vehicles, availability), wallet and
 * payment data, admin data, and the pending-rating item (a stale persisted
 * one could block a passenger who is offline).
 */
import type { PersistedClient } from "@tanstack/react-query-persist-client";

const ALLOWED_PATHS: RegExp[] = [
  /^\/api\/auth\/profile$/, // the user's own profile
  /^\/api\/trips(\/\d+)?$/, // trips and trip details
  // Trip chat history, shown offline (Part 26). Display only: sending waits
  // for a fetch this session (rule 16).
  /^\/api\/trips\/\d+\/messages$/,
  // Receipts already opened (Part 20): the JSON only. The PDF is fetched raw
  // and the email is a mutation, so neither is a query.
  /^\/api\/trips\/\d+\/receipt$/,
  /^\/api\/fixed-loop\/reservations\/\d+\/receipt$/,
  /^\/api\/fixed-loop\/reservations(\/\d+)?$/, // reservations and tickets
  /^\/api\/fixed-loop\/service$/, // fixed-loop service and schedule
  /^\/api\/fixed-loop\/runs$/, // run list (schedule)
  // Road lines and stops for the maps. /api/map/live is never saved.
  /^\/api\/map\/routes$/,
];

export interface PersistableQueryLike {
  queryKey: readonly unknown[];
  state: { status: string; data?: unknown; error?: unknown };
}

/**
 * An answer from before a refresh that got no answer (no signal, server in
 * trouble) is still the last good one. A refusal (4xx) is not kept.
 */
function isKeptAnswer(state: PersistableQueryLike["state"]): boolean {
  if (state.status !== "error" || state.data === undefined) return false;
  const status = (state.error as { status?: unknown } | null | undefined)?.status;
  return !(typeof status === "number" && status >= 400 && status < 500);
}

export function shouldPersistQuery(query: PersistableQueryLike): boolean {
  if (query.state.status !== "success" && !isKeptAnswer(query.state)) return false;
  const head = query.queryKey[0];
  if (typeof head !== "string") return false;
  return ALLOWED_PATHS.some((re) => re.test(head));
}

/**
 * The copy to write to the device: the e-jeep service without the e-jeep's
 * position, and kept answers without the error of the failed refresh. Returns new objects, so the data the open app shows is untouched.
 */
export function stripLivePositions(client: PersistedClient): PersistedClient {
  const queries = client.clientState.queries.map((original) => {
    const query =
      original.state.status === "error"
        ? { ...original, state: { ...original.state, status: "success" as const, error: null } }
        : original;
    if (query.queryKey[0] !== "/api/fixed-loop/service") return query;
    const data = query.state.data as { service?: { location?: unknown } | null } | null | undefined;
    if (!data?.service) return query;
    return { ...query, state: { ...query.state, data: { ...data, service: { ...data.service, location: null } } } };
  });
  return { ...client, clientState: { ...client.clientState, queries } };
}

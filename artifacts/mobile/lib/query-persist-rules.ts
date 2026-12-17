/**
 * Which React Query entries may be saved to the device between app launches.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * The generated API client keys every query by its URL path, so the allowlist
 * is a list of URL path patterns. Anything not matched here is NOT persisted:
 * live positions (nearby drivers, loop vehicles, availability), wallet and
 * payment data, admin data, and the pending-rating item (a stale persisted
 * one could block a passenger who is offline).
 */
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
  /^\/api\/loops(\/\d+)?$/, // loop routes
  /^\/api\/fixed-loop\/service$/, // fixed-loop service and schedule
  /^\/api\/fixed-loop\/runs$/, // run list (schedule)
];

export interface PersistableQueryLike {
  queryKey: readonly unknown[];
  state: { status: string };
}

export function shouldPersistQuery(query: PersistableQueryLike): boolean {
  if (query.state.status !== "success") return false;
  const head = query.queryKey[0];
  if (typeof head !== "string") return false;
  return ALLOWED_PATHS.some((re) => re.test(head));
}

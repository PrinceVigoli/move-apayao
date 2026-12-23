/**
 * View model for the e-trike Route tab (LGU Driver app, e-trike mode).
 *
 * Pure logic with no imports, so it runs under node:test. The route types are
 * structural: the generated `EtrikeStop` / `DriverEtrikeRoute` satisfy them
 * without this module loading the API client.
 */

/** Stops after the last one reached that the server clears waits at (contract §2). */
export const ETRIKE_STOP_LOOKAHEAD = 2;
/** The Route tab polls /drivers/me/etrike-route this often (contract §3). */
export const ETRIKE_ROUTE_POLL_MS = 10_000;

export const ETRIKE_NOT_ASSIGNED_TITLE = "Not assigned to a route yet";
export const ETRIKE_NOT_ASSIGNED_BODY =
  "An administrator has not assigned you to an e-trike route. Tap Refresh or check back soon.";
export const ETRIKE_LOAD_ERROR_TITLE = "Couldn't load your route.";
export const ETRIKE_START_HINT = "Drive to a stop on your route to start.";
export const ETRIKE_OFFLINE_LINE = "You're offline. Passengers can't see you on the route map.";
export const ETRIKE_FULL_LABEL = "Full";
export const ETRIKE_FULL_HINT =
  "Turn on when there is no room. Passengers at the stops you pass stay waiting for the next e-trike.";
export const ETRIKE_FULL_ERROR = "Couldn't change Full. Check your signal and try again.";

export interface EtrikeStopLike {
  id: number;
  name: string;
  sequence: number;
  directionLabel: string;
  waitingCount: number;
}

export interface EtrikeStopRow {
  id: number;
  name: string;
  directionLabel: string;
  waitingText: string;
  isNext: boolean;
  isLast: boolean;
}

export type EtrikeHomeState = "loading" | "error" | "unassigned" | "assigned";

/** A copy of the stops in ascending `sequence` (ruling C4); the input is not changed. */
export function sortStops<T extends { sequence: number }>(stops: readonly T[]): T[] {
  return [...stops].sort((a, b) => a.sequence - b.sequence);
}

/**
 * The stops after `lastStopId` in loop order, wrapping round, at most
 * `lookahead` of them and never the last stop itself. Empty before the first
 * stop is reached, or when `lastStopId` is no longer on the route (an admin
 * retired it mid-shift).
 */
export function nextStopIds(
  stops: readonly EtrikeStopLike[],
  lastStopId: number | null,
  lookahead: number = ETRIKE_STOP_LOOKAHEAD,
): number[] {
  if (lastStopId === null) return [];
  const sorted = sortStops(stops);
  const i = sorted.findIndex((s) => s.id === lastStopId);
  if (i < 0) return [];
  const n = sorted.length;
  const ids: number[] = [];
  for (let k = 1; k <= Math.min(lookahead, n - 1); k++) {
    ids.push(sorted[(i + k) % n].id);
  }
  return ids;
}

export function waitingText(count: number): string {
  return `${Math.max(0, Math.trunc(count))} waiting`;
}

export function etrikeStopRows(
  stops: readonly EtrikeStopLike[],
  lastStopId: number | null,
): EtrikeStopRow[] {
  const next = nextStopIds(stops, lastStopId);
  return sortStops(stops).map((s) => ({
    id: s.id,
    name: s.name,
    directionLabel: s.directionLabel,
    waitingText: waitingText(s.waitingCount),
    isNext: next.includes(s.id),
    isLast: s.id === lastStopId,
  }));
}

/**
 * A saved answer is kept through a failed poll; a failed fetch with nothing
 * saved is "error", never "unassigned".
 */
export function etrikeHomeState(q: {
  data: { assignment: unknown | null } | undefined;
  isError: boolean;
}): EtrikeHomeState {
  if (q.data) return q.data.assignment ? "assigned" : "unassigned";
  return q.isError ? "error" : "loading";
}

/** Go offline is reachable in every state; go online only with a route. */
export function etrikeOnlineControl(i: {
  state: EtrikeHomeState;
  isOnline: boolean;
}): "go_online" | "go_offline" | "none" {
  if (i.isOnline) return "go_offline";
  return i.state === "assigned" ? "go_online" : "none";
}

/** The value being sent (`pending`) wins until the PUT settles. */
export function displayedFull(serverFull: boolean, pending: boolean | null): boolean {
  return pending ?? serverFull;
}

export function etrikeStatusLine(i: { isOnline: boolean; lastStopName: string | null }): string {
  if (!i.isOnline) return ETRIKE_OFFLINE_LINE;
  if (!i.lastStopName) return ETRIKE_START_HINT;
  return `Last stop reached: ${i.lastStopName}`;
}

/** 403/404 mean the class or assignment changed; network errors and 5xx do not. */
export function shouldRefetchProfileAfter(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const status = (err as { status?: unknown }).status;
  return status === 403 || status === 404;
}

/** What the latest route fetch says about the account; null = no answer (loading, network or 5xx). */
export type RouteFetchSignal = "assigned" | "unassigned" | "denied";

export function routeFetchSignal(q: {
  data: { assignment: unknown | null } | undefined;
  error: unknown;
  isError: boolean;
}): RouteFetchSignal | null {
  if (q.isError && shouldRefetchProfileAfter(q.error)) return "denied";
  if (q.data && !q.isError) return q.data.assignment ? "assigned" : "unassigned";
  return null;
}

/**
 * Refetch the profile once on moving into "denied" or "unassigned", so the
 * mode or the wrong-app gate follows; never on every poll of a lasting state.
 * prev = the last non-null signal this panel saw (null before the first).
 */
export function profileRefetchOnTransition(
  prev: RouteFetchSignal | null,
  next: RouteFetchSignal | null,
): boolean {
  return (next === "denied" || next === "unassigned") && next !== prev;
}

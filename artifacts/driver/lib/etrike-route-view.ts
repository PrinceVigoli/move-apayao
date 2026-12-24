/**
 * View model for the e-trike Route tab (LGU Driver app, e-trike mode).
 *
 * Pure logic, so it runs under node:test. The route types are
 * structural: the generated `EtrikeStop` / `DriverEtrikeRoute` satisfy them
 * without this module loading the API client.
 */
import type { DataView } from "./lgu-signal";
import { NO_SIGNAL_BANNER } from "./offline-errors";

/** Stops after the last one reached that the server clears waits at (contract §2). */
export const ETRIKE_STOP_LOOKAHEAD = 2;
/** The Route tab polls /drivers/me/etrike-route this often (contract §3). */
export const ETRIKE_ROUTE_POLL_MS = 10_000;

export const ETRIKE_LOAD_ERROR_TITLE = "Couldn't load your route.";
export const ETRIKE_START_HINT = "Drive to a stop on your route to start.";
export const ETRIKE_OFF_DUTY_LINE = "Passengers can't see you on the route map.";
export const ETRIKE_FULL_LABEL = "Full";
export const ETRIKE_FULL_HINT =
  "Turn on when there is no room. Passengers at the stops you pass stay waiting for the next e-trike.";
export const ETRIKE_FULL_ERROR = "Couldn't change Full. Check your signal and try again.";

export interface EtrikeStopLike {
  id: number;
  name: string;
  sequence: number;
  directionLabel: string;
  /** null: not known now, because there is no signal. */
  waitingCount: number | null;
}

export interface EtrikeStopRow {
  id: number;
  name: string;
  directionLabel: string;
  waitingText: string;
  /** The same for a screen reader. */
  waitingLabel: string;
  isNext: boolean;
  isLast: boolean;
}

export type EtrikeHomeState = "loading" | "error" | "no_signal" | "unassigned" | "assigned";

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

export function waitingText(count: number | null): string {
  return count === null ? "– waiting" : `${Math.max(0, Math.trunc(count))} waiting`;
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
    waitingLabel: s.waitingCount === null ? "How many are waiting is not known" : waitingText(s.waitingCount),
    isNext: next.includes(s.id),
    isLast: s.id === lastStopId,
  }));
}

/**
 * This session's route stays through a failed poll, and without signal the
 * saved one shows. "unassigned" only when the server says so now; a failed
 * fetch never means it. `saved`: a route is kept on the phone (undefined:
 * still being read).
 */
export function etrikeHomeState(q: {
  data: { assignment: unknown | null } | undefined;
  view: DataView;
  saved: boolean | undefined;
}): EtrikeHomeState {
  if (q.data?.assignment) return "assigned";
  if (q.view === "fresh") return "unassigned";
  if (q.view === "error") return "error";
  if (q.saved) return "assigned";
  return q.view === "loading" || q.saved === undefined ? "loading" : "no_signal";
}

/**
 * The route on screen: this session's, else the saved one. Unless the answer
 * is `live`, nobody knows how many are waiting now, so the counts are null.
 */
export function shownEtrikeRoute<R, S extends object>(input: {
  assignment: { route: R; stops: readonly (S & { waitingCount: number })[]; lastStopId: number | null; full: boolean } | null;
  live: boolean;
  saved: { route: R; stops: readonly S[] } | null | undefined;
}): {
  route: R;
  stops: (S & { waitingCount: number | null })[];
  lastStopId: number | null;
  /** null: not known, so there is no switch to show. */
  full: boolean | null;
} | null {
  const { assignment, live, saved } = input;
  if (assignment) {
    const { route, stops, lastStopId, full } = assignment;
    return { route, stops: live ? [...stops] : stops.map((s) => ({ ...s, waitingCount: null })), lastStopId, full };
  }
  if (!saved) return null;
  return {
    route: saved.route,
    stops: saved.stops.map((s) => ({ ...s, waitingCount: null })),
    lastStopId: null,
    full: null,
  };
}

/** Over a route that is not the server's answer of now; null: nothing to say. */
export function etrikeStaleNotice(input: {
  view: DataView;
  /** The last request failed. */
  failed: boolean;
}): { icon: "wifi-off" | "alert-circle"; text: string } | null {
  const { view, failed } = input;
  if (view === "loading" || (view === "fresh" && !failed)) return null;
  return view === "saved" || view === "no_signal"
    ? { icon: "wifi-off", text: NO_SIGNAL_BANNER }
    : { icon: "alert-circle", text: "Couldn't refresh. Showing saved information." };
}

/** End duty is reachable in every state; start duty only with a route. */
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
  if (!i.isOnline) return ETRIKE_OFF_DUTY_LINE;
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

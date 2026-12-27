/**
 * View model for the e-trike Route tab (LGU Driver app, e-trike mode).
 *
 * Pure logic, so it runs under node:test. The route types are structural: the
 * generated `EtrikeStop` and `DriverEtrikeRoute` satisfy them.
 */
import type { DriverEtrikeRoute } from "@workspace/api-client-react";
import type { DataView } from "./lgu-signal";
import { distanceText, metresInFront, metresToDrive, type Way } from "./lgu-map";
import { NO_SIGNAL_BANNER } from "./offline-errors";
import { spotWaitsOf, waitingAt } from "./old-server";
import { peopleText } from "./people-text";
import { DUTY_CHECKING } from "./shown-duty";

/** The Route tab polls /drivers/me/etrike-route this often (contract §3). */
export const ETRIKE_ROUTE_POLL_MS = 10_000;

export const ETRIKE_LOAD_ERROR_TITLE = "Couldn't load your route.";
export const ETRIKE_START_HINT = "Drive to a stop on your route to start.";
export const ETRIKE_OFF_DUTY_LINE = "Passengers can't see you on the route map.";
export const ETRIKE_NO_POSITION_HINT = "Start duty to show your position on the map.";
export const ETRIKE_FULL_LABEL = "Full";
export const ETRIKE_FULL_HINT =
  "Turn on when there is no room. Passengers at the stops you pass stay waiting for the next e-trike.";
export const ETRIKE_FULL_ERROR = "Couldn't change Full. Check your signal and try again.";

export interface EtrikeStopLike {
  id: number;
  name: string;
  sequence: number;
  directionLabel: string;
  /** Everyone waiting for this stop. null: not known now, because there is no signal. */
  waitingCount: number | null;
  /** How many of them wait on the road before it. */
  spotWaitingCount?: number;
}

export interface EtrikeStopRow {
  id: number;
  /** 1-based place on the route, as on the map. */
  ordinal: number;
  name: string;
  directionLabel: string;
  /** People at the stop itself; null: not known now. */
  waiting: number | null;
  /** People on the road before it: pins of their own on the map. */
  onRoad: number;
  isNext: boolean;
  /** The last stop the e-trike reached. */
  isLast: boolean;
  /** The whole row for a screen reader. */
  a11y: string;
}

export type EtrikeHomeState = "loading" | "error" | "no_signal" | "unassigned" | "assigned";

/** A copy of the stops in ascending `sequence` (ruling C4); the input is not changed. */
export function sortStops<T extends { sequence: number }>(stops: readonly T[]): T[] {
  return [...stops].sort((a, b) => a.sequence - b.sequence);
}

/**
 * The stop after `lastStopId` in loop order, wrapping round. Null before the
 * first stop is reached, or when `lastStopId` is no longer on the route (an
 * admin retired it mid-shift).
 */
export function nextStopId(stops: readonly EtrikeStopLike[], lastStopId: number | null): number | null {
  const sorted = sortStops(stops);
  const i = sorted.findIndex((s) => s.id === lastStopId);
  return i < 0 || sorted.length < 2 ? null : sorted[(i + 1) % sorted.length].id;
}

export function waitingText(count: number | null): string {
  return count === null ? "– waiting" : `${Math.max(0, Math.trunc(count))} waiting`;
}

export function etrikeStopRows(
  stops: readonly EtrikeStopLike[],
  lastStopId: number | null,
): EtrikeStopRow[] {
  const next = nextStopId(stops, lastStopId);
  return sortStops(stops).map((s, i) => {
    const { waitingCount } = s;
    const people = waitingCount === null ? null : waitingAt({ waitingCount, spotWaitingCount: s.spotWaitingCount });
    const waiting = people && Math.trunc(people.atStop);
    const onRoad = people?.onRoad ?? 0;
    const isNext = s.id === next;
    const isLast = s.id === lastStopId;
    return {
      id: s.id,
      ordinal: i + 1,
      name: s.name,
      directionLabel: s.directionLabel,
      waiting,
      onRoad,
      isNext,
      isLast,
      a11y: [
        `Stop ${i + 1}`,
        s.name,
        s.directionLabel,
        waiting === null ? "how many are waiting is not known" : waitingText(waiting),
        onRoad > 0 ? `${onRoad} more on the road before it` : null,
        isNext ? "next stop" : null,
        isLast ? "last reached" : null,
      ]
        .filter(Boolean)
        .join(", "),
    };
  });
}

/** What the driver comes to next. */
export type NextUp =
  /** `m`: still to drive; null: not known, or the stop was passed. */
  | { kind: "stop"; ordinal: number; name: string; waiting: number | null; m: number | null }
  /** People on the road before the next stop. `m`: still to go; null: not known. */
  | { kind: "point"; count: number; m: number | null; before: string }
  /** No stop reached yet this shift. */
  | { kind: "start" };

/** People this close together are one place to stop at. */
export const SAME_PLACE_M = 30;

interface OnTheLoop<S extends EtrikeStopLike, P extends { nextStopId: number }> {
  stops: readonly S[];
  lastStopId: number | null;
  spots: readonly P[];
  /** The way the e-trike still has to a place; null when that is not known. */
  wayTo: (place: S | P) => Way | null;
}

/** The next stop, and the nearest people who wait on the road before it. Null: no next stop is known. */
function comingUp<S extends EtrikeStopLike, P extends { nextStopId: number }>(input: OnTheLoop<S, P>) {
  const { stops, lastStopId, spots, wayTo } = input;
  const row = etrikeStopRows(stops, lastStopId).find((r) => r.isNext);
  const stop = stops.find((s) => s.id === row?.id);
  if (!row || !stop) return null;
  const toStop = wayTo(stop);
  const people = spots
    .filter((spot) => spot.nextStopId === stop.id)
    .map((spot) => ({ spot, way: wayTo(spot) }))
    // On a loop, someone already passed is ahead again, but only after this stop.
    .filter(({ way }) => !way || (!way.passed && (!toStop || way.m <= toStop.m)));
  if (people.length === 0) return { row, stop, toStop, point: null };
  const known = people.flatMap(({ spot, way }) => (way ? [{ spot, way }] : []));
  // Without a position nobody knows who is nearest.
  if (known.length === 0) return { row, stop, toStop, point: { ...people[0], count: people.length } };
  const first = known.reduce((a, b) => (b.way.m < a.way.m ? b : a));
  const together = known.filter(({ way }) => way.m - first.way.m <= SAME_PLACE_M);
  return { row, stop, toStop, point: { ...first, count: together.length } };
}

/** The next stop, or whoever waits on the road before it. Null: nobody knows, because the phone started without signal. */
export function nextUp<S extends EtrikeStopLike, P extends { nextStopId: number }>(
  input: OnTheLoop<S, P> & {
    /** The server's answer of now. */
    live: boolean;
  },
): NextUp | null {
  const next = comingUp(input);
  if (!next) return input.live ? { kind: "start" } : null;
  const { row, stop, toStop, point } = next;
  if (point) return { kind: "point", count: point.count, m: point.way?.m ?? null, before: stop.name };
  return { kind: "stop", ordinal: row.ordinal, name: row.name, waiting: row.waiting, m: metresToDrive(toStop) };
}

/** Where people wait, still in front of the e-trike. */
export interface WaitingAhead {
  /** The next stop: they wait there, or on the road before it. */
  stopId: number;
  at: { lat: number; lon: number };
  count: number;
  /** Still to drive. */
  m: number;
}

/** `nextUp` for the voice. Null: nobody waits there, or the road does not say that it is in front. */
export function waitingAhead<
  S extends EtrikeStopLike & WaitingAhead["at"],
  P extends { nextStopId: number } & WaitingAhead["at"],
>(input: OnTheLoop<S, P>): WaitingAhead | null {
  const next = comingUp(input);
  if (!next) return null;
  const { row, stop, toStop, point } = next;
  const m = metresInFront(point ? point.way : toStop);
  const count = point ? point.count : row.waiting;
  if (m === null || !count) return null;
  const { lat, lon } = point?.spot ?? stop;
  return { stopId: stop.id, at: { lat, lon }, count, m };
}

/** `nextUp` in the small card above the buttons. */
export function nextUpStrip(next: NextUp): { label: string; value: string } {
  if (next.kind === "start") return { label: "Next stop", value: ETRIKE_START_HINT };
  const away = next.m === null ? null : distanceText(next.m);
  if (next.kind === "stop") {
    const parts = [`${next.ordinal} · ${next.name}`, away, waitingText(next.waiting)];
    return { label: "Next stop", value: parts.filter(Boolean).join(" · ") };
  }
  const where = away === null ? `before ${next.before}` : away === "here" ? away : `${away} ahead`;
  return { label: "Next", value: `${waitingText(next.count)} · ${where}` };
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

/** Someone waiting on the road between two stops. */
export interface EtrikeSpot {
  id: number;
  lat: number;
  lon: number;
  nextStopId: number;
}

/**
 * The route on screen: this session's, else the saved one. Unless the answer
 * is `live`, nobody knows who is waiting now: the counts are null and there
 * are no people on the road.
 */
export function shownEtrikeRoute<R, S extends object>(input: {
  assignment: {
    route: R;
    stops: readonly (S & { waitingCount: number })[];
    lastStopId: number | null;
    full: boolean;
    spotWaits?: DriverEtrikeRoute["spotWaits"];
  } | null;
  live: boolean;
  saved: { route: R; stops: readonly S[] } | null | undefined;
}): {
  route: R;
  stops: (S & { waitingCount: number | null })[];
  lastStopId: number | null;
  /** null: not known, so there is no switch to show. */
  full: boolean | null;
  spots: EtrikeSpot[];
} | null {
  const { assignment, live, saved } = input;
  if (assignment) {
    const { route, stops, lastStopId, full } = assignment;
    return {
      route,
      stops: live ? [...stops] : stops.map((s) => ({ ...s, waitingCount: null })),
      lastStopId,
      full,
      spots: live ? spotWaitsOf(assignment) : [],
    };
  }
  if (!saved) return null;
  return {
    route: saved.route,
    stops: saved.stops.map((s) => ({ ...s, waitingCount: null })),
    lastStopId: null,
    full: null,
    spots: [],
  };
}

/** Duty and route at the top of the map; a tap opens the details. */
export function etrikePill(i: { onDuty: boolean; checking?: boolean; noSignal: boolean; route: string }): {
  dot: "on" | "off";
  tone: "normal" | "warning";
  text: string;
  a11y: string;
} {
  const duty = i.checking ? DUTY_CHECKING : i.onDuty ? "On duty" : "Off duty";
  return {
    dot: i.onDuty ? "on" : "off",
    tone: i.noSignal ? "warning" : "normal",
    text: `${i.noSignal ? "No signal" : duty} · ${i.route}`,
    a11y: `${i.noSignal ? "No signal. " : ""}${duty}, ${i.route}. Opens the details.`,
  };
}

export type EtrikeHomeNotice =
  | "error"
  | "full_error"
  | "location_off"
  | "refresh_failed"
  | "always_location"
  | "no_position";

/** The one notice over the map: what the driver just tried first, phone settings last. */
export function etrikeHomeNotice(i: {
  error: boolean;
  fullError: boolean;
  locationOff: boolean;
  refreshFailed: boolean;
  needsAlwaysLocation: boolean;
  isOnline: boolean;
  positionKnown: boolean;
}): EtrikeHomeNotice | null {
  if (i.error) return "error";
  if (i.fullError) return "full_error";
  if (i.locationOff) return "location_off";
  if (i.refreshFailed) return "refresh_failed";
  if (i.needsAlwaysLocation) return "always_location";
  return i.isOnline || i.positionKnown ? null : "no_position";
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

/** End duty is reachable in every state; start duty only with a route, and once the duty is known. */
export function etrikeOnlineControl(i: {
  state: EtrikeHomeState;
  isOnline: boolean;
  checking?: boolean;
}): "go_online" | "go_offline" | "none" {
  if (i.isOnline) return "go_offline";
  return i.state === "assigned" && !i.checking ? "go_online" : "none";
}

/** Everybody who waits on the route: a stop's number has those on the road before it in it. Null: not known now. */
export const waitingOnRoute = (stops: readonly Pick<EtrikeStopLike, "waitingCount">[]): number | null =>
  stops.reduce<number | null>(
    (sum, { waitingCount }) => (sum === null || waitingCount === null ? null : sum + waitingCount),
    0,
  );

/** Under "End duty?". */
export function endDutyBody(waiting: number | null): string {
  const unseen = "Passengers will not see your e-trike any more.";
  if (!waiting) return unseen;
  return `${unseen} ${peopleText(waiting)} ${waiting === 1 ? "is" : "are"} waiting on your route.`;
}

/** The value being sent (`pending`) wins until the PUT settles. */
export function displayedFull(serverFull: boolean, pending: boolean | null): boolean {
  return pending ?? serverFull;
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

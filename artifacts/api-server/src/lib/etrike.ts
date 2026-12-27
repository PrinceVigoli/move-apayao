import { z } from "zod";
import { APAYAO_MUNICIPALITIES, type ETRIKE_WAIT_STATUSES } from "@workspace/db";
import {
  ETRIKE_STOP_RADIUS_M, ETRIKE_TWIN_STOP_RADIUS_M, isBackFrom, legAt, noteOpenWay, noteWayBack, openWay, otherWay, reachesNext, startedBeside, stopsOnWayBack,
  type OpenWay, type WayBackNotes,
} from "./etrike-way-back";
import { STOP_PIN_BOUNDS } from "./fixed-loop-stops";
import { decodeLine, passesOf, savedLineForStops, type LinePoint, type StopLine } from "./road-line";
import { haversineMeters } from "./trail-distance";

// Pure e-trike hop-on rules: direction labels, leg fallback, reached-stop progress (ruling R2), ETAs, the duty-session
// decision, request bodies, and the response shapes of contract §3 (api-server does not import @workspace/api-zod).

export { ETRIKE_STOP_RADIUS_M, ETRIKE_TWIN_STOP_RADIUS_M };
export const ETRIKE_WAIT_TTL_MS = 20 * 60 * 1000;
export const ETRIKE_STOP_LOOKAHEAD = 2;
export const ETRIKE_PROGRESS_RESET_MS = 10 * 60 * 1000;
export const ETRIKE_LEG_DETOUR = 1.3;
export const ETRIKE_LEG_SPEED_KMH = 20;
export const ETRIKE_MIN_ETA_SECONDS = 60;
export const ETRIKE_RECENT_END_MS = 2 * 60 * 1000;
export const ETRIKE_MIN_STOPS = 2;
export const ETRIKE_MAX_STOPS = 40;

// ---- Response shapes (contract §3, field for field) ----

export type EtrikeWaitStatus = (typeof ETRIKE_WAIT_STATUSES)[number];
export type EtrikeRouteSummary = { id: number; name: string; fare: number; municipality: string | null; stopCount: number; liveVehicleCount: number };
export type EtrikeStop = { id: number; name: string; sequence: number; lat: number; lon: number; isEnd: boolean; directionLabel: string;
  /** Everyone waiting for this stop, `spotWaitingCount` of them at a point on the road before it. */
  waitingCount: number; spotWaitingCount: number };
export type EtrikeVehicleEta = { stopId: number; etaSeconds: number };
export type EtrikeVehicle = { id: number; plateNumber: string | null; lat: number; lon: number; lastStopId: number | null; full: boolean; etas: EtrikeVehicleEta[];
  /** Until the caller's own waiting point; null when unknown or not waiting at one. */
  etaToMySpotSeconds: number | null };
/** Contract `EtrikeWait`; the name `EtrikeWait` is taken by the DB row type. */
export type EtrikeWaitView = { id: number; routeId: number; stopId: number; status: EtrikeWaitStatus; createdAt: string; expiresAt: string;
  endedAt: string | null; endedReason: string | null;
  /** The point on the road where they wait; `stopId` is then the stop after it. */
  spot: { lat: number; lon: number; label: string } | null };
/** Someone waiting between stops, for the driver: never a name or photo. */
export type DriverSpotWait = { id: number; lat: number; lon: number; nextStopId: number; label: string };
export type EtrikeRouteDetail = EtrikeRouteSummary & { description: string | null; polyline: string | null; stops: EtrikeStop[];
  vehicles: EtrikeVehicle[]; myWait: EtrikeWaitView | null };
export type DriverEtrikeRoute = { route: EtrikeRouteSummary; stops: EtrikeStop[]; lastStopId: number | null; full: boolean; online: boolean;
  stopsVersion: number; spotWaits: DriverSpotWait[] };
export type AdminEtrikeRoute = EtrikeRouteSummary & { description: string | null; isActive: boolean; stopsVersion: number; polyline: string | null;
  stops: EtrikeStop[]; assignments: { vehicleId: number; driverId: string; driverName: string; plateNumber: string | null }[] };
export type EtrikeWaitStats = { routeId: number; date: string; stops: { stopId: number; name: string; waitingNow: number; waits: number;
  served: number; expired: number; cancelled: number }[] };
export type PublicServiceMap = { ejeep: { name: string; stops: { name: string; lat: number | null; lon: number | null }[] } | null;
  etrikeRoutes: { id: number; name: string; polyline: string | null; stops: { name: string; lat: number; lon: number }[] }[] };

// ---- Rules ----

/** An active stop of a route, in loop order (the stop after the last is the first). */
export type EtrikeStopPoint = { id: number; name: string; lat: number; lon: number; isEnd: boolean;
  legSecondsToNext: number | null; legMetersToNext: number | null };
/** A driver's position along the loop: the last stop reached and when; beside a stop across the road, when they were last there. */
export type EtrikeProgress = { routeId: number; stopsVersion: number; lastStopId: number | null; lastStopAtMs: number | null;
  /** They started where the road is used both ways: at which of two stops they were shows when they drive on. */
  unsure?: true;
  /**
   * Only while unsure: the first place where they were beside this stop and not Full. `nearMs`: when they were last within
   * 30 m of that place. `atMs`: when they were last beside the stop and not Full.
   */
  startedAt?: LinePoint & { nearMs: number; atMs: number };
  /** Their last position while not Full; missing when they were Full then. */
  seen?: LinePoint & { atMs: number };
  /** They were Full at some time since the last stop. */
  wasFull?: true;
  /** When their newest position was, also one while Full. */
  newestAtMs?: number;
  /** Only where the road is used both ways: whether they are on the way back. */
  wayBack?: WayBackNotes;
  /** A stop of the way back counted, but they may be on the way to the turning stop. */
  openWay?: OpenWay };

type LatLon = LinePoint;
type RouteRef = { id: number; stopsVersion: number };

/** "towards <name>" of the next end stop strictly after each stop (wrapping, the stop itself last); the last stop if none is marked. */
export function directionLabels(stops: Pick<EtrikeStopPoint, "id" | "name" | "isEnd">[]): Map<number, string> {
  const labels = new Map<number, string>();
  const n = stops.length;
  const anyEnd = stops.some((s) => s.isEnd);
  stops.forEach((s, i) => {
    let towards = stops[n - 1].name;
    if (anyEnd) {
      for (let k = 1; k <= n; k++) {
        const next = stops[(i + k) % n];
        if (next.isEnd) { towards = next.name; break; }
      }
    }
    labels.set(s.id, `towards ${towards}`);
  });
  return labels;
}

/** A leg without a road route: straight line x1.3 at 20 km/h. */
export function fallbackLeg(a: LatLon, b: LatLon): { seconds: number; meters: number } {
  const road = haversineMeters(a, b) * ETRIKE_LEG_DETOUR;
  return { meters: Math.round(road), seconds: Math.round(road / (ETRIKE_LEG_SPEED_KMH / 3.6)) };
}

/** Rule 1 of R2: no usable last stop on this route version, or none for 10 minutes. */
export function isFresh(progress: EtrikeProgress | null, route: RouteRef, stops: EtrikeStopPoint[], atMs: number): boolean {
  return progress === null
    || progress.routeId !== route.id
    || progress.stopsVersion !== route.stopsVersion
    || progress.lastStopId === null
    || progress.lastStopAtMs === null
    || !stops.some((s) => s.id === progress.lastStopId)
    || atMs - progress.lastStopAtMs > ETRIKE_PROGRESS_RESET_MS;
}

const within = (a: LatLon, b: LatLon, radiusM: number) => haversineMeters(a, b) <= radiusM;

/** This near to the place where they started, they are still at it: whoever begins to wait there has not missed them. */
const START_PLACE_M = 30;

/** The other stops beside a stop, as the one of the other direction across the road. */
const twinsOf = (stops: EtrikeStopPoint[], stop: EtrikeStopPoint): EtrikeStopPoint[] =>
  stops.filter((s) => s.id !== stop.id && within(s, stop, ETRIKE_TWIN_STOP_RADIUS_M));

/** Whether a position is not newer than the newest one: the phone and the vehicle's tracker both report. */
export const isLatePosition = (progress: EtrikeProgress | null, atMs: number): boolean =>
  atMs <= (progress?.newestAtMs ?? progress?.seen?.atMs ?? -Infinity);

/**
 * Moves a driver's progress for one trustworthy fix (ruling R2). A fresh start reaches the nearest stop within 60 m and
 * serves its waits only when no other stop lies within 100 m and there is no `otherWay` (otherwise the direction is
 * ambiguous until they drive on: then `from` is the progress of the stop where they were, and its waits are served). Afterwards
 * only the next two stops can be reached, and while still within 60 m of the last stop only the very next one (dwell rule).
 * Where they come by the second one on the way to the next, it counts only on the way back: until then only the very next
 * stop can be reached, from then on also the two after it, because they may have passed it unseen. Once they are past it,
 * it does not count any more. Who only went back to the last stop for someone looks like one who turned: when they then
 * drive towards the next stop, they go on from the last one, and `from` is that progress in place of the given one;
 * `wentBackTo` is then where they came back from or started, when they were not Full there (`nearMs` as in `startedAt`). `line` is
 * the route's road; `nextUnseen` says that nobody knows whom they came by on the way to the reached stop.
 */
export function advanceProgress(progress: EtrikeProgress | null, route: RouteRef, stops: EtrikeStopPoint[],
  position: LatLon, atMs: number, line: StopLine | null = null, isFull = false): { progress: EtrikeProgress; reachedStopId: number | null;
    serve: boolean; nextUnseen?: true; from?: EtrikeProgress; wentBackTo?: LatLon & { atMs: number; nearMs?: number } } {
  const ids = { routeId: route.id, stopsVersion: route.stopsVersion };
  // A late position neither uses nor changes the notes of the way back.
  const isLate = isLatePosition(progress, atMs);
  /** This position as the first place of a start. */
  const here = { lat: position.lat, lon: position.lon, nearMs: atMs, atMs };
  const reach = (stopId: number, serve: boolean) => {
    const wayBack = isLate ? undefined : noteWayBack(undefined, legAt(stops, line, stopId), position);
    return { progress: { ...ids, lastStopId: stopId, lastStopAtMs: atMs, ...(wayBack && { wayBack }) }, reachedStopId: stopId, serve };
  };

  if (isFresh(progress, route, stops, atMs)) {
    let nearest: EtrikeStopPoint | null = null;
    let nearestM = Infinity;
    for (const s of stops) {
      const m = haversineMeters(position, s);
      if (m <= ETRIKE_STOP_RADIUS_M && m < nearestM) { nearest = s; nearestM = m; }
    }
    if (nearest) {
      const other = isLate ? null : otherWay(stops, line, nearest, position);
      const isSure = !other && twinsOf(stops, nearest).length === 0;
      const start = reach(nearest.id, isSure);
      if (isSure) return start;
      const open = other && startedBeside(stops, line, other, nearest, position, atMs, isFull);
      const startedAt = !isFull && { startedAt: here };
      return { ...start, progress: { ...start.progress, unsure: true, ...startedAt, ...(open && { openWay: open }) } };
    }
    return { progress: { ...ids, lastStopId: null, lastStopAtMs: null }, reachedStopId: null, serve: false };
  }

  const current = progress!;
  const n = stops.length;
  const lastIdx = stops.findIndex((s) => s.id === current.lastStopId);
  const last = stops[lastIdx];
  const leg = legAt(stops, line, last.id);
  const { wayBack: before, openWay: openBefore, startedAt, ...rest } = current;
  const way = openBefore && legAt(stops, line, openBefore.lastStopId);
  const noted = way && !isLate ? noteOpenWay(openBefore, way, leg, position, atMs, isFull) : undefined;
  /** They are on the other way, and go on from the stop before it. */
  const onOtherWay = (open: OpenWay) => {
    const { lastStopId, lastStopAtMs, wasFull, farthest } = open;
    const { unsure: _unsure, seen: _seen, wasFull: _wasFull, ...others } = rest;
    const from = { ...others, lastStopId, lastStopAtMs, ...(wasFull && { wasFull }), ...(farthest && !farthest.over && { seen: farthest }) };
    const next = advanceProgress(from, route, stops, position, atMs, line, isFull);
    // Who started here may only have gone there for someone: the way from this stop stays open until a stop counts from which
    // they cannot come back to it.
    const first = current.unsure && next.reachedStopId === null
      && { openWay: startedBeside(stops, line, last, way!.stop(0), position, atMs, isFull) };
    return { ...next, progress: { ...next.progress, ...first }, from, ...(farthest && { wentBackTo: farthest }) };
  };
  if (noted?.isOn) return onOtherWay(noted.open);
  const open = noted?.open ?? openBefore;
  /** Now it shows that they started at this stop: from there they go on. */
  const startedHere = () => {
    const { unsure: _unsure, ...others } = rest;
    const from = { ...others, ...(before && { wayBack: before }), ...(openBefore && { openWay: openBefore }), ...(startedAt && !rest.wasFull && { seen: startedAt }) };
    return { ...advanceProgress(from, route, stops, position, atMs, line, isFull), from, ...(startedAt && { wentBackTo: startedAt }) };
  };
  // Two positions in a row are not on the other way.
  if (current.unsure && noted && !noted.open.leftM && !openBefore!.leftM) return startedHere();
  const wayBack = isLate ? before : noteWayBack(before, leg, position);
  const notes = isLate ? undefined : wayBack;
  const behind = stopsOnWayBack(leg);
  const lookahead = behind > 0
    ? (notes?.turned || notes?.pastThem ? behind + 3 : 1)
    : (within(position, last, ETRIKE_STOP_RADIUS_M) ? 1 : ETRIKE_STOP_LOOKAHEAD);
  const count = Math.min(lookahead, n - 1);
  /** While unsure: the other of the two stops comes so many stops after this one; 0 when there is none. */
  const otherStart = openBefore ? (stops.findIndex((s) => s.id === openBefore.lastStopId) - lastIdx + n) % n : 0;
  for (let k = 1; k <= count; k++) {
    if (notes?.pastThem && k > 1 && k <= behind + 1) continue;
    const candidate = stops[(lastIdx + k) % n];
    const isReached = k === 1 ? reachesNext(isLate ? undefined : before, leg, position) : within(position, candidate, ETRIKE_STOP_RADIUS_M);
    if (!isReached) continue;
    // The next stop of the one way or of the other says at which stop they started. So does a later one that comes before the
    // other of the two in the round; the ones after that are on the other way, and simply count.
    if (current.unsure && noted?.open.leftM && way!.stop(1).id === candidate.id) return onOtherWay(noted.open);
    if (current.unsure && (k === 1 || k < otherStart)) return startedHere();
    const reached = reach(candidate.id, true);
    const isBack = behind > 0 && k > 1;
    const since = { lastStopAtMs: current.lastStopAtMs!, ...(current.wasFull && { wasFull: current.wasFull }) };
    const stillOpen = k > 1 && isBackFrom(leg, candidate.id) ? openWay(leg, k, since, position, atMs, isFull)
      : way && isBackFrom(way, candidate.id) ? open : undefined;
    return {
      ...reached, ...(stillOpen && { progress: { ...reached.progress, openWay: stillOpen } }), ...(isBack && { nextUnseen: true as const }),
    };
  }
  // Where the stops of both directions are, a driver who stays there for ten minutes is still at the same one: a fresh start could not tell.
  const isStillThere = !isLate && current.newestAtMs === current.lastStopAtMs && within(position, last, ETRIKE_STOP_RADIUS_M)
    && (current.unsure || twinsOf(stops, last).length > 0);
  const time = isStillThere && { lastStopAtMs: atMs };
  const isFreeThere = current.unsure && !isLate && !isFull && within(position, last, ETRIKE_STOP_RADIUS_M);
  const place = startedAt ?? here;
  const started = isFreeThere ? { ...place, atMs, ...(within(position, place, START_PLACE_M) && { nearMs: atMs }) } : startedAt;
  return { progress: { ...rest, ...ids, ...time, ...(started && { startedAt: started }), ...(wayBack && { wayBack }),
    ...(open && { openWay: { ...open, ...(current.unsure && time) } }) }, reachedStopId: null, serve: false };
}

const legSeconds = (stops: EtrikeStopPoint[], from: number) =>
  stops[from].legSecondsToNext ?? fallbackLeg(stops[from], stops[(from + 1) % stops.length]).seconds;

/** Legs from the last stop forward (the last stop itself is a full loop), minus time on the leg; below 0 when the driver is late. */
function secondsTo(stops: EtrikeStopPoint[], progress: EtrikeProgress, targetStopId: number, nowMs: number): number {
  const n = stops.length;
  const lastIdx = stops.findIndex((s) => s.id === progress.lastStopId);
  const targetIdx = stops.findIndex((s) => s.id === targetStopId);
  if (lastIdx < 0 || targetIdx < 0) throw new RangeError("etaSecondsTo: the last stop and the target must be stops of the route");
  const steps = (targetIdx - lastIdx + n) % n || n;
  let seconds = 0;
  for (let k = 0; k < steps; k++) seconds += legSeconds(stops, (lastIdx + k) % n);
  return seconds - (nowMs - (progress.lastStopAtMs ?? nowMs)) / 1000;
}

const shownEta = (seconds: number) => Math.max(ETRIKE_MIN_ETA_SECONDS, Math.round(seconds));

/** Seconds until the driver reaches a stop, at least a minute. */
export function etaSecondsTo(stops: EtrikeStopPoint[], progress: EtrikeProgress, targetStopId: number, nowMs: number): number {
  return shownEta(secondsTo(stops, progress, targetStopId, nowMs));
}

/** One ETA per stop in loop order, or none ("starting soon") until a stop is reached and after 10 minutes without one (R3). */
export function vehicleEtas(stops: EtrikeStopPoint[], progress: EtrikeProgress | null, route: RouteRef,
  nowMs: number): EtrikeVehicleEta[] {
  if (isFresh(progress, route, stops, nowMs)) return [];
  return stops.map((s) => ({ stopId: s.id, etaSeconds: etaSecondsTo(stops, progress!, s.id, nowMs) }));
}

// ---- A point on the road between stops ----

/** A place on the route's road, and the stop that an e-trike reaches after it. */
export type EtrikeSpot = LatLon & { measureM: number; nextStopId: number };

/** The loop's road with its stops along it, stop 1 once more at the end; null without a road line that passes them. */
export function loopLine(polyline: string | null, stops: EtrikeStopPoint[]): StopLine | null {
  return polyline && stops.length > 0 ? savedLineForStops({ polyline }, [...stops, stops[0]]) : null;
}

/**
 * Where the loop passes a point, in travel order: one place for each stop that
 * comes next. On an out-and-back road that is two, one for each way; none when
 * the point is not on the route.
 */
export function spotsOnLoop(line: StopLine, stops: EtrikeStopPoint[], point: LatLon): EtrikeSpot[] {
  const spots = new Map<number, EtrikeSpot>();
  for (const { lat, lon, measureM } of passesOf(decodeLine(line.polyline)!, point)) {
    const after = line.stopMeasuresM.findIndex((stopM) => stopM > measureM);
    // The end of the line is stop 1 again, and what runs on past it is on the way to stop 2.
    const nextStopId = stops[(after < 0 ? 1 : after) % stops.length].id;
    if (!spots.has(nextStopId)) spots.set(nextStopId, { lat, lon, measureM, nextStopId });
  }
  return [...spots.values()];
}

const stopBefore = (stops: EtrikeStopPoint[], stopId: number): EtrikeStopPoint | undefined =>
  stops.at(stops.findIndex((s) => s.id === stopId) - 1);

/** For "Which way are you going?": where each way leads. The next stop tells them apart when both lead to the same end. */
export function directionOptions(stops: EtrikeStopPoint[], nextStopIds: number[]): { nextStopId: number; directionLabel: string }[] {
  const labels = directionLabels(stops);
  const options = nextStopIds.map((nextStopId) => ({ nextStopId, directionLabel: labels.get(stopBefore(stops, nextStopId)!.id)! }));
  if (new Set(options.map((o) => o.directionLabel)).size === options.length) return options;
  return options.map((o) => ({ ...o, directionLabel: `towards ${stops.find((s) => s.id === o.nextStopId)!.name}` }));
}

/** "Between A and B" for a point before `nextStopId`, from the stops as they are now. */
export function spotLabel(stops: EtrikeStopPoint[], nextStopId: number): string {
  const next = stops.find((s) => s.id === nextStopId);
  return next ? `Between ${stopBefore(stops, nextStopId)!.name} and ${next.name}` : "On the route";
}

/** The push when an e-trike or the timer ends a wait. A locked phone shows it to anyone, so it never says who or where. */
export function waitEndedText(status: "served" | "expired", atSpot: boolean): { title: string; body: string } {
  return status === "served"
    ? { title: `An e-trike reached your ${atSpot ? "spot" : "stop"}`, body: "Not on board? Open the app to wait for the next one." }
    : { title: `Your wait ended after ${ETRIKE_WAIT_TTL_MS / 60_000} minutes`, body: "Still waiting? Open the app to wait again." };
}

/** Metres along the line where someone on the leg after `stops[leg]` can be; none when they are not on it. */
function onLeg(line: StopLine, leg: number, at: LatLon): number[] {
  const [fromM, toM] = [line.stopMeasuresM[leg], line.stopMeasuresM[leg + 1]];
  return passesOf(decodeLine(line.polyline)!, at).map(({ measureM }) => measureM).filter((m) => m >= fromM && m <= toM);
}

/**
 * Whether a driver on the way to a stop was before a spot at `from` and is past
 * it at `to` (null: at that stop, or past it). Only what is certain counts.
 */
export function wentPast(line: StopLine, stops: EtrikeStopPoint[], nextStopId: number, spot: LatLon, from: LatLon, to: LatLon | null): boolean {
  const leg = (stops.findIndex((s) => s.id === nextStopId) + stops.length - 1) % stops.length;
  const isBefore = (first: number[], second: number[]) => first.length > 0 && second.length > 0 && Math.max(...first) < Math.min(...second);
  const [fromM, spotM] = [onLeg(line, leg, from), onLeg(line, leg, spot)];
  // A stop counts from 60 m before it on: there they have the whole leg before them.
  if (fromM.length === 0 && within(from, stops[leg]!, ETRIKE_STOP_RADIUS_M)) fromM.push(line.stopMeasuresM[leg]!);
  return isBefore(fromM, spotM) && (to === null || isBefore(spotM, onLeg(line, leg, to)));
}

/**
 * Seconds until the driver reaches a spot: the next stop's ETA without the part
 * of the leg after the spot. A driver who is on that leg and past the spot
 * comes again after a whole loop. Null while there are no ETAs.
 */
export function etaToSpot(line: StopLine, stops: EtrikeStopPoint[], progress: EtrikeProgress | null, route: RouteRef,
  spot: EtrikeSpot, driver: LatLon, nowMs: number): number | null {
  const next = stops.findIndex((s) => s.id === spot.nextStopId);
  if (next < 0 || isFresh(progress, route, stops, nowMs)) return null;
  const leg = (next + stops.length - 1) % stops.length;
  const [fromM, toM] = [line.stopMeasuresM[leg], line.stopMeasuresM[leg + 1]];
  const share = Math.min(1, Math.max(0, (toM - spot.measureM) / (toM - fromM || 1)));
  const seconds = secondsTo(stops, progress!, spot.nextStopId, nowMs) - share * legSeconds(stops, leg);

  const driverOnLeg = progress!.lastStopId === stops[leg].id ? onLeg(line, leg, driver) : [];
  const passed = driverOnLeg.length > 0 && driverOnLeg.every((m) => m > spot.measureM + ETRIKE_STOP_RADIUS_M);
  return shownEta(passed ? seconds + stops.reduce((sum, _, i) => sum + legSeconds(stops, i), 0) : seconds);
}

/** Whether a driver's e-trike duty session should be opened, closed or moved to another route. */
export function dutySessionAction(i: { onShift: boolean; serviceClass: string; assignedRouteId: number | null;
  openSessionRouteId: number | null }): "none" | "open" | "close" | "reopen" {
  const wanted = i.onShift && i.serviceClass === "etrike" && i.assignedRouteId !== null;
  if (wanted && i.openSessionRouteId === null) return "open";
  if (wanted && i.openSessionRouteId !== i.assignedRouteId) return "reopen";
  if (!wanted && i.openSessionRouteId !== null) return "close";
  return "none";
}

// ---- Request bodies ----

const pinLat = z.number().min(STOP_PIN_BOUNDS.minLat).max(STOP_PIN_BOUNDS.maxLat);
const pinLon = z.number().min(STOP_PIN_BOUNDS.minLon).max(STOP_PIN_BOUNDS.maxLon);

export const EtrikeStopInput = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120),
  lat: pinLat,
  lon: pinLon,
  isEnd: z.boolean(),
});

/** 2–40 stops; none within 60 m of the stop before it, nor (with 3 or more) the last within 60 m of stop 1 (ruling R15). */
const EtrikeStopList = z.array(EtrikeStopInput).min(ETRIKE_MIN_STOPS).max(ETRIKE_MAX_STOPS).superRefine((stops, ctx) => {
  for (let i = 1; i < stops.length; i++) {
    if (within(stops[i], stops[i - 1], ETRIKE_STOP_RADIUS_M)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i], message: `Stop ${i + 1} is within 60 m of stop ${i}.` });
    }
  }
  const last = stops.length - 1;
  if (stops.length >= 3 && within(stops[last], stops[0], ETRIKE_STOP_RADIUS_M)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [last], message: "The last stop is within 60 m of stop 1." });
  }
});

const routeName = z.string().trim().min(1).max(120);
const routeDescription = z.string().max(1000);
const routeFare = z.number().positive().max(1000)
  .refine((fare) => Math.abs(fare * 100 - Math.round(fare * 100)) < 1e-9, "Use at most 2 decimal places.");
const routeMunicipality = z.enum(APAYAO_MUNICIPALITIES);

export const ReplaceEtrikeStopsBody = z.object({
  expectedVersion: z.number().int().min(1),
  stops: EtrikeStopList.refine((stops) => {
    const ids = stops.flatMap((s) => (s.id === undefined ? [] : [s.id]));
    return new Set(ids).size === ids.length;
  }, "Each stop id may appear only once."),
});

export const CreateEtrikeRouteBody = z.object({
  name: routeName,
  description: routeDescription.nullish(),
  fare: routeFare,
  municipality: routeMunicipality.nullish(),
  // A new route has no stops to keep: any id is accepted and dropped, so every stop is inserted new (ruling R11).
  stops: EtrikeStopList.transform((stops) => stops.map(({ id: _id, ...stop }) => stop)),
}).strict();

export const UpdateEtrikeRouteBody = z.object({
  name: routeName.optional(),
  description: routeDescription.nullable().optional(),
  fare: routeFare.optional(),
  municipality: routeMunicipality.nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

const rowId = z.number().int().positive();
const WaitRequest = z.object({ routeId: rowId, clientRequestId: z.string().trim().min(8).max(120) });
const SpotInput = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  /** Which way they are going, where the road is driven both ways. */
  nextStopId: rowId.optional(),
});

/** Waiting at a stop or at a point on the road, never both. */
export const CreateEtrikeWaitBody = z.union([
  WaitRequest.extend({ stopId: rowId, spot: z.undefined() }),
  WaitRequest.extend({ spot: SpotInput, stopId: z.undefined() }),
]);

export type CreateEtrikeWaitInput = z.infer<typeof CreateEtrikeWaitBody>;
export type CreateEtrikeRouteInput = z.infer<typeof CreateEtrikeRouteBody>;
export type UpdateEtrikeRouteInput = z.infer<typeof UpdateEtrikeRouteBody>;
export type ReplaceEtrikeStopsInput = z.infer<typeof ReplaceEtrikeStopsBody>;

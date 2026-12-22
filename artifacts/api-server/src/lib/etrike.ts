import { z } from "zod";
import { APAYAO_MUNICIPALITIES, type ETRIKE_WAIT_STATUSES } from "@workspace/db";
import { STOP_PIN_BOUNDS } from "./fixed-loop-stops";
import { haversineMeters } from "./trail-distance";

// Pure e-trike hop-on rules: direction labels, leg fallback, reached-stop progress (ruling R2), ETAs, the duty-session
// decision, request bodies, and the response shapes of contract §3 (api-server does not import @workspace/api-zod).

export const ETRIKE_WAIT_TTL_MS = 20 * 60 * 1000;
export const ETRIKE_STOP_RADIUS_M = 60;
export const ETRIKE_STOP_LOOKAHEAD = 2;
export const ETRIKE_PROGRESS_RESET_MS = 10 * 60 * 1000;
export const ETRIKE_TWIN_STOP_RADIUS_M = 100;
export const ETRIKE_LEG_DETOUR = 1.3;
export const ETRIKE_LEG_SPEED_KMH = 20;
export const ETRIKE_MIN_ETA_SECONDS = 60;
export const ETRIKE_RECENT_END_MS = 2 * 60 * 1000;
export const ETRIKE_MIN_STOPS = 2;
export const ETRIKE_MAX_STOPS = 40;

// ---- Response shapes (contract §3, field for field) ----

export type EtrikeWaitStatus = (typeof ETRIKE_WAIT_STATUSES)[number];
export type EtrikeRouteSummary = { id: number; name: string; fare: number; municipality: string | null; stopCount: number; liveVehicleCount: number };
export type EtrikeStop = { id: number; name: string; sequence: number; lat: number; lon: number; isEnd: boolean; directionLabel: string; waitingCount: number };
export type EtrikeVehicleEta = { stopId: number; etaSeconds: number };
export type EtrikeVehicle = { id: number; plateNumber: string | null; lat: number; lon: number; lastStopId: number | null; full: boolean; etas: EtrikeVehicleEta[] };
/** Contract `EtrikeWait`; the name `EtrikeWait` is taken by the DB row type. */
export type EtrikeWaitView = { id: number; routeId: number; stopId: number; status: EtrikeWaitStatus; createdAt: string; expiresAt: string;
  endedAt: string | null; endedReason: string | null };
export type EtrikeRouteDetail = EtrikeRouteSummary & { description: string | null; polyline: string | null; stops: EtrikeStop[];
  vehicles: EtrikeVehicle[]; myWait: EtrikeWaitView | null };
export type DriverEtrikeRoute = { route: EtrikeRouteSummary; stops: EtrikeStop[]; lastStopId: number | null; full: boolean; online: boolean };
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
/** A driver's position along the loop: the last stop reached and when. */
export type EtrikeProgress = { routeId: number; stopsVersion: number; lastStopId: number | null; lastStopAtMs: number | null };

type LatLon = { lat: number; lon: number };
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
function isFresh(progress: EtrikeProgress | null, route: RouteRef, stops: EtrikeStopPoint[], atMs: number): boolean {
  return progress === null
    || progress.routeId !== route.id
    || progress.stopsVersion !== route.stopsVersion
    || progress.lastStopId === null
    || progress.lastStopAtMs === null
    || !stops.some((s) => s.id === progress.lastStopId)
    || atMs - progress.lastStopAtMs > ETRIKE_PROGRESS_RESET_MS;
}

const within = (a: LatLon, b: LatLon, radiusM: number) => haversineMeters(a, b) <= radiusM;

/**
 * Moves a driver's progress for one trustworthy fix (ruling R2). A fresh start reaches the nearest stop within 60 m and
 * serves its waits only when no other stop lies within 100 m (otherwise the direction is ambiguous). Afterwards only the
 * next two stops can be reached, and while still within 60 m of the last stop only the very next one (dwell rule), so an
 * e-trike pausing at an outbound stop never reaches its return twin.
 */
export function advanceProgress(progress: EtrikeProgress | null, route: RouteRef, stops: EtrikeStopPoint[],
  position: LatLon, atMs: number): { progress: EtrikeProgress; reachedStopId: number | null; serve: boolean } {
  const ids = { routeId: route.id, stopsVersion: route.stopsVersion };
  const reach = (stopId: number, serve: boolean) =>
    ({ progress: { ...ids, lastStopId: stopId, lastStopAtMs: atMs }, reachedStopId: stopId, serve });

  if (isFresh(progress, route, stops, atMs)) {
    let nearest: EtrikeStopPoint | null = null;
    let nearestM = Infinity;
    for (const s of stops) {
      const m = haversineMeters(position, s);
      if (m <= ETRIKE_STOP_RADIUS_M && m < nearestM) { nearest = s; nearestM = m; }
    }
    if (nearest) {
      const reached = nearest;
      const twin = stops.some((s) => s.id !== reached.id && within(s, reached, ETRIKE_TWIN_STOP_RADIUS_M));
      return reach(reached.id, !twin);
    }
    return { progress: { ...ids, lastStopId: null, lastStopAtMs: null }, reachedStopId: null, serve: false };
  }

  const current = progress!;
  const n = stops.length;
  const lastIdx = stops.findIndex((s) => s.id === current.lastStopId);
  const dwelling = within(position, stops[lastIdx], ETRIKE_STOP_RADIUS_M);
  const count = Math.min(dwelling ? 1 : ETRIKE_STOP_LOOKAHEAD, n - 1);
  for (let k = 1; k <= count; k++) {
    const candidate = stops[(lastIdx + k) % n];
    if (within(position, candidate, ETRIKE_STOP_RADIUS_M)) return reach(candidate.id, true);
  }
  return { progress: { ...current, ...ids }, reachedStopId: null, serve: false };
}

/** Seconds until the driver reaches a stop: legs from the last stop forward (the last stop itself is a full loop), minus time on the leg. */
export function etaSecondsTo(stops: EtrikeStopPoint[], progress: EtrikeProgress, targetStopId: number, nowMs: number): number {
  const n = stops.length;
  const lastIdx = stops.findIndex((s) => s.id === progress.lastStopId);
  const targetIdx = stops.findIndex((s) => s.id === targetStopId);
  if (lastIdx < 0 || targetIdx < 0) throw new RangeError("etaSecondsTo: the last stop and the target must be stops of the route");
  const steps = (targetIdx - lastIdx + n) % n || n;
  let seconds = 0;
  for (let k = 0; k < steps; k++) {
    const from = stops[(lastIdx + k) % n];
    seconds += from.legSecondsToNext ?? fallbackLeg(from, stops[(lastIdx + k + 1) % n]).seconds;
  }
  seconds -= (nowMs - (progress.lastStopAtMs ?? nowMs)) / 1000;
  return Math.max(ETRIKE_MIN_ETA_SECONDS, Math.round(seconds));
}

/** One ETA per stop in loop order, or none ("starting soon") until a stop is reached and after 10 minutes without one (R3). */
export function vehicleEtas(stops: EtrikeStopPoint[], progress: EtrikeProgress | null, route: RouteRef,
  nowMs: number): EtrikeVehicleEta[] {
  if (isFresh(progress, route, stops, nowMs)) return [];
  return stops.map((s) => ({ stopId: s.id, etaSeconds: etaSecondsTo(stops, progress!, s.id, nowMs) }));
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

export const CreateEtrikeWaitBody = z.object({
  routeId: z.number().int().positive(),
  stopId: z.number().int().positive(),
  clientRequestId: z.string().trim().min(8).max(120),
});

export type CreateEtrikeRouteInput = z.infer<typeof CreateEtrikeRouteBody>;
export type UpdateEtrikeRouteInput = z.infer<typeof UpdateEtrikeRouteBody>;
export type ReplaceEtrikeStopsInput = z.infer<typeof ReplaceEtrikeStopsBody>;

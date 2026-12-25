/**
 * Pure helpers for the e-trike route screens: what is known about a route
 * now, the fare and arrival lines, the route-list subtitle and the stop
 * chosen for the passenger by default. Unit tested with node:test.
 */
import {
  decodeRoutePolyline,
  type EtrikeRouteDetail,
  type EtrikeRouteSummary,
  type EtrikeStop,
  type EtrikeVehicle,
  type MapEtrikeRoute,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import type { WaitPlace } from "./etrike-wait";
import { LIVE_STALE_MS, updatedText } from "./live-map";
import type { LatLng } from "./map-focus";
import type { MapStopPin } from "./map-pins";
import { OLD_SERVER_ROUTES } from "./old-server";
import { formatReceiptPeso } from "./receipt-view";
import {
  buildRouteLine,
  classifyPoint,
  pointFromParams,
  snapToRoute,
  walkText,
  type LatLon,
  type RouteLine,
} from "./route-point";
import { distanceMeters } from "./terminal-pickup";

export const ETRIKE_POLL_MS = 10_000;
/** An opposite-direction stop this close to the nearest one makes the app ask which direction. */
export const ETRIKE_TWIN_STOP_RADIUS_M = 100;

export const NO_ETRIKE_COPY = "No e-trike on this route right now";
const ALL_FULL_COPY = "E-trikes on this route are full right now";
/** `count`: all of them, full ones too, because the map next to this line draws them all. */
const noTimeCopy = (count: number): string => `${count} ${count === 1 ? "e-trike is" : "e-trikes are"} on this route. No time yet.`;

export function etrikeFareLine(fare: number): string {
  return `${formatReceiptPeso(fare)}, pay on board. Student, senior and PWD discounts apply on board.`;
}

const minutesText = (seconds: number): string => `${Math.max(1, Math.round(seconds / 60))} min`;

/**
 * The soonest e-trike to `stopId`. Full e-trikes are skipped so the line
 * never promises a ride the passenger cannot take. `atStop` names the stop,
 * for somebody who is not waiting at it.
 */
export function etrikeEtaLine(vehicles: readonly EtrikeVehicle[], stopId: number, atStop?: string): string {
  if (vehicles.length === 0) return NO_ETRIKE_COPY;
  const etas = vehicles
    .filter((vehicle) => !vehicle.full)
    .flatMap((vehicle) => vehicle.etas.filter((eta) => eta.stopId === stopId).map((eta) => eta.etaSeconds));
  if (etas.length > 0) {
    return `Next e-trike ${atStop ? `at ${atStop} ` : ""}in about ${minutesText(Math.min(...etas))}`;
  }
  return vehicles.every((vehicle) => vehicle.full) ? ALL_FULL_COPY : noTimeCopy(vehicles.length);
}

/** When the next e-trike comes to the place where they wait, or want to wait. */
export function etrikeArrivalText(input: {
  vehicles: readonly EtrikeVehicle[];
  place: WaitPlace | null;
  /** The server knows they wait there, so it also says when one reaches the spot. */
  waitingThere: boolean;
  stopName: (stopId: number) => string | undefined;
}): string {
  const { vehicles, place, waitingThere, stopName } = input;
  if (!place) return vehicles.length === 0 ? NO_ETRIKE_COPY : "Choose where you will wait.";
  if (place.kind === "stop") return etrikeEtaLine(vehicles, place.stopId);
  const toMe = vehicles.flatMap((v) => (waitingThere && !v.full && v.etaToMySpotSeconds != null ? [v.etaToMySpotSeconds] : []));
  if (toMe.length > 0) return `${minutesText(Math.min(...toMe))} to you`;
  return etrikeEtaLine(vehicles, place.nextStopId, stopName(place.nextStopId) ?? "the next stop");
}

export function etrikeRouteSubtitle(
  route: Pick<EtrikeRouteSummary, "fare" | "liveVehicleCount">,
): string {
  const count = route.liveVehicleCount;
  const live =
    count <= 0
      ? "No e-trike right now"
      : `${count} ${count === 1 ? "e-trike" : "e-trikes"} on the route`;
  return `${formatReceiptPeso(route.fare)} · ${live}`;
}

/** The list of routes: from the server, else from the phone. Null: nothing is known. */
export function etrikeRouteRows(input: {
  live: readonly EtrikeRouteSummary[] | undefined;
  /** The number of e-trikes in `live` is of now. */
  current: boolean;
  saved: MapRoutesResponse | undefined;
}): { id: number; name: string; subtitle: string | undefined }[] | null {
  const { live, current, saved } = input;
  if (live) {
    return live.map((route) => ({
      id: route.id,
      name: route.name,
      subtitle: current ? etrikeRouteSubtitle(route) : formatReceiptPeso(route.fare),
    }));
  }
  if (!saved) return null;
  return saved.etrikeRoutes.map((route) => {
    const { name, fare } = savedRoute(saved, route);
    return { id: route.id, name, subtitle: fare === null ? undefined : formatReceiptPeso(fare) };
  });
}

export type DefaultStop = { kind: "none" } | { kind: "stop"; stopId: number } | { kind: "ask"; stopIds: number[] };

/**
 * The stop to preselect for a passenger who is not waiting yet. Nothing is
 * picked until the phone has a real fix: the Apayao fallback point would
 * choose a stop the passenger is not at. When the nearest stop has an
 * opposite-direction twin across the road, the app asks which direction
 * instead of guessing.
 */
export function pickDefaultStop(
  stops: readonly EtrikeStop[],
  here: { lat: number; lon: number; isFallback: boolean } | null,
): DefaultStop {
  if (here == null || here.isFallback || stops.length === 0) return { kind: "none" };

  let nearest = stops[0];
  let nearestM = distanceMeters(here, nearest);
  for (const stop of stops.slice(1)) {
    const m = distanceMeters(here, stop);
    if (m < nearestM || (m === nearestM && stop.sequence < nearest.sequence)) {
      nearest = stop;
      nearestM = m;
    }
  }

  const twins = stops.filter(
    (stop) =>
      stop.directionLabel !== nearest.directionLabel &&
      distanceMeters(nearest, stop) <= ETRIKE_TWIN_STOP_RADIUS_M,
  );
  if (twins.length === 0) return { kind: "stop", stopId: nearest.id };

  return {
    kind: "ask",
    stopIds: [nearest, ...twins].sort((a, b) => a.sequence - b.sequence).map((stop) => stop.id),
  };
}

/** Opened from Home with "Pick me up here", and the place that was tapped, if any. */
export function etrikeStart(params: Record<string, string | string[] | undefined>): { spot: LatLon | null } | null {
  return params.pickup === "1" ? { spot: pointFromParams(params) } : null;
}

export type EtrikeScreenStop = Omit<EtrikeStop, "waitingCount"> & {
  /** Null while it is not known how many wait now. */
  waitingCount: number | null;
};

/** A stop in the list under the map; `pin` is its pin there. */
export function etrikeStopRow(
  stop: Pick<EtrikeScreenStop, "name" | "directionLabel" | "waitingCount">,
  pin: Pick<MapStopPin, "number" | "selected">,
): { subtitle: string; accessibilityLabel: string } {
  const more = [stop.directionLabel, stop.waitingCount === null ? "" : `${stop.waitingCount} waiting`].filter(Boolean);
  return {
    subtitle: more.join(" · "),
    accessibilityLabel: [`Stop ${pin.number}`, stop.name, ...more, ...(pin.selected ? ["selected"] : [])].join(", "),
  };
}

export interface EtrikeScreenRoute {
  name: string;
  fare: number | null;
  stops: EtrikeScreenStop[];
  /** Vehicles, times and waiting numbers are of now; otherwise there are none. */
  current: boolean;
  vehicles: EtrikeVehicle[];
  /** Why there is nothing about now; null while asking. */
  notice: string | null;
  /** To pick a spot on; null: only the stops. */
  line: RouteLine | null;
  /** What to draw. `dotted`: only from stop to stop, not a road. */
  path: LatLng[];
  dotted: boolean;
  roadNote: string | null;
  /** The saved road belongs to other stops than the route has now. */
  stopsChanged: boolean;
}

export interface ScreenRouteInput {
  routeId: number;
  /** The route's own answer, with the e-trikes on it. */
  live: EtrikeRouteDetail | undefined;
  liveAt: number;
  liveFailed: boolean;
  /** The lines and stops of all routes, kept on the phone. */
  saved: MapRoutesResponse | undefined;
  savedAt: number;
  offline: boolean;
  nowMs: number;
}

/** An old server's map has no stop ids or fare: nothing may be sent with its numbers. */
function savedRoute(saved: MapRoutesResponse, route: MapEtrikeRoute) {
  const old = saved.version === OLD_SERVER_ROUTES;
  return {
    name: route.name,
    fare: old ? null : route.fare,
    stops: route.stops.map((stop): EtrikeScreenStop => ({ ...stop, id: old ? -stop.id : stop.id, waitingCount: null })),
  };
}

/** The route as far as it is known: from the server, else from the phone. Null: nothing is known. */
export function etrikeScreenRoute(input: ScreenRouteInput): EtrikeScreenRoute | null {
  const { live, saved, offline, liveFailed, nowMs } = input;
  const map = saved?.etrikeRoutes.find((route) => route.id === input.routeId);
  const base = live ?? (saved && map && savedRoute(saved, map));
  if (!base) return null;

  const age = nowMs - input.liveAt;
  const current = !!live && !offline && !liveFailed && age > -LIVE_STALE_MS && age < LIVE_STALE_MS;
  const notice =
    offline || liveFailed
      ? `${offline ? "No signal." : "Can't update right now."} ${updatedText(live ? input.liveAt : input.savedAt, nowMs)}`
      : null;
  const stops = base.stops.map((stop) => ({ ...stop, waitingCount: current ? stop.waitingCount : null }));

  const old = saved?.version === OLD_SERVER_ROUTES;
  const sameStops = !!map && map.stops.length === stops.length && map.stops.every((stop, i) => stop.id === stops[i]!.id);
  const line = map && !old && sameStops ? buildRouteLine(map.line, map.stops.map((stop) => String(stop.id)), true) : null;
  // The route's own line may be a guess in straight lines; the map's never is.
  const road = map && !old ? map.line?.polyline : (live?.polyline ?? map?.line?.polyline);
  const drawn = road ? decodeRoutePolyline(road) : [];
  const dotted = drawn.length < 2;
  const corners = stops.map((stop) => ({ latitude: stop.lat, longitude: stop.lon }));
  return {
    name: base.name,
    fare: base.fare,
    stops,
    current,
    vehicles: current ? live.vehicles : [],
    notice,
    line,
    path: dotted ? [...corners, ...corners.slice(0, 1)] : drawn,
    dotted,
    roadNote: dotted && saved ? "The road line is not ready. Stops are correct." : null,
    stopsChanged: !!map && !old && !!live && !sameStops,
  };
}

/** Over 2 km away, the app asks before it tells a driver that they are waiting. */
export function farFromRouteText(
  route: Pick<EtrikeScreenRoute, "line" | "stops">,
  here: (LatLon & { isFallback: boolean }) | null,
): string | null {
  if (!here || here.isFallback || route.stops.length === 0) return null;
  const distanceM = route.line
    ? snapToRoute(route.line, here)[0]!.distanceM
    : Math.min(...route.stops.map((stop) => distanceMeters(here, stop)));
  return classifyPoint(distanceM) === "far" ? `You are ${walkText(distanceM)} from this route.` : null;
}

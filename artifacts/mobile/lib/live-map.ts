/**
 * What the live map on Home shows: which vehicles may still be shown, the
 * counts, and the lines and stops for the chosen service. Pure, so it is
 * unit tested with node:test; hooks/useLiveMap.ts feeds it.
 */
import {
  decodeRoutePolyline,
  directionTown,
  formatManilaDay,
  formatManilaTime,
  getManilaDate,
  manilaDatePlus,
  type MapLine,
  type MapLiveResponse,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import type { MapLineSpec } from "@/components/map/AppMap";
import type { MapStopPin, MapVehiclePin } from "./map-pins";
import { OLD_SERVER_ROUTES } from "./old-server";

export const LIVE_POLL_MS = 10_000;
/** After this long without an answer every vehicle leaves the map. */
export const LIVE_STALE_MS = 30_000;
/** React Native has no limit of its own; a dead connection must not block the next poll. */
export const LIVE_TIMEOUT_MS = 15_000;
/** The lines are a bigger answer than the vehicles, so on a weak signal they get longer. */
export const ROUTES_TIMEOUT_MS = 30_000;
/** The server allows its lines and stops to be kept this long. */
export const ROUTES_MAX_AGE_MS = 5 * 60_000;
/** An answer built this much earlier than the last one is not late: the server's clock changed. */
const MAX_LATE_MS = 60_000;

export type ServiceKind = "ejeep" | "etrike" | "ctrike";
export type HomeFilter = "all" | ServiceKind;
export type EjeepDirection = "to_asc" | "to_pudtol";

/** What the person chose to see. */
export interface HomeView {
  filter: HomeFilter;
  /** The e-trike route, once one is chosen. */
  routeId: number | null;
  /** The e-jeep direction with arrows and stops. */
  direction: EjeepDirection;
}

/** `off`: an old server without a live map. */
export type LiveState = "loading" | "live" | "stale" | "off";

export interface LiveInput {
  /** The phone has no signal. */
  offline: boolean;
  /** The last answer; null when the server has no live map. */
  data: MapLiveResponse | null | undefined;
  dataUpdatedAt: number;
  isError: boolean;
  /** When Home came in front and began asking. */
  askingSinceMs: number;
  nowMs: number;
}

function liveState(input: LiveInput): LiveState {
  const { offline, data, nowMs } = input;
  if (data === null) return "off";
  if (offline) return "stale";
  const age = nowMs - input.dataUpdatedAt;
  // An answer may come just after `nowMs` was read. Any earlier: the phone's
  // clock was turned back, so the age is unknown.
  if (data && age > -LIVE_POLL_MS && age < LIVE_STALE_MS) return "live";
  const asking = nowMs - input.askingSinceMs;
  return input.isError || asking < -LIVE_POLL_MS || asking >= LIVE_STALE_MS ? "stale" : "loading";
}

/** Without positions that were already old when the server answered (by its own clock). */
function withoutOldPositions(live: MapLiveResponse): MapLiveResponse {
  const oldest = Date.parse(live.generatedAt) - live.staleAfterSeconds * 1000;
  const fresh = <V extends { capturedAt: string }>(part: { vehicles: V[] }) => {
    const vehicles = part.vehicles.filter((v) => Date.parse(v.capturedAt) >= oldest);
    return { online: vehicles.length, vehicles };
  };
  return { ...live, ejeep: fresh(live.ejeep), etrikes: fresh(live.etrikes), ctrikes: fresh(live.ctrikes) };
}

/** The state of the live map, and its vehicles only while they can be trusted. */
export function liveView(input: LiveInput): { state: LiveState; live: MapLiveResponse | null } {
  const state = liveState(input);
  return { state, live: state === "live" && input.data ? withoutOldPositions(input.data) : null };
}

/**
 * The newer of two answers. An e-jeep position from the live stream can be
 * newer than the poll that comes after it; then that position stays.
 */
export function newestLive(
  old: MapLiveResponse | null | undefined,
  next: MapLiveResponse | null,
): MapLiveResponse | null {
  if (!old || !next) return next;
  const late = Date.parse(old.generatedAt) - Date.parse(next.generatedAt);
  if (late > 0 && late < MAX_LATE_MS) return old;
  const vehicles = next.ejeep.vehicles.map((vehicle) => {
    const known = old.ejeep.vehicles.find((v) => v.id === vehicle.id);
    const ahead = known ? Date.parse(known.capturedAt) - Date.parse(vehicle.capturedAt) : 0;
    return known && ahead > 0 && ahead < MAX_LATE_MS
      ? { ...vehicle, lat: known.lat, lon: known.lon, capturedAt: known.capturedAt }
      : vehicle;
  });
  return vehicles.every((v, i) => v === next.ejeep.vehicles[i])
    ? next
    : { ...next, ejeep: { ...next.ejeep, vehicles } };
}

/** The answer with the e-jeep at its position from the live stream, if that is newer. */
export function moveEjeep<L extends MapLiveResponse | null | undefined>(
  live: L,
  fix: { lat: number; lon: number; ts: number },
): L {
  // The stream does not name the e-jeep; there is one.
  const vehicle = live?.ejeep.vehicles[0];
  if (!live || !vehicle || fix.ts <= Date.parse(vehicle.capturedAt)) return live;
  const moved = { ...vehicle, lat: fix.lat, lon: fix.lon, capturedAt: new Date(fix.ts).toISOString() };
  return { ...live, ejeep: { ...live.ejeep, vehicles: [moved, ...live.ejeep.vehicles.slice(1)] } };
}

const PARTS = { ejeep: "ejeep", etrike: "etrikes", ctrike: "ctrikes" } as const;

/** The words under a service button; empty when an old server cannot tell. */
export function serviceCount(live: MapLiveResponse | null, service: ServiceKind, state: LiveState): string {
  if (state === "off") return "";
  if (state === "loading") return "—";
  const part = PARTS[service];
  if (!live || live.unavailable.includes(part)) return "no update";
  const { online } = live[part];
  return online === 0 ? "none now" : `${online} online`;
}

/** Sure that nothing is online: every part was read, and all are empty. */
export function nothingOnline(live: MapLiveResponse | null): boolean {
  return (
    !!live &&
    live.unavailable.length === 0 &&
    live.ejeep.online + live.etrikes.online + live.ctrikes.online === 0
  );
}

export function toggleFilter(current: HomeFilter, tapped: ServiceKind): HomeFilter {
  return current === tapped ? "all" : tapped;
}

/** The chosen e-trike route if it still exists; the only one is chosen by itself. */
export function shownRouteId(routes: MapRoutesResponse | undefined, chosen: number | null): number | null {
  const ids = routes?.etrikeRoutes.map((route) => route.id) ?? [];
  if (chosen !== null && ids.includes(chosen)) return chosen;
  return ids.length === 1 ? ids[0]! : null;
}

/** A running e-jeep decides the direction; else the person's choice, else the next trip. */
export function homeDirection(
  live: MapLiveResponse | null,
  chosen: EjeepDirection | null,
): { direction: EjeepDirection; running: boolean } {
  const running = live?.ejeep.vehicles.find((v) => v.status !== "between_trips" && v.direction);
  if (running?.direction) return { direction: running.direction, running: true };
  return { direction: chosen ?? live?.nextEjeepDeparture?.direction ?? "to_asc", running: false };
}

/** The id of a vehicle's pin; lib/home-popup.ts finds the vehicle by it. */
export const vehiclePinId = (service: ServiceKind, id: number | string): string => `${service}-${id}`;

export function homeVehicles(
  live: MapLiveResponse | null,
  { filter, routeId }: Pick<HomeView, "filter" | "routeId">,
): MapVehiclePin[] {
  if (!live) return [];
  const pins: MapVehiclePin[] = [];
  const shows = (service: ServiceKind) => filter === "all" || filter === service;
  if (shows("ejeep")) {
    for (const v of live.ejeep.vehicles) {
      const heading = v.status !== "between_trips" && v.nextStopName ? `, heading to ${v.nextStopName}` : "";
      pins.push({
        id: vehiclePinId("ejeep", v.id),
        latitude: v.lat,
        longitude: v.lon,
        kind: "ejeep",
        full: v.placesFree === 0,
        label: "E-jeep",
        accessibilityLabel: `E-jeep${heading}${v.placesFree === 0 ? ", full" : ""}`,
      });
    }
  }
  if (shows("etrike")) {
    for (const v of live.etrikes.vehicles) {
      if (filter === "etrike" && routeId !== null && v.routeId !== routeId) continue;
      pins.push({
        id: vehiclePinId("etrike", v.id),
        latitude: v.lat,
        longitude: v.lon,
        kind: "etrike",
        full: v.full,
        label: "E-trike",
        accessibilityLabel: `E-trike, ${v.routeName}${v.full ? ", full" : ""}`,
      });
    }
  }
  if (shows("ctrike")) {
    for (const v of live.ctrikes.vehicles) {
      pins.push({
        id: vehiclePinId("ctrike", v.driverId),
        latitude: v.lat,
        longitude: v.lon,
        kind: "ctrike",
        label: "Available c-trike",
        accessibilityLabel: "Available c-trike",
      });
    }
  }
  return pins;
}

export function homeLines(
  routes: MapRoutesResponse | undefined,
  { filter, routeId, direction }: HomeView,
): MapLineSpec[] {
  if (!routes) return [];
  const spec = (id: string, kind: "ejeep" | "etrike", line: MapLine, arrows: boolean, dimmed: boolean) => ({
    id,
    kind,
    arrows,
    dimmed,
    coords: decodeRoutePolyline(line.polyline),
  });
  const lines: MapLineSpec[] = [];
  if (filter === "all" || filter === "ejeep") {
    const one = filter === "ejeep";
    for (const d of routes.ejeep?.directions ?? []) {
      if (d.line) lines.push(spec(`ejeep-${d.direction}`, "ejeep", d.line, one && d.direction === direction, one && d.direction !== direction));
    }
    // The bright line last, so it lies on top where both use the same road.
    lines.sort((a, b) => Number(b.dimmed) - Number(a.dimmed));
  }
  if (filter === "all" || filter === "etrike") {
    const chosen = filter === "etrike" ? routeId : null;
    for (const route of routes.etrikeRoutes) {
      if (!route.line || (chosen !== null && route.id !== chosen)) continue;
      lines.push(spec(`etrike-${route.id}`, "etrike", route.line, chosen !== null, false));
    }
  }
  return lines;
}

export function homeStops(
  routes: MapRoutesResponse | undefined,
  { filter, routeId, direction }: HomeView,
): MapStopPin[] {
  if (!routes) return [];
  if (filter === "all" || filter === "ejeep") {
    const small = filter === "all";
    // An old server gives the stops of both directions as one list.
    const mixed = routes.version === OLD_SERVER_ROUTES;
    const seen = new Set<string>();
    return (routes.ejeep?.directions ?? [])
      .filter((d) => small || mixed || d.direction === direction)
      .flatMap((d) => d.stops.map((stop, i) => ({ ...stop, number: small || mixed ? null : i + 1 })))
      .flatMap((stop): MapStopPin[] => {
        if (stop.lat === null || stop.lon === null || seen.has(stop.key)) return [];
        seen.add(stop.key);
        return [
          {
            id: stop.key,
            number: stop.number,
            small,
            line: "ejeep",
            name: stop.name,
            latitude: stop.lat,
            longitude: stop.lon,
            badge: "",
            selected: false,
            accessibilityLabel: `${stop.name}, e-jeep stop`,
          },
        ];
      });
  }
  const route = filter === "etrike" ? routes.etrikeRoutes.find((r) => r.id === routeId) : undefined;
  return (route?.stops ?? []).map((stop, i) => ({
    id: stop.id,
    number: i + 1,
    line: "etrike",
    name: stop.name,
    latitude: stop.lat,
    longitude: stop.lon,
    badge: "",
    selected: false,
    accessibilityLabel: [stop.name, stop.directionLabel, "e-trike stop"].filter(Boolean).join(", "),
  }));
}

/**
 * "Pudtol at 7:30 AM", "Pudtol tomorrow at 6:30 AM", or null when none is
 * planned. A trip that has not left yet can still be booked for 20 minutes
 * (and longer while boarding), so its time may have passed: then it says so.
 */
export function departurePlace(live: MapLiveResponse): string | null {
  const next = live.nextEjeepDeparture;
  if (!next) return null;
  const town = directionTown(next.direction === "to_asc" ? "to_pudtol" : "to_asc");
  const today = getManilaDate(new Date(live.generatedAt));
  if (Date.parse(next.departureAt) < Date.parse(live.generatedAt)) {
    return `${town} late, it was due at ${formatManilaTime(next.departureAt)}`;
  }
  const date = getManilaDate(new Date(next.departureAt));
  const day = date === today ? "" : date === manilaDatePlus(today, 1) ? " tomorrow" : ` on ${formatManilaDay(date)}`;
  return `${town}${day} at ${formatManilaTime(next.departureAt)}`;
}

export function nextDepartureText(live: MapLiveResponse): string {
  const place = departurePlace(live);
  return place ? `Next e-jeep leaves ${place}.` : "No more e-jeep trips today.";
}

/** Whether to ask for the lines and stops again. */
export function askRoutesAgain(
  saved: { version: string | undefined; updatedAt: number; liveKnown: boolean },
  nowMs: number,
): boolean {
  const age = nowMs - saved.updatedAt;
  if (age < 0 || age >= ROUTES_MAX_AGE_MS) return true;
  // The server was updated since: get the real lines now.
  return saved.version === OLD_SERVER_ROUTES && saved.liveKnown;
}

/** "Last updated 4:43 PM.", with the day when it was not today. */
export function updatedText(at: number, nowMs: number): string {
  const date = getManilaDate(new Date(at));
  const day = date === getManilaDate(new Date(nowMs)) ? "" : `${formatManilaDay(date)}, `;
  return `Last updated ${day}${formatManilaTime(new Date(at).toISOString())}.`;
}

/** Runs a request that is given up after `ms`, or when `outer` stops. */
export async function limited<T>(
  ask: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal,
): Promise<T> {
  const request = new AbortController();
  const stop = () => request.abort();
  if (outer?.aborted) stop();
  outer?.addEventListener("abort", stop);
  const timer = setTimeout(stop, ms);
  try {
    return await ask(request.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}

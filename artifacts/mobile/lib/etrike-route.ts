/**
 * Pure helpers for the e-trike route screens: the fare line, the ETA line
 * for the chosen stop, the route-list subtitle and the stop chosen for the
 * passenger by default. Generated types are imported as types only, so it
 * is unit tested with node:test.
 */
import type {
  EtrikeRouteSummary,
  EtrikeStop,
  EtrikeVehicle,
  EtrikeWait,
} from "@workspace/api-client-react";
import { formatReceiptPeso } from "./receipt-view";
import { distanceMeters } from "./terminal-pickup";

export const ETRIKE_POLL_MS = 10_000;
/** An opposite-direction stop this close to the nearest one makes the app ask which direction. */
export const ETRIKE_TWIN_STOP_RADIUS_M = 100;

export const NO_ETRIKE_COPY = "No e-trike on this route right now";
const ALL_FULL_COPY = "E-trikes on this route are full right now";
const STARTING_SOON_COPY = "An e-trike is starting soon";

export function etrikeFareLine(fare: number): string {
  return `${formatReceiptPeso(fare)}, pay on board. Student, senior and PWD discounts apply on board.`;
}

/**
 * The soonest e-trike to `stopId`. Full e-trikes are skipped so the line
 * never promises a ride the passenger cannot take.
 */
export function etrikeEtaLine(vehicles: readonly EtrikeVehicle[], stopId: number): string {
  if (vehicles.length === 0) return NO_ETRIKE_COPY;
  let soonest: number | null = null;
  for (const vehicle of vehicles) {
    if (vehicle.full) continue;
    for (const eta of vehicle.etas) {
      if (eta.stopId !== stopId) continue;
      if (soonest == null || eta.etaSeconds < soonest) soonest = eta.etaSeconds;
    }
  }
  if (soonest != null) {
    return `Next e-trike in about ${Math.max(1, Math.round(soonest / 60))} min`;
  }
  return vehicles.every((vehicle) => vehicle.full) ? ALL_FULL_COPY : STARTING_SOON_COPY;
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

export type DefaultStop =
  | { kind: "none" }
  | { kind: "stop"; stopId: number }
  | { kind: "ask"; stopIds: number[] };

/**
 * The stop to preselect for the passenger. A live wait on this route wins:
 * the passenger reopening the screen sees the ETA for the stop they are
 * waiting at, whatever the GPS says. Otherwise nothing is picked until the
 * phone has a real fix: the Apayao fallback point would choose a stop the
 * passenger is not at. When the nearest stop has an opposite-direction twin
 * across the road, the app asks which direction instead of guessing.
 */
export function pickDefaultStop(
  stops: readonly EtrikeStop[],
  here: { lat: number; lon: number; isFallback: boolean } | null,
  live?: {
    routeId: number;
    wait: Pick<EtrikeWait, "routeId" | "stopId" | "status"> | null;
  },
): DefaultStop {
  const wait = live?.wait;
  if (
    wait &&
    wait.routeId === live.routeId &&
    wait.status === "waiting" &&
    stops.some((stop) => stop.id === wait.stopId)
  ) {
    return { kind: "stop", stopId: wait.stopId };
  }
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

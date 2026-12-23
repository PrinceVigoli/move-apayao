/**
 * View models for the pins RouteMap draws: e-trike stops, e-trikes on a
 * route and nearby c-trikes. Pure (generated types are imported as types
 * only), so it is unit tested with node:test.
 */
import type {
  EtrikeStop,
  EtrikeVehicle,
  NearbyDriver,
} from "@workspace/api-client-react";
import { vehicleKind, type VehicleKind } from "./vehicle-icon";

export interface MapStopPin {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  /** Visible text above the stop, e.g. "3 waiting"; empty when nobody waits. */
  badge: string;
  selected: boolean;
  accessibilityLabel: string;
}

export interface MapVehiclePin {
  id: string;
  latitude: number;
  longitude: number;
  kind: VehicleKind;
  label: string;
  accessibilityLabel: string;
}

export function etrikeStopPins(
  stops: readonly EtrikeStop[],
  selectedStopId: number | null,
): MapStopPin[] {
  return stops.map((s) => {
    const waiting = s.waitingCount > 0 ? `${s.waitingCount} waiting` : "";
    return {
      id: s.id,
      name: s.name,
      latitude: s.lat,
      longitude: s.lon,
      badge: waiting,
      selected: s.id === selectedStopId,
      accessibilityLabel: `${s.name}, ${s.directionLabel}, ${waiting || "nobody waiting"}`,
    };
  });
}

export function etrikeVehiclePins(
  vehicles: readonly EtrikeVehicle[],
): MapVehiclePin[] {
  return vehicles.map((v) => ({
    id: `etrike-${v.id}`,
    latitude: v.lat,
    longitude: v.lon,
    kind: "etrike",
    label: (v.plateNumber ?? "E-trike") + (v.full ? " · Full" : ""),
    accessibilityLabel:
      "E-trike" +
      (v.plateNumber ? ` ${v.plateNumber}` : "") +
      (v.full ? ", full" : ""),
  }));
}

/** Nearby c-trikes only: LGU e-trikes and e-jeeps are never shown here. */
export function ctrikeVehiclePins(
  drivers: readonly NearbyDriver[],
): MapVehiclePin[] {
  const pins: MapVehiclePin[] = [];
  for (const d of drivers) {
    if (d.serviceClass === "etrike" || d.serviceClass === "ejeep") continue;
    if (d.currentLat == null || d.currentLon == null) continue;
    pins.push({
      id: d.userId,
      latitude: d.currentLat,
      longitude: d.currentLon,
      kind: vehicleKind({
        serviceClass: d.serviceClass,
        vehicleType: d.vehicleType,
      }),
      label: "Available c-trike",
      accessibilityLabel: "Available c-trike",
    });
  }
  return pins;
}

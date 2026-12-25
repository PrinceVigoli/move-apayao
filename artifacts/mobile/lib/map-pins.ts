/**
 * View models for the pins the map draws: e-trike stops, e-trikes on a
 * route and nearby c-trikes. Pure (generated types are imported as types
 * only), so it is unit tested with node:test.
 */
import type {
  EtrikeStop,
  EtrikeVehicle,
  NearbyDriver,
} from "@workspace/api-client-react";
import type { StopLine } from "./map-tokens";
import { vehicleKind, type VehicleKind } from "./vehicle-icon";

export interface MapStopPin {
  /** An e-trike stop id, or an e-jeep stop key. */
  id: number | string;
  /** Place in driving order, from 1; null draws an unnumbered stop. */
  number: number | null;
  /** Whose stop it is: gives the ring its colour. */
  line: StopLine;
  name: string;
  latitude: number;
  longitude: number;
  /** Visible text above the stop, e.g. "3 waiting"; empty when nobody waits. */
  badge: string;
  selected: boolean;
  /** A small dot, for a map that shows everything at once. */
  small?: boolean;
  accessibilityLabel: string;
}

export interface MapVehiclePin {
  id: string;
  latitude: number;
  longitude: number;
  kind: VehicleKind;
  /** No place left: the pin then also says "Full". */
  full?: boolean;
  /** Its last position is old: the assigned vehicle is then drawn grey. */
  old?: boolean;
  /** Its card is open: the pin has a ring and lies above the other vehicles. */
  selected?: boolean;
  label: string;
  accessibilityLabel: string;
}

export interface TerminalPin {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  /** Visible badge text, e.g. "Terminal: 3 waiting"; empty when nobody waits. */
  waitingLabel: string;
  /** Spoken label, e.g. "Luna Plaza terminal, 3 trikes waiting". */
  accessibilityLabel: string;
}

export function stopNumberText(pin: Pick<MapStopPin, "number">): string {
  return pin.number === null ? "" : String(pin.number);
}

/** Words above a vehicle, so "full" never depends on colour alone. */
export function vehicleBadge(pin: Pick<MapVehiclePin, "full">): string {
  return pin.full ? "Full" : "";
}

/** What a pin says besides its name: the second line of the bubble a tap opens. */
export function besidesName(label: string | undefined, name: string): string | undefined {
  const rest = (label ?? "")
    // A full vehicle is written "ABC 123 · Full" and said "E-trike ABC 123, full".
    .replace(name.replace(" · Full", ", full"), "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : undefined;
}

export function etrikeStopPins(
  /** `waitingCount` null: not known how many wait now. */
  stops: readonly (Omit<EtrikeStop, "waitingCount"> & { waitingCount: number | null })[],
  selectedStopId: number | null,
): MapStopPin[] {
  return stops.map((s, index) => {
    const waiting = s.waitingCount ? `${s.waitingCount} waiting` : "";
    const spoken = s.waitingCount === 0 ? "nobody waiting" : waiting;
    return {
      id: s.id,
      number: index + 1,
      line: "etrike",
      name: s.name,
      latitude: s.lat,
      longitude: s.lon,
      badge: waiting,
      selected: s.id === selectedStopId,
      accessibilityLabel: [s.name, s.directionLabel, spoken].filter(Boolean).join(", "),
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
    full: v.full,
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

/** The same pins, with the one whose card is open marked. */
export function withSelected(pins: MapVehiclePin[], id: string | null | undefined): MapVehiclePin[] {
  return pins.map((pin) => (pin.id === id ? { ...pin, selected: true } : pin));
}

/** Pins closer than this on the screen cannot be tapped apart. */
const PINS_TOGETHER_DP = 24;

/** The tapped pin, then the ones that lie on top of it. `at` is in screen points. */
export function pinsTogether(tappedId: string, at: readonly { id: string; x: number; y: number }[]): string[] {
  const tapped = at.find((pin) => pin.id === tappedId);
  if (!tapped) return [tappedId];
  const near = at.filter(
    (pin) => pin.id !== tappedId && Math.hypot(pin.x - tapped.x, pin.y - tapped.y) < PINS_TOGETHER_DP,
  );
  return [tappedId, ...near.map((pin) => pin.id)];
}

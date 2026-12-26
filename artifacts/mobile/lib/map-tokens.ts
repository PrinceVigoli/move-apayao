/**
 * Colours and sizes of everything MOVE draws on a map, chosen to be readable
 * in the sun on LIGHT_MAP_STYLE. Pure, and the contrast is unit tested.
 */
import colors from "../constants/colors";
import type { VehicleKind } from "./vehicle-icon";

const c = colors.light;
const WHITE = "#FFFFFF";
const INK = "#33413B";
const DRIVEN = "#6B7772";

export type MapLineKind = "ejeep" | "etrike" | "trip" | "driven" | "walk";

export interface MapLineLook {
  fill: string;
  width: number;
  /** Drawn under the fill, a little wider. */
  edge: string | null;
  edgeWidth: number;
  dotted: boolean;
  /** Direction arrows on the line. */
  arrow: string;
}

export const MAP_LINES: Record<MapLineKind, MapLineLook> = {
  trip: { fill: c.mapRoute, width: 6, edge: WHITE, edgeWidth: 10, dotted: false, arrow: c.mapRoute },
  // The part of the trip that lies behind the vehicle.
  driven: { fill: DRIVEN, width: 6, edge: WHITE, edgeWidth: 10, dotted: false, arrow: DRIVEN },
  // Amber alone is too faint on a light map, so it gets a dark edge.
  ejeep: { fill: c.warning, width: 6, edge: c.warningStrong, edgeWidth: 9, dotted: false, arrow: c.warningStrong },
  etrike: { fill: c.tones.info.fg, width: 6, edge: WHITE, edgeWidth: 10, dotted: false, arrow: c.tones.info.fg },
  walk: { fill: INK, width: 5, edge: null, edgeWidth: 0, dotted: true, arrow: INK },
};

export interface PinLook {
  fill: string;
  icon: string;
  size: number;
}

const CTRIKE_PIN: PinLook = { fill: c.primary, icon: c.primaryForeground, size: 40 };

export const VEHICLE_PINS: Record<VehicleKind, PinLook> = {
  ejeep: { fill: c.warning, icon: c.foreground, size: 40 },
  etrike: { fill: c.tones.info.fg, icon: WHITE, size: 40 },
  ctrike: CTRIKE_PIN,
  trike: CTRIKE_PIN,
  unknown: CTRIKE_PIN,
};

/** The white line around a vehicle's pin. */
const VEHICLE_LINE = 3;
/** While its card is open that line is wider, and this ring goes around it. */
export const SELECTED_RING = { fill: c.primary, width: 5, line: 6 };

/** A vehicle's pin in dp: the whole of it, the disc inside the ring, and the white line of that disc. */
export function vehiclePinSizes(size: number, selected: boolean): { size: number; disc: number; line: number } {
  if (!selected) return { size, disc: size, line: VEHICLE_LINE };
  const { width, line } = SELECTED_RING;
  const disc = size + 2 * (line - VEHICLE_LINE);
  return { size: disc + 2 * width, disc, line };
}

/** The one vehicle the passenger is waiting for or riding in. */
export const ASSIGNED_PIN: PinLook = { fill: c.accent, icon: c.accentForeground, size: 48 };
/** The same vehicle when its last position is old. */
export const ASSIGNED_PIN_OLD: PinLook = { fill: "#5F6B66", icon: WHITE, size: 48 };

export const TERMINAL_PIN: PinLook = { fill: c.accent, icon: c.accentForeground, size: 28 };

export type StopLine = "ejeep" | "etrike";

/** A stop: white disc with its number and a ring in the line's colour. */
export const STOP_PINS: Record<
  StopLine,
  { fill: string; number: string; ring: string; selectedNumber: string }
> = {
  ejeep: { fill: WHITE, number: c.foreground, ring: c.warningStrong, selectedNumber: WHITE },
  etrike: { fill: WHITE, number: c.foreground, ring: c.tones.info.fg, selectedNumber: WHITE },
};
export const STOP_SIZE = 30;
export const STOP_SIZE_SELECTED = 38;
export const STOP_SIZE_SMALL = 14;

export type MapPointId = "pickup" | "dropoff" | "me" | "board" | "alight" | "snap";

export interface PointLook extends PinLook {
  /** A Feather icon, or null for a plain dot. */
  iconName: "navigation" | "map-pin" | "log-in" | "log-out" | null;
  /** Where the person is going is square, so it never looks like the pickup. */
  square: boolean;
}

export const POINT_PINS: Record<MapPointId, PointLook> = {
  pickup: { fill: c.success, icon: c.successForeground, size: 32, iconName: "navigation", square: false },
  dropoff: { fill: c.foreground, icon: WHITE, size: 32, iconName: "map-pin", square: true },
  me: { fill: c.tones.info.fg, icon: WHITE, size: 20, iconName: null, square: false },
  board: { fill: c.success, icon: c.successForeground, size: 32, iconName: "log-in", square: false },
  alight: { fill: c.foreground, icon: WHITE, size: 32, iconName: "log-out", square: true },
  // The place that was tapped, off the road: a small grey mark.
  snap: { fill: c.mutedForeground, icon: WHITE, size: 16, iconName: null, square: false },
};

/** Short text above a pin, such as "3 waiting" or "Full". */
export const PIN_BADGE = { fill: c.card, text: c.foreground, border: c.borderStrong, height: 22, gap: 2 };

/**
 * Marker anchor that keeps the centre of a `size` dp disc on its coordinate,
 * with or without a badge above it.
 */
export function pinAnchorY(size: number, hasBadge: boolean): number {
  const above = hasBadge ? PIN_BADGE.height + PIN_BADGE.gap : 0;
  return (above + size / 2) / (above + size);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast of two #RRGGBB colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

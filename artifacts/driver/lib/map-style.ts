import palette from "../constants/colors";

/**
 * How the driver maps look: a light road map, read in full sun. Pure, so the
 * contrasts are tested. Used by components/RouteMap.tsx and the navigation
 * screen, so a trip looks the same on both.
 */
const c = palette.dark;

/** Ground colours the lines and pins are drawn on. */
export const MAP_BASE_COLORS = {
  base: "#F3F1EA",
  landscape: "#EEF0E6",
  green: "#DDE8D3",
  water: "#BBD9EA",
  road: "#FFFFFF",
  mainRoad: "#FFF3CF",
  building: "#E6E4DC",
} as const;

export const mapStyle = {
  /** Lime alone is too faint on a light map, so it sits on a dark edge. */
  route: { color: c.mapRoute, width: 6, edgeColor: "#14532D", edgeWidth: 10 },
  /** Direction only, not a road: dots, never a solid line. */
  straightLine: { color: "#14532D", width: 6, lineCap: "round" as const, dashPattern: [1, 24] },
  pickupPin: { background: c.success, icon: c.successForeground },
  dropoffPin: { background: c.destructive, icon: c.destructiveForeground },
  vehiclePin: { background: c.accent, icon: c.accentForeground, edge: c.accentForeground },
};

/** The LGU driver's own pin: amber for an e-jeep, blue for an e-trike, as passengers see them. */
export const lguVehiclePin = {
  ejeep: "#F2A531",
  etrike: "#2F8FE0",
  icon: c.accentForeground,
  edge: "#FFFFFF",
} as const;

export interface MapStyleRule {
  featureType?: string;
  elementType: string;
  stylers: ({ color: string } | { visibility: "on" | "off" })[];
}

const paint = (elementType: string, color: string, featureType?: string): MapStyleRule => ({
  ...(featureType ? { featureType } : {}),
  elementType,
  stylers: [{ color }],
});
const icons = (visibility: "on" | "off", featureType?: string): MapStyleRule => ({
  ...(featureType ? { featureType } : {}),
  elementType: "labels.icon",
  stylers: [{ visibility }],
});

/**
 * The whole light look, colour by colour. react-native-maps ignores
 * `userInterfaceStyle` on Android, so a phone in dark mode could still draw a
 * dark map; anything left out here would keep that dark colour. Same colours
 * as the passenger app's map.
 */
export const LIGHT_MAP_STYLE: MapStyleRule[] = [
  paint("geometry", MAP_BASE_COLORS.base),
  paint("labels.text.fill", "#33413B"),
  paint("labels.text.stroke", "#FFFFFF"),
  icons("off"),
  paint("geometry", MAP_BASE_COLORS.landscape, "landscape"),
  paint("geometry", MAP_BASE_COLORS.green, "landscape.natural.terrain"),
  paint("geometry", MAP_BASE_COLORS.building, "landscape.man_made"),
  paint("geometry", MAP_BASE_COLORS.green, "poi.park"),
  paint("geometry.fill", MAP_BASE_COLORS.road, "road"),
  paint("geometry.stroke", "#D3D6CF", "road"),
  paint("geometry.fill", MAP_BASE_COLORS.mainRoad, "road.arterial"),
  paint("geometry.stroke", "#D9C48A", "road.arterial"),
  paint("geometry.fill", MAP_BASE_COLORS.mainRoad, "road.highway"),
  paint("geometry.stroke", "#D9C48A", "road.highway"),
  paint("geometry", MAP_BASE_COLORS.water, "water"),
  paint("labels.text.fill", "#2F5F7A", "water"),
  // Landmarks drivers and passengers name.
  icons("on", "poi.school"),
  icons("on", "poi.medical"),
  icons("on", "poi.government"),
  icons("on", "poi.place_of_worship"),
];

/**
 * The one look of every MOVE map: always light, whatever the phone's dark
 * mode does. Every colour is written out on purpose. A partial style (or an
 * empty one) would keep Google's own dark colours for whatever is left out.
 *
 * Pure (no React Native import), so it is unit tested with node:test.
 */
export interface MapStyleRule {
  featureType?: string;
  elementType?: string;
  stylers: { color?: string; visibility?: "on" | "off" }[];
}

/** The ground colours our own lines and pins are drawn on. */
export const MAP_GROUNDS = {
  base: "#F3F1EA",
  landscape: "#EEF0E6",
  natural: "#DDE8D3",
  water: "#BBD9EA",
  localRoad: "#FFFFFF",
  mainRoad: "#FFF3CF",
  building: "#E6E4DC",
} as const;

export const MAP_LABEL = { text: "#33413B", outline: "#FFFFFF", water: "#2F5F7A" } as const;

const LOCAL_ROAD_EDGE = "#D3D6CF";
const MAIN_ROAD_EDGE = "#D9C48A";

const paint = (featureType: string, elementType: string, color: string): MapStyleRule => ({
  featureType,
  elementType,
  stylers: [{ color }],
});
const icons = (featureType: string, visibility: "on" | "off"): MapStyleRule => ({
  featureType,
  elementType: "labels.icon",
  stylers: [{ visibility }],
});

/** Later rules win, so the general ones come first. */
export const LIGHT_MAP_STYLE: MapStyleRule[] = [
  { elementType: "geometry", stylers: [{ color: MAP_GROUNDS.base }] },
  { elementType: "labels.text.fill", stylers: [{ color: MAP_LABEL.text }] },
  { elementType: "labels.text.stroke", stylers: [{ color: MAP_LABEL.outline }] },

  paint("administrative", "geometry.stroke", LOCAL_ROAD_EDGE),
  paint("landscape", "geometry", MAP_GROUNDS.landscape),
  paint("landscape.man_made", "geometry", MAP_GROUNDS.building),
  paint("landscape.natural", "geometry", MAP_GROUNDS.natural),
  paint("landscape.natural.terrain", "geometry", MAP_GROUNDS.natural),
  paint("poi", "geometry", MAP_GROUNDS.building),
  paint("poi.park", "geometry", MAP_GROUNDS.natural),
  paint("transit", "geometry", MAP_GROUNDS.building),
  paint("water", "geometry", MAP_GROUNDS.water),
  paint("water", "labels.text.fill", MAP_LABEL.water),

  paint("road", "geometry.fill", MAP_GROUNDS.localRoad),
  paint("road", "geometry.stroke", LOCAL_ROAD_EDGE),
  paint("road.local", "geometry.fill", MAP_GROUNDS.localRoad),
  paint("road.local", "geometry.stroke", LOCAL_ROAD_EDGE),
  paint("road.arterial", "geometry.fill", MAP_GROUNDS.mainRoad),
  paint("road.arterial", "geometry.stroke", MAIN_ROAD_EDGE),
  paint("road.highway", "geometry.fill", MAP_GROUNDS.mainRoad),
  paint("road.highway", "geometry.stroke", MAIN_ROAD_EDGE),

  // Shop and transit icons hide our own pins. Their names stay on the map,
  // because people tap a named place to set where they are going.
  icons("poi", "off"),
  icons("transit", "off"),
  icons("poi.school", "on"),
  icons("poi.medical", "on"),
  icons("poi.government", "on"),
  icons("poi.place_of_worship", "on"),
];

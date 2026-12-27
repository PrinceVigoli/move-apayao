/**
 * A vehicle and the place it drives to, both in view. The view stays while it
 * shows both well: a map that moves with every position is hard to read on
 * the road.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import type { MapPoint, MapRegion } from "./map-region";

/** As much room round the two as the app's other frames have (regionFor). */
const ROOM = 1.6;
/** A point nearer to the edge than this share of the view is about to leave it: a pin is wider than its point. */
const EDGE = 0.08;
/** So many times as wide as it has to be, and the map comes closer. */
const TOO_WIDE = 2;
/** With the largest text the cards of a small phone leave nothing free. */
const LEAST_FREE = 80;

/** A map in dp, and how much of it is covered at its top and at its bottom. */
export interface CoveredMap {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

const freeHeight = (map: CoveredMap) => Math.max(LEAST_FREE, map.height - map.top - map.bottom);
/** From the middle of the map up to the middle of its free part. */
const freeMiddleUp = (map: CoveredMap) => (map.bottom - map.top) / 2;
/** So many degrees of longitude are as long on the map as one degree of latitude. */
const lonPerLat = (latitude: number) => 1 / Math.cos((latitude * Math.PI) / 180);

/**
 * What the free part of the map should show: both, or the place alone while
 * there is no position, and never less than `closest`. `shown` is what it
 * shows now: it is given back as long as it will do.
 */
export function regionForBoth({
  vehicle,
  place,
  map,
  closest,
  shown,
}: {
  vehicle: MapPoint | null;
  place: MapPoint;
  map: CoveredMap;
  closest: Pick<MapRegion, "latitudeDelta" | "longitudeDelta">;
  shown: MapRegion | null;
}): MapRegion {
  const from = vehicle ?? place;
  // A map is never stretched, so the region gets the shape of the free part.
  const shape = (map.width / freeHeight(map)) * lonPerLat(place.latitude);
  const latitudeDelta = Math.max(
    closest.latitudeDelta,
    closest.longitudeDelta / shape,
    Math.abs(from.latitude - place.latitude) * ROOM,
    (Math.abs(from.longitude - place.longitude) * ROOM) / shape,
  );
  const inside = (p: MapPoint, region: MapRegion) =>
    Math.abs(p.latitude - region.latitude) <= region.latitudeDelta * (0.5 - EDGE) &&
    Math.abs(p.longitude - region.longitude) <= region.longitudeDelta * (0.5 - EDGE);
  if (shown && inside(from, shown) && inside(place, shown) && shown.latitudeDelta <= latitudeDelta * TOO_WIDE) {
    return shown;
  }
  return {
    latitude: (from.latitude + place.latitude) / 2,
    longitude: (from.longitude + place.longitude) / 2,
    latitudeDelta,
    longitudeDelta: latitudeDelta * shape,
  };
}

/** Where a map that looks north looks at. */
export interface NorthUpCamera {
  center: MapPoint;
  zoom: number;
}

/** What the free part shows. In Google's map the world is 256 dp wide at zoom 0, and doubles with every step. */
function freeRegion({ center, zoom }: NorthUpCamera, map: CoveredMap): MapRegion {
  const lonPerDp = 360 / (256 * 2 ** zoom);
  const latPerDp = lonPerDp / lonPerLat(center.latitude);
  return {
    latitude: center.latitude + freeMiddleUp(map) * latPerDp,
    longitude: center.longitude,
    latitudeDelta: freeHeight(map) * latPerDp,
    longitudeDelta: map.width * lonPerDp,
  };
}

/** The same as a camera, for a map without padding of its own. */
export function cameraForBoth({
  vehicle,
  place,
  map,
  closestZoom,
  shown,
}: {
  vehicle: MapPoint | null;
  place: MapPoint;
  map: CoveredMap;
  closestZoom: number;
  shown: NorthUpCamera | null;
}): NorthUpCamera {
  const closest = freeRegion({ center: place, zoom: closestZoom }, map);
  const now = shown && freeRegion(shown, map);
  const region = regionForBoth({ vehicle, place, map, closest, shown: now });
  if (shown && region === now) return shown;
  const latPerDp = region.latitudeDelta / freeHeight(map);
  return {
    center: { latitude: region.latitude - freeMiddleUp(map) * latPerDp, longitude: region.longitude },
    zoom: closestZoom - Math.log2(region.latitudeDelta / closest.latitudeDelta),
  };
}

/**
 * The region a driver map opens on: the box round the points it shows.
 * Moved unchanged out of components/RouteMap.tsx so it runs under node:test;
 * the types are structural, so react-native-maps' `Region` and `LatLng` fit.
 */

export interface MapPoint {
  latitude: number;
  longitude: number;
}

export interface MapRegion extends MapPoint {
  latitudeDelta: number;
  longitudeDelta: number;
}

/** Centre of Apayao, used when there is nothing to frame. */
export const DEFAULT_MAP_CENTER: MapPoint = { latitude: 18.3121, longitude: 121.3214 };

/**
 * A region as a short string, rounded to about a metre, so a map re-frames
 * only when what it shows has really moved (not on every render).
 */
export function regionKey(r: MapRegion): string {
  return [r.latitude, r.longitude, r.latitudeDelta, r.longitudeDelta].map((n) => n.toFixed(5)).join(",");
}

/** The trip page: the map is this much of the page, from the top. The panel comes up from the bottom. */
export const TRIP_MAP_SHARE = 0.52;

/** How much of the trip page's map lies behind the panel. Zero until both are measured. */
export function panelOverMap({ pageHeight, panelHeight }: { pageHeight: number; panelHeight: number }): number {
  if (pageHeight <= 0) return 0;
  return Math.max(0, Math.round(pageHeight * TRIP_MAP_SHARE + panelHeight - pageHeight));
}

/**
 * The greatest height of every panel on the trip page: 70 %, and never up to
 * the Back and SOS buttons. `top` is where those end; a bar over the page
 * ("No signal", "Location is off") moves them down.
 */
export function tripPanelLimit({ pageHeight, top }: { pageHeight: number; top: number }): number | "70%" {
  return pageHeight > 0 ? panelLimit(pageHeight, top) : "70%";
}

const panelLimit = (pageHeight: number, top: number): number =>
  Math.min(Math.round(pageHeight * 0.7), Math.floor(pageHeight - top));

/** So much of what is under a card shows that there is more: the 14 between two cards, and 20 of the next one. */
const NEXT_CARD_PEEK = 34;

/**
 * The greatest height of a running trip's panel. Half of the page, so that
 * the map stays the biggest thing; higher, up to the limit of the other
 * panels, where the passenger (with the no-show at the pickup) needs it, or
 * where the panel would end just between two cards, which looks like the end.
 * `passengerEnd` and `placesEnd` are where those cards end in the panel;
 * `footHeight` is the main button with the phone's own bar.
 */
export function tripPanelHeight({
  pageHeight,
  top,
  footHeight,
  passengerEnd,
  placesEnd,
}: {
  pageHeight: number;
  top: number;
  footHeight: number;
  passengerEnd: number;
  placesEnd: number;
}): number | "50%" {
  if (pageHeight <= 0) return "50%";
  const withPeek = (cardEnd: number) => cardEnd + NEXT_CARD_PEEK + footHeight;
  const height = Math.max(Math.round(pageHeight / 2), withPeek(passengerEnd));
  const betweenCards = height > placesEnd + footHeight && height < withPeek(placesEnd);
  return Math.min(betweenCards ? withPeek(placesEnd) : height, panelLimit(pageHeight, top));
}

/** Centre of the points' box, 1.6 x its span (at least 0.01); 0.05 round the fallback when empty. */
export function regionFor(points: readonly MapPoint[], fallback?: MapPoint): MapRegion {
  if (points.length === 0) {
    const c = fallback ?? DEFAULT_MAP_CENTER;
    return { ...c, latitudeDelta: 0.05, longitudeDelta: 0.05 };
  }
  const lats = points.map((p) => p.latitude);
  const lons = points.map((p) => p.longitude);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const latDelta = Math.max((maxLat - minLat) * 1.6, 0.01);
  const lonDelta = Math.max((maxLon - minLon) * 1.6, 0.01);
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLon + maxLon) / 2,
    latitudeDelta: latDelta,
    longitudeDelta: lonDelta,
  };
}

import React from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { decodeRoutePolyline } from "@workspace/api-client-react";
import {
  AppMap,
  type LatLng,
  type MapInsets,
  type MapLineSpec,
  type MapPointPin,
} from "@/components/map/AppMap";
import { boundsCorners, routeMapFocus, type MapRegion } from "@/lib/map-focus";
import type { MapStopPin, MapVehiclePin, TerminalPin } from "@/lib/map-pins";
import { STREET_ZOOM_DELTA } from "@/lib/pickup-precision";
import { splitRoad } from "@/lib/ride-progress";
import { vehicleKindLabel, type VehicleKind } from "@/lib/vehicle-icon";

interface RouteMapProps {
  /** Trip mode: draws a pickup->dropoff route line. */
  pickup?: LatLng;
  /**
   * The pickup is the phone's own position or the terminal there, not a place
   * the person chose. A better one moves the pin, but no longer the map once
   * the person moved the map.
   */
  pickupMovesByItself?: boolean;
  /** Another number: the person came back at another place, so the map shows that pickup again. */
  pickupPlaceNo?: number;
  /** Another number: the page asks whether that pickup is right, so the map shows it. */
  pickupAsked?: number;
  dropoff?: LatLng;
  /** The trip's road as the server gives it, from Google or our own road service. */
  routePolyline?: string | null;
  /** So many metres of it are driven: that part is grey. */
  drivenMetres?: number | null;
  /** Assigned driver being tracked (single moving pin). */
  driver?: LatLng | null;
  /** Kind of the tracked vehicle, which picks the driver pin's icon. */
  driverKind?: VehicleKind;
  /** The driver's last position is old: the pin is grey. */
  driverOld?: boolean;
  /** Vehicle pins (nearby c-trikes, e-trikes on a route); no route line. */
  vehicles?: MapVehiclePin[];
  onVehiclePress?: (id: string) => void;
  /** E-trike route stops; when present the map frames them, not the user. */
  stops?: MapStopPin[];
  onStopPress?: (id: number) => void;
  /** Encoded e-trike route line, drawn under everything, whatever the mode. */
  pathPolyline?: string | null;
  /** Open trike terminals with how many wait there (counts only). */
  terminals?: TerminalPin[];
  /** The passenger's own location (blue dot style pin). */
  userLocation?: LatLng | null;
  /**
   * True while userLocation is still a placeholder (e.g. the Apayao-center
   * fallback used before the first GPS fix arrives). While true, the map
   * will NOT auto-zoom there — it waits for a real fix.
   */
  userLocationIsFallback?: boolean;
  /**
   * Accuracy (m) of the user's real fix, drawn as a circle around
   * userLocation. Ignored while the location is the fallback.
   */
  userAccuracyM?: number | null;
  /** Spoken label for the pickup pin (e.g. how to drag it). */
  pickupAccessibilityLabel?: string;
  /**
   * Follow the tracked driver at street level as they move. Moving the map by
   * hand pauses following; the recenter button resumes it.
   */
  followDriver?: boolean;
  /** The driver is on the way to the pickup: following shows both. */
  driverComing?: boolean;
  /** Show a Grab-style floating button to snap back to the user's location. */
  showRecenterButton?: boolean;
  /** What covers the map (top bar, bottom sheet), in dp, as measured. */
  insets?: Partial<MapInsets>;
  /** The map runs under the phone's clock. */
  underStatusBar?: boolean;
  style?: StyleProp<ViewStyle>;
  interactive?: boolean;
  /**
   * Fires with the tapped coordinate when the user taps anywhere on the map.
   * Also fires for taps on labeled POIs (stores, churches, terminals — the
   * named places people naturally tap as a destination); in that case the
   * POI's own name is passed as `label`, which is a better address than a
   * reverse geocode.
   */
  onMapPress?: (coord: LatLng, label?: string) => void;
  /** The person moved the map, or tapped a pin or the round button. */
  onMapTouch?: () => void;
  /** Makes the pickup pin draggable; fires with the final position. */
  onPickupDragEnd?: (coord: LatLng) => void;
  /** Makes the dropoff pin draggable; fires with the final position. */
  onDropoffDragEnd?: (coord: LatLng) => void;
}

/** Where the map opens, before its camera focus runs. */
function firstRegion(points: LatLng[]): MapRegion {
  const corners = boundsCorners(points);
  if (!corners) {
    return { latitude: 18.3121, longitude: 121.3214, latitudeDelta: 0.05, longitudeDelta: 0.05 };
  }
  const [sw, ne] = corners;
  return {
    latitude: (sw.latitude + ne.latitude) / 2,
    longitude: (sw.longitude + ne.longitude) / 2,
    latitudeDelta: Math.max((ne.latitude - sw.latitude) * 1.6, 0.01),
    longitudeDelta: Math.max((ne.longitude - sw.longitude) * 1.6, 0.01),
  };
}

/**
 * The map of one trip or one route, on the shared AppMap. Modes that can
 * combine:
 *  - Route mode: pass pickup + dropoff to draw the trip line.
 *  - Tracking mode: pass driver (+ followDriver) for a live moving pin.
 *  - Nearby mode: pass vehicles for a Grab-style scatter of available
 *    c-trikes around the user.
 *  - Stops mode: pass stops (+ pathPolyline, vehicles) to frame a route's
 *    stops with its path line and the vehicles on it.
 *
 * What the camera shows is decided by routeMapFocus.
 */
export function RouteMap({
  pickup,
  pickupMovesByItself = false,
  pickupPlaceNo,
  pickupAsked,
  dropoff,
  routePolyline,
  drivenMetres = null,
  driver,
  driverKind = "unknown",
  driverOld = false,
  vehicles = [],
  onVehiclePress,
  stops = [],
  onStopPress,
  pathPolyline,
  terminals,
  userLocation,
  userLocationIsFallback = false,
  userAccuracyM,
  pickupAccessibilityLabel,
  followDriver = false,
  driverComing = false,
  showRecenterButton,
  insets,
  underStatusBar,
  style,
  interactive = true,
  onMapPress,
  onMapTouch,
  onPickupDragEnd,
  onDropoffDragEnd,
}: RouteMapProps) {
  const isRouteMode = !!(pickup && dropoff);
  const road = routePolyline && isRouteMode ? decodeRoutePolyline(routePolyline) : [];
  // A route's own path (e.g. an e-trike loop), drawn in any mode.
  const path = pathPolyline ? decodeRoutePolyline(pathPolyline) : [];
  const isFramedMode = isRouteMode || stops.length > 0;

  const lines: MapLineSpec[] = [{ id: "path", kind: "etrike", coords: path, arrows: true }];
  if (pickup && dropoff) {
    const [driven, ahead] = splitRoad(road, drivenMetres);
    lines.push(
      { id: "driven", kind: "driven", coords: driven },
      { id: "trip", kind: "trip", coords: road.length >= 2 ? ahead : [pickup, dropoff] },
    );
  }

  const points: MapPointPin[] = [];
  if (dropoff) {
    points.push({ ...dropoff, id: "dropoff", title: "Drop-off", draggable: !!onDropoffDragEnd });
  }
  if (pickup) {
    points.push({
      ...pickup,
      id: "pickup",
      title: "Pickup",
      draggable: !!onPickupDragEnd,
      accessibilityLabel: pickupAccessibilityLabel,
    });
  }

  const framed = [pickup, dropoff, driver, userLocation, ...vehicles, ...stops].filter(
    (p): p is LatLng => !!p,
  );
  const shouldShowRecenter =
    showRecenterButton ??
    ((followDriver && !!driver) ||
      (!!userLocation && !userLocationIsFallback && !isFramedMode));

  return (
    <AppMap
      insets={{ top: 0, right: 0, bottom: 0, left: 0, ...insets }}
      initialRegion={
        followDriver && driver
          ? driverComing && pickup
            ? firstRegion([driver, pickup])
            : { ...driver, latitudeDelta: STREET_ZOOM_DELTA, longitudeDelta: STREET_ZOOM_DELTA }
          : firstRegion(pickup && dropoff ? [pickup, dropoff] : framed)
      }
      focus={routeMapFocus({
        followDriver,
        coming: driverComing,
        driver,
        pickup,
        pickupMovesByItself,
        pickupPlaceNo,
        pickupAsked,
        dropoff,
        road,
        stops,
        path,
        user: userLocation,
        userIsFallback: userLocationIsFallback,
      })}
      lines={lines}
      stops={stops}
      vehicles={vehicles}
      assignedVehicle={
        driver && {
          ...driver,
          id: "driver",
          kind: driverKind,
          old: driverOld,
          label: vehicleKindLabel({ serviceClass: driverKind }) + (driverOld ? ", last known place" : ""),
          accessibilityLabel:
            vehicleKindLabel({ serviceClass: driverKind }) + (driverOld ? ", last known place" : ""),
        }
      }
      points={points}
      terminals={terminals}
      userLocation={userLocation}
      userAccuracyM={userLocationIsFallback ? null : userAccuracyM}
      onPressMap={onMapPress}
      onTouch={onMapTouch}
      onPressVehicle={onVehiclePress}
      onPressStop={onStopPress ? (id) => onStopPress(Number(id)) : undefined}
      onPointDragEnd={(id, point) => (id === "pickup" ? onPickupDragEnd : onDropoffDragEnd)?.(point)}
      onRecenter={shouldShowRecenter ? () => {} : undefined}
      recenterLabel={followDriver && driver ? "Follow the vehicle" : "Center on my location"}
      underStatusBar={underStatusBar}
      interactive={interactive}
      accessibilityLabel={
        isRouteMode ? "Map of the trip" : stops.length > 0 ? "Map of the route and its stops" : "Map"
      }
      style={style}
    />
  );
}

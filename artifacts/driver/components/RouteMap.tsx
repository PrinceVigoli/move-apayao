import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, Platform, Pressable } from "react-native";
import MapView, {
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type EdgePadding,
  type Region,
} from "react-native-maps";
import { useColors } from "@/hooks/useColors";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { decodeRoutePolyline } from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import { vehicleIconName, type VehicleIconName } from "@/lib/vehicle-icon";
import { regionFor, regionKey } from "@/lib/map-region";
import { mapFramePoints, tripLine } from "@/lib/map-trip";
import { LIGHT_MAP_STYLE, MAP_BASE_COLORS, mapStyle } from "@/lib/map-style";

type LatLng = { latitude: number; longitude: number };

/** A vehicle whose own type is not passed in: the build's vehicle (any trike, or an e-jeep). */
const DEFAULT_VEHICLE_ICON = vehicleIconName({ variant: APP_VARIANT });

export type NearbyDriverPin = {
  id: string;
  latitude: number;
  longitude: number;
  label?: string;
  /** Vehicle glyph from lib/vehicle-icon; defaults to the build's vehicle. */
  icon?: VehicleIconName;
};

/** A numbered stop pin (stops mode); lib/etrike-route-map builds these. */
export type RouteMapStop = {
  id: number | string;
  /** 1-based place on the route, drawn on the pin. */
  ordinal: number;
  coordinate: LatLng;
  title: string;
  description?: string;
  waitingCount: number;
  /** One of the next stops: accent ring, as the stop list's highlight. */
  isNext?: boolean;
  /** The last stop reached: accent fill, as the list's "Last stop" tag. */
  isLast?: boolean;
  accessibilityLabel: string;
};

interface RouteMapProps {
  /** Trip mode: draws a pickup->dropoff route line. */
  pickup?: LatLng;
  dropoff?: LatLng;
  /** The road the server worked out. Without it the trip is a dotted straight line. */
  routePolyline?: string | null;
  /** Assigned driver being tracked (single moving pin). */
  driver?: LatLng | null;
  /** Glyph for the driver pin (lib/vehicle-icon); defaults to the build's vehicle. */
  driverIcon?: VehicleIconName;
  /** Nearby-available-drivers mode: multiple pins, no route line. */
  nearbyDrivers?: NearbyDriverPin[];
  /** One place that is neither a pickup nor a drop-off (sent in the chat). */
  place?: { point: LatLng; title: string };
  /** The passenger's own location (blue dot style pin). */
  userLocation?: LatLng | null;
  /**
   * Follow the driver at street level as they move (Part 24). Panning the
   * map pauses following; the recenter button resumes it.
   */
  followDriver?: boolean;
  /**
   * A dotted line between two points: a direction, not a road (the route did
   * not load). Its ends join the frame.
   */
  straightLine?: [LatLng, LatLng];
  /**
   * How much of the map's edges other views cover. The frame and the followed
   * vehicle stay in the part that is still visible.
   */
  mapPadding?: EdgePadding;
  /** Fill the parent (full-screen Home map). */
  fill?: boolean;
  /** Distance of the recenter button from the map's top (safe area). */
  recenterTop?: number;
  style?: any;
  interactive?: boolean;
  onDriverPress?: (id: string) => void;
  /**
   * Stops mode (e-trike Route tab): numbered stop pins with waiting counts.
   * Their positions join the frame.
   */
  stops?: RouteMapStop[];
  /** Line through the stops in order (straight segments). */
  stopLine?: LatLng[];
  /**
   * Region to open on, and to return to from the "Show the whole route"
   * button (shown with `stops`). Without it the map frames its points.
   */
  fitRegion?: Region;
  /** Spoken name of the map as a whole. */
  accessibilityLabel?: string;
}

/** A road route: bright on a dark edge, so it reads on the light map. */
export function MapRoadLine({ coordinates }: { coordinates: LatLng[] }) {
  if (coordinates.length < 2) return null;
  return (
    <>
      <Polyline
        coordinates={coordinates}
        strokeColor={mapStyle.route.edgeColor}
        strokeWidth={mapStyle.route.edgeWidth}
        zIndex={1}
      />
      <Polyline
        coordinates={coordinates}
        strokeColor={mapStyle.route.color}
        strokeWidth={mapStyle.route.width}
        zIndex={2}
      />
    </>
  );
}

/** Straight to a place, in dots: never mistaken for a road. */
export function MapStraightLine({ points }: { points: [LatLng, LatLng] }) {
  return (
    <Polyline
      coordinates={points}
      strokeColor={mapStyle.straightLine.color}
      strokeWidth={mapStyle.straightLine.width}
      lineCap={mapStyle.straightLine.lineCap}
      lineDashPattern={mapStyle.straightLine.dashPattern}
      zIndex={1}
    />
  );
}

/** Street-level zoom (Part 24): about zoom 17-18. */
export const STREET_ZOOM_DELTA = 0.003;

export function streetRegion(p: LatLng): Region {
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    latitudeDelta: STREET_ZOOM_DELTA,
    longitudeDelta: STREET_ZOOM_DELTA,
  };
}

/**
 * Interactive Google map with four modes that can combine:
 *  - Route mode: pass pickup + dropoff to draw the trip line.
 *  - Tracking mode: pass driver (+ followDriver) for a live moving pin.
 *  - Nearby mode: pass nearbyDrivers for a Grab-style scatter of available
 *    e-trikes around the user.
 *  - Stops mode: pass stops (+ stopLine, fitRegion) for a loop route's
 *    numbered stops with waiting counts (e-trike Route tab).
 *
 * Requires react-native-maps + a Google Maps API key (app.json). Works in an
 * EAS dev/prod build, not stock Expo Go.
 */
export function RouteMap({
  pickup,
  dropoff,
  routePolyline,
  driver,
  driverIcon = DEFAULT_VEHICLE_ICON,
  nearbyDrivers,
  place,
  userLocation,
  followDriver = false,
  straightLine,
  mapPadding,
  fill = false,
  recenterTop = 16,
  style,
  interactive = true,
  onDriverPress,
  stops,
  stopLine,
  fitRegion,
  accessibilityLabel,
}: RouteMapProps) {
  const colors = useColors();
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  // Following pauses when the driver pans, so it never fights them.
  const [following, setFollowing] = useState(true);

  const otherPoints: LatLng[] = [
    ...(driver ? [driver] : []),
    ...(place ? [place.point] : []),
    ...(userLocation ? [userLocation] : []),
    ...(nearbyDrivers ?? []).map((d) => ({
      latitude: d.latitude,
      longitude: d.longitude,
    })),
    ...(stops ?? []).map((s) => s.coordinate),
  ];
  const allPoints = [
    ...(pickup ? [pickup] : []),
    ...(dropoff ? [dropoff] : []),
    ...otherPoints,
    ...(straightLine ?? []),
  ];

  const initialRegion =
    followDriver && driver
      ? streetRegion(driver)
      : (fitRegion ??
        regionFor(
          mapFramePoints({ pickup, dropoff, straightLine, others: otherPoints }),
          userLocation ?? undefined,
        ));

  // D2/D3: the frame is set again once the map is ready and whenever what
  // it shows moves (a new offer's pickup and drop-off, the driver's first or
  // newer position). Android can drop `initialRegion` when the map is laid
  // out late, which left an embedded map showing forest far from anything.
  const frame = followDriver && driver ? null : initialRegion;
  // New padding counts as a move: the frame must fit in what is still visible.
  const paddingKey = mapPadding
    ? [mapPadding.top, mapPadding.right, mapPadding.bottom, mapPadding.left].map(Math.round).join(",")
    : "";
  const frameKey = frame ? `${regionKey(frame)}|${paddingKey}` : null;
  const framedOnce = useRef(false);
  useEffect(() => {
    if (!mapReady || !mapRef.current || !frame) return;
    mapRef.current.animateToRegion(frame, framedOnce.current ? 400 : 0);
    framedOnce.current = true;
    // frameKey stands for the frame (rounded); a new object each render is not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, frameKey]);

  useEffect(() => {
    if (!followDriver || !following || !driver || !mapRef.current || !mapReady)
      return;
    mapRef.current.animateToRegion(streetRegion(driver), 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver?.latitude, driver?.longitude, followDriver, following, mapReady, paddingKey]);

  const recenter = () => {
    if (!driver || !mapRef.current) return;
    setFollowing(true);
    mapRef.current.animateToRegion(streetRegion(driver), 400);
  };

  // Stops mode: the map sits in a scrolling screen, so a panned-away driver
  // gets one tap back to the whole route.
  const showWholeRoute = () => {
    if (!mapRef.current) return;
    mapRef.current.animateToRegion(
      fitRegion ?? regionFor(allPoints, userLocation ?? undefined),
      400,
    );
  };

  const line = tripLine(pickup, dropoff, routePolyline ? decodeRoutePolyline(routePolyline) : null);

  return (
    <View
      style={[
        styles.wrap,
        { backgroundColor: MAP_BASE_COLORS.base },
        fill && StyleSheet.absoluteFill,
        style,
      ]}
    >
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        mapType="standard"
        userInterfaceStyle="light"
        customMapStyle={LIGHT_MAP_STYLE}
        mapPadding={mapPadding}
        style={StyleSheet.absoluteFill}
        initialRegion={initialRegion}
        onMapReady={() => setMapReady(true)}
        onPanDrag={
          followDriver && following ? () => setFollowing(false) : undefined
        }
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={interactive}
        pitchEnabled={interactive}
        showsUserLocation={!!userLocation}
        showsMyLocationButton={false}
        toolbarEnabled={false}
        accessibilityLabel={accessibilityLabel}
      >
        {stopLine && <MapRoadLine coordinates={stopLine} />}
        {straightLine && <MapStraightLine points={straightLine} />}

        {(stops ?? []).map((stop) => (
          <Marker
            key={`stop-${stop.id}`}
            coordinate={stop.coordinate}
            title={stop.title}
            description={stop.description}
            accessibilityLabel={stop.accessibilityLabel}
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={styles.stopPin}>
              <View
                style={[
                  styles.stopInner,
                  {
                    backgroundColor: stop.isLast ? colors.accent : colors.card,
                    borderColor: stop.isNext ? colors.accent : "#fff",
                    borderWidth: stop.isNext ? 3 : 2,
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.stopOrdinal,
                    { color: stop.isLast ? colors.accentForeground : colors.foreground },
                  ]}
                >
                  {stop.ordinal}
                </Text>
              </View>
              {stop.waitingCount > 0 && (
                <View style={[styles.waitBadge, { backgroundColor: colors.warning }]}>
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[styles.waitBadgeText, { color: colors.warningForeground }]}
                  >
                    {stop.waitingCount}
                  </Text>
                </View>
              )}
            </View>
          </Marker>
        ))}

        <MapRoadLine coordinates={line.road} />
        {line.straight && <MapStraightLine points={line.straight} />}

        {pickup && (
          <Marker
            coordinate={pickup}
            title="Pickup"
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.pin, { backgroundColor: mapStyle.pickupPin.background }]}>
              <Feather
                name="navigation"
                size={14}
                color={mapStyle.pickupPin.icon}
              />
            </View>
          </Marker>
        )}

        {dropoff && (
          <Marker
            coordinate={dropoff}
            title="Dropoff"
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.pin, { backgroundColor: mapStyle.dropoffPin.background }]}>
              <Feather name="map-pin" size={14} color={mapStyle.dropoffPin.icon} />
            </View>
          </Marker>
        )}

        {place && (
          <Marker coordinate={place.point} title={place.title} anchor={{ x: 0.5, y: 0.5 }}>
            <View style={[styles.pin, { backgroundColor: mapStyle.pickupPin.background }]}>
              <Feather name="user" size={14} color={mapStyle.pickupPin.icon} />
            </View>
          </Marker>
        )}

        {driver && (
          <Marker
            coordinate={driver}
            title="Driver"
            anchor={{ x: 0.5, y: 0.5 }}
            flat
          >
            <View style={styles.driverPin}>
              <View
                style={[
                  styles.driverInner,
                  {
                    backgroundColor: mapStyle.vehiclePin.background,
                    borderColor: mapStyle.vehiclePin.edge,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={driverIcon}
                  size={20}
                  color={mapStyle.vehiclePin.icon}
                />
              </View>
            </View>
          </Marker>
        )}

        {(nearbyDrivers ?? []).map((d) => (
          <Marker
            key={d.id}
            coordinate={{ latitude: d.latitude, longitude: d.longitude }}
            title={d.label ?? "Available e-trike"}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
            onPress={() => onDriverPress?.(d.id)}
          >
            <View style={styles.etrikePin}>
              <View
                style={[
                  styles.etrikeInner,
                  {
                    backgroundColor: mapStyle.vehiclePin.background,
                    borderColor: mapStyle.vehiclePin.edge,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name={d.icon ?? DEFAULT_VEHICLE_ICON}
                  size={16}
                  color={mapStyle.vehiclePin.icon}
                />
              </View>
            </View>
          </Marker>
        ))}
      </MapView>

      {followDriver && driver && interactive && (
        <Pressable
          onPress={recenter}
          accessibilityRole="button"
          accessibilityLabel="Recenter the map on your vehicle"
          hitSlop={8}
          style={[
            styles.recenterBtn,
            { backgroundColor: colors.card, top: recenterTop },
          ]}
        >
          <Feather
            name="crosshair"
            size={22}
            color={following ? colors.mutedForeground : colors.primary}
          />
        </Pressable>
      )}

      {stops && stops.length > 0 && interactive && !followDriver && (
        <Pressable
          onPress={showWholeRoute}
          accessibilityRole="button"
          accessibilityLabel="Show the whole route"
          hitSlop={8}
          style={[
            styles.recenterBtn,
            { backgroundColor: colors.card, top: recenterTop },
          ]}
        >
          <Feather name="maximize" size={22} color={colors.primaryText} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    overflow: "hidden",
  },
  pin: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
    ...Platform.select({
      android: { elevation: 4 },
      default: {
        shadowColor: "#000",
        shadowOpacity: 0.25,
        shadowRadius: 3,
        shadowOffset: { width: 0, height: 2 },
      },
    }),
  },
  driverPin: { alignItems: "center", justifyContent: "center" },
  driverInner: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
    ...Platform.select({
      android: { elevation: 6 },
      default: {
        shadowColor: "#000",
        shadowOpacity: 0.3,
        shadowRadius: 4,
        shadowOffset: { width: 0, height: 2 },
      },
    }),
  },
  recenterBtn: {
    position: "absolute",
    right: 16,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  stopPin: { alignItems: "center", justifyContent: "center", padding: 6 },
  stopInner: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    ...Platform.select({
      android: { elevation: 4 },
      default: {
        shadowColor: "#000",
        shadowOpacity: 0.25,
        shadowRadius: 3,
        shadowOffset: { width: 0, height: 2 },
      },
    }),
  },
  stopOrdinal: { fontSize: 13, fontWeight: "700" },
  waitBadge: {
    position: "absolute",
    top: 0,
    right: 0,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  waitBadgeText: { fontSize: 11, fontWeight: "700" },
  etrikePin: { alignItems: "center", justifyContent: "center" },
  etrikeInner: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    ...Platform.select({
      android: { elevation: 4 },
      default: {
        shadowColor: "#000",
        shadowOpacity: 0.25,
        shadowRadius: 3,
        shadowOffset: { width: 0, height: 2 },
      },
    }),
  },
});

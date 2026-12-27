import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View, Platform, Pressable } from "react-native";
import MapView, {
  Polyline,
  PROVIDER_GOOGLE,
  type EdgePadding,
  type Region,
} from "react-native-maps";
import { useColors } from "@/hooks/useColors";
import { useMapCamera } from "@/hooks/useMapCamera";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { decodeRoutePolyline } from "@workspace/api-client-react";
import { PinMarker } from "@/components/PinMarker";
import { APP_VARIANT } from "@/lib/app-variant";
import { vehicleIconName, type VehicleIconName } from "@/lib/vehicle-icon";
import { regionForBoth } from "@/lib/both-in-view";
import { regionFor, regionKey } from "@/lib/map-region";
import { mapFramePoints, mapPlacesKey, tripLine } from "@/lib/map-trip";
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
  /** Where the map opens while there is nothing to show yet; no pin. Without it: the middle of Apayao. */
  near?: LatLng | null;
  /**
   * Follow the driver at street level as they move (Part 24);
   * "with_pickup" keeps the pickup in view too. Panning the map pauses
   * following; the recenter button resumes it.
   */
  followDriver?: boolean | "with_pickup";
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
 * Interactive Google map with three modes that can combine:
 *  - Route mode: pass pickup + dropoff to draw the trip line.
 *  - Tracking mode: pass driver (+ followDriver) for a live moving pin.
 *  - Nearby mode: pass nearbyDrivers for a Grab-style scatter of available
 *    e-trikes around the user.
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
  near,
  followDriver = false,
  straightLine,
  mapPadding,
  fill = false,
  recenterTop = 16,
  style,
  interactive = true,
  onDriverPress,
  accessibilityLabel,
}: RouteMapProps) {
  const colors = useColors();
  const mapRef = useRef<MapView | null>(null);
  const camera = useMapCamera(mapRef, mapPadding);
  const [mapReady, setMapReady] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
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
  ];
  // The same region as long as it shows both well: the map does not move with every position.
  const bothFrame = useRef<Region | null>(null);
  bothFrame.current =
    followDriver === "with_pickup" && driver && pickup && size?.width
      ? regionForBoth({
          vehicle: driver,
          place: pickup,
          map: { ...size, top: mapPadding?.top ?? 0, bottom: mapPadding?.bottom ?? 0 },
          closest: streetRegion(pickup),
          shown: bothFrame.current,
        })
      : null;
  const initialRegion =
    bothFrame.current ??
    (followDriver && driver
      ? streetRegion(driver)
      : regionFor(
          mapFramePoints({ pickup, dropoff, straightLine, others: otherPoints }),
          userLocation ?? near ?? undefined,
        ));

  // D2/D3: the frame is set again once the map is ready and whenever what
  // it shows moves (a new offer's pickup and drop-off, the driver's first or
  // newer position). Android can drop `initialRegion` when the map is laid
  // out late, which left an embedded map showing forest far from anything.
  const frame = followDriver && driver && !bothFrame.current ? null : initialRegion;
  // New padding counts as a move: the frame must fit in what is still visible.
  const paddingKey = mapPadding
    ? [mapPadding.top, mapPadding.right, mapPadding.bottom, mapPadding.left].map(Math.round).join(",")
    : "";
  const frameKey = frame ? `${regionKey(frame)}|${paddingKey}` : null;
  // The places the driver moved the map away from: only another place brings it back, not other padding or the
  // vehicle's next position.
  const places = mapPlacesKey([pickup, dropoff, place?.point]);
  const movedFrom = useRef<string | null>(null);
  // An accepted ride shows the way to the pickup, also when a finger moved the offer's map.
  useEffect(() => {
    movedFrom.current = null;
  }, [followDriver]);
  useEffect(() => {
    if (!mapReady || !mapRef.current || !frame) return;
    if (movedFrom.current === places) return;
    movedFrom.current = null;
    camera.animateToRegion(frame, 400);
    // frameKey stands for the frame (rounded); a new object each render is not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, frameKey]);

  useEffect(() => {
    if (!followDriver || frame || !following || !driver || !mapRef.current || !mapReady)
      return;
    camera.animateToRegion(streetRegion(driver), 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver?.latitude, driver?.longitude, followDriver, following, mapReady, paddingKey]);

  const recenter = () => {
    if (!driver || !mapRef.current) return;
    setFollowing(true);
    movedFrom.current = null;
    camera.animateToRegion(frame ?? streetRegion(driver), 400);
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
      onLayout={(e) => {
        camera.onLayout(e);
        setSize(e.nativeEvent.layout);
      }}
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
        onRegionChangeStart={(e) => {
          if (!e.nativeEvent.isGesture) return;
          camera.stop();
          movedFrom.current = frame && places;
          // A pinch is no drag, and this view is not set again at every position: it stops, also before the first one.
          if (followDriver === "with_pickup") setFollowing(false);
        }}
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
        {straightLine && <MapStraightLine points={straightLine} />}

        <MapRoadLine coordinates={line.road} />
        {line.straight && <MapStraightLine points={line.straight} />}

        {pickup && (
          <PinMarker
            coordinate={pickup}
            accessibilityLabel="Pickup"
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.pin, { backgroundColor: mapStyle.pickupPin.background }]}>
              <Feather name="user" size={14} color={mapStyle.pickupPin.icon} />
            </View>
          </PinMarker>
        )}

        {dropoff && (
          <PinMarker
            coordinate={dropoff}
            accessibilityLabel="Dropoff"
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.pin, { backgroundColor: mapStyle.dropoffPin.background }]}>
              <Feather name="map-pin" size={14} color={mapStyle.dropoffPin.icon} />
            </View>
          </PinMarker>
        )}

        {place && (
          <PinMarker
            coordinate={place.point}
            accessibilityLabel={place.title}
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.pin, { backgroundColor: mapStyle.pickupPin.background }]}>
              <Feather name="user" size={14} color={mapStyle.pickupPin.icon} />
            </View>
          </PinMarker>
        )}

        {driver && (
          <PinMarker
            coordinate={driver}
            accessibilityLabel="Driver"
            anchor={{ x: 0.5, y: 0.5 }}
            // Over the other pins: at the pickup both are at one spot.
            zIndex={1}
            flat
            look={driverIcon}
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
          </PinMarker>
        )}

        {(nearbyDrivers ?? []).map((d) => (
          <PinMarker
            key={d.id}
            coordinate={{ latitude: d.latitude, longitude: d.longitude }}
            accessibilityLabel={d.label ?? "Available e-trike"}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
            look={d.icon ?? DEFAULT_VEHICLE_ICON}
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
          </PinMarker>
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

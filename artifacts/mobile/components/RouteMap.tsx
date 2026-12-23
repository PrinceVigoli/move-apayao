import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View, Text, Platform, Pressable } from "react-native";
import MapView, {
  Circle,
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type Region,
} from "react-native-maps";
import { useColors } from "@/hooks/useColors";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { decodeRoutePolyline } from "@workspace/api-client-react";
import { STREET_ZOOM_DELTA } from "@/lib/pickup-precision";
import type { MapStopPin, MapVehiclePin } from "@/lib/map-pins";
import { vehicleIconName, type VehicleKind } from "@/lib/vehicle-icon";

type LatLng = { latitude: number; longitude: number };

export type TerminalPin = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  /** Visible badge text, e.g. "3 trikes waiting". */
  waitingLabel: string;
  /** Spoken label, e.g. "Luna Plaza terminal, 3 trikes waiting". */
  accessibilityLabel: string;
};

// Street-level zoom (Part 24) for "here's where you are" and for following a
// vehicle: about zoom 17-18, so the passenger can pick the exact gate or
// corner. Not the wide province-level view used as a loading fallback.
const USER_ZOOM_DELTA = STREET_ZOOM_DELTA;

interface RouteMapProps {
  /** Trip mode: draws a pickup->dropoff route line. */
  pickup?: LatLng;
  dropoff?: LatLng;
  /** Road geometry returned by the server-side Google Routes calculation. */
  routePolyline?: string | null;
  /** Assigned driver being tracked (single moving pin). */
  driver?: LatLng | null;
  /** Kind of the tracked vehicle, which picks the driver pin's icon. */
  driverKind?: VehicleKind;
  /** Vehicle pins (nearby c-trikes, e-trikes on a route); no route line. */
  vehicles?: MapVehiclePin[];
  onVehiclePress?: (id: string) => void;
  /** Route stops; when present the map frames them instead of the user. */
  stops?: MapStopPin[];
  onStopPress?: (id: number) => void;
  /** Encoded path drawn under everything, whatever the mode. */
  pathPolyline?: string | null;
  /** Open trike terminals with a "<n> trikes waiting" label (counts only). */
  terminals?: TerminalPin[];
  /** The passenger's/driver's own location (blue dot style pin). */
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
   * Follow the tracked driver at street level as they move. Panning the map
   * pauses following; the recenter button resumes it.
   */
  followDriver?: boolean;
  /** Show a Grab-style floating button to snap back to the user's location. */
  showRecenterButton?: boolean;
  /** Lifts the recenter button above an overlay (e.g. a bottom sheet). */
  recenterInsetBottom?: number;
  style?: any;
  interactive?: boolean;
  /**
   * Fires with the tapped coordinate when the user taps anywhere on the map.
   * Also fires for taps on labeled POIs (stores, churches, terminals — the
   * named places people naturally tap as a destination); in that case the
   * POI's own name is passed as `label`, which is a better address than a
   * reverse geocode. On Android these are two DIFFERENT native events
   * (onPress vs onPoiClick) — wiring only onPress silently swallows POI taps.
   */
  onMapPress?: (coord: LatLng, label?: string) => void;
  /** Makes the pickup pin draggable; fires with the final position. */
  onPickupDragEnd?: (coord: LatLng) => void;
  /** Makes the dropoff pin draggable; fires with the final position. */
  onDropoffDragEnd?: (coord: LatLng) => void;
}

function regionFor(points: LatLng[], fallback?: LatLng): Region {
  if (points.length === 0) {
    const c = fallback ?? { latitude: 18.3121, longitude: 121.3214 };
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

function userRegion(u: LatLng): Region {
  return {
    ...u,
    latitudeDelta: USER_ZOOM_DELTA,
    longitudeDelta: USER_ZOOM_DELTA,
  };
}

/**
 * Interactive Google map with four modes that can combine:
 *  - Route mode: pass pickup + dropoff to draw the trip line.
 *  - Tracking mode: pass driver (+ followDriver) for a live moving pin.
 *  - Nearby mode: pass vehicles for a Grab-style scatter of available
 *    c-trikes around the user.
 *  - Stops mode: pass stops (+ pathPolyline, vehicles) to frame a route's
 *    stops with its path line and the vehicles on it.
 *
 * Grab-style auto-centering: when only userLocation is provided (no
 * pickup/dropoff route or stops to frame), the map automatically animates to
 * a tight zoom on the user's location as soon as a REAL GPS fix arrives — not the
 * wide fallback region used while location is still loading. This only fires
 * once per fix (so it doesn't fight the user for control while they're
 * panning); a floating recenter button lets them snap back anytime after.
 *
 * Requires react-native-maps + a Google Maps API key (app.json). Works in an
 * EAS dev/prod build, not stock Expo Go.
 */
export function RouteMap({
  pickup,
  dropoff,
  routePolyline,
  driver,
  driverKind = "unknown",
  vehicles,
  onVehiclePress,
  stops,
  onStopPress,
  pathPolyline,
  terminals,
  userLocation,
  userLocationIsFallback = false,
  userAccuracyM,
  pickupAccessibilityLabel,
  followDriver = false,
  showRecenterButton,
  recenterInsetBottom = 0,
  style,
  interactive = true,
  onMapPress,
  onPickupDragEnd,
  onDropoffDragEnd,
}: RouteMapProps) {
  const colors = useColors();
  const mapRef = useRef<MapView | null>(null);
  const hasAutoCenteredRef = useRef(false);
  const lastFramedRef = useRef<string>("");
  const [mapReady, setMapReady] = useState(false);
  // Following pauses when the user pans, so it never fights them; the
  // recenter button turns it back on.
  const [following, setFollowing] = useState(true);

  const isRouteMode = !!(pickup && dropoff);
  const routeCoordinates =
    routePolyline && isRouteMode
      ? decodeRoutePolyline(routePolyline)
      : isRouteMode
        ? [pickup!, dropoff!]
        : [];
  // A route's own path (e.g. an e-trike loop), drawn in any mode.
  const pathCoordinates = pathPolyline ? decodeRoutePolyline(pathPolyline) : [];
  // Stops to frame count like a route: the map frames them rather than
  // auto-centring on the user.
  const isFramedMode = isRouteMode || (stops?.length ?? 0) > 0;

  const framePoints: LatLng[] = [
    ...(pickup ? [pickup] : []),
    ...(dropoff ? [dropoff] : []),
    ...(driver ? [driver] : []),
    ...(userLocation ? [userLocation] : []),
    ...(vehicles ?? []).map((v) => ({
      latitude: v.latitude,
      longitude: v.longitude,
    })),
    ...(stops ?? []).map((st) => ({
      latitude: st.latitude,
      longitude: st.longitude,
    })),
  ];

  const initialRegion =
    followDriver && driver
      ? userRegion(driver)
      : regionFor(
          isRouteMode ? [pickup!, dropoff!] : framePoints,
          userLocation ?? undefined,
        );

  // Follow the tracked vehicle at street level as it moves (trip tracking,
  // Part 24), until the user pans away.
  useEffect(() => {
    if (!followDriver || !following || !driver || !mapRef.current || !mapReady)
      return;
    mapRef.current.animateToRegion(userRegion(driver), 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver?.latitude, driver?.longitude, followDriver, following, mapReady]);

  // Grab-style auto-center: the very first time a REAL (non-fallback) user
  // location shows up in "my location" / "nearby vehicles" mode (i.e. no
  // pickup->dropoff route or stops to frame instead), snap to a tight zoom on it.
  useEffect(() => {
    if (isFramedMode) return; // route/stop framing takes priority over user-centering
    if (!userLocation || userLocationIsFallback) return;
    if (hasAutoCenteredRef.current) return;
    if (!mapRef.current || !mapReady) return;

    mapRef.current.animateToRegion(userRegion(userLocation), 500);
    hasAutoCenteredRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    userLocation?.latitude,
    userLocation?.longitude,
    userLocationIsFallback,
    isFramedMode,
    mapReady,
  ]);

  const handleRecenter = () => {
    if (!mapRef.current) return;
    if (followDriver && driver) {
      setFollowing(true);
      mapRef.current.animateToRegion(userRegion(driver), 400);
      return;
    }
    if (!userLocation) return;
    mapRef.current.animateToRegion(userRegion(userLocation), 400);
  };

  // Whenever a pickup or dropoff pin is set/moved, bring it into view — a
  // pin chosen from text search can otherwise land off-screen with zero
  // visual feedback. Frames both points when both exist, else zooms tight on
  // the one that changed. Keyed on the coordinate string so it fires exactly
  // once per change and never fights the user's own panning.
  useEffect(() => {
    if (!mapRef.current || !mapReady || followDriver) return;
    const key = `${pickup?.latitude ?? ""},${pickup?.longitude ?? ""}|${dropoff?.latitude ?? ""},${dropoff?.longitude ?? ""}`;
    if (key === lastFramedRef.current || key === "|,") return;
    if (!pickup && !dropoff) return;
    lastFramedRef.current = key;
    if (pickup && dropoff) {
      mapRef.current.animateToRegion(regionFor([pickup, dropoff]), 500);
    } else {
      mapRef.current.animateToRegion(userRegion((dropoff ?? pickup)!), 500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pickup?.latitude,
    pickup?.longitude,
    dropoff?.latitude,
    dropoff?.longitude,
    mapReady,
    followDriver,
  ]);

  const shouldShowRecenter =
    showRecenterButton ??
    ((followDriver && !!driver) ||
      (!!userLocation && !userLocationIsFallback && !isFramedMode));
  const showAccuracy =
    !!userLocation &&
    !userLocationIsFallback &&
    typeof userAccuracyM === "number" &&
    Number.isFinite(userAccuracyM) &&
    userAccuracyM > 0;

  return (
    <View style={[styles.wrap, { backgroundColor: colors.muted }, style]}>
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={initialRegion}
        onMapReady={() => setMapReady(true)}
        onPanDrag={
          followDriver && following ? () => setFollowing(false) : undefined
        }
        onPress={
          onMapPress ? (e) => onMapPress(e.nativeEvent.coordinate) : undefined
        }
        onPoiClick={
          onMapPress
            ? (e) =>
                onMapPress(
                  e.nativeEvent.coordinate,
                  e.nativeEvent.name?.replace(/\n/g, ", "),
                )
            : undefined
        }
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={interactive}
        pitchEnabled={interactive}
        showsUserLocation={!!userLocation}
        showsMyLocationButton={false}
        toolbarEnabled={false}
      >
        {pathCoordinates.length >= 2 && (
          <Polyline
            coordinates={pathCoordinates}
            strokeColor={colors.primary}
            strokeWidth={4}
            zIndex={0}
          />
        )}

        {isRouteMode && (
          <Polyline
            coordinates={routeCoordinates}
            strokeColor={colors.primary}
            strokeWidth={4}
          />
        )}

        {showAccuracy && (
          <Circle
            center={userLocation!}
            radius={userAccuracyM!}
            strokeWidth={1}
            strokeColor="rgba(37, 99, 235, 0.55)"
            fillColor="rgba(37, 99, 235, 0.12)"
            zIndex={0}
          />
        )}

        {pickup && (
          <Marker
            coordinate={pickup}
            title="Pickup"
            zIndex={10}
            anchor={{ x: 0.5, y: 0.5 }}
            draggable={!!onPickupDragEnd}
            accessibilityLabel={pickupAccessibilityLabel ?? "Pickup"}
            onDragEnd={
              onPickupDragEnd
                ? (e) => onPickupDragEnd(e.nativeEvent.coordinate)
                : undefined
            }
          >
            {/* A 48 pt hit area around the visible pin, so it is easy to
                grab and drag (accessibility). */}
            {/* The label lives on the Marker only (one announcement). */}
            <View style={onPickupDragEnd ? styles.pinHit : undefined}>
              <View style={[styles.pin, { backgroundColor: colors.success }]}>
                <Feather
                  name="navigation"
                  size={14}
                  color={colors.successForeground}
                />
              </View>
            </View>
          </Marker>
        )}

        {dropoff && (
          <Marker
            coordinate={dropoff}
            title="Dropoff"
            zIndex={5}
            anchor={{ x: 0.5, y: 0.5 }}
            draggable={!!onDropoffDragEnd}
            onDragEnd={
              onDropoffDragEnd
                ? (e) => onDropoffDragEnd(e.nativeEvent.coordinate)
                : undefined
            }
          >
            <View style={[styles.pin, { backgroundColor: colors.primary }]}>
              <Feather name="map-pin" size={14} color="#fff" />
            </View>
          </Marker>
        )}

        {driver && (
          <Marker
            coordinate={driver}
            title="Driver"
            zIndex={5}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
          >
            <View style={styles.driverPin}>
              <View
                style={[styles.driverInner, { backgroundColor: colors.accent }]}
              >
                <MaterialCommunityIcons
                  name={vehicleIconName({ serviceClass: driverKind })}
                  size={16}
                  color="#fff"
                />
              </View>
            </View>
          </Marker>
        )}

        {(terminals ?? []).map((t) => (
          <Marker
            key={`terminal-${t.id}`}
            zIndex={1}
            coordinate={{ latitude: t.latitude, longitude: t.longitude }}
            title={t.name}
            description={t.waitingLabel}
            anchor={{ x: 0.5, y: 1 }}
            accessibilityLabel={t.accessibilityLabel}
          >
            <View
              accessible
              accessibilityLabel={t.accessibilityLabel}
              style={styles.terminalWrap}
            >
              <View
                style={[styles.terminalBadge, { backgroundColor: colors.card }]}
              >
                <Text
                  style={[styles.terminalText, { color: colors.foreground }]}
                  numberOfLines={1}
                >
                  {t.waitingLabel}
                </Text>
              </View>
              <View
                style={[styles.terminalDot, { backgroundColor: colors.accent }]}
              >
                <Feather name="flag" size={12} color="#fff" />
              </View>
            </View>
          </Marker>
        ))}

        {(stops ?? []).map((pin) => (
          <Marker
            key={`stop-${pin.id}`}
            zIndex={pin.selected ? 3 : 2}
            coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
            title={pin.name}
            anchor={{ x: 0.5, y: 1 }}
            accessibilityLabel={pin.accessibilityLabel}
            onPress={() => onStopPress?.(pin.id)}
          >
            <View style={styles.stopWrap}>
              {pin.badge !== "" && (
                <View
                  style={[styles.terminalBadge, { backgroundColor: colors.card }]}
                >
                  <Text
                    style={[styles.terminalText, { color: colors.foreground }]}
                    numberOfLines={1}
                  >
                    {pin.badge}
                  </Text>
                </View>
              )}
              <View
                style={[
                  styles.stopDot,
                  pin.selected
                    ? { backgroundColor: colors.primary, borderColor: "#fff" }
                    : {
                        backgroundColor: colors.card,
                        borderColor: colors.primary,
                      },
                ]}
              />
            </View>
          </Marker>
        ))}

        {(vehicles ?? []).map((pin) => (
          <Marker
            key={pin.id}
            zIndex={4}
            coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
            title={pin.label}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
            accessibilityLabel={pin.accessibilityLabel}
            onPress={() => onVehiclePress?.(pin.id)}
          >
            <View style={styles.etrikePin}>
              <View
                style={[
                  styles.etrikeInner,
                  { backgroundColor: colors.primary },
                ]}
              >
                <MaterialCommunityIcons
                  name={vehicleIconName({ serviceClass: pin.kind })}
                  size={16}
                  color={colors.primaryForeground}
                />
              </View>
            </View>
          </Marker>
        ))}
      </MapView>

      {shouldShowRecenter && (
        <Pressable
          onPress={handleRecenter}
          style={[
            styles.recenterBtn,
            { backgroundColor: colors.card, bottom: 16 + recenterInsetBottom },
          ]}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={
            followDriver && driver ? "Follow the vehicle" : "Center on my location"
          }
        >
          <Feather name="crosshair" size={20} color={colors.primary} />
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
  pinHit: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  driverPin: { alignItems: "center", justifyContent: "center" },
  driverInner: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
    borderColor: "#fff",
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
  terminalWrap: { alignItems: "center" },
  terminalBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    marginBottom: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#999",
  },
  terminalText: { fontSize: 11, fontWeight: "600" },
  terminalDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  stopWrap: { alignItems: "center" },
  stopDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 3,
    ...Platform.select({
      android: { elevation: 3 },
      default: {
        shadowColor: "#000",
        shadowOpacity: 0.2,
        shadowRadius: 2,
        shadowOffset: { width: 0, height: 1 },
      },
    }),
  },
  etrikePin: { alignItems: "center", justifyContent: "center" },
  etrikeInner: {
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
  recenterBtn: {
    position: "absolute",
    right: 16,
    bottom: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
});

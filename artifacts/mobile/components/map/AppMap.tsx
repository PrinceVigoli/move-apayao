import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import MapView, { Circle, Marker, Polygon, Polyline, PROVIDER_GOOGLE, type MapMarkerProps } from "react-native-maps";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useFonts } from "expo-font";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useMapCamera } from "@/hooks/useMapCamera";
import { useMapZoom } from "@/hooks/useMapZoom";
import {
  movesWithUser,
  NO_FOCUS,
  planFocus,
  insetsKey,
  usableInsets,
  type LatLng,
  type MapFocus,
  type MapInsets,
  type MapRegion,
  type MapSize,
} from "@/lib/map-focus";
import { ARROW_EVERY_M, ARROW_MAX, arrowPoints, arrowShape, metresPerDp } from "@/lib/map-arrows";
import {
  besidesName,
  pinsTogether,
  stopNumberText,
  vehicleBadge,
  type MapStopPin,
  type MapVehiclePin,
  type TerminalPin,
} from "@/lib/map-pins";
import { LIGHT_MAP_STYLE, MAP_GROUNDS } from "@/lib/map-style";
import {
  ASSIGNED_PIN,
  ASSIGNED_PIN_OLD,
  MAP_LINES,
  pinAnchorY,
  PIN_BADGE,
  POINT_PINS,
  SELECTED_RING,
  STOP_PINS,
  STOP_SIZE,
  STOP_SIZE_SELECTED,
  STOP_SIZE_SMALL,
  TERMINAL_PIN,
  VEHICLE_PINS,
  vehiclePinSizes,
  type MapLineKind,
  type MapPointId,
} from "@/lib/map-tokens";
import { drawPin } from "@/lib/pin-draw";
import { vehicleIconName } from "@/lib/vehicle-icon";

export type { LatLng, MapFocus, MapInsets } from "@/lib/map-focus";

export type MapLineSpec = {
  id: string;
  coords: LatLng[];
  kind: MapLineKind;
  /** Small arrows in the direction of travel. */
  arrows?: boolean;
  dimmed?: boolean;
};

export type MapPointPin = LatLng & {
  id: MapPointId;
  title?: string;
  draggable?: boolean;
  accessibilityLabel?: string;
  /** The place the page chose for a tap on the map: it must be seen, not only the tapped one. */
  keepInView?: boolean;
};

export interface AppMapProps {
  /** What covers the map: the top bar and the bottom sheet, as measured. */
  insets: MapInsets;
  /** The first frame, before any focus. Read once. */
  initialRegion: MapRegion;
  focus?: MapFocus | null;
  lines?: MapLineSpec[];
  stops?: MapStopPin[];
  vehicles?: MapVehiclePin[];
  /** The one vehicle this passenger waits for or rides in. */
  assignedVehicle?: MapVehiclePin | null;
  points?: MapPointPin[];
  /** Trike terminals with the number of trikes waiting. */
  terminals?: TerminalPin[];
  userLocation?: LatLng | null;
  userAccuracyM?: number | null;
  /** A tap on the map, or on a named place (then with its name). */
  onPressMap?: (point: LatLng, poiName?: string) => void;
  /** The person moved the map, or tapped a pin or the round button. */
  onTouch?: () => void;
  /** `together`: that pin first, then the ones lying on top of it. */
  onPressVehicle?: (id: string, together: string[]) => void;
  onPressStop?: (id: string) => void;
  onPointDragEnd?: (id: "pickup" | "dropoff", point: LatLng) => void;
  /** Shows the recenter button; called after the map moved. */
  onRecenter?: () => void;
  recenterLabel?: string;
  /** The map runs under the phone's clock: puts a light strip behind it. */
  underStatusBar?: boolean;
  interactive?: boolean;
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
}

/** Our own lines come from OpenStreetMap roads, which must be credited. */
const MAP_CREDIT = "© OpenStreetMap contributors";
/** What stands on the sheet, in dp: the credit at the left, above Google's logo, and the round button at the right. */
const CREDIT = { bottom: 26, height: 20 };
const RECENTER = { bottom: 16, size: 48 };
const MAP_LOAD_LIMIT_MS = 8_000;
/** The `identifier` that makes a pin open a bubble with its title when tapped (see patches/react-native-maps). */
const NAME_BUBBLE = "bubble";

/**
 * The only map in the app. Always light, framed inside the part that the top
 * bar and the sheet leave visible, and readable in the sun.
 */
export function AppMap({
  insets,
  initialRegion,
  focus,
  lines = [],
  stops = [],
  vehicles = [],
  assignedVehicle,
  points = [],
  terminals = [],
  userLocation,
  userAccuracyM,
  onPressMap,
  onTouch,
  onPressVehicle,
  onPressStop,
  onPointDragEnd,
  onRecenter,
  recenterLabel = "Center on my location",
  underStatusBar = false,
  interactive = true,
  accessibilityLabel,
  style,
}: AppMapProps) {
  const colors = useColors();
  const safeArea = useSafeAreaInsets();
  const mapRef = useRef<MapView | null>(null);
  const focusMemory = useRef(NO_FOCUS);
  const opened = useRef(false);
  /**
   * What was tapped, and what it was shown for: it stays clear of the card that opens.
   * `ifCovered`: a place on the map, which only moves when the card would cover it.
   */
  const tapped = useRef<{ point: LatLng; ifCovered: boolean; shownFor: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [size, setSize] = useState<MapSize | null>(null);
  const drawnLines = lines.filter((line) => line.coords.length >= 2);
  const showCredit = drawnLines.some((line) => line.kind === "ejeep" || line.kind === "etrike");
  const foot = onRecenter ? RECENTER.bottom + RECENTER.size : showCredit ? CREDIT.bottom + CREDIT.height : 0;
  const camera = useMapCamera(mapRef, size, insets, foot);
  const hasArrows = drawnLines.some((line) => line.arrows && !line.dimmed);
  const { zoom, measureZoom } = useMapZoom(mapRef, ready && hasArrows);
  const chosen = points.find((pin) => pin.keepInView);
  /** When the sheet or the chosen place changes, the map looks again at what was tapped. */
  const shownFor = `${insetsKey(insets)}|${chosen?.latitude},${chosen?.longitude}`;
  const showTapped = (point: LatLng, ifCovered = false) => {
    tapped.current = { point, ifCovered, shownFor };
    camera.show(
      ifCovered && chosen
        ? { type: "pan", point: { latitude: chosen.latitude, longitude: chosen.longitude }, also: point }
        : { type: "pan", point },
      ifCovered,
    );
  };
  // A pin is drawn once, so it must be drawn again when its icon font arrives.
  const [iconsReady] = useFonts({ ...Feather.font, ...MaterialCommunityIcons.font });

  const padding = size ? usableInsets(insets, size) : insets;

  // Runs after every render: planFocus decides, so nothing can be missed and
  // nothing moves twice.
  useEffect(() => {
    if (!ready || !size) return;
    const plan = planFocus(focusMemory.current, focus, insets);
    focusMemory.current = plan.memory;
    // A place is kept in view while the page has a pin for it: a tap on the map may also just close a card.
    const closed = tapped.current?.ifCovered && points.length === 0;
    if (closed) camera.forget();
    if (plan.run || plan.look || closed) tapped.current = null;
    if (plan.run && focus) camera.show(focus);
    else if (plan.look) camera.show({ type: "pan", point: plan.look }, true);
    else if (tapped.current && tapped.current.shownFor !== shownFor) {
      showTapped(tapped.current.point, tapped.current.ifCovered);
    }
    // Nothing to show yet: where the map opens. Android itself leaves that out (lib/map-camera.ts).
    else if (!focus && !opened.current) {
      camera.show({ key: "opens", type: "center", point: initialRegion, delta: initialRegion.latitudeDelta });
    }
    opened.current = true;
  });

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setSlow(true), MAP_LOAD_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  const markTouched = () => {
    focusMemory.current = { ...focusMemory.current, touched: true };
    tapped.current = null;
    camera.stop();
    onTouch?.();
  };

  const pressVehicle = async (id: string) => {
    // Someone who taps a vehicle is looking at it: do not frame again.
    markTouched();
    const pin = vehicles.find((v) => v.id === id);
    if (pin) showTapped({ latitude: pin.latitude, longitude: pin.longitude });
    let together = [id];
    try {
      const at = await Promise.all(
        vehicles.map(async (pin) => ({
          id: pin.id,
          ...(await mapRef.current!.pointForCoordinate({ latitude: pin.latitude, longitude: pin.longitude })),
        })),
      );
      together = pinsTogether(id, at);
    } catch {
      /* the map cannot tell now: just the tapped one */
    }
    onPressVehicle?.(id, together);
  };

  /** A tapped stop or terminal comes to the middle: at the edge the bars or the sheet would cover its name. */
  const pressPin = ({ latitude, longitude }: LatLng) => {
    markTouched();
    showTapped({ latitude, longitude });
  };

  const pressMap = (point: LatLng, name?: string) => {
    // They look at this place now. Not so before the map got its first place, or when the page has a pin
    // there already (the same shop tapped twice): then the map may still go where the page wants it.
    const again = points.some((pin) => pin.latitude === point.latitude && pin.longitude === point.longitude);
    if (opened.current && !again) focusMemory.current = { ...focusMemory.current, touched: true };
    // Looked at after this tap in any case: the page may choose the same dot again.
    tapped.current = { point, ifCovered: true, shownFor: "" };
    onPressMap?.(point, name);
  };

  const recenter = () => {
    // The map is still loading: it cannot move, and a touch now would take away its first place.
    if (!ready || !size) return onRecenter?.();
    tapped.current = null;
    if (focus?.type === "follow") {
      focusMemory.current = { ...focusMemory.current, touched: false };
      camera.show(focus);
    } else if (userLocation) {
      markTouched();
      camera.show({ key: "me", type: "center", point: userLocation });
      // The page shows that place too and it may still get more exact: the map goes along until the next touch.
      if (movesWithUser(focus, userLocation)) {
        focusMemory.current = { ...focusMemory.current, touched: false };
      }
    } else {
      // The screen shows its own place again, also a polite one.
      focusMemory.current = { ...focusMemory.current, touched: false };
    }
    onRecenter?.();
  };

  const showAccuracy =
    !!userLocation &&
    typeof userAccuracyM === "number" &&
    Number.isFinite(userAccuracyM) &&
    userAccuracyM > 0;

  const vehiclePin = (pin: MapVehiclePin, assigned: boolean) => {
    const look = assigned ? (pin.old ? ASSIGNED_PIN_OLD : ASSIGNED_PIN) : VEHICLE_PINS[pin.kind];
    const badge = vehicleBadge(pin);
    const { size, disc, line } = vehiclePinSizes(look.size, pin.selected === true);
    return (
      <PinMarker
        key={assigned ? "assigned" : `vehicle-${pin.id}`}
        look={`${pin.kind}|${badge}|${pin.old === true}|${pin.selected === true}|${iconsReady}`}
        coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
        zIndex={assigned ? 30 : pin.selected ? 25 : 20}
        anchor={{ x: 0.5, y: pinAnchorY(size, badge !== "") }}
        // A bubble only where a tap opens no card, and none on the passenger's own vehicle.
        name={assigned || onPressVehicle ? undefined : pin.label}
        accessibilityLabel={pin.accessibilityLabel}
        onPress={onPressVehicle ? () => void pressVehicle(pin.id) : undefined}
      >
        <PinBadge text={badge} />
        {/* Never flattened: with the ring its disc would get another parent, and the pin be empty for a moment. */}
        <View
          collapsable={false}
          style={[styles.ring, discSize(size), pin.selected && { backgroundColor: SELECTED_RING.fill }]}
        >
          <View style={[styles.disc, discSize(disc), { borderWidth: line, backgroundColor: look.fill }]}>
            <MaterialCommunityIcons
              name={vehicleIconName({ serviceClass: pin.kind })}
              size={Math.round(look.size * 0.56)}
              color={look.icon}
            />
          </View>
        </View>
      </PinMarker>
    );
  };

  return (
    <View
      style={[styles.wrap, { backgroundColor: MAP_GROUNDS.base }, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) setSize({ width, height });
      }}
    >
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        customMapStyle={LIGHT_MAP_STYLE}
        userInterfaceStyle="light"
        loadingBackgroundColor={MAP_GROUNDS.base}
        initialRegion={initialRegion}
        // Android would lose a padding from before the map has its size.
        mapPadding={size ? padding : undefined}
        accessibilityLabel={accessibilityLabel}
        onMapReady={() => setReady(true)}
        onPanDrag={interactive ? markTouched : undefined}
        onRegionChangeStart={(e) => {
          if (e.nativeEvent.isGesture) markTouched();
        }}
        onRegionChange={hasArrows ? measureZoom : undefined}
        onRegionChangeComplete={hasArrows ? measureZoom : undefined}
        onPress={
          onPressMap
            ? (e) => {
                if (e.nativeEvent.action !== "marker-press") pressMap(e.nativeEvent.coordinate);
              }
            : undefined
        }
        // On Android a tap on a named place is a different event from a tap
        // on the map; without this one those taps would do nothing.
        onPoiClick={
          onPressMap
            ? (e) => pressMap(e.nativeEvent.coordinate, e.nativeEvent.name?.replace(/\n/g, ", "))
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
        {drawnLines.flatMap((line) => {
          const look = MAP_LINES[line.kind];
          const opacity = line.dimmed ? "66" : "";
          // On a road driven out and back the way ahead lies on top.
          const layer = line.kind === "driven" ? 0 : 1;
          return [
            look.edge && (
              <Polyline
                key={`${line.id}-edge`}
                coordinates={line.coords}
                strokeColor={look.edge + opacity}
                strokeWidth={look.edgeWidth}
                zIndex={layer}
              />
            ),
            <Polyline
              key={line.id}
              coordinates={line.coords}
              strokeColor={look.fill + opacity}
              strokeWidth={look.width}
              lineCap="round"
              lineDashPattern={look.dotted ? [1, 16] : undefined}
              zIndex={layer + 1}
            />,
          ];
        })}

        {drawnLines.flatMap((line) =>
          zoom !== null && line.arrows && !line.dimmed
            ? arrowPoints(line.coords, ARROW_EVERY_M, ARROW_MAX).map((arrow, i) => (
                <Polygon
                  key={`${line.id}-arrow-${i}`}
                  coordinates={arrowShape(arrow, metresPerDp(zoom, arrow.latitude))}
                  fillColor={MAP_LINES[line.kind].arrow}
                  strokeColor={PIN_BADGE.fill}
                  strokeWidth={2}
                  zIndex={3}
                />
              ))
            : [],
        )}

        {showAccuracy && (
          <Circle
            center={userLocation!}
            radius={userAccuracyM!}
            strokeWidth={1}
            strokeColor="rgba(29, 79, 140, 0.55)"
            fillColor="rgba(29, 79, 140, 0.12)"
            zIndex={0}
          />
        )}

        {terminals.map((pin) => (
          <PinMarker
            key={`terminal-${pin.id}`}
            look={`${pin.waitingLabel}|${iconsReady}`}
            coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
            zIndex={9}
            anchor={{ x: 0.5, y: pinAnchorY(TERMINAL_PIN.size, pin.waitingLabel !== "") }}
            name={pin.name}
            accessibilityLabel={pin.accessibilityLabel}
            onPress={() => pressPin(pin)}
          >
            <PinBadge text={pin.waitingLabel} />
            <View
              style={[
                styles.disc,
                discSize(TERMINAL_PIN.size),
                styles.thinRing,
                { backgroundColor: TERMINAL_PIN.fill },
              ]}
            >
              <Feather name="flag" size={14} color={TERMINAL_PIN.icon} />
            </View>
          </PinMarker>
        ))}

        {stops.map((pin) => {
          const look = STOP_PINS[pin.line];
          const disc = pin.selected ? STOP_SIZE_SELECTED : pin.small ? STOP_SIZE_SMALL : STOP_SIZE;
          return (
            <PinMarker
              key={`stop-${pin.id}`}
              look={`${pin.selected}|${pin.small}|${pin.badge}|${stopNumberText(pin)}|${pin.line}`}
              coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
              zIndex={pin.selected ? 11 : 10}
              anchor={{ x: 0.5, y: pinAnchorY(disc, pin.badge !== "") }}
              name={pin.name}
              accessibilityLabel={pin.accessibilityLabel}
              onPress={() => {
                pressPin(pin);
                onPressStop?.(String(pin.id));
              }}
            >
              <PinBadge text={pin.badge} />
              <View
                style={[
                  styles.disc,
                  discSize(disc),
                  pin.small && styles.thinRing,
                  {
                    borderColor: pin.selected ? look.fill : look.ring,
                    backgroundColor: pin.selected ? look.ring : look.fill,
                  },
                ]}
              >
                <Text
                  allowFontScaling={false}
                  style={[
                    styles.stopNumber,
                    { color: pin.selected ? look.selectedNumber : look.number },
                  ]}
                >
                  {stopNumberText(pin)}
                </Text>
              </View>
            </PinMarker>
          );
        })}

        {vehicles.map((pin) => vehiclePin(pin, false))}
        {assignedVehicle && vehiclePin(assignedVehicle, true)}

        {points.map((pin) => {
          const look = POINT_PINS[pin.id];
          const id = pin.id;
          const draggable =
            pin.draggable && onPointDragEnd !== undefined && (id === "pickup" || id === "dropoff");
          return (
            <PinMarker
              key={`point-${id}`}
              look={`${draggable}|${iconsReady}`}
              coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
              zIndex={id === "pickup" ? 41 : 40}
              anchor={{ x: 0.5, y: 0.5 }}
              draggable={draggable}
              accessibilityLabel={pin.accessibilityLabel ?? pin.title}
              onDragEnd={
                draggable ? (e) => onPointDragEnd(id, e.nativeEvent.coordinate) : undefined
              }
            >
              {/* A bigger clear area around a pin that can be dragged. */}
              <View style={draggable ? styles.dragArea : undefined}>
                <View
                  style={[
                    styles.disc,
                    discSize(look.size),
                    look.square && styles.square,
                    { backgroundColor: look.fill },
                  ]}
                >
                  {look.iconName && (
                    <Feather name={look.iconName} size={16} color={look.icon} />
                  )}
                </View>
              </View>
            </PinMarker>
          );
        })}
      </MapView>

      {slow && !ready && (
        <View
          style={[styles.failed, { top: padding.top, bottom: padding.bottom }]}
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          collapsable={false}
        >
          <Text style={[styles.failedText, { color: colors.foreground }]}>The map did not load.</Text>
        </View>
      )}

      {underStatusBar && (
        <View pointerEvents="none" style={[styles.statusStrip, { height: safeArea.top }]} />
      )}

      {showCredit && (
        <Text
          pointerEvents="none"
          maxFontSizeMultiplier={1.2}
          style={[
            styles.credit,
            { color: colors.foreground, left: insets.left + 8, bottom: insets.bottom + CREDIT.bottom },
          ]}
        >
          {MAP_CREDIT}
        </Text>
      )}

      {onRecenter && (
        <Pressable
          onPress={recenter}
          style={[
            styles.recenter,
            { backgroundColor: colors.card, right: insets.right + 16, bottom: insets.bottom + RECENTER.bottom },
          ]}
          accessibilityRole="button"
          accessibilityLabel={recenterLabel}
        >
          <Feather name="crosshair" size={22} color={colors.primary} />
        </Pressable>
      )}
    </View>
  );
}

/**
 * A marker with our own picture. Android redraws such a picture on every
 * frame while `tracksViewChanges` is on, so it goes off shortly after the
 * look last changed (lib/pin-draw.ts). A screen reader reads a marker's title
 * and description, so together they are always its accessibilityLabel. With a
 * `name` a tap also shows them in a bubble; without one nothing opens.
 */
function PinMarker({
  look,
  name,
  ...marker
}: Omit<MapMarkerProps, "title" | "description" | "identifier"> & { look: string; name?: string }) {
  const [drawn, setDrawn] = useState<{ look: string; draws: boolean } | null>(null);
  useEffect(() => drawPin((draws) => setDrawn({ look, draws })), [look]);
  return (
    <Marker
      {...marker}
      title={name ?? marker.accessibilityLabel}
      description={name && besidesName(marker.accessibilityLabel, name)}
      identifier={name && NAME_BUBBLE}
      tracksViewChanges={drawn?.look !== look || drawn.draws}
    />
  );
}

function PinBadge({ text }: { text: string }) {
  if (text === "") return null;
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText} allowFontScaling={false} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

const discSize = (size: number): ViewStyle => ({ width: size, height: size, borderRadius: size / 2 });

const styles = StyleSheet.create({
  wrap: { overflow: "hidden" },
  disc: {
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
    borderColor: "#FFFFFF",
  },
  square: { borderRadius: 8 },
  ring: { alignSelf: "center", justifyContent: "center" },
  thinRing: { borderWidth: 2 },
  stopNumber: { fontFamily: "Inter_700Bold", fontSize: 14, lineHeight: 18 },
  dragArea: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  // The height is fixed: pinAnchorY counts on it.
  badge: {
    height: PIN_BADGE.height,
    marginBottom: PIN_BADGE.gap,
    paddingHorizontal: 8,
    borderRadius: PIN_BADGE.height / 2,
    borderWidth: 1,
    borderColor: PIN_BADGE.border,
    backgroundColor: PIN_BADGE.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { color: PIN_BADGE.text, fontFamily: "Inter_600SemiBold", fontSize: 12, lineHeight: 16 },
  failed: { position: "absolute", left: 0, right: 0, alignItems: "center", justifyContent: "center", padding: 24 },
  failedText: { fontFamily: "Inter_600SemiBold", fontSize: 16, textAlign: "center" },
  statusStrip: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: "rgba(255,255,255,0.6)" },
  credit: {
    position: "absolute",
    fontFamily: "Inter_500Medium",
    fontSize: 12,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: "rgba(255,255,255,0.8)",
  },
  recenter: {
    position: "absolute",
    width: RECENTER.size,
    height: RECENTER.size,
    borderRadius: RECENTER.size / 2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
});

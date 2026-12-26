import React, { useEffect, useRef, useState } from "react";
import { Image, PixelRatio, Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Polyline, PROVIDER_GOOGLE, type EdgePadding } from "react-native-maps";
import { useQuery } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import { getPassengerAvatar } from "@workspace/api-client-react";
import { LguVehiclePin } from "@/components/LguVehiclePin";
import { PinMarker } from "@/components/PinMarker";
import { streetRegion } from "@/components/RouteMap";
import { minTarget, space } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useMapCamera } from "@/hooks/useMapCamera";
import {
  MAP_ATTRIBUTION,
  mapFocus,
  stopLabel,
  type LguMapKind,
  type LguMapLine,
  type LguMapStop,
  type LguMapView,
} from "@/lib/lgu-map";
import { regionFor, regionKey, type MapPoint } from "@/lib/map-region";
import { LIGHT_MAP_STYLE, MAP_BASE_COLORS, lguRoute, lguStopPin } from "@/lib/map-style";

export interface LguPerson {
  id: string;
  coordinate: MapPoint;
  /** null: someone waiting whose name the driver does not get. */
  label: string | null;
  reservationId?: number;
  /** Only for a passenger who has a photo. */
  avatarVersion?: string;
  /** Where the passenger's phone is now, not the place they booked. */
  isLive: boolean;
}

interface LguRouteMapProps {
  kind: LguMapKind;
  stops: LguMapStop[];
  /** From lib/lgu-map's `runLine`. */
  line: LguMapLine[];
  me: MapPoint | null;
  /** Where the map opens while there is no route and no vehicle to show; no pin. Without it: the middle of Apayao. */
  near?: MapPoint | null;
  people: LguPerson[];
  /** What the map shows until the driver moves it. */
  fit: "route" | "follow";
  /** What other views cover (DriverMapHome gives it). */
  padding: EdgePadding;
  onPersonPress?: (id: string) => void;
  accessibilityLabel: string;
}

const CENTER = { x: 0.5, y: 0.5 };
/** Android scales a line's width to the screen, but takes its dashes in screen pixels. */
const DASHES = lguRoute.joined.dashPattern.map((dp) => PixelRatio.getPixelSizeForLayoutSize(dp));

/**
 * The LGU driver's full-screen map: the road, the numbered stops, the
 * driver's own vehicle and the people to pick up. It draws only what it is
 * given; it reads no position and asks for no permission.
 *
 * Pins are pictures that Android keeps once they are drawn (PinMarker), so
 * everything a pin shows is in its `key`: a change makes a new pin.
 */
export function LguRouteMap({
  kind,
  stops,
  line,
  me,
  near,
  people,
  fit,
  padding,
  onPersonPress,
  accessibilityLabel,
}: LguRouteMapProps) {
  const colors = useColors();
  const map = useRef<MapView | null>(null);
  const camera = useMapCamera(map, padding);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<LguMapView>(fit);
  useEffect(() => setView(fit), [fit]);

  const route = [...stops.map((s) => s.coordinate), ...line.flatMap((l) => l.points)];
  // Not with the vehicle on the map: `near` moves along with it.
  const start = me ? undefined : (near ?? undefined);
  const wholeRoute = regionFor(me ? [...route, me] : route, start);
  const focus = mapFocus(view, me !== null);
  const region = focus === "me" && me ? streetRegion(me) : wholeRoute;
  // The whole route is framed again when the route changes, not at every step of the vehicle.
  const focusKey = [
    focus,
    focus === "me" ? regionKey(region) : `${regionKey(regionFor(route, start))}|${me !== null}`,
    padding.top,
    padding.right,
    padding.bottom,
    padding.left,
  ].join("|");
  useEffect(() => {
    // The driver moved the map: nothing brings it back.
    if (focus === null) camera.stop();
    if (!ready || focus === null) return;
    // Android can drop `initialRegion` when the map is laid out late, so the first frame is set again too.
    camera.animateToRegion(region, 500);
    // focusKey stands for the region (rounded); a new object each render is not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focusKey]);

  // Moved here too: after a pinch the view can already be the one asked for.
  const follow = () => {
    if (!me) return;
    setView("follow");
    camera.animateToRegion(streetRegion(me), 400);
  };
  const showRoute = () => {
    setView("route");
    camera.animateToRegion(wholeRoute, 400);
  };

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: MAP_BASE_COLORS.base }]} onLayout={camera.onLayout}>
      <MapView
        ref={map}
        provider={PROVIDER_GOOGLE}
        mapType="standard"
        userInterfaceStyle="light"
        customMapStyle={LIGHT_MAP_STYLE}
        mapPadding={padding}
        style={StyleSheet.absoluteFill}
        initialRegion={region}
        onMapReady={() => setReady(true)}
        onPanDrag={view === "moved" ? undefined : () => setView("moved")}
        onRegionChangeStart={(e) => {
          if (e.nativeEvent.isGesture) camera.stop();
        }}
        rotateEnabled={false}
        pitchEnabled={false}
        showsMyLocationButton={false}
        toolbarEnabled={false}
        accessibilityLabel={accessibilityLabel}
      >
        {line.map((l, i) =>
          l.style === "joined" ? (
            <Polyline
              key={`joined-${i}`}
              coordinates={l.points}
              strokeColor={lguRoute.joined.color}
              strokeWidth={lguRoute.joined.width}
              lineDashPattern={DASHES}
              zIndex={1}
            />
          ) : (
            <React.Fragment key={`road-${i}`}>
              <Polyline
                coordinates={l.points}
                strokeColor={lguRoute.edgeColor}
                strokeWidth={lguRoute.edgeWidth}
                zIndex={1}
              />
              <Polyline coordinates={l.points} strokeColor={lguRoute[kind]} strokeWidth={lguRoute.width} zIndex={2} />
            </React.Fragment>
          ),
        )}

        {stops.map((stop) => (
          <PinMarker
            key={`${stop.key}|${stop.ordinal}|${stop.state}|${stop.badge}`}
            coordinate={stop.coordinate}
            name={stop.title}
            accessibilityLabel={stopLabel(stop, kind)}
            anchor={CENTER}
            zIndex={stop.state === "next" ? 4 : 3}
          >
            <StopPin stop={stop} />
          </PinMarker>
        ))}

        {people.map((person) => (
          <PersonMarker
            key={`${person.id}|${person.label}|${person.isLive}|${person.avatarVersion}`}
            person={person}
            onPress={onPersonPress}
          />
        ))}

        {me && (
          <PinMarker
            key={kind}
            coordinate={me}
            accessibilityLabel={kind === "ejeep" ? "Your e-jeep" : "Your e-trike"}
            anchor={CENTER}
            zIndex={6}
          >
            <LguVehiclePin mode={kind} />
          </PinMarker>
        )}
      </MapView>

      <View pointerEvents="box-none" style={[styles.corner, { bottom: padding.bottom + space.sm, right: padding.right + space.md }]}>
        <Pressable
          onPress={showRoute}
          accessibilityRole="button"
          accessibilityLabel="Show the whole route"
          accessibilityState={{ selected: view === "route" }}
          style={[styles.button, { backgroundColor: colors.card }]}
        >
          <Feather name="maximize" size={22} color={view === "route" ? colors.mutedForeground : colors.primaryText} />
        </Pressable>
        {me && (
          <Pressable
            onPress={follow}
            accessibilityRole="button"
            accessibilityLabel={`Follow your ${kind === "ejeep" ? "e-jeep" : "e-trike"} on the map`}
            accessibilityState={{ selected: view === "follow" }}
            style={[styles.button, { backgroundColor: colors.card }]}
          >
            <Feather
              name="crosshair"
              size={22}
              color={view === "follow" ? colors.mutedForeground : colors.primaryText}
            />
          </Pressable>
        )}
        {line.some((l) => l.style === "road") && (
          <Text pointerEvents="none" maxFontSizeMultiplier={1.2} style={styles.attribution}>
            {MAP_ATTRIBUTION}
          </Text>
        )}
      </View>
    </View>
  );
}

function StopPin({ stop }: { stop: LguMapStop }) {
  const look = lguStopPin[stop.state];
  return (
    <View style={styles.stop}>
      <View style={[styles.stopCircle, { backgroundColor: look.background, borderColor: look.edge }]}>
        <Text maxFontSizeMultiplier={1.2} style={[styles.stopNumber, { color: look.text }]}>
          {stop.ordinal}
        </Text>
      </View>
      {stop.badge !== null && stop.badge > 0 && (
        <View
          style={[styles.badge, { backgroundColor: lguStopPin.badge.background, borderColor: lguStopPin.badge.edge }]}
        >
          <Text maxFontSizeMultiplier={1.2} style={[styles.badgeText, { color: lguStopPin.badge.text }]}>
            {stop.badge}
          </Text>
        </View>
      )}
    </View>
  );
}

/** A passenger's photo or first letter; a person icon for someone without a name. */
function PersonMarker({ person, onPress }: { person: LguPerson; onPress?: (id: string) => void }) {
  const colors = useColors();
  const [loaded, setLoaded] = useState(false);
  const avatar = useQuery({
    queryKey: ["passenger-avatar", person.reservationId, person.avatarVersion],
    queryFn: () => getPassengerAvatar(person.reservationId!),
    enabled: person.reservationId != null && person.avatarVersion != null,
    staleTime: 60_000,
    gcTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    setLoaded(false);
  }, [person.avatarVersion]);
  const name = person.label ?? "Waiting here";
  return (
    <PinMarker
      coordinate={person.coordinate}
      accessibilityLabel={name}
      // With a name the pin stands on the place, without one it lies on it.
      anchor={person.label ? { x: 0.5, y: 1 } : CENTER}
      zIndex={5}
      // The photo comes later than the pin: draw until it is there and has faded in, then stop.
      tracksViewChanges={!!avatar.data?.avatarUrl && !loaded}
      look={String(loaded)}
      onPress={() => onPress?.(person.id)}
    >
      <View style={styles.person}>
        <View
          style={[
            styles.personCircle,
            { backgroundColor: colors.primary, borderColor: person.isLive ? colors.accent : "#FFFFFF" },
          ]}
        >
          {avatar.data?.avatarUrl ? (
            <Image source={{ uri: avatar.data.avatarUrl }} onLoadEnd={() => setLoaded(true)} style={styles.photo} />
          ) : person.label ? (
            <Text maxFontSizeMultiplier={1.2} style={[styles.initial, { color: colors.primaryForeground }]}>
              {person.label[0]?.toUpperCase()}
            </Text>
          ) : (
            <Feather name="user" size={22} color={colors.primaryForeground} />
          )}
        </View>
        {person.label && (
          <View style={[styles.nameTag, { backgroundColor: colors.card }]}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.name, { color: colors.foreground }]}>
              {person.label.split(" ")[0]}
            </Text>
          </View>
        )}
      </View>
    </PinMarker>
  );
}

const styles = StyleSheet.create({
  corner: { position: "absolute", alignItems: "flex-end", gap: space.sm },
  button: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  attribution: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#33413B",
    backgroundColor: "rgba(255,255,255,0.8)",
    paddingHorizontal: 4,
    borderRadius: 4,
  },
  // Android cuts off what sticks out of a pin's own box, so the box holds the badge.
  stop: { width: 54, height: 54, alignItems: "center", justifyContent: "center" },
  stopCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  stopNumber: { fontSize: 14, fontFamily: "Inter_700Bold" },
  badge: {
    position: "absolute",
    top: 0,
    right: 0,
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 14, fontFamily: "Inter_700Bold" },
  person: { alignItems: "center" },
  personCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  photo: { width: 42, height: 42, borderRadius: 21 },
  initial: { fontSize: 21, fontFamily: "Inter_700Bold" },
  nameTag: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 3, maxWidth: 140 },
  name: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
});

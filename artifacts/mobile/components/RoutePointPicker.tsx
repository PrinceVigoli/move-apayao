import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, BackHandler, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppMap, type MapLineSpec, type MapPointPin } from "@/components/map/AppMap";
import { turnOnLocation } from "@/components/TrikeLocationGate";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { IconButton } from "@/components/ui/IconButton";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { ListRow } from "@/components/ui/ListRow";
import { radius, shadow, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useLocation } from "@/hooks/useLocation";
import { HOME_REGION, sheetMaxHeight } from "@/lib/home-view";
import type { LatLng, MapFocus } from "@/lib/map-focus";
import type { MapStopPin, MapVehiclePin } from "@/lib/map-pins";
import { pointAlong, type LatLon, type RouteLine, type RoutePoint } from "@/lib/route-point";
import {
  pickerView,
  type PickerPlace,
  type PickerPurpose,
  type PickerService,
} from "@/lib/route-point-copy";

export interface RoutePointPickerProps {
  service: PickerService;
  purpose: PickerPurpose;
  /** Null: there is nothing to pick on, so the stops open instead. */
  line: RouteLine | null;
  stops: MapStopPin[];
  /** Left out: start where the phone is. Null: start with no dot. */
  initialPoint?: LatLng | null;
  vehicles: MapVehiclePin[];
  /** Getting off: where they get on. */
  minAlongM?: number;
  /** False: they get on at a stop without a map pin, so `minAlongM` is not its place. */
  showGetOn?: boolean;
  /** By stop, in driving order: tells the two directions of an e-trike apart. */
  directionLabels?: readonly (string | null)[];
  stopNames?: readonly string[];
  /** Why the screen opened again, until the dot is moved. */
  notice?: string | null;
  /** `here`: where the phone is, when that is known. */
  onPoint(p: RoutePoint, here: LatLon | null): void;
  /** `dot`: the place they tapped on the map before, if any. */
  onChooseStop(dot: LatLng | null): void;
  onTellDriver?(): void;
  onClose(): void;
}

/** A tap this close to the dot needs no mark of its own. */
const MARK_FROM_M = 15;
/** This soon it is the second tap of a double tap, meant for the screen before. */
export const TAP_GUARD_MS = 400;
/** Shows about 2 km around the dot, so the stops beside it are in view. */
const NEAR_ZOOM = 15;

const latLng = (p: LatLon): LatLng => ({ latitude: p.lat, longitude: p.lon });

/** "Where will you get on?" and "Where will you get off?", on a full-screen map. */
export function RoutePointPicker(props: RoutePointPickerProps) {
  const { line, onChooseStop } = props;
  const openStops = useRef(onChooseStop);
  openStops.current = onChooseStop;
  useEffect(() => {
    if (!line) openStops.current(null);
  }, [line]);
  return line ? <Picker {...props} line={line} /> : null;
}

function Picker({
  service,
  purpose,
  line,
  stops,
  initialPoint,
  vehicles,
  minAlongM,
  showGetOn = true,
  directionLabels,
  stopNames,
  notice,
  onPoint,
  onChooseStop,
  onTellDriver,
  onClose,
}: RoutePointPickerProps & { line: RouteLine }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [topHeight, setTopHeight] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);

  // Only somebody who gets on now is where the phone is.
  const [startsHere] = useState(purpose === "on" && initialPoint === undefined);
  const location = useLocation({ precise: true, ask: startsHere });
  const { lat, lon, isFallback, accuracyM, loading } = location;
  const user = useMemo(() => (isFallback ? null : { latitude: lat, longitude: lon }), [lat, lon, isFallback]);
  const locationRef = useRef(location);
  locationRef.current = location;
  useEffect(() => {
    // Back from the phone's settings, where location may have been turned on.
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void locationRef.current.recheck();
    });
    return () => sub.remove();
  }, []);

  /** Asked where they are before that was known: shown when it is, unless they did something else on the map by then. */
  const [askedForMe, setAskedForMe] = useState<number | null>(null);
  const askLocation = () => {
    setAskedForMe(Date.now());
    void turnOnLocation(location).catch(() => undefined);
  };

  /** `tap` counts the taps; 0 is the place the screen opened with. */
  const [tapped, setTapped] = useState<(LatLon & { tap: number }) | null>(
    initialPoint ? { lat: initialPoint.latitude, lon: initialPoint.longitude, tap: 0 } : null,
  );
  const [way, setWay] = useState<number | null>(null);
  const sent = useRef(false);
  const openedAt = useRef(performance.now());
  const early = () => performance.now() - openedAt.current < TAP_GUARD_MS;
  const moveTo = ({ latitude, longitude }: LatLng) => {
    sent.current = false;
    setAskedForMe(null);
    setWay(null);
    setTapped((last) => ({ lat: latitude, lon: longitude, tap: (last?.tap ?? 0) + 1 }));
  };

  const place = useMemo<PickerPlace | null>(() => {
    if (tapped) return { lat: tapped.lat, lon: tapped.lon, source: "tap", accuracyM: null };
    return startsHere && !isFallback ? { lat, lon, source: "gps", accuracyM } : null;
  }, [tapped, startsHere, isFallback, lat, lon, accuracyM]);
  const view = useMemo(
    () =>
      pickerView({
        service,
        purpose,
        line,
        minAlongM,
        place,
        finding: startsHere && loading,
        way,
        directionLabels,
        stopNames,
      }),
    [service, purpose, line, minAlongM, place, startsHere, loading, way, directionLabels, stopNames],
  );
  const { point } = view;

  const lineCoords = useMemo(() => line.coords.map(latLng), [line]);
  const beside = !!place && !!point && point.distanceM > MARK_FROM_M;
  const lines: MapLineSpec[] = [{ id: "route", coords: lineCoords, kind: service, arrows: true }];
  if (beside) lines.push({ id: "walk", coords: [latLng(place), latLng(point)], kind: "walk" });

  const pins: MapPointPin[] = [];
  if (purpose === "off" && showGetOn && minAlongM !== undefined) {
    pins.push({ id: "board", ...latLng(pointAlong(line, minAlongM)), title: "You get on here" });
  }
  if (point) {
    pins.push(
      purpose === "on"
        ? { id: "board", ...latLng(point), title: "Get on here", keepInView: true }
        : { id: "alight", ...latLng(point), title: "Get off here", keepInView: true },
    );
  }
  if (tapped && (beside || !point)) pins.push({ id: "snap", ...latLng(tapped), title: "The place you tapped" });

  // The whole route first, then the first dot. A tap near the road moves
  // nothing: the person is already looking at that place.
  const focus = useMemo<MapFocus | null>(() => {
    // The first dot is shown together with where they are, so that needs nothing more. When a better position
    // gives no dot, this comes late: polite, so a map they moved by then stays.
    if (askedForMe !== null && user && (tapped || !point)) {
      return { key: `asked:${askedForMe}`, type: "center", point: user, once: true, polite: true, moving: user };
    }
    if (!place || (!point && !tapped?.tap)) return { key: "route", type: "fit", points: lineCoords, polite: true };
    const near = { type: "fit" as const, points: [latLng(place), ...(point ? [latLng(point)] : [])], maxZoom: NEAR_ZOOM };
    if (!tapped?.tap) return { ...near, key: "start", polite: true };
    return beside && view.choice === null ? { ...near, key: `tap-${tapped.tap}` } : null;
  }, [askedForMe, user, place, point, tapped, beside, view.choice, lineCoords]);

  const close = useRef(onClose);
  close.current = onClose;
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        close.current();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  const chooseStop = () => {
    if (!early()) onChooseStop(tapped && { latitude: tapped.lat, longitude: tapped.lon });
  };
  const send = () => {
    if (early()) return;
    if (!view.point || sent.current) return;
    sent.current = true;
    onPoint(view.point, isFallback ? null : { lat, lon });
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <AppMap
        style={StyleSheet.absoluteFill}
        insets={{ top: topHeight, right: 0, bottom: sheetHeight, left: 0 }}
        initialRegion={HOME_REGION}
        focus={focus}
        lines={lines}
        stops={stops}
        vehicles={vehicles}
        points={pins}
        userLocation={user}
        userAccuracyM={accuracyM}
        onPressMap={(tap) => moveTo(tap)}
        onPressStop={(id) => {
          const stop = stops.find((pin) => String(pin.id) === id);
          if (stop) moveTo(stop);
        }}
        onTouch={() => {
          if (!user) setAskedForMe(null);
        }}
        onRecenter={user ? () => undefined : askLocation}
        underStatusBar
        accessibilityLabel={
          purpose === "on" ? "Map of the route. Tap where you will get on." : "Map of the route. Tap where you will get off."
        }
      />

      <View
        pointerEvents="box-none"
        style={[styles.top, { top: insets.top + spacing.xs }]}
        onLayout={({ nativeEvent: { layout } }) => setTopHeight(layout.y + layout.height)}
      >
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          onPress={onClose}
          style={[styles.back, { backgroundColor: colors.card }]}
        />
      </View>

      <View
        style={[
          styles.sheet,
          {
            maxHeight: sheetMaxHeight(windowHeight, topHeight, 0),
            paddingBottom: insets.bottom + spacing.sm,
            backgroundColor: colors.card,
          },
        ]}
        onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
      >
        <ScrollView contentContainerStyle={styles.content} bounces={false}>
          <View style={styles.words} accessibilityLiveRegion="polite">
            <AppText variant="headline" accessibilityRole="header">
              {view.heading}
            </AppText>
            {view.text && <AppText tone="muted">{view.text}</AppText>}
          </View>
          {!!notice && !tapped?.tap && <InlineNotice tone="info">{notice}</InlineNotice>}
          {view.notice && <InlineNotice tone="warning">{view.notice}</InlineNotice>}
          {view.question && (
            <View style={styles.ways}>
              <AppText variant="label">{view.question}</AppText>
              <View style={styles.ways} accessibilityRole="radiogroup">
                {view.ways.map((option) => (
                  <ChoiceChip
                    key={option.afterStop}
                    shape="block"
                    label={option.label}
                    selected={option.afterStop === way}
                    onPress={() => setWay(option.afterStop)}
                  />
                ))}
              </View>
            </View>
          )}
          <View>
            {view.choice && (
              <ListRow
                icon="map-pin"
                title={view.choice.title}
                subtitle={view.choice.detail}
                trailing={<Feather name="check" size={22} color={colors.primaryStrong} />}
                divider
              />
            )}
            {purpose === "off" && onTellDriver && (
              <ListRow
                icon="message-circle"
                title="I'll tell the driver"
                subtitle="Your place is kept until the last stop."
                onPress={() => !early() && onTellDriver()}
                divider
              />
            )}
            <ListRow icon="list" title="Choose a stop instead" onPress={chooseStop} />
          </View>
        </ScrollView>
        {view.button && (
          <View style={styles.button}>
            <Button title={view.button} size="lg" onPress={send} />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { position: "absolute", left: spacing.sm, right: spacing.sm, flexDirection: "row" },
  back: { ...shadow.raised },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    elevation: 8,
    shadowColor: "#000",
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  content: { paddingHorizontal: spacing.md, paddingTop: spacing.md, gap: spacing.sm },
  words: { gap: spacing.xxs },
  ways: { gap: spacing.xs },
  button: { paddingHorizontal: spacing.md, paddingTop: spacing.xs },
});

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  BackHandler,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useGetProfile } from "@workspace/api-client-react";
import { ActiveRideList } from "@/components/ActiveRideCard";
import { PopupCard, VehiclePopupCard, WhichOneCard } from "@/components/home/HomePopup";
import { ServiceButton } from "@/components/home/ServiceButton";
import { AppMap } from "@/components/map/AppMap";
import { turnOnLocation } from "@/components/TrikeLocationGate";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { TapOnce } from "@/components/ui/TapOnce";
import { MIN_TARGET, radius, shadow, spacing } from "@/constants/theme";
import { useActiveRide } from "@/hooks/useActiveRide";
import { useColors } from "@/hooks/useColors";
import { useLiveMap } from "@/hooks/useLiveMap";
import { useLocation } from "@/hooks/useLocation";
import { followVehicle, openVehicle, pointPopup, type OpenVehicle } from "@/lib/home-popup";
import {
  DIRECTIONS,
  HOME_REGION,
  homeFocus,
  homeSheet,
  SERVICE_NAMES,
  servicePress,
  sheetMaxHeight,
} from "@/lib/home-view";
import {
  homeDirection,
  homeLines,
  homeStops,
  homeVehicles,
  serviceCount,
  shownRouteId,
  vehiclePinId,
  type EjeepDirection,
  type HomeFilter,
  type HomeView,
  type ServiceKind,
} from "@/lib/live-map";
import { locationGateState } from "@/lib/location-gate";
import type { LatLng } from "@/lib/map-focus";
import { withSelected } from "@/lib/map-pins";
import { tabBarHeight } from "@/lib/tabs";

const SERVICES: readonly ServiceKind[] = ["ejeep", "etrike", "ctrike"];
/** An older position is taken again when the person comes back to Home. */
const POSITION_MAX_AGE_MS = 60_000;

type Popup =
  | { kind: "vehicle"; open: OpenVehicle }
  | { kind: "which"; pinIds: string[] }
  | { kind: "point"; point: LatLng; name: string | null; key: string };

/** The live map with every ride that is online, and "Where to?" under it. */
export default function HomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const profile = useGetProfile();
  const { routes, live, state } = useLiveMap();

  // Home never asks for location by itself; the pill does.
  const location = useLocation({ ask: false });
  const locationRef = useRef(location);
  locationRef.current = location;
  useFocusEffect(
    useCallback(() => {
      const locate = () => {
        const { fixedAtMs, loading, permission, refresh, recheck } = locationRef.current;
        const due = permission === "granted" && !loading;
        const old = fixedAtMs === null || Date.now() - fixedAtMs > POSITION_MAX_AGE_MS;
        void (due && old ? refresh() : recheck());
      };
      locate();
      const sub = AppState.addEventListener("change", (next) => {
        if (next === "active") locate();
      });
      return () => sub.remove();
    }, []),
  );
  const { lat, lon, isFallback } = location;
  const user = useMemo(() => (isFallback ? null : { latitude: lat, longitude: lon }), [lat, lon, isFallback]);
  const gate = locationGateState(location);
  // Services are null until the first check, so the pill does not flash.
  const showLocationPill = location.servicesEnabled !== null && gate !== "ok";
  const [askedForMe, setAskedForMe] = useState<number | null>(null);
  const askLocation = () => {
    setAskedForMe(Date.now());
    void turnOnLocation(location).catch(() => undefined);
  };
  // The last thing they did counts: their own place is not shown any more when it is found only now.
  const dropWish = () => {
    if (!user) setAskedForMe(null);
  };

  const [chosenFilter, setFilter] = useState<HomeFilter>("all");
  const [chosenRoute, setRoute] = useState<number | null>(null);
  const [chipPresses, setChipPresses] = useState(0);
  const [chosenDirection, setDirection] = useState<EjeepDirection | null>(null);
  const filter = state === "off" ? "all" : chosenFilter;
  const routeId = shownRouteId(routes, chosenRoute);
  const { direction, running } = homeDirection(live, chosenDirection);
  const view = useMemo<HomeView>(() => ({ filter, routeId, direction }), [filter, routeId, direction]);
  const lines = useMemo(() => homeLines(routes, view), [routes, view]);
  const stops = useMemo(() => homeStops(routes, view), [routes, view]);
  const focus = useMemo(
    () => homeFocus(routes, view, user, askedForMe, chipPresses),
    [routes, view, user, askedForMe, chipPresses],
  );

  const [popup, setPopup] = useState<Popup | null>(null);
  const closePopup = () => setPopup(null);
  // An open card hides the rides: it closes when a ride begins, so Home shows the ride.
  const rides = useActiveRide(closePopup);
  const riding = rides.cards.find((ride) => ride.riding)?.kind ?? null;
  const sheet = homeSheet({ routes, live, view, running, riding });
  const showVehicle = (pinId: string) => {
    const open = live && openVehicle(live, pinId);
    setPopup(open && { kind: "vehicle", open });
  };
  useEffect(() => {
    setPopup((now) => {
      if (now?.kind !== "vehicle") return now;
      const open = followVehicle(now.open, live);
      return open === now.open ? now : { kind: "vehicle", open };
    });
  }, [live]);
  const popupOpen = popup !== null;
  useFocusEffect(
    useCallback(() => {
      if (!popupOpen) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        setPopup(null);
        return true;
      });
      return () => sub.remove();
    }, [popupOpen]),
  );
  const pressMap = (point: LatLng, name?: string) => {
    // A tap beside an open vehicle closes it.
    if (popup && popup.kind !== "point") closePopup();
    else {
      dropWish();
      setPopup({ kind: "point", point, name: name?.trim() || null, key: String(Date.now()) });
    }
  };
  const place = popup?.kind === "point" ? pointPopup({ ...popup, filter, routes, routeId }) : null;

  const [topHeight, setTopHeight] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const tabBar = tabBarHeight(Platform.OS, insets.bottom);
  const stacked = fontScale > 1.3;

  const avatarUrl = profile.data?.user.avatarUrl;
  const initial = profile.data?.user.fullName?.trim()[0]?.toUpperCase();

  const pressService = (service: ServiceKind) => {
    const next = servicePress(state, filter, service);
    if ("href" in next) router.push(next.href as never);
    else {
      setFilter(next.filter);
      setAskedForMe(null);
      // The only e-jeep: say at once where it is going.
      const only = next.filter === "ejeep" && live?.ejeep.vehicles.length === 1 ? live.ejeep.vehicles[0] : null;
      if (only) showVehicle(vehiclePinId("ejeep", only.id));
      else closePopup();
    }
  };
  const serviceHint = (service: ServiceKind) => {
    if (state === "off") return `Opens ${SERVICE_NAMES[service]}`;
    return filter === service ? "Shows all rides again" : "Shows only this ride on the map";
  };

  const routeChips = (
    <View style={styles.choice}>
      <AppText variant="label">Which route?</AppText>
      <View style={styles.chips} accessibilityRole="radiogroup">
        {routes?.etrikeRoutes.map((route) => (
          <ChoiceChip
            key={route.id}
            label={route.name}
            selected={route.id === routeId}
            onPress={() => {
              setRoute(route.id);
              setChipPresses((times) => times + 1);
              setAskedForMe(null);
            }}
          />
        ))}
      </View>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <AppMap
        style={StyleSheet.absoluteFill}
        insets={{ top: topHeight, right: 0, bottom: tabBar + sheetHeight, left: 0 }}
        initialRegion={HOME_REGION}
        focus={focus}
        lines={lines}
        stops={stops}
        vehicles={withSelected(homeVehicles(live, view), popup?.kind === "vehicle" ? popup.open.pinId : null)}
        points={place && popup?.kind === "point" ? [{ ...popup.point, id: place.pin, title: place.title }] : []}
        onPressMap={pressMap}
        onTouch={dropWish}
        onPressVehicle={(id, together) =>
          together.length > 1 ? setPopup({ kind: "which", pinIds: together }) : showVehicle(id)
        }
        userLocation={user}
        onRecenter={user ? () => undefined : askLocation}
        underStatusBar
        accessibilityLabel="Map of the rides that are online"
      />

      <View
        pointerEvents="box-none"
        style={[styles.top, { top: insets.top + spacing.xs }]}
        onLayout={({ nativeEvent: { layout } }) => setTopHeight(layout.y + layout.height)}
      >
        <View style={styles.brandRow} pointerEvents="box-none">
          <View style={[styles.brand, { backgroundColor: colors.card }]}>
            <AppText variant="subtitle" tone="primary" accessibilityRole="header" accessibilityLabel="MOVE Apayao">
              MOVE{" "}
              <AppText variant="subtitle" tone="primary" style={styles.brandLight}>
                Apayao
              </AppText>
            </AppText>
          </View>
          <TapOnce
            accessibilityRole="button"
            accessibilityLabel="Open profile"
            onPress={() => router.push("/profile")}
            style={({ pressed }) => [styles.avatar, { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 }]}
          >
            {avatarUrl ? (
              <Image source={{ uri: avatarUrl }} style={styles.avatarImage} />
            ) : initial ? (
              <AppText variant="headline" style={{ color: colors.accentForeground }}>
                {initial}
              </AppText>
            ) : (
              <Feather name="user" size={22} color={colors.accentForeground} />
            )}
          </TapOnce>
        </View>

        <View style={[styles.services, stacked && styles.servicesStacked]}>
          {SERVICES.map((service) => {
            const count = serviceCount(live, service, state);
            return (
              <ServiceButton
                key={service}
                service={service}
                count={count}
                dimmed={filter === "all" ? count === "none now" : filter !== service}
                selected={filter === service}
                stacked={stacked}
                hint={serviceHint(service)}
                onPress={() => pressService(service)}
              />
            );
          })}
        </View>

        {state === "stale" && (
          <InlineNotice tone="warning" icon="wifi-off" title="Can't update live rides">
            {lines.length > 0 ? "The lines still show the routes." : null}
          </InlineNotice>
        )}
        {showLocationPill && (
          <TapOnce
            onPress={askLocation}
            accessibilityRole="button"
            accessibilityLabel="Turn on location to see where you are"
            style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? colors.secondary : colors.card }]}
          >
            <Feather name="map-pin" size={16} color={colors.primaryStrong} />
            <AppText variant="label" tone="primary" style={styles.shrink}>
              Turn on location to see where you are
            </AppText>
          </TapOnce>
        )}
      </View>

      <View
        style={[
          styles.sheet,
          {
            bottom: tabBar,
            maxHeight: sheetMaxHeight(windowHeight, topHeight, tabBar),
            backgroundColor: colors.card,
          },
        ]}
        onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
      >
        {popup?.kind === "vehicle" && (
          <VehiclePopupCard open={popup.open} live={live} routes={routes} user={user} onClose={closePopup} />
        )}
        {popup?.kind === "which" && (
          <WhichOneCard
            pinIds={popup.pinIds}
            live={live}
            routes={routes}
            user={user}
            onChoose={showVehicle}
            onClose={closePopup}
          />
        )}
        {place && (
          <PopupCard title={place.title} note={place.note} buttons={place.buttons} onClose={closePopup}>
            {place.chooseRoute && routeChips}
          </PopupCard>
        )}

        {!popup && (
          <>
            <ScrollView contentContainerStyle={styles.sheetContent} bounces={false}>
              <ActiveRideList limit={1} {...rides} />

              <View style={styles.words} accessibilityLiveRegion="polite" collapsable={false}>
                <AppText variant="headline" accessibilityRole="header">
                  {sheet.title}
                </AppText>
                {sheet.text && <AppText tone="muted">{sheet.text}</AppText>}
              </View>

              {sheet.search && (
                <TapOnce
                  onPress={() => router.push({ pathname: "/ctrike", params: { focus: "dropoff" } } as never)}
                  accessibilityRole="button"
                  accessibilityLabel="Search a place"
                  accessibilityHint="Opens the c-trike booking"
                  style={({ pressed }) => [
                    styles.search,
                    { borderColor: colors.borderStrong, backgroundColor: pressed ? colors.secondary : colors.background },
                  ]}
                >
                  <Feather name="search" size={20} color={colors.mutedForeground} />
                  <AppText tone="muted" style={styles.shrink}>
                    Search a place or tap the map
                  </AppText>
                </TapOnce>
              )}

              {sheet.choose === "route" && routeChips}
              {sheet.choose === "direction" && (
                <View style={styles.choice}>
                  <AppText variant="label">Going to:</AppText>
                  <View style={styles.chips} accessibilityRole="radiogroup">
                    {DIRECTIONS.map((option) => (
                      <ChoiceChip
                        key={option.direction}
                        label={option.label}
                        accessibilityLabel={`Going to ${option.label}`}
                        selected={option.direction === direction}
                        onPress={() => setDirection(option.direction)}
                      />
                    ))}
                  </View>
                </View>
              )}
            </ScrollView>
            {sheet.button && (
              <View style={styles.sheetButton}>
                <Button
                  title={sheet.button.title}
                  size="lg"
                  onPress={() => router.push(sheet.button!.href as never)}
                />
              </View>
            )}
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { position: "absolute", left: spacing.sm, right: spacing.sm, gap: spacing.xs },
  brandRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  brand: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    ...shadow.raised,
  },
  brandLight: { fontFamily: "Inter_400Regular" },
  avatar: {
    width: MIN_TARGET,
    height: MIN_TARGET,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImage: { width: MIN_TARGET, height: MIN_TARGET },
  services: { flexDirection: "row", gap: spacing.xs },
  servicesStacked: { flexDirection: "column" },
  pill: {
    alignSelf: "center",
    minHeight: MIN_TARGET,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    ...shadow.raised,
  },
  shrink: { flexShrink: 1 },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    elevation: 8,
    shadowColor: "#000",
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  sheetContent: { padding: spacing.md, gap: spacing.sm },
  sheetButton: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  words: { gap: spacing.xxs },
  search: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  choice: { gap: spacing.xs },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
});

import React, { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import {
  getGetMyEtrikeRouteQueryKey,
  getGetProfileQueryKey,
  useGetMyEtrikeRoute,
  useGetProfile,
  useSetMyEtrikeFull,
  type MyEtrikeRouteResponse,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useDataView } from "@/hooks/useDataView";
import { useMapRoutes } from "@/hooks/useMapRoutes";
import { forgetEtrikeRoute, keepEtrikeRoute, useSavedEtrikeRoute } from "@/hooks/useSavedEtrikeRoute";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { font, radius, space, typography, withAlpha } from "@/constants/theme";
import { APP_DISPLAY_NAME, APP_VARIANT } from "@/lib/app-variant";
import { startDuty } from "@/lib/driver-mode";
import { formatPeso } from "@/lib/earnings-view";
import { etrikeRoad } from "@/lib/map-routes";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { shiftWords } from "@/lib/shift-words";
import {
  ETRIKE_FULL_ERROR,
  ETRIKE_FULL_HINT,
  ETRIKE_FULL_LABEL,
  ETRIKE_LOAD_ERROR_TITLE,
  ETRIKE_ROUTE_POLL_MS,
  displayedFull,
  etrikeHomeState,
  etrikeOnlineControl,
  etrikeStatusLine,
  etrikeStopRows,
  profileRefetchOnTransition,
  routeFetchSignal,
  shownEtrikeRoute,
  type RouteFetchSignal,
} from "@/lib/etrike-route-view";
import {
  ETRIKE_MAP_VEHICLE_ICON,
  etrikeMapHeight,
  etrikeMapLabel,
  etrikeMapMarkers,
  etrikeMapRegion,
  etrikeRouteLine,
  showEtrikeMap,
} from "@/lib/etrike-route-map";
import { RouteMap } from "@/components/RouteMap";
import { NotAssignedView } from "./NotAssignedView";
import { SosButton } from "./SosButton";
import { driverGreeting } from "@/lib/greeting";
import { AlwaysLocationNotice } from "./AlwaysLocationNotice";

const BRAND_NAME = APP_DISPLAY_NAME.replace(/ Driver$/, "");
const WORDS = shiftWords(APP_VARIANT);

/**
 * The Route tab of MOVE LGU Driver for an e-trike account (spec §5.4): the
 * assigned route and its stops with waiting counts, start / end duty, the
 * Full switch, the route map (ruling C7) and SOS. No ETA, ride requests,
 * queue or earnings.
 */
export function EtrikeRoutePanel() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const queryClient = useQueryClient();
  const driver = useDriverStatus();
  const profile = useGetProfile();
  // D5: a plain "Hello" until the profile has loaded, never "Hello, Driver".
  const greeting = driverGreeting(profile.data?.user.fullName).text;

  // Live and never saved to the device: the tag keeps the key prefix, and every
  // cancel / set / invalidate below must use this exact key.
  const routeKey = [...getGetMyEtrikeRouteQueryKey(), LIVE_QUERY_TAG] as const;
  const routeQuery = useGetMyEtrikeRoute({
    query: { queryKey: routeKey, refetchInterval: ETRIKE_ROUTE_POLL_MS },
  });
  const assignment = routeQuery.data?.assignment ?? null;

  // Without signal the route comes from the phone, and nobody knows who waits.
  const userId = useAuth().user?.id;
  const savedRoute = useSavedEtrikeRoute(userId);
  const view = useDataView(routeQuery);
  const live = view === "fresh" && !routeQuery.isError;
  const state = etrikeHomeState({
    data: routeQuery.data,
    view,
    saved: savedRoute === undefined ? undefined : savedRoute !== null,
  });
  const shown = shownEtrikeRoute({ assignment, live, saved: savedRoute });
  const start = startDuty({ profileLoaded: !!profile.data, profileView: useDataView(profile) });

  // A class change or unassignment (403/404, or 200 { assignment: null })
  // refetches the profile once, so the mode or the wrong-app gate follows.
  const signal = routeFetchSignal(routeQuery);
  const lastSignalRef = useRef<RouteFetchSignal | null>(null);
  useEffect(() => {
    if (profileRefetchOnTransition(lastSignalRef.current, signal)) {
      void queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
    }
    if (signal !== null) lastSignalRef.current = signal;
  }, [signal, queryClient]);

  // Keep the route for a start without signal, with its road line.
  const roads = useMapRoutes(
    assignment ? { id: assignment.route.id, stopsVersion: assignment.stopsVersion, stops: assignment.stops } : null,
  );
  const road = assignment
    ? etrikeRoad(roads, { id: assignment.route.id, stopsVersion: assignment.stopsVersion, stops: assignment.stops })
    : undefined;
  const polyline = road === undefined ? undefined : (road?.polyline ?? null);
  useEffect(() => {
    if (signal === "unassigned" || signal === "denied") forgetEtrikeRoute();
    else if (signal === "assigned" && assignment && userId) keepEtrikeRoute(userId, assignment, polyline);
  }, [signal, assignment, polyline, userId]);

  const setFull = useSetMyEtrikeFull();
  const [pendingFull, setPendingFull] = useState<boolean | null>(null);
  const [fullError, setFullError] = useState<string | null>(null);
  const fullInFlight = useRef(false);
  // The panel stays mounted across shifts (the foreground service keeps the JS
  // alive), so a failed Full save must not show again on the next go-online
  // when nothing has failed: clear it whenever the driver goes online or offline.
  useEffect(() => {
    setFullError(null);
  }, [driver.isOnline]);
  const fullShown = assignment ? displayedFull(assignment.full, pendingFull) : false;
  const toggleFull = async () => {
    if (!assignment || fullInFlight.current) return;
    fullInFlight.current = true;
    const next = !fullShown;
    setPendingFull(next);
    setFullError(null);
    try {
      await queryClient.cancelQueries({ queryKey: routeKey });
      const res = await setFull.mutateAsync({ data: { full: next } });
      queryClient.setQueryData(routeKey, (old: MyEtrikeRouteResponse | undefined) =>
        old?.assignment ? { ...old, assignment: { ...old.assignment, full: res.full } } : old,
      );
    } catch {
      // The switch reverts to the server's value: never show Full that was not saved.
      setFullError(ETRIKE_FULL_ERROR);
    } finally {
      fullInFlight.current = false;
      setPendingFull(null);
      void queryClient.invalidateQueries({ queryKey: routeKey });
    }
  };

  // The app's own online state drives the card; assignment.online is not used (ruling C3).
  const control = etrikeOnlineControl({ state, isOnline: driver.isOnline });
  const busy = driver.toggling || driver.restoring;
  const goOfflineAction =
    control === "go_offline"
      ? { title: WORDS.end, onPress: () => { void driver.goOffline(); }, loading: busy }
      : undefined;
  const refetchRoute = () => { void routeQuery.refetch(); };

  if (state === "unassigned") {
    return (
      <NotAssignedView
        mode="etrike"
        onCheck={() => {
          // The office may have moved this account to an e-jeep instead.
          void profile.refetch();
          return routeQuery.refetch();
        }}
      />
    );
  }

  const header = (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text accessibilityRole="header" style={[styles.brand, { color: colors.foreground }]}>
          {BRAND_NAME} <Text style={{ color: colors.accent }}>Driver</Text>
        </Text>
        <Text style={[styles.greeting, { color: colors.foreground }]}>{greeting}</Text>
      </View>
      <SosButton style={{ marginLeft: "auto" }} />
    </View>
  );
  const driverError = driver.error ? <Notice tone="error">{driver.error}</Notice> : null;
  const staleNotice =
    !live && view !== "loading" ? (
      <Notice tone="warning" icon="wifi-off">
        Showing the last saved route. Check your signal.
      </Notice>
    ) : null;

  let body: React.ReactNode;
  if (state === "error") {
    body = (
      <StateView
        fill
        kind="error"
        title={ETRIKE_LOAD_ERROR_TITLE}
        body="Check your signal and try again."
        action={{ title: "Try again", onPress: refetchRoute }}
        secondaryAction={goOfflineAction}
      />
    );
  } else if (state === "no_signal") {
    body = (
      <StateView
        fill
        kind="offline"
        title="No signal"
        body="Your route will show when it's back."
        secondaryAction={goOfflineAction}
      />
    );
  } else if (!shown) {
    body = (
      <StateView fill kind="loading" title="Loading your route…" secondaryAction={goOfflineAction} />
    );
  } else {
    const { route, stops, lastStopId } = shown;
    const lastStopName = stops.find((s) => s.id === lastStopId)?.name ?? null;
    const rows = etrikeStopRows(stops, lastStopId);
    const mapMarkers = etrikeMapMarkers(stops, lastStopId);
    // The driver's own position, from the same source as the on-demand Home.
    const myPosition = driver.location
      ? { latitude: driver.location.lat, longitude: driver.location.lon }
      : null;
    body = (
      <>
        <Card style={styles.cardGap}>
          <View style={styles.onlineRow}>
            <View
              style={[
                styles.onlineIcon,
                { backgroundColor: driver.isOnline ? withAlpha(colors.accent, 0.16) : colors.muted },
              ]}
            >
              <Feather
                name={driver.isOnline ? "navigation" : "map-pin"}
                size={20}
                color={driver.isOnline ? colors.accent : colors.mutedForeground}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.onlineTitle, { color: colors.foreground }]}>
                {driver.isOnline ? WORDS.on : WORDS.off}
              </Text>
              <Text
                style={[
                  styles.onlineSub,
                  { color: driver.isOnline ? colors.primaryText : colors.mutedForeground },
                ]}
              >
                {etrikeStatusLine({ isOnline: driver.isOnline, lastStopName })}
              </Text>
            </View>
          </View>
          <Button
            title={control === "go_offline" ? WORDS.end : WORDS.start}
            variant={control === "go_offline" ? "outline" : "default"}
            size="lg"
            icon={
              <Feather
                name="power"
                size={18}
                color={control === "go_offline" ? colors.foreground : colors.accentForeground}
              />
            }
            onPress={() => {
              void (control === "go_offline" ? driver.goOffline() : driver.goOnline());
            }}
            loading={busy}
            disabled={control === "go_online" && start.disabled}
          />
          {control === "go_online" && start.note && (
            <Text style={[styles.hint, { color: colors.foreground }]}>{start.note}</Text>
          )}
        </Card>
        {driverError}
        <AlwaysLocationNotice />
        {staleNotice}

        <Card style={styles.cardGap}>
          <Text accessibilityRole="header" style={[styles.routeName, { color: colors.foreground }]}>
            {route.name}
          </Text>
          <Text style={[styles.routeMeta, { color: colors.mutedForeground }]}>
            {`Fare ${formatPeso(route.fare)}`} · {stops.length} {stops.length === 1 ? "stop" : "stops"}
          </Text>
          {driver.isOnline && shown.full !== null && (
            <>
              <Pressable
                onPress={toggleFull}
                disabled={pendingFull !== null}
                accessibilityRole="switch"
                accessibilityLabel={ETRIKE_FULL_LABEL}
                accessibilityState={{ checked: fullShown, disabled: pendingFull !== null }}
                style={({ pressed }) => [
                  styles.fullSwitch,
                  {
                    borderColor: fullShown ? colors.warning : colors.border,
                    backgroundColor: pressed ? colors.muted : "transparent",
                  },
                ]}
              >
                <Text style={[styles.fullLabel, { color: colors.foreground }]}>{ETRIKE_FULL_LABEL}</Text>
                <View
                  style={[
                    styles.track,
                    {
                      backgroundColor: fullShown ? colors.warning : colors.muted,
                      alignItems: fullShown ? "flex-end" : "flex-start",
                    },
                  ]}
                >
                  <View style={[styles.knob, { backgroundColor: colors.foreground }]} />
                </View>
              </Pressable>
              <Text style={[styles.hint, { color: colors.mutedForeground }]}>{ETRIKE_FULL_HINT}</Text>
              {fullError && <Notice tone="error">{fullError}</Notice>}
            </>
          )}
        </Card>

        {showEtrikeMap(state) && (
          <View
            style={[
              styles.map,
              { height: etrikeMapHeight(windowHeight), borderColor: colors.border },
            ]}
          >
            <RouteMap
              key={`${route.id}:${mapMarkers.map((m) => m.id).join(",")}:${myPosition ? "me" : ""}`}
              stops={mapMarkers}
              stopLine={etrikeRouteLine(stops)}
              fitRegion={etrikeMapRegion(stops, myPosition)}
              accessibilityLabel={etrikeMapLabel(mapMarkers.length)}
              userLocation={myPosition}
              nearbyDrivers={
                myPosition
                  ? [{ id: "me", ...myPosition, label: "You", icon: ETRIKE_MAP_VEHICLE_ICON }]
                  : undefined
              }
              // L1: a preview inside the page scroll; dragging on it scrolls the page.
              interactive={false}
              recenterTop={12}
              style={StyleSheet.absoluteFill}
            />
          </View>
        )}

        <View style={styles.stops}>
          {rows.map((row, i) => (
            <Card
              key={row.id}
              tone={row.isNext ? "highlight" : "default"}
              accessible
              accessibilityLabel={[
                row.name,
                row.directionLabel,
                row.waitingLabel,
                row.isNext ? "Next stop" : null,
                row.isLast ? "Last stop" : null,
              ]
                .filter(Boolean)
                .join(", ")}
              style={styles.stopRow}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.stopName, { color: colors.foreground }]}>{`${i + 1}. ${row.name}`}</Text>
                <Text style={[styles.stopDirection, { color: colors.mutedForeground }]}>
                  {row.directionLabel}
                </Text>
                {row.isLast && <StatusPill label="Last stop" tone="info" style={styles.lastTag} />}
              </View>
              <Text style={[styles.waiting, { color: colors.foreground }]}>{row.waitingText}</Text>
            </Card>
          ))}
        </View>
      </>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{
        flexGrow: 1,
        paddingHorizontal: space.screenX,
        paddingTop: insets.top + space.lg,
        paddingBottom: insets.bottom + 120,
        gap: space.lg,
      }}
    >
      {header}
      {state !== "assigned" && driverError}
      {body}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  headerText: { flex: 1, gap: space.xs },
  brand: { ...typography.h2 },
  greeting: { ...typography.h3, fontFamily: font.medium },
  cardGap: { gap: space.md },
  onlineRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  onlineIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  onlineTitle: { ...typography.h3 },
  onlineSub: { ...typography.caption },
  routeName: { ...typography.h2 },
  routeMeta: { ...typography.bodySm },
  fullSwitch: {
    minHeight: 56,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
  },
  fullLabel: { ...typography.bodyStrong },
  track: { width: 52, height: 30, borderRadius: 15, padding: 3, justifyContent: "center" },
  knob: { width: 24, height: 24, borderRadius: 12 },
  hint: { ...typography.caption },
  map: { borderRadius: radius.md, borderWidth: 1, overflow: "hidden" },
  stops: { gap: space.sm },
  stopRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  stopName: { ...typography.bodyStrong },
  stopDirection: { ...typography.caption },
  lastTag: { marginTop: space.xs },
  waiting: { ...typography.label },
});

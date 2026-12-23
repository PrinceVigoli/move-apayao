import React, { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, ScrollView, StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentEtrikeWaitQueryKey,
  getGetEtrikeRouteQueryKey,
  useCancelEtrikeWait,
  useCreateEtrikeWait,
  useGetCurrentEtrikeWait,
  useGetEtrikeRoute,
  type CurrentEtrikeWaitResponse,
  type EtrikeWait,
} from "@workspace/api-client-react";
import { EtrikeWaitPanel } from "@/components/EtrikeWaitPanel";
import { RouteMap } from "@/components/RouteMap";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { IconButton } from "@/components/ui/IconButton";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { GUTTER, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useLocation } from "@/hooks/useLocation";
import { useScreenVisible } from "@/hooks/useTripChat";
import { uuidV4 } from "@/lib/cancel-reasons";
import {
  ETRIKE_POLL_MS,
  etrikeEtaLine,
  etrikeFareLine,
  pickDefaultStop,
} from "@/lib/etrike-route";
import {
  createWaitFailure,
  etrikeWaitView,
  waitAnnouncement,
  waitRequestId,
} from "@/lib/etrike-wait";
import { etrikeStopPins, etrikeVehiclePins } from "@/lib/map-pins";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";

const MAP_HEIGHT = 300;
/** Re-renders a live wait so its "{mm} min left" counts down between polls. */
const WAIT_CLOCK_MS = 15_000;

/**
 * One hop-on e-trike route: the road line, stops and live e-trikes on a map,
 * the fare, the next e-trike to the chosen stop, and "I'm waiting".
 */
export default function EtrikeRouteScreen() {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const routeId = Number(id);
  const validId = Number.isInteger(routeId) && routeId > 0;
  const visible = useScreenVisible();
  const location = useLocation();

  const routeQuery = useGetEtrikeRoute(routeId, {
    query: {
      queryKey: getGetEtrikeRouteQueryKey(routeId),
      enabled: validId,
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
      // A 404 (route turned off) shows "not running" at once, not after retries.
      retry: (failureCount, error) => error.status !== 404 && failureCount < 3,
    },
  });
  const waitQuery = useGetCurrentEtrikeWait({
    query: {
      queryKey: getGetCurrentEtrikeWaitQueryKey(),
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
    },
  });
  const createWait = useCreateEtrikeWait();
  const cancelWait = useCancelEtrikeWait();

  const route = routeQuery.data;
  const stops = route?.stops;
  const wait = waitQuery.data?.wait ?? null;

  const [selectedStopId, setSelectedStopId] = useState<number | null>(null);
  const [askStopIds, setAskStopIds] = useState<number[] | null>(null);
  // Latched once a default stop is chosen or asked about, or the passenger
  // taps a stop. A "none" (GPS still on the fallback) leaves it unset, so a
  // later real fix still picks a stop.
  const defaultAppliedRef = useRef(false);
  const requestRef = useRef<{ stopId: number; id: string } | null>(null);

  // A live wait on this route selects its own stop, so the first
  // current-wait result is awaited before any default is latched.
  const waitPending = waitQuery.isPending;
  useEffect(() => {
    if (!stops || waitPending || defaultAppliedRef.current) return;
    const pick = pickDefaultStop(
      stops,
      location.loading
        ? null
        : { lat: location.lat, lon: location.lon, isFallback: location.isFallback },
      { routeId, wait },
    );
    if (pick.kind === "stop") {
      defaultAppliedRef.current = true;
      setSelectedStopId(pick.stopId);
    } else if (pick.kind === "ask") {
      defaultAppliedRef.current = true;
      setAskStopIds(pick.stopIds);
    }
  }, [
    stops,
    waitPending,
    wait,
    routeId,
    location.loading,
    location.isFallback,
    location.lat,
    location.lon,
  ]);

  const selectStop = useCallback((stopId: number) => {
    defaultAppliedRef.current = true;
    setSelectedStopId(stopId);
    setAskStopIds(null);
  }, []);

  // Announce a wait that ends while the passenger watches: served or expired.
  const prevWaitRef = useRef<EtrikeWait | null>(null);
  useEffect(() => {
    const text = waitAnnouncement(prevWaitRef.current, wait);
    prevWaitRef.current = wait;
    if (!text) return;
    AccessibilityInfo.announceForAccessibility(text);
    if (wait?.status === "served") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  }, [wait]);

  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (wait?.status !== "waiting") return;
    const timer = setInterval(() => setClockTick((n) => n + 1), WAIT_CLOCK_MS);
    return () => clearInterval(timer);
  }, [wait?.status]);

  const setCurrentWait = (next: CurrentEtrikeWaitResponse) =>
    queryClient.setQueryData<CurrentEtrikeWaitResponse>(getGetCurrentEtrikeWaitQueryKey(), next);
  const refreshRoute = () =>
    void queryClient.invalidateQueries({ queryKey: getGetEtrikeRouteQueryKey(routeId) });

  const selectedStop = stops?.find((stop) => stop.id === selectedStopId) ?? null;
  const selectedId = selectedStop?.id ?? null;

  const onWait = () => {
    if (selectedId == null) return;
    // A retry at the same stop reuses its id, so the server returns the
    // same wait instead of a second one.
    requestRef.current = waitRequestId(requestRef.current, selectedId, uuidV4);
    createWait.mutate(
      { data: { routeId, stopId: selectedId, clientRequestId: requestRef.current.id } },
      {
        onSuccess: (res) => {
          setCurrentWait(res);
          refreshRoute();
          requestRef.current = null;
        },
        onError: (error) => {
          const failure = createWaitFailure(error);
          if (failure.kind === "already_waiting") {
            setCurrentWait({ wait: failure.wait });
            requestRef.current = null;
          } else if (failure.kind === "active_trip") {
            Alert.alert(
              "C-trike ride in progress",
              "You can wait for an e-trike after your c-trike ride ends.",
            );
            requestRef.current = null;
          } else {
            Alert.alert("Could not save your wait", failure.message);
          }
        },
      },
    );
  };

  const onCancel = () => {
    if (!wait) return;
    cancelWait.mutate(
      { id: wait.id },
      {
        onSuccess: (res) => {
          setCurrentWait(res);
          refreshRoute();
        },
        onError: (error) => {
          Alert.alert(
            "Could not cancel your wait",
            offlineAwareErrorMessage(error, "Try again."),
          );
        },
      },
    );
  };

  const notRunning = !validId || routeQuery.error?.status === 404;
  if (notRunning || !route) {
    return (
      <Screen gap={spacing.md}>
        <ScreenHeader title="E-trike route" onBack={router.back} />
        {notRunning ? (
          <EmptyState
            title="This route is not running"
            body="Choose another route."
            action={{ label: "Back", onPress: router.back }}
          />
        ) : routeQuery.isError ? (
          <ErrorState
            title="Could not load this route"
            message="Check your connection and try again."
            onRetry={() => routeQuery.refetch()}
            retrying={routeQuery.isRefetching}
          />
        ) : (
          <LoadingState />
        )}
      </Screen>
    );
  }

  const view = etrikeWaitView(
    wait,
    routeId,
    (stopId) => route.stops.find((stop) => stop.id === stopId)?.name,
    Date.now(),
  );
  const askStops = askStopIds
    ? route.stops.filter((stop) => askStopIds.includes(stop.id))
    : [];

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      {/* Mounted only once the detail has loaded: RouteMap frames the stops
          through initialRegion, which the map reads once at mount. */}
      <View style={styles.mapWrap}>
        <RouteMap
          pathPolyline={route.polyline}
          stops={etrikeStopPins(route.stops, selectedId)}
          vehicles={etrikeVehiclePins(route.vehicles)}
          userLocation={
            location.isFallback ? null : { latitude: location.lat, longitude: location.lon }
          }
          onStopPress={selectStop}
          style={StyleSheet.absoluteFill}
        />
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          onPress={router.back}
          variant="tinted"
          iconSize={24}
          style={[styles.back, { top: insets.top + spacing.xs }]}
        />
      </View>
      <ScrollView
        style={styles.page}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}
      >
        <AppText variant="title" accessibilityRole="header">
          {route.name}
        </AppText>
        <AppText variant="body">{etrikeFareLine(route.fare)}</AppText>
        <AppText variant="bodyStrong">
          {selectedId != null
            ? etrikeEtaLine(route.vehicles, selectedId)
            : "Tap your stop on the map or in the list."}
        </AppText>
        {askStops.length > 0 && (
          <Card style={styles.ask}>
            <AppText variant="subtitle" accessibilityRole="header">
              Which way are you going?
            </AppText>
            <View accessibilityRole="radiogroup" style={styles.ask}>
              {askStops.map((stop) => (
                <ChoiceChip
                  key={stop.id}
                  shape="block"
                  label={stop.directionLabel}
                  description={stop.name}
                  selected={false}
                  onPress={() => selectStop(stop.id)}
                />
              ))}
            </View>
          </Card>
        )}
        <Card>
          {route.stops.map((stop, index) => {
            const subtitle = `${stop.directionLabel} · ${stop.waitingCount} waiting`;
            const selected = stop.id === selectedId;
            return (
              <ListRow
                key={stop.id}
                title={stop.name}
                subtitle={subtitle}
                onPress={() => selectStop(stop.id)}
                chevron={false}
                divider={index < route.stops.length - 1}
                trailing={
                  selected ? <Feather name="check" size={20} color={colors.primary} /> : undefined
                }
                accessibilityLabel={
                  selected ? `${stop.name}, ${subtitle}, selected` : undefined
                }
              />
            );
          })}
        </Card>
        <EtrikeWaitPanel
          view={view}
          onWait={onWait}
          onCancel={onCancel}
          waitPending={createWait.isPending}
          cancelPending={cancelWait.isPending}
          stopSelected={selectedId != null}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  mapWrap: { height: MAP_HEIGHT },
  back: { position: "absolute", left: GUTTER - spacing.xs },
  content: { paddingHorizontal: GUTTER, paddingTop: spacing.md, gap: spacing.md },
  ask: { gap: spacing.sm },
});

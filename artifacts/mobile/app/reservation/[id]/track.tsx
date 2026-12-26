import React, { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  directionTown,
  formatManilaTime,
  getFixedLoopReservation,
  getFixedLoopService,
  getGetFixedLoopReservationQueryKey,
  getGetFixedLoopServiceQueryKey,
  useGetFixedLoopReservation,
  useGetFixedLoopService,
} from "@workspace/api-client-react";
import { AppMap, type MapLineSpec } from "@/components/map/AppMap";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ErrorState, LoadingState } from "@/components/ui/StateView";
import { radius, shadow, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { useMapRoutes } from "@/hooks/useLiveMap";
import { useScreenVisible } from "@/hooks/useTripChat";
import { positionKnown, tripRoad } from "@/lib/ejeep-booking";
import { dropoffText, ticketPoints, ticketTrack, tripStopPins } from "@/lib/ejeep-ticket";
import { HOME_REGION, sheetMaxHeight } from "@/lib/home-view";
import { limited, LIVE_TIMEOUT_MS } from "@/lib/live-map";
import type { MapFocus } from "@/lib/map-focus";
import { useIsOffline } from "@/lib/network";

/** How often the ages and times on the screen are looked at again. */
const CLOCK_MS = 10_000;
/** With the e-jeep close by, the streets around it stay readable. */
const NEAR_ZOOM = 16;

/** Where the e-jeep of one ticket is. */
export default function TrackEjeepScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  const valid = Number.isInteger(id) && id > 0;
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { height: windowHeight } = useWindowDimensions();
  const [topHeight, setTopHeight] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  /** Counts the taps on "show the e-jeep and me again". */
  const [recentered, setRecentered] = useState(0);

  const query = useGetFixedLoopReservation(id, {
    query: {
      queryKey: getGetFixedLoopReservationQueryKey(id),
      queryFn: ({ signal }) => limited((s) => getFixedLoopReservation(id, { signal: s }), LIVE_TIMEOUT_MS, signal),
      enabled: valid,
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  const fleet = useGetFixedLoopService({
    query: {
      queryKey: getGetFixedLoopServiceQueryKey(),
      queryFn: ({ signal }) => limited((s) => getFixedLoopService({ signal: s }), LIVE_TIMEOUT_MS, signal),
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  const routes = useMapRoutes().data;
  const offline = useIsOffline();
  const visible = useScreenVisible();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [visible]);

  const ticket = query.data?.reservation;
  const run = ticket?.run;
  const road = useMemo(() => (run ? tripRoad(routes, run) : null), [routes, run]);
  const lines = useMemo<MapLineSpec[]>(
    () =>
      road
        ? [{ id: "road", kind: "ejeep", arrows: true, coords: road.coords.map((p) => ({ latitude: p.lat, longitude: p.lon })) }]
        : [],
    [road],
  );
  const stops = useMemo(() => (run ? tripStopPins(run, routes) : []), [run, routes]);

  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  if (!ticket) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        {valid && query.isLoading ? (
          <LoadingState label="Loading your reservation…" />
        ) : (
          <ErrorState
            title="This reservation could not be loaded"
            message={offline ? "No signal. Try again when it's back." : "Please try again in a moment."}
            onRetry={() => query.refetch()}
            retrying={query.isRefetching}
            style={styles.wide}
          />
        )}
        <Button title="Back" variant="ghost" onPress={back} />
      </View>
    );
  }

  const known = positionKnown({ offline, isError: fleet.isError, dataUpdatedAt: fleet.dataUpdatedAt }, nowMs);
  const view = ticketTrack({
    ticket,
    ticketKnown: positionKnown({ offline, isError: query.isError, dataUpdatedAt: query.dataUpdatedAt }, nowMs),
    service: fleet.data?.service,
    answer: offline ? "offline" : known ? "known" : fleet.isError || fleet.failureCount > 0 ? "failed" : "loading",
    line: road,
    nowMs,
  });
  const points = ticketPoints(ticket);
  // The e-jeep and the place that comes next for them; before the trip, their whole ride.
  const mine = points.filter((point) => point.id === (ticket.status === "boarded" ? "alight" : "board"));
  const framed = view.vehicle ? [view.vehicle, ...mine] : points.length > 0 ? points : stops;
  const focus: MapFocus | null =
    framed.length > 0
      ? {
          key: `${recentered}|${ticket.status}|${view.vehicle ? "ejeep" : "ride"}`,
          type: "fit",
          points: framed,
          maxZoom: NEAR_ZOOM,
          // The e-jeep coming onto the map must not take the map from somebody who moved it.
          polite: true,
        }
      : null;

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <AppMap
        style={StyleSheet.absoluteFill}
        insets={{ top: topHeight, right: 0, bottom: sheetHeight, left: 0 }}
        initialRegion={HOME_REGION}
        focus={focus}
        lines={lines}
        stops={stops}
        points={points}
        assignedVehicle={view.vehicle}
        onRecenter={() => setRecentered((n) => n + 1)}
        recenterLabel={view.vehicle ? "Show the e-jeep and my place" : "Show my ride"}
        underStatusBar
        accessibilityLabel="Map with your e-jeep, its stops and where you get on and off"
      />
      <View
        pointerEvents="box-none"
        style={[styles.top, { top: insets.top + spacing.xs }]}
        onLayout={({ nativeEvent: { layout } }) => setTopHeight(layout.y + layout.height)}
      >
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          onPress={back}
          style={[styles.back, { backgroundColor: colors.card }]}
        />
      </View>
      <View
        style={[
          styles.sheet,
          {
            maxHeight: sheetMaxHeight(windowHeight, topHeight, 0),
            paddingBottom: insets.bottom + spacing.md,
            backgroundColor: colors.card,
          },
        ]}
        onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
      >
        <ScrollView contentContainerStyle={styles.content} bounces={false}>
          <AppText variant="overline" tone="muted">
            E-jeep to {directionTown(ticket.run.direction)} · {formatManilaTime(ticket.run.departureAt)}
          </AppText>
          <View style={styles.words}>
            <View style={styles.words} accessibilityLiveRegion="polite" collapsable={false}>
              <AppText variant="headline" accessibilityRole="header">
                {view.title}
              </AppText>
              {view.detail && <AppText tone="muted">{view.detail}</AppText>}
            </View>
            {view.seen && <AppText tone="muted">{view.seen}</AppText>}
          </View>
          <View style={[styles.places, { borderTopColor: colors.border }]}>
            <AppText>Get on: {ticket.pickupName}</AppText>
            <AppText>Get off: {dropoffText(ticket)}</AppText>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.lg, gap: spacing.sm },
  wide: { alignSelf: "stretch" },
  top: { position: "absolute", left: spacing.sm, right: spacing.sm, flexDirection: "row" },
  back: { ...shadow.raised },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    ...shadow.raised,
  },
  content: { paddingHorizontal: spacing.md, paddingTop: spacing.md, gap: spacing.sm },
  words: { gap: spacing.xxs },
  places: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm, gap: spacing.xxs },
});

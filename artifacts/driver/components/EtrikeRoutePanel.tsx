import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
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
import { useCameFrom } from "@/hooks/useCameFrom";
import { useColors } from "@/hooks/useColors";
import { useDataView } from "@/hooks/useDataView";
import { useHomePosition } from "@/hooks/useHomePosition";
import { useEtrikeVoice } from "@/hooks/useLguVoice";
import { useMapRoutes } from "@/hooks/useMapRoutes";
import { forgetEtrikeRoute, keepEtrikeRoute, useSavedEtrikeRoute } from "@/hooks/useSavedEtrikeRoute";
import { useTouchGuard } from "@/hooks/useTouchGuard";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { DriverMapHome } from "@/components/home/DriverMapHome";
import { OnlineButton } from "@/components/home/OnlineButton";
import { LguRouteMap } from "@/components/LguRouteMap";
import { LocationSettingsChip, WithLocationChip, useLocationSettingsNeeded } from "@/components/LocationSettingsChip";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { QuestionSheet } from "@/components/ui/QuestionSheet";
import { StateView } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { radius, space, typography } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { startDuty } from "@/lib/driver-mode";
import { formatPeso } from "@/lib/earnings-view";
import { driverGreeting } from "@/lib/greeting";
import { livePoint } from "@/lib/home-position";
import { loopLeg, metersAhead, placeOnLeg, runLine, stopPoint, wayOnLeg, type Way } from "@/lib/lgu-map";
import { etrikeLine, etrikeRoad } from "@/lib/map-routes";
import { LIVE_QUERY_TAG } from "@/lib/query-persist-rules";
import { shiftWords } from "@/lib/shift-words";
import { dutyBusy } from "@/lib/shown-duty";
import { etrikeLguStops, etrikeMapLabel, etrikePeople } from "@/lib/etrike-route-map";
import {
  ETRIKE_FULL_ERROR,
  ETRIKE_FULL_HINT,
  ETRIKE_FULL_LABEL,
  ETRIKE_LOAD_ERROR_TITLE,
  ETRIKE_NO_POSITION_HINT,
  ETRIKE_OFF_DUTY_LINE,
  ETRIKE_ROUTE_POLL_MS,
  displayedFull,
  endDutyBody,
  etrikeHomeNotice,
  etrikeHomeState,
  etrikeOnlineControl,
  etrikePill,
  etrikeStaleNotice,
  etrikeStopRows,
  nextStopId,
  nextUp,
  nextUpStrip,
  profileRefetchOnTransition,
  routeFetchSignal,
  shownEtrikeRoute,
  sortStops,
  waitingAhead,
  waitingOnRoute,
  type RouteFetchSignal,
} from "@/lib/etrike-route-view";
import { AlwaysLocationNotice } from "./AlwaysLocationNotice";
import { NotAssignedView } from "./NotAssignedView";
import { SosButton } from "./SosButton";

const WORDS = shiftWords(APP_VARIANT);

/**
 * The Route tab of MOVE LGU Driver for an e-trike account (spec §5.4): the
 * assigned route on a full-screen map with who is waiting, the next stop, the
 * duty and Full switches, and the stop list in the details. No ETA, ride
 * requests, queue or earnings. Nothing ends the duty without a question.
 */
export function EtrikeRoutePanel() {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const driver = useDriverStatus();
  const profile = useGetProfile();
  const position = useHomePosition();
  const gate = useDriverGate();
  const me = livePoint(position, gate.locationOff);
  const cameFrom = useCameFrom(me);
  const locationOff = useLocationSettingsNeeded();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [asking, setAsking] = useState(false);

  // Live and never saved to the device: the tag keeps the key prefix, and every
  // cancel / set / invalidate below must use this exact key.
  const routeKey = [...getGetMyEtrikeRouteQueryKey(), LIVE_QUERY_TAG] as const;
  const routeQuery = useGetMyEtrikeRoute({
    query: { queryKey: routeKey, refetchInterval: ETRIKE_ROUTE_POLL_MS },
  });
  const assignment = routeQuery.data?.assignment ?? null;

  // Without signal the route comes from the phone, and nobody knows who waits.
  const account = useAuth().user;
  const userId = account?.id;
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
  const serverRoute = assignment && {
    id: assignment.route.id,
    stopsVersion: assignment.stopsVersion,
    stops: assignment.stops,
  };
  const roads = useMapRoutes(serverRoute);
  const road = serverRoute ? etrikeRoad(roads, serverRoute) : undefined;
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

  // The line on the map, decoded again only when the road or the stops change.
  const stops = shown?.stops ?? [];
  const drawnPolyline = shown
    ? etrikeLine(roads, serverRoute ?? { id: shown.route.id, stopsVersion: savedRoute?.stopsVersion, stops }, savedRoute)
    : null;
  const places = stops.map((s) => `${s.sequence}:${s.lat},${s.lon}`).join(";");
  const line = useMemo(
    () => runLine({ polyline: drawnPolyline, stops: sortStops(stops), loop: true }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawnPolyline, places],
  );
  const roadPoints = line.find((l) => l.style === "road")?.points ?? null;
  const nextId = nextStopId(stops, shown?.lastStopId ?? null);
  const leg = useMemo(() => {
    const inOrder = sortStops(stops);
    return loopLeg(roadPoints, inOrder, inOrder.findIndex((s) => s.id === nextId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line, nextId]);
  const atM = leg && me ? placeOnLeg(leg, me, cameFrom) : null;
  const wayTo = (place: { lat: number; lon: number }): Way | null => {
    const target = stopPoint(place);
    if (!me || !target) return null;
    const way = leg && atM !== null ? wayOnLeg(leg, atM, me, target) : null;
    // Where on the loop it is, is not known: a rough distance only.
    return way ?? { ...metersAhead(roadPoints, me, target, { loop: true }), byRoad: false };
  };

  // Back from another app, the last answer can be an old one.
  const answeredNow = live && Date.now() - routeQuery.dataUpdatedAt <= 3 * ETRIKE_ROUTE_POLL_MS;
  const ahead =
    shown && answeredNow && driver.duty === "on" && !fullShown
      ? waitingAhead({ stops, lastStopId: shown.lastStopId, spots: shown.spots, wayTo })
      : null;
  const said = useEtrikeVoice({ me, nextStopId: nextId, ahead });

  // The app's own online state drives the buttons; assignment.online is not used (ruling C3).
  const checking = driver.duty === "checking";
  const control = etrikeOnlineControl({ state, isOnline: driver.duty === "on", checking });
  const busy = dutyBusy(driver);

  // The duty can also end by itself.
  useEffect(() => {
    if (control !== "go_offline") setAsking(false);
  }, [control]);
  // The question comes where the switch was: a double tap must not answer it.
  const press = useTouchGuard(`${asking}|${control}`);
  const askEnd = press(() => setAsking(true));
  const endDuty = control === "go_offline" ? { title: WORDS.end, onPress: askEnd, loading: busy } : undefined;
  const question = (
    <QuestionSheet
      visible={asking}
      title="End duty?"
      body={endDutyBody(waitingOnRoute(stops))}
      keepTitle="Keep driving"
      endTitle={WORDS.end}
      onKeep={press(() => setAsking(false))}
      onEnd={press(() => {
        setAsking(false);
        void driver.goOffline();
      })}
    />
  );

  if (state === "unassigned") {
    return (
      <>
        <WithLocationChip>
          <NotAssignedView
            mode="etrike"
            onEndDuty={askEnd}
            onCheck={() => {
              // The office may have moved this account to an e-jeep instead.
              void profile.refetch();
              return routeQuery.refetch();
            }}
          />
        </WithLocationChip>
        {question}
      </>
    );
  }
  if (state === "error") {
    return (
      <>
        <StatePage
          driverError={driver.error}
          kind="error"
          announce={false}
          title={ETRIKE_LOAD_ERROR_TITLE}
          body="Please try again."
          action={{ title: "Try again", onPress: () => { void routeQuery.refetch(); } }}
          secondaryAction={endDuty}
        />
        {question}
      </>
    );
  }
  if (state === "no_signal") {
    return (
      <>
        <StatePage
          driverError={driver.error}
          kind="offline"
          title="No signal"
          body="Your route will show when it's back."
          secondaryAction={endDuty}
        />
        {question}
      </>
    );
  }
  if (!shown) {
    return (
      <>
        <StatePage driverError={driver.error} kind="loading" title="Loading your route…" secondaryAction={endDuty} />
        {question}
      </>
    );
  }

  const { route, lastStopId } = shown;
  const stale = etrikeStaleNotice({ view, failed: routeQuery.isError });
  const next = driver.isOnline ? nextUp({ stops, lastStopId, live, spots: shown.spots, wayTo }) : null;
  const pill = etrikePill({
    onDuty: driver.duty === "on",
    checking,
    noSignal: view === "saved" || view === "no_signal",
    route: route.name,
  });
  const notice = etrikeHomeNotice({
    error: driver.error !== null,
    fullError: fullError !== null,
    locationOff,
    refreshFailed: view === "fresh" && routeQuery.isError,
    needsAlwaysLocation: driver.needsAlwaysLocation,
    isOnline: driver.duty !== "off",
    positionKnown: position.point !== null,
  });
  // Notices are see-through: over the map they need a ground.
  const ground = [styles.noticeGround, { backgroundColor: colors.background }];

  const details = (
    <View style={styles.details}>
      {stale && (
        <Notice tone="warning" icon={stale.icon}>
          {stale.text}
        </Notice>
      )}
      <AlwaysLocationNotice />
      <View style={styles.stops}>
        {etrikeStopRows(stops, lastStopId).map((row) => {
          const someone = row.waiting !== null && row.waiting > 0;
          return (
            <Card
              key={row.id}
              tone={row.isNext ? "highlight" : "default"}
              accessible
              accessibilityLabel={row.a11y}
              style={styles.stopRow}
            >
              <View style={styles.stopText}>
                <Text style={[styles.stopName, { color: colors.foreground }]}>{`${row.ordinal}. ${row.name}`}</Text>
                <Text style={[styles.stopDirection, { color: colors.mutedForeground }]}>{row.directionLabel}</Text>
                {row.onRoad > 0 && (
                  <Text style={[styles.stopDirection, { color: colors.foreground }]}>
                    {`+ ${row.onRoad} on the road before it`}
                  </Text>
                )}
                {row.isNext && <StatusPill label="Next" tone="success" style={styles.tag} />}
                {row.isLast && <StatusPill label="Last reached" tone="info" style={styles.tag} />}
              </View>
              <View
                style={[
                  styles.count,
                  {
                    backgroundColor: someone ? colors.warning : "transparent",
                    borderColor: someone ? colors.warning : colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.countNumber,
                    { color: someone ? colors.warningForeground : colors.mutedForeground },
                  ]}
                >
                  {row.waiting ?? "–"}
                </Text>
                <Text
                  style={[styles.countWord, { color: someone ? colors.warningForeground : colors.mutedForeground }]}
                >
                  waiting
                </Text>
              </View>
            </Card>
          );
        })}
      </View>
      {driver.isOnline && shown.full !== null && (
        <Text style={[styles.hint, { color: colors.foreground }]}>
          <Text style={styles.hintName}>{`${ETRIKE_FULL_LABEL}: `}</Text>
          {ETRIKE_FULL_HINT}
        </Text>
      )}
      {control === "go_offline" && (
        <Button
          title={WORDS.end}
          variant="outline"
          size="lg"
          wrap
          onPress={askEnd}
          loading={busy}
        />
      )}
    </View>
  );

  const home = (
    <DriverMapHome
      map={(padding) => (
        <LguRouteMap
          kind="etrike"
          stops={etrikeLguStops(stops, lastStopId)}
          line={line}
          me={position.point}
          near={position.near}
          people={etrikePeople(shown.spots)}
          fit="route"
          padding={padding}
          accessibilityLabel={etrikeMapLabel(stops.length)}
        />
      )}
      avatarInitials={driverGreeting(profile.data?.user.fullName).initial ?? account?.initial ?? ""}
      onAvatar={() => router.push("/profile")}
      avatarA11y="Your profile"
      pill={{ ...pill, onPress: () => setDetailsOpen(true) }}
      notices={
        <>
          {notice === "error" && (
            <View style={ground}>
              <Notice tone="error">{driver.error}</Notice>
            </View>
          )}
          {notice === "full_error" && (
            <View style={ground}>
              <Notice tone="error" onDismiss={() => setFullError(null)}>
                {fullError}
              </Notice>
            </View>
          )}
          {notice === "location_off" && <LocationSettingsChip />}
          {notice === "refresh_failed" && stale && (
            <View style={ground}>
              <Notice tone="warning" icon={stale.icon}>
                {stale.text}
              </Notice>
            </View>
          )}
          {notice === "always_location" && <AlwaysLocationNotice style={[ground, styles.noticePadding]} />}
          {notice === "no_position" && (
            <View style={ground}>
              <Notice tone="info" icon="map-pin">
                {ETRIKE_NO_POSITION_HINT}
              </Notice>
            </View>
          )}
          {notice === null && said && (
            <View style={ground}>
              <Notice tone="info" icon="volume-2" announce={!said.aloud}>
                {said.text}
              </Notice>
            </View>
          )}
        </>
      }
      strips={next ? [{ key: "next", ...nextUpStrip(next), onPress: () => setDetailsOpen(true) }] : []}
      primary={
        control === "none" ? null : (
          <OnlineButton
            kind={control === "go_offline" ? "on" : "go"}
            title={control === "go_offline" ? WORDS.on : WORDS.start}
            subtitle={busy ? "One moment…" : control === "go_offline" ? undefined : (start.note ?? ETRIKE_OFF_DUTY_LINE)}
            busy={busy}
            disabled={control === "go_online" && start.disabled}
            onPress={control === "go_offline" ? askEnd : press(() => void driver.goOnline())}
            a11yLabel={start.note && control === "go_online" ? `${WORDS.on}. ${start.note}` : WORDS.on}
          />
        )
      }
      secondary={
        driver.isOnline && shown.full !== null ? (
          <Pressable
            onPress={toggleFull}
            disabled={pendingFull !== null}
            accessibilityRole="switch"
            accessibilityLabel={ETRIKE_FULL_LABEL}
            accessibilityHint={ETRIKE_FULL_HINT}
            accessibilityState={{ checked: fullShown, disabled: pendingFull !== null }}
            style={({ pressed }) => [
              styles.fullButton,
              {
                backgroundColor: fullShown ? colors.warning : pressed ? colors.muted : colors.card,
                borderColor: fullShown ? colors.warningForeground : colors.borderStrong,
              },
            ]}
          >
            <Feather
              name={fullShown ? "check-square" : "square"}
              size={22}
              color={fullShown ? colors.warningForeground : colors.foreground}
            />
            <Text style={[styles.fullLabel, { color: fullShown ? colors.warningForeground : colors.foreground }]}>
              {ETRIKE_FULL_LABEL}
            </Text>
          </Pressable>
        ) : undefined
      }
      detailsTitle={`${route.name} · ${formatPeso(route.fare)}`}
      details={details}
      detailsOpen={detailsOpen}
      onDetailsOpenChange={setDetailsOpen}
    />
  );
  return (
    <>
      {home}
      {question}
    </>
  );
}

/** Before there is a route to draw: SOS first, and what went wrong with duty. */
function StatePage({ driverError, ...state }: React.ComponentProps<typeof StateView> & { driverError: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <WithLocationChip>
      <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
        <ScrollView
          contentContainerStyle={[styles.page, { paddingTop: space.lg, paddingBottom: insets.bottom + 120 }]}
        >
          <StateView {...state} leading={<SosButton style={styles.sos} />} />
          {driverError && <Notice tone="error">{driverError}</Notice>}
        </ScrollView>
      </View>
    </WithLocationChip>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: "center", paddingHorizontal: space.screenX, gap: space.md },
  sos: { alignSelf: "center", marginBottom: space.md },
  noticeGround: { borderRadius: radius.md },
  noticePadding: { padding: space.sm },
  details: { gap: space.lg },
  stops: { gap: space.sm },
  stopRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  stopText: { flex: 1, gap: 2 },
  stopName: { ...typography.bodyStrong },
  stopDirection: { ...typography.caption },
  tag: { marginTop: space.xs },
  count: {
    minWidth: 72,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingVertical: space.xs,
    paddingHorizontal: space.sm,
    alignItems: "center",
  },
  countNumber: { ...typography.value },
  countWord: { ...typography.caption },
  hint: { ...typography.bodySm },
  hintName: { ...typography.label },
  fullButton: {
    width: 96,
    minHeight: 72,
    borderRadius: radius.xl,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  fullLabel: { ...typography.h3 },
});

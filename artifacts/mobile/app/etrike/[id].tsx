import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useQueryClient } from "@tanstack/react-query";
import {
  cancelEtrikeWait,
  createEtrikeWait,
  getCurrentEtrikeWait,
  getEtrikeRoute,
  getGetCurrentEtrikeWaitQueryKey,
  getGetEtrikeRouteQueryKey,
  useGetCurrentEtrikeWait,
  useGetEtrikeRoute,
  type CurrentEtrikeWaitResponse,
  type EtrikeWait,
} from "@workspace/api-client-react";
import { EtrikeWaitPanel } from "@/components/EtrikeWaitPanel";
import { RoutePointPicker } from "@/components/RoutePointPicker";
import { AppMap } from "@/components/map/AppMap";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { IconButton } from "@/components/ui/IconButton";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { radius, shadow, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useMapRoutes } from "@/hooks/useLiveMap";
import { useLocation } from "@/hooks/useLocation";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { useScreenVisible } from "@/hooks/useTripChat";
import { uuidV4 } from "@/lib/cancel-reasons";
import {
  ETRIKE_POLL_MS,
  etrikeArrivalText,
  etrikeFareLine,
  etrikeScreenRoute,
  etrikeStart,
  etrikeStopRow,
  farFromRouteText,
  pickDefaultStop,
} from "@/lib/etrike-route";
import {
  createWaitFailure,
  etrikeWaitView,
  moveWait,
  placeOfWait,
  placeText,
  samePlace,
  WAIT_COPY,
  waitAnnouncement,
  waitBody,
  waitEndUnknown,
  waitRequestId,
  waitsHere,
  type WaitPlace,
  type WaitRequest,
} from "@/lib/etrike-wait";
import { barSheetMaxHeight, HOME_REGION } from "@/lib/home-view";
import { limited, LIVE_STALE_MS, LIVE_TIMEOUT_MS } from "@/lib/live-map";
import type { LatLng } from "@/lib/map-focus";
import { etrikeStopPins, etrikeVehiclePins, stopNumberText, type MapStopPin } from "@/lib/map-pins";
import { STOP_PINS, STOP_SIZE } from "@/lib/map-tokens";
import { useIsOffline } from "@/lib/network";
import { ANSWER_TIMEOUT_MS, answerWithin, offlineAwareErrorMessage } from "@/lib/offline-errors";
import type { LatLon, RoutePoint } from "@/lib/route-point";
import { NO_ROAD_LINE_COPY, spotLabel } from "@/lib/route-point-copy";

/** How often the minutes left and the age of the answer are looked at again. */
const CLOCK_MS = 10_000;
const OLD_WAIT_ENDED = "Your old wait ended. Tap I'm waiting here to try again.";
/** After "the dot moved" the new road is waited for this long. */
const NEW_ROAD_WAIT_MS = 8_000;

/** The open "Where will you get on?" map; `n` makes each one new. */
interface Picking {
  n: number;
  /** The first dot; left out: where the phone is. */
  initial?: LatLng;
  notice: string | null;
  /** Opened from Home: Back goes back there. */
  fromHome: boolean;
}

/**
 * One hop-on e-trike route: the road, stops and live e-trikes on a map, the
 * next e-trike to the chosen place, and "I'm waiting here" at a stop or at any
 * spot on the road.
 */
export default function EtrikeRouteScreen() {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string; pickup?: string; lat?: string; lon?: string }>();
  const routeId = Number(params.id);
  const validId = Number.isInteger(routeId) && routeId > 0;
  const visible = useScreenVisible();
  const offline = useIsOffline();
  const [start] = useState(() => etrikeStart(params));
  const [picking, setPicking] = useState<Picking | null>(() =>
    start
      ? {
          n: 1,
          initial: start.spot ? { latitude: start.spot.lat, longitude: start.spot.lon } : undefined,
          notice: null,
          fromHome: true,
        }
      : null,
  );
  // The "Where will you get on?" map asks for the location itself.
  const location = useLocation({ ask: !start });
  const here = location.loading
    ? null
    : { lat: location.lat, lon: location.lon, isFallback: location.isFallback };
  const user = location.isFallback ? null : { latitude: location.lat, longitude: location.lon };

  const routeQuery = useGetEtrikeRoute(routeId, {
    query: {
      queryKey: getGetEtrikeRouteQueryKey(routeId),
      queryFn: ({ signal }) => limited((s) => getEtrikeRoute(routeId, { signal: s }), LIVE_TIMEOUT_MS, signal),
      enabled: validId,
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
      // A 404 (route turned off) shows "not running" at once, not after retries.
      retry: (failureCount, error) => error.status !== 404 && failureCount < 3,
    },
  });
  // A new try empties the error: without this the page of a route that was turned off would come and go.
  const [offRoute, setOffRoute] = useState<number | null>(null);
  useEffect(() => {
    if (routeQuery.data) setOffRoute(null);
    else if (routeQuery.error) setOffRoute(routeQuery.error.status === 404 ? routeId : null);
  }, [routeQuery.data, routeQuery.error, routeId]);
  const waitQuery = useGetCurrentEtrikeWait({
    query: {
      queryKey: getGetCurrentEtrikeWaitQueryKey(),
      queryFn: ({ signal }) => limited((s) => getCurrentEtrikeWait({ signal: s }), LIVE_TIMEOUT_MS, signal),
      refetchInterval: visible ? ETRIKE_POLL_MS : false,
    },
  });
  const mapRoutes = useMapRoutes();
  // Back after a sleep the wait may be over and the e-trikes elsewhere: the next poll comes only after its whole time.
  useRefetchOnReturn(() => {
    void waitQuery.refetch({ cancelRefetch: false });
    void routeQuery.refetch({ cancelRefetch: false });
  }, validId);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [visible]);

  // Before the last try has failed too, an old answer already means trouble.
  const liveFailed = routeQuery.isError || (routeQuery.failureCount > 0 && nowMs - routeQuery.dataUpdatedAt >= LIVE_STALE_MS);
  const route = useMemo(
    () =>
      etrikeScreenRoute({
        routeId,
        live: routeQuery.data,
        liveAt: routeQuery.dataUpdatedAt,
        liveFailed,
        saved: mapRoutes.data,
        savedAt: mapRoutes.dataUpdatedAt,
        offline,
        // An answer can come just after the clock was read.
        nowMs: Math.max(nowMs, routeQuery.dataUpdatedAt),
      }),
    [routeId, routeQuery.data, routeQuery.dataUpdatedAt, liveFailed, mapRoutes.data, mapRoutes.dataUpdatedAt, offline, nowMs],
  );
  const line = route?.line ?? null;
  const wait = waitQuery.data?.wait ?? null;

  // An admin changed the stops: the saved road is for the old ones.
  const stopsChanged = route?.stopsChanged === true;
  const refetchRoads = mapRoutes.refetch;
  useEffect(() => {
    if (stopsChanged) void refetchRoads();
  }, [stopsChanged, refetchRoads]);

  /** Where they want to wait. `byHand`: they chose it themselves. */
  const [chosen, setChosen] = useState<{ place: WaitPlace; byHand: boolean } | null>(null);
  const [askStopIds, setAskStopIds] = useState<number[] | null>(null);
  /** The server asks which way they go from this spot. */
  const [askWays, setAskWays] = useState<{ place: WaitPlace & { kind: "spot" }; options: { nextStopId: number; directionLabel: string }[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Latched once a default stop is chosen or asked about, a live wait gave its
  // place, or the passenger chooses. A "none" (GPS still on the fallback)
  // leaves it unset, so a later real fix still picks a stop.
  const defaultAppliedRef = useRef(false);
  const requestRef = useRef<WaitRequest | null>(null);
  /** One request at a time: a double tap must not wait or cancel twice. */
  const busyRef = useRef(false);
  const [sending, setSending] = useState<"wait" | "cancel" | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const waitFresh = !offline && !waitQuery.isError && Math.abs(nowMs - waitQuery.dataUpdatedAt) < LIVE_STALE_MS;
  const waiting = waitsHere(wait, routeId, route?.stops ?? [], nowMs, waitFresh);
  /** The place of a live wait stays the chosen one when the wait ends. */
  const keepPlaceOf = useCallback((from: EtrikeWait) => {
    defaultAppliedRef.current = true;
    setAskStopIds(null);
    setChosen((now) => (now?.byHand ? now : { place: placeOfWait(from), byHand: false }));
  }, []);
  // Only an answer the server just gave says that a wait is live. An older one,
  // or one without signal, is shown but chooses nothing: that wait may be over.
  useEffect(() => {
    if (wait && waiting && waitFresh) keepPlaceOf(wait);
  }, [wait, waiting, waitFresh, keepPlaceOf]);

  // Without a wait here the location picks a stop. The first current-wait
  // result is awaited before any default is latched.
  const liveStops = routeQuery.data?.stops;
  const waitPending = waitQuery.isPending;
  const { loading, lat, lon, isFallback } = location;
  useEffect(() => {
    if (!liveStops || waitPending || waiting || defaultAppliedRef.current) return;
    const pick = pickDefaultStop(liveStops, loading ? null : { lat, lon, isFallback });
    if (pick.kind === "none") return;
    defaultAppliedRef.current = true;
    if (pick.kind === "ask") setAskStopIds(pick.stopIds);
    else setChosen({ place: pick, byHand: false });
  }, [liveStops, waitPending, waiting, loading, isFallback, lat, lon]);

  const choose = useCallback((place: WaitPlace) => {
    defaultAppliedRef.current = true;
    setChosen({ place, byHand: true });
    setAskStopIds(null);
    setAskWays(null);
    setNotice(null);
  }, []);
  const selectStop = useCallback(
    (stopId: number) => {
      // Negative: only a number on the phone, not a stop the server knows.
      if (stopId > 0) choose({ kind: "stop", stopId });
    },
    [choose],
  );

  // Announce a wait that ends while the passenger watches: served or expired.
  const prevWaitRef = useRef<EtrikeWait | null>(null);
  useEffect(() => {
    const text = waitAnnouncement(prevWaitRef.current, wait);
    prevWaitRef.current = wait;
    // This wait has its answer: the next tap is a new request.
    if (wait) requestRef.current = null;
    if (!text) return;
    AccessibilityInfo.announceForAccessibility(text);
    if (wait?.status === "served") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  }, [wait]);

  // Or it is just gone, when the phone slept too long to hear how it ended.
  const [endUnknown, setEndUnknown] = useState(false);
  useEffect(() => {
    setEndUnknown((was) => waitEndUnknown(was, wait, nowMs, waitFresh));
  }, [wait, nowMs, waitFresh]);
  const gone = endUnknown && waitQuery.data?.wait === null;
  useEffect(() => {
    if (gone) AccessibilityInfo.announceForAccessibility(WAIT_COPY.gone);
  }, [gone]);

  const openPicker = (more: Partial<Picking> = {}) =>
    setPicking((last) => ({ n: (last?.n ?? 0) + 1, notice: null, fromHome: false, ...more }));

  const stopName = (stopId: number) => route?.stops.find((stop) => stop.id === stopId)?.name;

  const notRunning = !validId || ((offRoute === routeId || routeQuery.error?.status === 404) && !offline);
  if (picking && !line && !notRunning && !routeQuery.isError && !offline && (mapRoutes.isFetching || (!mapRoutes.data && !mapRoutes.isError))) {
    return (
      <Screen gap={spacing.md}>
        <ScreenHeader title="E-trike route" onBack={router.back} />
        <LoadingState label="Loading the route…" />
      </Screen>
    );
  }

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
        ) : routeQuery.isError || offline ? (
          <ErrorState
            title="Could not load this route"
            message={offline ? "No signal. Try again when it's back." : "Check your connection and try again."}
            onRetry={() => routeQuery.refetch()}
            retrying={routeQuery.isRefetching}
          />
        ) : (
          <LoadingState />
        )}
      </Screen>
    );
  }

  const view = etrikeWaitView(wait, routeId, stopName, nowMs, {
    routeName: mapRoutes.data?.etrikeRoutes.find((other) => other.id === wait?.routeId)?.name,
    noDriver: route.current && route.vehicles.length === 0,
    fresh: waitFresh,
    gone,
  });
  const waitPlace = wait && view.state === "waiting" ? placeOfWait(wait) : null;
  // Until they choose another place, the live wait's own place is shown.
  const known =
    chosen && (chosen.place.kind === "spot" || route.stops.some((stop) => chosen.place.kind === "stop" && stop.id === chosen.place.stopId))
      ? chosen
      : null;
  const place = known?.byHand ? known.place : (waitPlace ?? known?.place ?? null);
  const moving = waitPlace !== null && place !== null && !samePlace(place, waitPlace);
  const selectedId = place?.kind === "stop" ? place.stopId : null;

  /** A poll that was already on its way must not bring the old wait back. */
  const setCurrentWait = async (next: EtrikeWait) => {
    const queryKey = getGetCurrentEtrikeWaitQueryKey();
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<CurrentEtrikeWaitResponse>(queryKey, { wait: next });
    void queryClient.invalidateQueries({ queryKey: getGetEtrikeRouteQueryKey(routeId) });
  };

  const create = async (at: WaitPlace): Promise<EtrikeWait> => {
    // A retry at the same place reuses its id, so the server returns the
    // same wait instead of a second one.
    requestRef.current = waitRequestId(requestRef.current, routeId, at, uuidV4);
    const send = () => answerWithin(createEtrikeWait(waitBody(routeId, at, requestRef.current!.id)), ANSWER_TIMEOUT_MS);
    let { wait: next } = await send();
    if (next.status !== "waiting") {
      // The id belonged to a wait that ended meanwhile: this is a new one.
      requestRef.current = waitRequestId(null, routeId, at, uuidV4);
      ({ wait: next } = await send());
    }
    requestRef.current = null;
    return next;
  };
  const cancelLive = async (id: number): Promise<EtrikeWait> =>
    (await answerWithin(cancelEtrikeWait(id), ANSWER_TIMEOUT_MS)).wait;

  const started = async (next: EtrikeWait) => {
    await setCurrentWait(next);
    if (mounted.current) setChosen({ place: placeOfWait(next), byHand: false });
  };

  const createFailed = async (error: unknown, at: WaitPlace, moved: boolean) => {
    const failure = createWaitFailure(error);
    if (failure.kind === "already_waiting") {
      requestRef.current = null;
      return setCurrentWait(failure.wait);
    }
    // The answer may be lost while the wait was saved.
    void waitQuery.refetch();
    if (!mounted.current) return;
    if (moved) setNotice(OLD_WAIT_ENDED);
    switch (failure.kind) {
      case "active_trip":
        requestRef.current = null;
        return Alert.alert(
          "C-trike ride in progress",
          "You can wait for an e-trike after your c-trike ride ends.",
        );
      case "direction":
        if (at.kind === "spot") setAskWays({ place: at, options: failure.options });
        return;
      case "too_far": {
        setChosen(null);
        // The road here is not the server's any more.
        await answerWithin(mapRoutes.refetch(), NEW_ROAD_WAIT_MS).catch(() => undefined);
        if (!mounted.current) return;
        return openPicker({
          initial: { latitude: failure.nearest.lat, longitude: failure.nearest.lon },
          notice: "We moved the dot onto the route. Check it.",
        });
      }
      case "no_road_line":
        setChosen(null);
        void mapRoutes.refetch();
        return setNotice(NO_ROAD_LINE_COPY);
      case "stop_gone":
        setChosen(null);
        void routeQuery.refetch();
        void mapRoutes.refetch();
        return setNotice("The stops changed. Choose your stop again.");
      default:
        return Alert.alert("Could not save your wait", failure.message);
    }
  };

  const run = async (what: "wait" | "cancel", work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setSending(what);
    setNotice(null);
    try {
      await work();
    } finally {
      busyRef.current = false;
      if (mounted.current) setSending(null);
    }
  };

  const startWait = (at: WaitPlace) =>
    void run("wait", async () => {
      setAskWays(null);
      try {
        await started(await create(at));
      } catch (error) {
        await createFailed(error, at, false);
      }
    });

  const moveTo = (at: WaitPlace, from: EtrikeWait) =>
    void run("wait", async () => {
      const result = await moveWait(() => cancelLive(from.id), () => create(at));
      if (result.kind === "moved") return started(result.wait);
      if (result.kind === "ended") {
        // Never the old wait as if it were still live.
        await setCurrentWait(result.old);
        return createFailed(result.error, at, true);
      }
      void waitQuery.refetch();
      if (mounted.current) Alert.alert("Could not move your wait", offlineAwareErrorMessage(result.error, "Try again."));
    });

  /** More than 2 km away: they may be on their way there, so ask. */
  const ifNear = (go: () => void, from = here) => {
    const far = farFromRouteText(route, from);
    if (!far) return go();
    Alert.alert(far, "Tell the driver you're waiting there anyway?", [
      { text: "Not now", style: "cancel" },
      { text: "Yes, I'm going there", onPress: go },
    ]);
  };
  const onWait = () => {
    if (place) ifNear(() => startWait(place));
  };
  const onMove = () => {
    if (place && wait) ifNear(() => moveTo(place, wait));
  };

  const onCancel = () => {
    if (!wait) return;
    void run("cancel", async () => {
      try {
        const ended = await cancelLive(wait.id);
        requestRef.current = null;
        if (mounted.current && ended.routeId === routeId && ended.status === "cancelled") keepPlaceOf(ended);
        await setCurrentWait(ended);
      } catch (error) {
        void waitQuery.refetch();
        if (mounted.current) Alert.alert("Could not cancel your wait", offlineAwareErrorMessage(error, "Try again."));
      }
    });
  };

  const names = route.stops.map((stop) => stop.name);
  const closePicker = () => {
    setPicking(null);
    // The location may have been turned on there.
    void location.recheck();
  };
  const onPoint = (point: RoutePoint, from: LatLon | null) => {
    if (!line) return;
    const spot: WaitPlace = {
      kind: "spot",
      lat: point.lat,
      lon: point.lon,
      // The stop after it: with the one before, the wait would end too early.
      nextStopId: Number(line.stops[(point.afterStop + 1) % line.stops.length]!.id),
      label: spotLabel(line, names, point.afterStop),
    };
    closePicker();
    choose(spot);
    // "Pick me up here" was the tap; moving a live wait is asked in the bar.
    if (view.canStartWait && !offline) ifNear(() => startWait(spot), from ? { ...from, isFallback: false } : here);
  };

  const vehicles = etrikeVehiclePins(route.vehicles);
  if (picking) {
    return (
      <RoutePointPicker
        key={picking.n}
        service="etrike"
        purpose="on"
        line={line}
        stops={etrikeStopPins(route.stops, null)}
        vehicles={vehicles}
        initialPoint={picking.initial}
        directionLabels={route.stops.map((stop) => stop.directionLabel)}
        stopNames={names}
        notice={picking.notice}
        onPoint={onPoint}
        onChooseStop={() => {
          closePicker();
          if (!line) setNotice(NO_ROAD_LINE_COPY);
        }}
        onClose={() => (picking.fromHome && !chosen?.byHand ? router.back() : closePicker())}
      />
    );
  }

  /** The same spot for the other direction: it is between other stops then. */
  const otherWay = (at: WaitPlace & { kind: "spot" }, nextStopId: number): WaitPlace => {
    const next = line ? line.stops.findIndex((stop) => stop.id === String(nextStopId)) : -1;
    const label = line && next >= 0 ? spotLabel(line, names, (next + line.stops.length - 1) % line.stops.length) : at.label;
    return { ...at, nextStopId, label };
  };
  const stopPins = etrikeStopPins(route.stops, selectedId);
  const askStops = askStopIds ? route.stops.filter((stop) => askStopIds.includes(stop.id)) : [];
  const spot = place?.kind === "spot" ? place : null;
  return (
    <EtrikeRouteView
      top={insets.top}
      windowHeight={windowHeight}
      onBack={router.back}
      map={(mapInsets, recentered, recenter) => (
        <AppMap
          style={StyleSheet.absoluteFill}
          insets={mapInsets}
          initialRegion={HOME_REGION}
          focus={{ key: `route-${recentered}`, type: "fit", points: route.path, polite: recentered === 0 }}
          lines={[{ id: "route", coords: route.path, kind: route.dotted ? "walk" : "etrike", arrows: !route.dotted }]}
          stops={stopPins}
          vehicles={vehicles}
          points={spot ? [{ id: "board", latitude: spot.lat, longitude: spot.lon, title: "You get on here" }] : []}
          userLocation={user}
          onPressStop={(id) => selectStop(Number(id))}
          onRecenter={user ? () => undefined : recenter}
          recenterLabel={user ? undefined : "Show the whole route"}
          underStatusBar
          accessibilityLabel={`Map of ${route.name} with its stops and e-trikes`}
        />
      )}
      bar={
        <EtrikeWaitPanel
          view={view}
          place={place && placeText(place, stopName)}
          moving={moving}
          blocked={offline ? "You need signal to tell the driver." : null}
          onWait={onWait}
          onMove={onMove}
          onKeep={() => setChosen(waitPlace && { place: waitPlace, byHand: false })}
          onCancel={onCancel}
          onOpenRoute={() => wait && router.replace(`/etrike/${wait.routeId}` as never)}
          waitPending={sending === "wait"}
          cancelPending={sending === "cancel"}
        />
      }
    >
      <AppText variant="title" accessibilityRole="header">
        {route.name}
      </AppText>
      {route.fare !== null && <AppText variant="body">{etrikeFareLine(route.fare)}</AppText>}
      {route.current ? (
        <AppText variant="bodyStrong" accessibilityLiveRegion="polite">
          {etrikeArrivalText({ vehicles: route.vehicles, place, waitingThere: samePlace(place, waitPlace), stopName })}
        </AppText>
      ) : (
        !route.notice && <AppText tone="muted">Looking for e-trikes…</AppText>
      )}
      {route.notice && <InlineNotice tone="warning">{route.notice}</InlineNotice>}
      {/* The new wait may have been saved after all. */}
      {notice && !(notice === OLD_WAIT_ENDED && waitPlace) && <InlineNotice tone="info">{notice}</InlineNotice>}
      {route.roadNote && notice !== NO_ROAD_LINE_COPY && <InlineNotice tone="info">{route.roadNote}</InlineNotice>}
      {askWays && (
        <WayQuestion
          options={askWays.options.map((option) => ({
            key: option.nextStopId,
            label: option.directionLabel,
            onPress: () => {
              const at = otherWay(askWays.place, option.nextStopId);
              choose(at);
              startWait(at);
            },
          }))}
        />
      )}
      {askStops.length > 0 && (
        <WayQuestion
          options={askStops.map((stop) => ({
            key: stop.id,
            label: stop.directionLabel,
            description: stop.name,
            onPress: () => selectStop(stop.id),
          }))}
        />
      )}
      <Card>
        {line && (
          <ListRow
            icon="map-pin"
            title="Pick a spot on the road"
            subtitle="Get on anywhere along the route."
            onPress={() => openPicker(spot ? { initial: { latitude: spot.lat, longitude: spot.lon } } : {})}
            divider
          />
        )}
        {route.stops.map((stop, index) => {
          const pin = stopPins[index]!;
          return (
            <ListRow
              key={stop.id}
              leading={<StopNumber pin={pin} />}
              title={stop.name}
              {...etrikeStopRow(stop, pin)}
              onPress={() => selectStop(stop.id)}
              chevron={false}
              divider={index < route.stops.length - 1}
              trailing={pin.selected ? <Feather name="check" size={20} color={colors.primaryStrong} /> : undefined}
            />
          );
        })}
      </Card>
    </EtrikeRouteView>
  );
}

/** The number of a stop, as its pin on the map shows it. */
function StopNumber({ pin }: { pin: MapStopPin }) {
  const look = STOP_PINS[pin.line];
  return (
    <View style={styles.stopNumberBox}>
      <View style={[styles.stopDisc, { borderColor: look.ring, backgroundColor: pin.selected ? look.ring : look.fill }]}>
        {/* Larger than this two digits would not fit in the circle. */}
        <Text
          maxFontSizeMultiplier={1.2}
          style={[styles.stopNumber, { color: pin.selected ? look.selectedNumber : look.number }]}
        >
          {stopNumberText(pin)}
        </Text>
      </View>
    </View>
  );
}

function WayQuestion({
  options,
}: {
  options: { key: number; label: string; description?: string; onPress: () => void }[];
}) {
  return (
    <Card style={styles.ask}>
      <AppText variant="subtitle" accessibilityRole="header">
        Which way are you going?
      </AppText>
      <View accessibilityRole="radiogroup" style={styles.ask}>
        {options.map(({ key, ...option }) => (
          <ChoiceChip key={key} shape="block" selected={false} {...option} />
        ))}
      </View>
    </Card>
  );
}

/** The map behind, a sheet that scrolls, and the bar that always stays above the phone's buttons. */
function EtrikeRouteView({
  top,
  windowHeight,
  onBack,
  map,
  bar,
  children,
}: {
  top: number;
  windowHeight: number;
  onBack: () => void;
  map: (
    insets: { top: number; right: number; bottom: number; left: number },
    recentered: number,
    recenter: () => void,
  ) => React.ReactNode;
  bar: React.ReactNode;
  children: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [topHeight, setTopHeight] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [barHeight, setBarHeight] = useState(0);
  const [recentered, setRecentered] = useState(0);
  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      {map({ top: topHeight, right: 0, bottom: sheetHeight, left: 0 }, recentered, () => setRecentered((n) => n + 1))}
      <View
        pointerEvents="box-none"
        style={[styles.top, { top: top + spacing.xs }]}
        onLayout={({ nativeEvent: { layout } }) => setTopHeight(layout.y + layout.height)}
      >
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          onPress={onBack}
          style={[styles.back, { backgroundColor: colors.card }]}
        />
      </View>
      <View
        style={[
          styles.sheet,
          { maxHeight: barSheetMaxHeight(windowHeight, topHeight, barHeight), backgroundColor: colors.background },
        ]}
        onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
      >
        <ScrollView contentContainerStyle={styles.content}>{children}</ScrollView>
        <View
          onLayout={(e) => setBarHeight(e.nativeEvent.layout.height)}
          style={[
            styles.bar,
            { paddingBottom: insets.bottom + spacing.sm, backgroundColor: colors.card, borderTopColor: colors.border },
          ]}
        >
          {bar}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  top: { position: "absolute", left: spacing.sm, right: spacing.sm, flexDirection: "row" },
  back: { ...shadow.raised },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    overflow: "hidden",
    ...shadow.raised,
  },
  content: { padding: spacing.md, gap: spacing.sm },
  bar: { paddingHorizontal: spacing.md, paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
  ask: { gap: spacing.sm },
  // As wide as the icon in the row above, so the names stand below each other.
  stopNumberBox: { width: 40, alignItems: "center" },
  stopDisc: {
    width: STOP_SIZE,
    height: STOP_SIZE,
    borderRadius: STOP_SIZE / 2,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  stopNumber: { fontFamily: "Inter_700Bold", fontSize: 14, lineHeight: 18 },
});

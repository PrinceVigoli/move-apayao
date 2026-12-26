import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  AppState,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeepAwake } from "expo-keep-awake";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import MapView, { PROVIDER_GOOGLE } from "react-native-maps";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetProfileQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  useGetProfile,
  getMyNavigationRoute,
  useGetTrip,
  type NavigationRoute,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import palette from "@/constants/colors";
import { FinishTripSheet } from "@/components/FinishTripSheet";
import { useArriveStep } from "@/hooks/useArriveStep";
import { useFinishTrip } from "@/hooks/useFinishTrip";
import { usePageInFront } from "@/hooks/usePageInFront";
import { useDataView } from "@/hooks/useDataView";
import { useSessionData } from "@/hooks/useSessionData";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/Button";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { MapStatusBar } from "@/components/MapStatusBar";
import { PinMarker } from "@/components/PinMarker";
import { MapRoadLine, MapStraightLine } from "@/components/RouteMap";
import { RouteNotLoadingCard } from "@/components/RouteNotLoadingCard";
import { SosButton } from "@/components/SosButton";
import { APP_VARIANT } from "@/lib/app-variant";
import { cameraForBoth, type NorthUpCamera } from "@/lib/both-in-view";
import { useIsOffline } from "@/lib/network";
import { isDeviceOffline } from "@/lib/offline-errors";
import { cancelledTripNotice } from "@/lib/cancel-reasons";
import { finishPressed } from "@/lib/finish-press";
import { fareConfirmPollMs } from "@/lib/offer-view";
import { fareWaiting } from "@/lib/old-server";
import { FARE_DECLINED_MESSAGE, FARE_DECLINED_TITLE, fareDeclined, fareWaitText } from "@/lib/trip-stage";
import { setNavigationNotice } from "@/lib/location-task";
import { NO_ANSWER_MS } from "@/lib/lgu-signal";
import { LIGHT_MAP_STYLE, mapStyle } from "@/lib/map-style";
import {
  forgetActiveNavigation,
  markNavigationUsed,
  rememberActiveNavigation,
} from "@/lib/navigation-resume";
import {
  NAV_VOICE_ENGINE_AVAILABLE,
  speakNavigation,
  stopNavigationSpeech,
  useNavVoiceSettings,
} from "@/lib/nav-voice";
import { nudgeText, spokenPrompt } from "@/lib/navigation-phrases";
import { loadedLiveTrip } from "@/lib/trips-this-run";
import {
  chatFetchedThisSession,
  useScreenVisible,
  useTripChatQuery,
  useTripChatStream,
} from "@/hooks/useTripChat";
import { claimChatSurface } from "@/lib/chat-surface";
import { CHAT_POLL_MS, CHAT_QUERY_STATUSES } from "@/lib/chat-core";
import { NAV_CHAT_BANNER_MS, arrivalNotice, chatArrivals, recordSpeedFix } from "@/lib/chat-driving";
import { noteShown, turnsAtOpening, withArrivals, without, type MessageTurn } from "@/lib/nav-messages";
import { classifyChatError } from "@/lib/chat-core";
import {
  FOOT_TEXT_WIDTH,
  INITIAL_NUDGE_STATE,
  INITIAL_REROUTE_STATE,
  INITIAL_VOICE_STATE,
  NAV_FIX_MAX_AGE_MS,
  arrivalCardOnly,
  breakAtDot,
  classifyRouteError,
  directionTo,
  formatDistance,
  isGoodFix,
  maneuverIcon,
  markArrivalAnnounced,
  navProgress,
  navigationPhase,
  prepareRoute,
  remainingSeconds,
  rerouteFinished,
  routeBearingAt,
  routeFailureStep,
  routeFetchDelayMs,
  routeProblemShown,
  routeRetryMs,
  ROUTE_RETRY_MS,
  shouldNudge,
  shouldReroute,
  voicePrompt,
  type NavFix,
  type NavLeg,
  type NavProgress,
  type NudgeKind,
  type PreparedRoute,
} from "@/lib/navigation";

/** Part 25 first-use safety tip. Needs LGU confirmation (see Task 65 report). */
const SAFETY_TIP =
  "Keep your eyes on the road. Tricycles may not be allowed on national highways — follow local rules.";
const TIP_SEEN_KEY = "moveapayao.navTipSeen";
/** Street-level camera zoom (Part 24). */
const NAV_ZOOM = 17.5;
/** The phone itself waits for an answer without end on a weak signal. */
const ROUTE_REQUEST_LIMIT_MS = 15_000;

type RouteStatus = "idle" | "loading" | "waiting_gps" | "rate_limited";

interface ActiveRoute {
  route: NavigationRoute;
  prepared: PreparedRoute;
  /** Unique per fetched route; voice prompts are tracked per key. */
  key: string;
}

const PLACE: Record<NavLeg, string> = { to_pickup: "pickup", to_dropoff: "drop-off" };
const PLACE_TITLE: Record<NavLeg, string> = { to_pickup: "Pickup", to_dropoff: "Drop-off" };

/**
 * In-app turn-by-turn navigation for the Trike Driver app (Part 25).
 *
 * The route for the leg (pickup while accepted, drop-off while in progress)
 * is fetched once from our OSRM proxy and kept, so guidance continues in
 * dead zones; it is fetched again only on a leg change or a reroute. The trip
 * status always comes from data fetched this session (rule 16), by this screen
 * or by the trip screen before it (lib/trips-this-run.ts). Nothing here
 * changes the trip on its own (rule 13): the arrival nudges show a button the
 * driver must tap.
 */
export default function NavigateScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const colors = useColors();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const offline = useIsOffline();
  const voice = useNavVoiceSettings();
  const enabled = APP_VARIANT === "trike" && Number.isInteger(tripId) && tripId > 0;

  useKeepAwake("driver-navigation");

  // ── Trip (shared cache with the trip screen; polled while open) ───────────
  const tripQuery = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled,
      refetchInterval: (query) => fareConfirmPollMs(query.state.data?.trip),
    },
  });
  const sessionTrip =
    useSessionData(tripQuery, enabled)?.trip ??
    (enabled ? loadedLiveTrip(user?.id, tripId, tripQuery.data?.trip) : undefined);
  // A copy from an earlier app run does not count as an answer.
  const tripView = useDataView({ ...tripQuery, data: sessionTrip });
  const status = sessionTrip?.status;
  const waitingFare = fareWaiting(sessionTrip);
  const phase = navigationPhase(status, waitingFare);
  const desiredLeg: NavLeg | null = phase.kind === "navigate" ? phase.leg : null;
  const desiredLegRef = useRef(desiredLeg);
  desiredLegRef.current = desiredLeg;

  // ── Leaving the screen ────────────────────────────────────────────────────
  const inFront = usePageInFront();
  const exited = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const exitScreen = useCallback(() => setLeaving(true), []);
  // Going back takes away the page on top: the chat or a new ride request goes first.
  useEffect(() => {
    if (!leaving || !inFront || exited.current) return;
    exited.current = true;
    void forgetActiveNavigation(tripId);
    if (router.canGoBack()) router.back();
    else router.replace(`/trip/${tripId}` as never);
  }, [leaving, inFront, router, tripId]);
  const goHome = useCallback(() => {
    exited.current = true;
    void forgetActiveNavigation(tripId);
    router.dismissTo("/");
  }, [router, tripId]);

  useEffect(() => {
    if (!enabled) exitScreen();
  }, [enabled, exitScreen]);

  const tripErrorStatus = (tripQuery.error as { status?: number } | null)?.status;
  useEffect(() => {
    if (tripErrorStatus === 404) exitScreen();
  }, [tripErrorStatus, exitScreen]);

  const cancelShown = useRef(false);
  useEffect(() => {
    // "Passenger on board · Start trip" is on the ride's page.
    if (status === "arrived") exitScreen();
    // Finished by this driver: useFinishTrip takes him Home.
    if (phase.kind === "close" && !finishPressed(tripId)) exitScreen();
    if (phase.kind === "cancelled" && sessionTrip && !cancelShown.current) {
      cancelShown.current = true;
      stopNavigationSpeech();
      if (fareDeclined(sessionTrip)) {
        queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
        Alert.alert(FARE_DECLINED_TITLE, FARE_DECLINED_MESSAGE);
        goHome();
        return;
      }
      Alert.alert("Trip cancelled", cancelledTripNotice(sessionTrip) ?? "This trip was cancelled.", [
        { text: "OK", onPress: exitScreen },
      ]);
    }
  }, [phase.kind, status, sessionTrip, exitScreen, goHome, queryClient, tripId]);

  // ── Notification text and cold-start resume ──────────────────────────────
  useEffect(() => {
    if (!enabled) return;
    setNavigationNotice(desiredLeg).catch(() => undefined);
  }, [enabled, desiredLeg]);
  useEffect(() => {
    if (!enabled || !user?.id) return;
    // Session memory: Start trip on the trip screen reopens navigation for
    // the drop-off when it was used for this trip (review I3).
    markNavigationUsed(tripId);
    void rememberActiveNavigation({ tripId, ownerId: user.id });
  }, [enabled, tripId, user?.id]);
  useEffect(
    () => () => {
      setNavigationNotice(null).catch(() => undefined);
      stopNavigationSpeech();
      void forgetActiveNavigation(tripId);
    },
    [tripId],
  );

  // ── First-use tip ─────────────────────────────────────────────────────────
  /** Null until the phone's storage says whether it was seen. */
  const [tipVisible, setTipVisible] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void AsyncStorage.getItem(TIP_SEEN_KEY)
      .then((v) => {
        if (live) setTipVisible(v !== "1");
      })
      .catch(() => live && setTipVisible(true));
    return () => {
      live = false;
    };
  }, [enabled]);
  const dismissTip = () => {
    setTipVisible(false);
    void AsyncStorage.setItem(TIP_SEEN_KEY, "1").catch(() => undefined);
  };

  // ── GPS: a foreground watch while this screen is open ────────────────────
  // The background task keeps sending positions to the server (Part 24); this
  // watch only drives the on-screen guidance, at 1 s.
  const [fix, setFix] = useState<NavFix | null>(null);
  const fixRef = useRef<NavFix | null>(null);
  const [gpsDenied, setGpsDenied] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    void (async () => {
      const perm = await Location.getForegroundPermissionsAsync();
      const granted = perm.granted || (await Location.requestForegroundPermissionsAsync()).granted;
      if (cancelled) return;
      if (!granted) {
        setGpsDenied(true);
        return;
      }
      const s = await Location.watchPositionAsync(
        // Location off: the chip below asks for it, not Android's own question (over an SOS, too).
        {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: 1000,
          distanceInterval: 0,
          mayShowUserSettingsDialog: false,
        },
        (pos) => {
          const f: NavFix = {
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            accuracyM: pos.coords.accuracy,
            atMs: pos.timestamp,
            headingDeg: pos.coords.heading,
            speedMps: pos.coords.speed,
          };
          fixRef.current = f;
          setFix(f);
          // The chat's typing lock starts from this speed (review I1).
          recordSpeedFix({ speedMps: f.speedMps ?? null, atMs: f.atMs, accuracyM: f.accuracyM });
        },
      );
      if (cancelled) s.remove();
      else sub = s;
    })().catch(() => setGpsDenied(true));
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [enabled]);

  // ── Route fetching (single-flight) ────────────────────────────────────────
  const [active, setActive] = useState<ActiveRoute | null>(null);
  const [routeStatus, setRouteStatus] = useState<RouteStatus>("idle");
  const [progress, setProgress] = useState<NavProgress | null>(null);
  const progressRef = useRef<NavProgress | null>(null);
  const rerouteRef = useRef(INITIAL_REROUTE_STATE);
  const [offRoute, setOffRoute] = useState(false);
  const routeCounter = useRef(0);
  const inFlight = useRef(false);
  const [retryTick, setRetryTick] = useState(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The end of the server's Retry-After. */
  const notBefore = useRef(0);
  /** Off route, the earliest next request after one that failed. */
  const rerouteAfter = useRef(0);
  useEffect(() => {
    // Signal back: ask at once.
    if (offline) rerouteAfter.current = 0;
  }, [offline]);
  const screenVisible = useScreenVisible();
  const screenVisibleRef = useRef(screenVisible);
  screenVisibleRef.current = screenVisible;
  const [fetching, setFetching] = useState(false);
  /** The leg whose route does not load, until one does. */
  const [failedLeg, setFailedLeg] = useState<NavLeg | null>(null);
  const failedLegRef = useRef(failedLeg);
  failedLegRef.current = failedLeg;
  // Consecutive failed fetches for a leg (review I1): the third while online
  // tells the driver, like the coded 503.
  const failures = useRef<{ leg: NavLeg | null; count: number }>({ leg: null, count: 0 });
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const activeLegRef = useRef<NavLeg | null>(null);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  const scheduleRetry = (ms: number) => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      if (mountedRef.current) setRetryTick((t) => t + 1);
    }, ms);
  };

  /** Fetches a route for the current leg; resolves true when a new route was applied. */
  const fetchRoute = async (reason: "leg" | "reroute"): Promise<boolean> => {
    const leg = desiredLegRef.current;
    if (!leg || inFlight.current) return false;
    const startedAt = Date.now();
    if (reason === "reroute") {
      const wait = routeFetchDelayMs({
        online: !offlineRef.current,
        visible: screenVisibleRef.current,
        failed: failedLegRef.current === leg,
        notBeforeMs: Math.max(notBefore.current, rerouteAfter.current),
        nowMs: startedAt,
      });
      if (wait !== 0) return false;
    }
    inFlight.current = true;
    setFetching(true);
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), ROUTE_REQUEST_LIMIT_MS);
    // No answer for this long: the card and the straight line show already,
    // while the request goes on.
    const late =
      reason === "leg"
        ? setTimeout(() => {
            if (mountedRef.current && desiredLegRef.current === leg) setFailedLeg(leg);
          }, NO_ANSWER_MS)
        : undefined;
    if (reason === "leg") setRouteStatus("loading");
    // The phone's own fresh position as the origin; otherwise the server
    // uses the driver's last stored fix, or answers "waiting for GPS".
    const f = fixRef.current;
    const origin = f && Date.now() - f.atMs <= NAV_FIX_MAX_AGE_MS ? f : null;
    let legChanged = false;
    let applied = false;
    if (failures.current.leg !== leg) failures.current = { leg, count: 0 };
    const countFailure = (kind: Parameters<typeof routeFailureStep>[1]) => {
      const step = routeFailureStep(failures.current.count, kind, { online: !offlineRef.current });
      failures.current = { leg, count: step.count };
      return step.showFailure;
    };
    try {
      const route = await getMyNavigationRoute(
        { tripId, ...(origin ? { fromLat: origin.lat, fromLon: origin.lon } : {}) },
        { signal: controller.signal },
      );
      if (!mountedRef.current) return false;
      if (route.leg !== desiredLegRef.current) {
        // The trip moved on while this was in flight: fetch the new leg.
        legChanged = true;
        return false;
      }
      routeCounter.current += 1;
      applied = true;
      countFailure("success");
      setFailedLeg(null);
      progressRef.current = null;
      setProgress(null);
      setActive({ route, prepared: prepareRoute(route), key: `${route.leg}:${routeCounter.current}` });
      setRouteStatus("idle");
      return true;
    } catch (e) {
      if (!mountedRef.current) return false;
      const failure = classifyRouteError(e);
      if (failure.kind === "rate_limited") notBefore.current = Date.now() + failure.retryAfterMs;
      if (desiredLegRef.current !== leg) {
        // The trip moved on while this was in flight: it says nothing about
        // the new leg, which is asked for at once.
        legChanged = true;
        return false;
      }
      if (failure.kind === "not_navigable" || failure.kind === "not_found") {
        queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
        exitScreen();
        return false;
      }
      // Once told, the driver sees the card until a route comes; a current
      // route stays on screen.
      const failed = countFailure(failure.kind) || failedLegRef.current === leg;
      if (failed) setFailedLeg(leg);
      // Off route, a later fix asks again (shouldReroute).
      if (failed && reason === "reroute") rerouteAfter.current = startedAt + ROUTE_RETRY_MS;
      if (reason === "leg") {
        setRouteStatus(failure.kind === "rate_limited" || failure.kind === "waiting_gps" ? failure.kind : "loading");
        scheduleRetry(routeRetryMs(failure, failed));
      }
      return false;
    } finally {
      clearTimeout(limit);
      clearTimeout(late);
      inFlight.current = false;
      if (mountedRef.current) setFetching(false);
      // A reroute that failed (or came back for an old leg) while the leg
      // changed must not leave the new leg unfetched: the leg effect skipped
      // it while this was in flight (review M1). Leg fetches have their own
      // retry timers.
      const legNeeded =
        !applied && desiredLegRef.current !== null && desiredLegRef.current !== activeLegRef.current;
      if (mountedRef.current && (legChanged || (reason === "reroute" && legNeeded))) {
        setRetryTick((t) => t + 1);
      }
    }
  };
  const fetchRouteRef = useRef(fetchRoute);
  fetchRouteRef.current = fetchRoute;

  // Leg changes: a new leg drops the old route and fetches its own (Start
  // trip moves to the drop-off automatically). Arrived, completed and
  // cancelled stop guidance.
  const activeLeg = active?.route.leg ?? null;
  activeLegRef.current = activeLeg;
  useEffect(() => {
    if (activeLeg && activeLeg !== desiredLeg) {
      setActive(null);
      progressRef.current = null;
      setProgress(null);
      rerouteRef.current = INITIAL_REROUTE_STATE;
      setOffRoute(false);
    }
    if (!desiredLeg || activeLeg === desiredLeg) return;
    // Asked again when the signal or the screen is back (both are dependencies).
    const wait = routeFetchDelayMs({
      online: !offline,
      visible: screenVisible,
      failed: failedLegRef.current === desiredLeg,
      notBeforeMs: notBefore.current,
      nowMs: Date.now(),
    });
    if (wait === null) return;
    if (wait > 0) scheduleRetry(wait);
    else void fetchRouteRef.current("leg");
  }, [desiredLeg, activeLeg, offline, retryTick, screenVisible]);

  const reroute = () => {
    void fetchRouteRef.current("reroute").then((newRoute) => {
      rerouteRef.current = rerouteFinished(rerouteRef.current, { newRoute });
      if (newRoute && mountedRef.current) setOffRoute(false);
    });
  };
  // One request per tap, also during a Retry-After: the driver asked for it.
  const retryNow = () => {
    notBefore.current = 0;
    rerouteAfter.current = 0;
    if (active) reroute();
    else void fetchRoute("leg");
  };

  // ── Progress, reroute and voice on every fix ──────────────────────────────
  const voiceRef = useRef(INITIAL_VOICE_STATE);
  const voiceSettingsRef = useRef(voice);
  voiceSettingsRef.current = voice;
  const say = (text: string, { queue = false } = {}) => {
    const v = voiceSettingsRef.current;
    // Voice pauses while the app is in the background (an OS limit).
    if (!NAV_VOICE_ENGINE_AVAILABLE || v.muted || !text || AppState.currentState !== "active") return;
    speakNavigation(text, v.language, { queue });
  };
  const sayRef = useRef(say);
  sayRef.current = say;
  /**
   * The passenger's words: queued behind any direction being spoken, not
   * cutting it off. A direction that comes meanwhile cuts them off, so they
   * are said once more after it.
   */
  const sayMessage = (text: string, again = true) => {
    const v = voiceSettingsRef.current;
    if (!NAV_VOICE_ENGINE_AVAILABLE || v.muted || AppState.currentState !== "active") return;
    // The chat text is English, so it is spoken with the English voice.
    speakNavigation(text, "en", {
      queue: true,
      onCut: () => {
        if (again && mountedRef.current && desiredLegRef.current) sayMessage(text, false);
      },
    });
  };

  // ── Passenger messages (Part 26): a short banner, spoken when voice is on ─
  // The chat is read while this screen is visible: the live stream (which
  // also tells the server not to push, so no system banner covers the map)
  // plus the 15 s safety-net poll. Messages show that arrive while the screen
  // is open, and at its opening the first and the newest unread one
  // (lib/nav-messages.ts); a burst after a reconnect never storms.
  // Only this driver's trip (rule 16, profile fetched this session); a 403 or
  // 404 from the query or the stream stops it for good (review m3).
  const profileQuery = useGetProfile({ query: { queryKey: getGetProfileQueryKey(), enabled } });
  const myId = useSessionData(profileQuery, enabled)?.user.id ?? null;
  const [chatForbidden, setChatForbidden] = useState(false);
  const chatEnabled =
    enabled &&
    !chatForbidden &&
    !!status &&
    CHAT_QUERY_STATUSES.includes(status) &&
    !!myId &&
    sessionTrip?.driverId === myId;
  const chatQuery = useTripChatQuery(tripId, {
    enabled: chatEnabled,
    refetchInterval: screenVisible && chatEnabled ? CHAT_POLL_MS : false,
  });
  const chatFailure = chatQuery.error ? classifyChatError(chatQuery.error).kind : null;
  useEffect(() => {
    if (chatFailure === "forbidden" || chatFailure === "not_found") setChatForbidden(true);
  }, [chatFailure]);
  const chatSnapshot = chatQuery.data;
  const chatLatched = chatEnabled && chatFetchedThisSession(tripId) && !!chatSnapshot;
  useTripChatStream(tripId, screenVisible && chatLatched && !!chatSnapshot?.chatOpen && !offline, () =>
    setChatForbidden(true),
  );
  // Foreground chat pushes are hidden only while this screen really shows
  // the chat's messages (its banner); otherwise the system banner shows.
  useEffect(() => {
    if (!screenVisible || !chatLatched) return;
    return claimChatSurface(tripId, "nav");
  }, [screenVisible, chatLatched, tripId]);

  const [turns, setTurns] = useState<readonly MessageTurn[]>([]);
  /** The last one that was told. */
  const begun = useRef<MessageTurn | null>(null);
  const chatPointer = useRef<number | null>(null);
  useEffect(() => {
    if (!chatLatched || !chatSnapshot || !sessionTrip) return;
    const opening = chatPointer.current === null;
    // What is unread is decided when the driver sees the page.
    if (opening && !screenVisible) return;
    const r = chatArrivals(chatPointer.current, chatSnapshot.messages);
    chatPointer.current = r.pointer;
    const told = begun.current;
    // Off screen (the chat screen is on top, or the app is in the
    // background): the pointer still moves, so nothing replays later.
    if (opening) setTurns(turnsAtOpening(sessionTrip, chatSnapshot));
    else if (screenVisible) setTurns((all) => withArrivals(all, r.arrivals, told));
  }, [chatLatched, chatSnapshot?.messages, screenVisible]);
  const shown = turns[0] ?? null;
  const chatBanner = shown && arrivalNotice(shown.messages);
  const canTell = screenVisible && tipVisible === false && voice.loaded;
  useEffect(() => {
    const notice = shown && arrivalNotice(shown.messages);
    if (!shown || !notice) return;
    if (begun.current !== shown) {
      // Its time does not begin under another page or the safety tip, nor
      // before the phone says whether the voice is off.
      if (!canTell) return;
      begun.current = shown;
      noteShown(tripId, shown);
      AccessibilityInfo.announceForAccessibilityWithOptions(notice.announcement, { queue: true });
      if (notice.speech) sayMessage(notice.speech);
    }
    const t = setTimeout(() => setTurns((all) => without(all, shown)), NAV_CHAT_BANNER_MS);
    return () => clearTimeout(t);
  }, [shown, canTell, tripId]);
  const chatOpenedAt = useRef(0);
  const openChat = () => {
    const now = Date.now();
    if (now - chatOpenedAt.current < 1500) return; // one push per tap (rule 7)
    chatOpenedAt.current = now;
    setTurns([]);
    router.push(`/trip/${tripId}/chat` as never);
  };

  // The fix and route last fed to the reroute and voice logic: a re-run for
  // another reason (signal back) must not count the same fix twice.
  const processedRef = useRef<{ key: string; atMs: number } | null>(null);
  useEffect(() => {
    if (!fix || !active) return;
    const now = Date.now();
    const seen = processedRef.current?.key === active.key && processedRef.current.atMs === fix.atMs;
    processedRef.current = { key: active.key, atMs: fix.atMs };
    const next = seen ? progressRef.current : navProgress(active.prepared, fix, now, progressRef.current);
    const fresh = next !== null && next !== progressRef.current;
    if (fresh) {
      progressRef.current = next;
      setProgress(next);
    }
    const r = shouldReroute(rerouteRef.current, fresh ? { offRouteM: next.offRouteM } : null, now, {
      online: !offline,
    });
    rerouteRef.current = r.state;
    setOffRoute(r.offRoute);
    if (!r.offRoute && failedLegRef.current) {
      // Back on the route: an earlier failure no longer matters.
      setFailedLeg(null);
      failures.current = { leg: null, count: 0 };
      rerouteAfter.current = 0;
    }
    if (r.reroute) reroute();
    if (fresh) {
      const steps = active.route.steps;
      const v = voicePrompt(voiceRef.current, { routeKey: active.key, leg: active.route.leg, progress: next, steps });
      voiceRef.current = v.state;
      if (v.prompt) {
        const step = v.prompt.stepIndex === null ? null : steps[v.prompt.stepIndex] ?? null;
        sayRef.current(
          spokenPrompt(
            { kind: v.prompt.kind, step, distanceM: v.prompt.distanceM, leg: active.route.leg },
            voiceSettingsRef.current.language,
          ),
          // Nothing old is being said at the start, only perhaps the passenger's words.
          { queue: v.prompt.kind === "start" },
        );
      }
    }
  }, [fix, active, offline]);

  // ── Arrival nudges (never change the trip by themselves) ──────────────────
  const nudgeRef = useRef(INITIAL_NUDGE_STATE);
  const [nudge, setNudge] = useState<NudgeKind | null>(null);
  useEffect(() => {
    // Not while the passenger decides about the fare: it comes after.
    if (!sessionTrip || !fix || waitingFare) return;
    const r = shouldNudge(nudgeRef.current, {
      status: sessionTrip.status,
      fix,
      pickup: { lat: sessionTrip.pickupLat, lon: sessionTrip.pickupLon },
      dropoff: { lat: sessionTrip.dropoffLat, lon: sessionTrip.dropoffLon },
      nowMs: Date.now(),
    });
    nudgeRef.current = r.state;
    if (!r.nudge) return;
    setNudge(r.nudge);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    const leg: NavLeg = r.nudge === "pickup" ? "to_pickup" : "to_dropoff";
    if (voiceRef.current.arrivedLeg !== leg) {
      voiceRef.current = markArrivalAnnounced(voiceRef.current, leg);
      sayRef.current(nudgeText(r.nudge, voiceSettingsRef.current.language));
    }
  }, [fix, sessionTrip, waitingFare]);
  const showNudge =
    phase.kind === "navigate" &&
    ((nudge === "pickup" && status === "accepted") || (nudge === "dropoff" && status === "in_progress"));

  // ── Trip actions from the nudge (single-flight, rule 7) ───────────────────
  /** The trip's status now, for an answer that got lost. Offline it cannot be read. */
  const readTripAgain = async () => {
    if (isDeviceOffline()) return undefined;
    const fresh = await tripQuery.refetch();
    return fresh.isSuccess ? fresh.data.trip.status : undefined;
  };
  const arrival = useArriveStep(tripId, readTripAgain);
  const onMarkArrived = () => {
    // Rule 16: only for a trip fetched this session as accepted.
    if (phase.kind !== "navigate" || status !== "accepted") return;
    arrival.send();
  };
  const finish = useFinishTrip(tripId, {
    trip: sessionTrip,
    readAgain: readTripAgain,
    onFinished: goHome,
  });

  // ── Map camera: heading-up, following the driver; north up without a road ──
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [following, setFollowing] = useState(true);
  const headingRef = useRef(0);
  // The first time at once: the map opens far out.
  const cameraMoved = useRef(false);
  // The page, and how much of it the cards at the top and at the bottom cover.
  const [page, setPage] = useState<{ width: number; height: number } | null>(null);
  const [topCovered, setTopCovered] = useState(0);
  const [bottomCovered, setBottomCovered] = useState(0);
  /** What the map shows while there is no road to follow; it stays as long as it will do. */
  const bothView = useRef<NorthUpCamera | null>(null);
  const goodFix = isGoodFix(fix, Date.now()) ? fix : null;
  const onRoute = progress !== null && !offRoute && active !== null;
  const destination =
    sessionTrip && desiredLeg
      ? desiredLeg === "to_pickup"
        ? { lat: sessionTrip.pickupLat, lon: sessionTrip.pickupLon }
        : { lat: sessionTrip.dropoffLat, lon: sessionTrip.dropoffLon }
      : null;
  const hasRoute = active !== null && active.route.leg === desiredLeg;
  // Its card takes the banner's place: one message, not two.
  const routeProblem = routeProblemShown({
    navigating: desiredLeg !== null,
    hasRoute,
    offRoute,
    offline,
    failed: failedLeg !== null && failedLeg === desiredLeg,
  });
  // Without a position yet, the map shows where to go.
  const cameraCenter = onRoute && progress ? progress.snapped : goodFix ?? fix ?? destination;
  useEffect(() => {
    if (!following) bothView.current = null;
    if (!following || !mapReady || !mapRef.current || !cameraCenter) return;
    let heading = headingRef.current;
    const routeHeading = onRoute && active && progress ? routeBearingAt(active.prepared, progress.alongM) : null;
    if (routeHeading !== null) heading = routeHeading;
    else if (fix?.headingDeg != null && fix.headingDeg >= 0 && (fix.speedMps ?? 0) > 1) heading = fix.headingDeg;
    headingRef.current = heading;
    // No road on the map: the vehicle and the place, between the cards.
    const both =
      destination && page?.width && !hasRoute
        ? cameraForBoth({
            vehicle: fix && { latitude: fix.lat, longitude: fix.lon },
            place: { latitude: destination.lat, longitude: destination.lon },
            map: { ...page, top: topCovered, bottom: bottomCovered },
            closestZoom: NAV_ZOOM,
            shown: bothView.current,
          })
        : null;
    if (both && both === bothView.current) return;
    bothView.current = both;
    const camera = both
      ? { ...both, heading: 0, pitch: 0 }
      : {
          center: { latitude: cameraCenter.lat, longitude: cameraCenter.lon },
          heading,
          pitch: 0,
          zoom: NAV_ZOOM,
        };
    if (cameraMoved.current) mapRef.current.animateCamera(camera, { duration: 800 });
    else mapRef.current.setCamera(camera);
    cameraMoved.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    cameraCenter?.lat,
    cameraCenter?.lon,
    destination?.lat,
    destination?.lon,
    hasRoute,
    page,
    topCovered,
    bottomCovered,
    following,
    mapReady,
  ]);
  const recenter = () => setFollowing(true);

  const routeLine = useMemo(
    () => (active ? active.prepared.points.map((p) => ({ latitude: p.lat, longitude: p.lon })) : []),
    [active],
  );

  // ── What the banner says ──────────────────────────────────────────────────
  const steps = active?.route.steps ?? [];
  const nextStep = progress?.stepIndex != null ? steps[progress.stepIndex] ?? null : null;
  const placeName = desiredLeg ? PLACE[desiredLeg] : "destination";
  const etaS = active && progress ? remainingSeconds(active.route, progress.remainingM) : null;
  const etaClock =
    etaS !== null
      ? new Date(Date.now() + etaS * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : null;
  const straight = fix && destination ? directionTo(fix, destination) : null;
  // One card at a time: at the place the arrival card, further on the one about the route.
  const cardOnlyRef = useRef(false);
  const cardOnly = arrivalCardOnly(showNudge, straight?.distanceM, cardOnlyRef.current);
  cardOnlyRef.current = cardOnly;

  let bannerIcon: React.ComponentProps<typeof Feather>["name"] = "map-pin";
  let bannerDistance: string | null = null;
  let bannerText: string;
  if (phase.kind === "wait_fare" && sessionTrip) {
    const wait = fareWaitText(sessionTrip, offline);
    bannerIcon = "clock";
    bannerText = `${wait.title}\n${wait.body}`;
  } else if (phase.kind === "at_pickup") {
    bannerIcon = "flag";
    bannerText = "You're at the pickup. Wait for your passenger.";
  } else if (gpsDenied) {
    bannerIcon = "alert-triangle";
    bannerText = "Allow location access to navigate.";
  } else if (active && progress) {
    if (nextStep) {
      bannerIcon = maneuverIcon(nextStep.maneuver);
      bannerDistance = formatDistance(progress.distanceToManeuverM);
      bannerText = nextStep.instruction;
    } else {
      // No steps from the server: show the destination only.
      bannerDistance = formatDistance(progress.remainingM);
      bannerText = `Head to the ${placeName}`;
    }
  } else if (active) {
    bannerIcon = "crosshair";
    bannerText = "Waiting for your exact location…";
  } else if (routeStatus === "waiting_gps") {
    bannerIcon = "crosshair";
    bannerText = "Waiting for your location…";
  } else if ((offline || tripView === "no_signal") && !desiredLeg) {
    bannerIcon = "wifi-off";
    bannerText = "No signal. Your trip loads when it's back.";
  } else if (routeStatus === "rate_limited") {
    bannerIcon = "clock";
    bannerText = "Getting the route — retrying shortly…";
  } else {
    bannerIcon = "loader";
    bannerText = desiredLeg ? `Getting the route to the ${placeName}…` : "Loading trip…";
  }
  const weakGps = !!fix && !goodFix && !gpsDenied;

  // The bottom bar: what is left of the road, or straight to the place.
  const minutesLeft = etaS === null ? null : Math.max(1, Math.round(etaS / 60));
  let leftText = "--";
  let leftNote = `To the ${placeName}`;
  let leftA11y = `Route to the ${placeName}`;
  if (routeProblem) {
    leftNote = `straight line to ${placeName}`;
    if (straight) leftText = formatDistance(straight.distanceM);
    leftA11y = `${straight ? leftText : "Unknown distance"}, ${leftNote}`;
  } else if (progress) {
    leftText = formatDistance(progress.remainingM);
    if (minutesLeft !== null && desiredLeg) {
      leftNote = `${PLACE_TITLE[desiredLeg]} at ${etaClock}`;
      leftA11y = `${leftText} to the ${placeName}, about ${minutesLeft} minutes, arriving ${etaClock}`;
      leftText = `${leftText} · ${minutesLeft} min`;
    }
  }

  const goToTrip = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/trip/${tripId}` as never);
  };

  const destPin = desiredLeg === "to_dropoff" ? mapStyle.dropoffPin : mapStyle.pickupPin;

  return (
    <View
      onLayout={(e) => setPage(e.nativeEvent.layout)}
      style={[styles.container, { backgroundColor: colors.background }]}
    >
      <MapStatusBar />
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        mapType="standard"
        userInterfaceStyle="light"
        customMapStyle={LIGHT_MAP_STYLE}
        style={StyleSheet.absoluteFill}
        initialRegion={{
          latitude: fix?.lat ?? sessionTrip?.pickupLat ?? 18.3121,
          longitude: fix?.lon ?? sessionTrip?.pickupLon ?? 121.3214,
          latitudeDelta: 0.004,
          longitudeDelta: 0.004,
        }}
        onMapReady={() => setMapReady(true)}
        onPanDrag={following ? () => setFollowing(false) : undefined}
        // A pinch is no drag, and the view with both is not set again at every position.
        onRegionChangeStart={(e) => {
          if (e.nativeEvent.isGesture && bothView.current) setFollowing(false);
        }}
        showsMyLocationButton={false}
        showsCompass={false}
        toolbarEnabled={false}
        pitchEnabled={false}
      >
        <MapRoadLine coordinates={routeLine} />
        {routeProblem && fix && destination && (
          <MapStraightLine
            points={[
              { latitude: fix.lat, longitude: fix.lon },
              { latitude: destination.lat, longitude: destination.lon },
            ]}
          />
        )}
        {destination && (
          <PinMarker
            coordinate={{ latitude: destination.lat, longitude: destination.lon }}
            accessibilityLabel={desiredLeg === "to_dropoff" ? "Drop-off" : "Pickup"}
            anchor={{ x: 0.5, y: 0.5 }}
            look={String(desiredLeg)}
          >
            <View style={[styles.destPin, { backgroundColor: destPin.background }]}>
              <Feather name={desiredLeg === "to_dropoff" ? "map-pin" : "user"} size={16} color={destPin.icon} />
            </View>
          </PinMarker>
        )}
        {fix && (
          <PinMarker
            coordinate={{ latitude: fix.lat, longitude: fix.lon }}
            accessibilityLabel="You"
            anchor={{ x: 0.5, y: 0.5 }}
            zIndex={1}
            flat
            rotation={headingRef.current}
          >
            <View
              style={[
                styles.driverPin,
                { backgroundColor: mapStyle.vehiclePin.background, borderColor: mapStyle.vehiclePin.edge },
              ]}
            >
              <Feather name="navigation-2" size={18} color={mapStyle.vehiclePin.icon} />
            </View>
          </PinMarker>
        )}
      </MapView>

      {/* Top banner: maneuver, distance to it, instruction. */}
      <View
        onLayout={(e) => setTopCovered(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}
        style={[styles.topWrap, { top: insets.top + 8 }]}
        pointerEvents="box-none"
      >
        {(!routeProblem || gpsDenied) && (
          <View style={[styles.banner, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View
              style={[styles.maneuverIcon, { backgroundColor: colors.secondary }]}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <Feather name={bannerIcon} size={40} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              {bannerDistance && (
                // Not a live region: it changes on every fix (review M6).
                <Text
                  style={[styles.bannerDistance, { color: colors.foreground }]}
                  accessibilityLabel={`In ${bannerDistance}`}
                >
                  {bannerDistance}
                </Text>
              )}
              {/* Announced only when the instruction itself changes. */}
              <Text
                style={[styles.bannerText, { color: colors.foreground }]}
                accessibilityRole="header"
                accessibilityLiveRegion="polite"
              >
                {bannerText}
              </Text>
            </View>
          </View>
        )}

        {routeProblem && !cardOnly && (
          <RouteNotLoadingCard
            place={desiredLeg === "to_dropoff" ? "dropoff" : "pickup"}
            straight={straight}
            offline={offline}
            retrying={fetching}
            onRetry={retryNow}
          />
        )}

        {shown && chatBanner && (
          <View style={[styles.chatBanner, { backgroundColor: colors.card, borderColor: colors.primary }]}>
            <Pressable
              key={shown.messages[0].id}
              onPress={openChat}
              accessibilityRole="button"
              accessibilityLabel={`${chatBanner.banner}. Open chat`}
              style={styles.chatBannerMain}
            >
              <Feather name="message-circle" size={24} color={colors.primaryStrong} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.chatBannerText, { color: colors.foreground }]} numberOfLines={2}>
                  {chatBanner.banner}
                </Text>
                <Text style={[styles.chatBannerHint, { color: colors.primaryStrong }]}>Tap to open chat</Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => setTurns((all) => without(all, shown))}
              accessibilityRole="button"
              accessibilityLabel="Dismiss message"
              style={styles.chatBannerClose}
            >
              <Feather name="x" size={20} color={colors.mutedForeground} />
            </Pressable>
          </View>
        )}

        {offRoute && !routeProblem && (
          <View style={[styles.notice, { backgroundColor: colors.warning }]} collapsable={false} accessibilityLiveRegion="polite">
            <Feather name="alert-triangle" size={18} color={colors.warningForeground} />
            <Text style={styles.noticeTextDark}>Off route — finding a new route…</Text>
          </View>
        )}
        {weakGps && !offRoute && (
          <View style={[styles.notice, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <Feather name="crosshair" size={16} color={colors.mutedForeground} />
            <Text style={[styles.noticeText, { color: colors.mutedForeground }]}>Weak GPS signal</Text>
          </View>
        )}

      </View>

      {/* From the bottom up: the bar, the arrival card, the recenter button.
          In one column, so large text covers none of them. */}
      <View
        onLayout={(e) => setBottomCovered(e.nativeEvent.layout.height)}
        style={styles.bottomWrap}
        pointerEvents="box-none"
      >
        <View style={styles.aboveBar} pointerEvents="box-none">
          {/* Task 41 (I1): nothing unless location is off during active work. */}
          <View style={styles.chipSlot} pointerEvents="box-none">
            <LocationSettingsChip />
          </View>
          {!following && (
            <Pressable
              onPress={recenter}
              accessibilityRole="button"
              accessibilityLabel="Recenter the map on your vehicle"
              style={[styles.roundBtn, { backgroundColor: colors.card }]}
            >
              <Feather name="crosshair" size={24} color={colors.primaryStrong} />
            </Pressable>
          )}
        </View>

        {showNudge && (!routeProblem || cardOnly) && (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.accent }]}>
            <Text accessibilityRole="header" style={[styles.nudgeTitle, { color: colors.foreground }]}>
              {nudgeText(nudge!, "en")}
            </Text>
            {nudge === "pickup" ? (
              <Button
                title="I've arrived at pickup"
                size="lg"
                onPress={onMarkArrived}
                loading={arrival.busy}
                disabled={status !== "accepted"}
                accessibilityHint="Tells the passenger you have arrived at the pickup"
              />
            ) : (
              <Button
                title="Finish trip"
                size="lg"
                onPress={finish.open}
                loading={finish.busy}
                disabled={status !== "in_progress"}
                accessibilityHint="Shows how much cash to collect"
              />
            )}
          </View>
        )}

        {/* What is left, SOS, mute, back to the trip. The text takes a second
            line first; only with large text the buttons move to a second row. */}
        <View
          style={[
            styles.bottomBar,
            { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: insets.bottom + 12 },
          ]}
        >
          <View
            style={[styles.left, { flexBasis: FOOT_TEXT_WIDTH * fontScale }]}
            accessible
            accessibilityLabel={leftA11y}
          >
            <Text style={[styles.remaining, { color: colors.foreground }]}>{breakAtDot(leftText)}</Text>
            <Text style={[styles.eta, { color: colors.mutedForeground }]}>{leftNote}</Text>
          </View>
          <View style={styles.barButtons}>
            {/* Task 44: hold-to-send SOS, clear of everything on the map. */}
            <SosButton />
            {NAV_VOICE_ENGINE_AVAILABLE && (
              <Pressable
                onPress={() => voice.setMuted(!voice.muted)}
                accessibilityRole="switch"
                accessibilityState={{ checked: !voice.muted }}
                accessibilityLabel={
                  voice.muted ? "Voice guidance off. Tap to turn on" : "Voice guidance on. Tap to mute"
                }
                style={[styles.roundBtnInline, { borderColor: colors.border }]}
              >
                <Feather name={voice.muted ? "volume-x" : "volume-2"} size={22} color={colors.foreground} />
              </Pressable>
            )}
            <Pressable
              onPress={goToTrip}
              accessibilityRole="button"
              accessibilityLabel="Trip"
              accessibilityHint="Back to the trip screen and its actions"
              style={[styles.tripBtn, { backgroundColor: colors.secondary }]}
            >
              <Feather name="list" size={18} color={colors.primaryStrong} />
              <Text style={[styles.tripBtnText, { color: colors.primaryStrong }]}>Trip</Text>
            </Pressable>
          </View>
        </View>
      </View>

      <FinishTripSheet {...finish.sheet} />
      <Modal visible={inFront && tipVisible === true} transparent animationType="fade" onRequestClose={dismissTip}>
        <View style={styles.modalOverlay}>
          <View accessibilityViewIsModal style={[styles.tipSheet, { backgroundColor: colors.card }]}>
            <Feather name="eye" size={28} color={colors.accent} />
            <Text accessibilityRole="header" style={[styles.tipTitle, { color: colors.foreground }]}>
              Drive safely
            </Text>
            <Text style={[styles.tipBody, { color: colors.foreground }]}>{SAFETY_TIP}</Text>
            <Button title="Got it" onPress={dismissTip} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const shadow = Platform.select({
  android: { elevation: 6 },
  default: { shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  topWrap: { position: "absolute", left: 12, right: 12, gap: 8 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    ...shadow,
  },
  maneuverIcon: { width: 64, height: 64, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  bannerDistance: { fontSize: 34, fontFamily: "Inter_700Bold" },
  bannerText: { fontSize: 22, lineHeight: 28, fontFamily: "Inter_600SemiBold" },
  notice: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14 },
  chatBanner: { flexDirection: "row", alignItems: "center", borderRadius: 16, borderWidth: 2, ...shadow },
  chatBannerMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 10, paddingLeft: 14 },
  chatBannerText: { fontSize: 17, lineHeight: 23, fontFamily: "Inter_600SemiBold" },
  chatBannerHint: { fontSize: 13, fontFamily: "Inter_500Medium", marginTop: 2 },
  chatBannerClose: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  noticeText: { flex: 1, fontSize: 15, fontFamily: "Inter_500Medium" },
  noticeTextDark: { flex: 1, fontSize: 16, fontFamily: "Inter_600SemiBold", color: palette.dark.warningForeground },
  bottomWrap: { position: "absolute", left: 0, right: 0, bottom: 0, gap: 12 },
  aboveBar: { flexDirection: "row", alignItems: "flex-end", gap: 12, marginHorizontal: 16 },
  chipSlot: { flex: 1 },
  card: { marginHorizontal: 12, padding: 14, borderRadius: 18, borderWidth: 1, gap: 12, ...shadow },
  nudgeTitle: { fontSize: 22, fontFamily: "Inter_700Bold" },
  roundBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    ...shadow,
  },
  roundBtnInline: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  bottomBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    rowGap: 10,
    columnGap: 8,
    paddingHorizontal: 14,
    paddingTop: 14,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    ...shadow,
  },
  left: { flexGrow: 1, flexShrink: 1 },
  barButtons: { flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" },
  remaining: { fontSize: 20, lineHeight: 26, fontFamily: "Inter_700Bold" },
  eta: { fontSize: 14, fontFamily: "Inter_500Medium", marginTop: 2 },
  tripBtn: {
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: 12,
    borderRadius: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  tripBtnText: { fontSize: 16, fontFamily: "Inter_700Bold" },
  destPin: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  driverPin: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
  },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: 24 },
  tipSheet: { borderRadius: 22, padding: 22, gap: 14, alignItems: "flex-start" },
  tipTitle: { fontSize: 22, fontFamily: "Inter_700Bold" },
  tipBody: { fontSize: 17, lineHeight: 25, fontFamily: "Inter_500Medium" },
});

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
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeepAwake } from "expo-keep-awake";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetProfileQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  useGetProfile,
  getMyNavigationRoute,
  useArriveTrip,
  useCompleteTrip,
  useGetTrip,
  type NavigationRoute,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import palette from "@/constants/colors";
import { useSessionData } from "@/hooks/useSessionData";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/Button";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { MapStatusBar } from "@/components/MapStatusBar";
import { MapRoadLine } from "@/components/RouteMap";
import { SosButton } from "@/components/SosButton";
import { APP_VARIANT } from "@/lib/app-variant";
import { useIsOffline } from "@/lib/network";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { cancelledTripNotice } from "@/lib/cancel-reasons";
import { fareConfirmPollMs } from "@/lib/offer-view";
import { fareWaiting } from "@/lib/old-server";
import { FARE_DECLINED_MESSAGE, FARE_DECLINED_TITLE, fareDeclined, fareWaitText } from "@/lib/trip-stage";
import { openExternalNavigation } from "@/lib/external-maps";
import { setNavigationNotice } from "@/lib/location-task";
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
import {
  chatFetchedThisSession,
  useScreenVisible,
  useTripChatQuery,
  useTripChatStream,
} from "@/hooks/useTripChat";
import { claimChatSurface } from "@/lib/chat-surface";
import { CHAT_POLL_MS, CHAT_QUERY_STATUSES } from "@/lib/chat-core";
import { NAV_CHAT_BANNER_MS, arrivalNotice, chatArrivals, recordSpeedFix } from "@/lib/chat-driving";
import { classifyChatError } from "@/lib/chat-core";
import {
  INITIAL_NUDGE_STATE,
  INITIAL_REROUTE_STATE,
  INITIAL_VOICE_STATE,
  NAV_FIX_MAX_AGE_MS,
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
const WAITING_GPS_RETRY_MS = 5_000;
const ERROR_RETRY_MS = 10_000;

type RouteStatus = "idle" | "loading" | "unavailable" | "waiting_gps" | "rate_limited" | "error";

interface ActiveRoute {
  route: NavigationRoute;
  prepared: PreparedRoute;
  /** Unique per fetched route; voice prompts are tracked per key. */
  key: string;
}

const PLACE: Record<NavLeg, string> = { to_pickup: "pickup", to_dropoff: "drop-off" };

/**
 * In-app turn-by-turn navigation for the Trike Driver app (Part 25).
 *
 * The route for the leg (pickup while accepted, drop-off while in progress)
 * is fetched once from our OSRM proxy and kept, so guidance continues in
 * dead zones; it is fetched again only on a leg change or a reroute. The trip
 * status always comes from data fetched this session (rule 16). Nothing here
 * changes the trip on its own (rule 13): the arrival nudges show a button the
 * driver must tap.
 */
export default function NavigateScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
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
  const sessionTrip = useSessionData(tripQuery, enabled)?.trip;
  const status = sessionTrip?.status;
  const waitingFare = fareWaiting(sessionTrip);
  const phase = navigationPhase(status, waitingFare);
  const desiredLeg: NavLeg | null = phase.kind === "navigate" ? phase.leg : null;
  const desiredLegRef = useRef(desiredLeg);
  desiredLegRef.current = desiredLeg;

  // ── Leaving the screen ────────────────────────────────────────────────────
  const exited = useRef(false);
  const exitScreen = useCallback(() => {
    if (exited.current) return;
    exited.current = true;
    void forgetActiveNavigation(tripId);
    if (router.canGoBack()) router.back();
    else router.replace(`/trip/${tripId}` as never);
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
    if (phase.kind === "close") exitScreen();
    if (phase.kind === "cancelled" && sessionTrip && !cancelShown.current) {
      cancelShown.current = true;
      stopNavigationSpeech();
      if (fareDeclined(sessionTrip)) {
        exited.current = true;
        void forgetActiveNavigation(tripId);
        queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
        Alert.alert(FARE_DECLINED_TITLE, FARE_DECLINED_MESSAGE);
        router.dismissTo("/");
        return;
      }
      Alert.alert("Trip cancelled", cancelledTripNotice(sessionTrip) ?? "This trip was cancelled.", [
        { text: "OK", onPress: exitScreen },
      ]);
    }
  }, [phase.kind, sessionTrip, exitScreen, queryClient, router, tripId]);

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
  const [tipVisible, setTipVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void AsyncStorage.getItem(TIP_SEEN_KEY)
      .then((v) => {
        if (live && v !== "1") setTipVisible(true);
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
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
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
  const [offRoute, setOffRoute] = useState({ offRoute: false, waitingForSignal: false });
  const routeCounter = useRef(0);
  const inFlight = useRef(false);
  const [retryTick, setRetryTick] = useState(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unavailableLeg = useRef<NavLeg | null>(null);
  // Consecutive failed fetches for a leg (review I1): the third while online
  // offers Google Maps, like the coded 503.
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
    inFlight.current = true;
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
      return step.offerFallback;
    };
    try {
      const route = await getMyNavigationRoute({
        tripId,
        ...(origin ? { fromLat: origin.lat, fromLon: origin.lon } : {}),
      });
      if (!mountedRef.current) return false;
      if (route.leg !== desiredLegRef.current) {
        // The trip moved on while this was in flight: fetch the new leg.
        legChanged = true;
        return false;
      }
      routeCounter.current += 1;
      applied = true;
      countFailure("success");
      unavailableLeg.current = null;
      progressRef.current = null;
      setProgress(null);
      setActive({ route, prepared: prepareRoute(route), key: `${route.leg}:${routeCounter.current}` });
      setRouteStatus("idle");
      return true;
    } catch (e) {
      if (!mountedRef.current) return false;
      const failure = classifyRouteError(e);
      if (countFailure(failure.kind)) {
        // The coded 503, or the third failure in a row while online: offer
        // Google Maps; any current route stays on screen. No automatic leg
        // retry: the driver picks Google Maps or Try again.
        unavailableLeg.current = leg;
        setRouteStatus("unavailable");
        return false;
      }
      switch (failure.kind) {
        case "rate_limited":
          // Keep the current route and retry later; never Google Maps. A
          // reroute leaves the status (and any fallback card) as it is.
          if (reason === "leg") {
            setRouteStatus("rate_limited");
            scheduleRetry(failure.retryAfterMs);
          }
          break;
        case "waiting_gps":
          setRouteStatus("waiting_gps");
          if (reason === "leg") scheduleRetry(WAITING_GPS_RETRY_MS);
          break;
        case "not_navigable":
        case "not_found":
          queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
          exitScreen();
          break;
        default:
          if (reason === "leg") {
            setRouteStatus("error");
            scheduleRetry(ERROR_RETRY_MS);
          }
      }
      return false;
    } finally {
      inFlight.current = false;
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
      setOffRoute({ offRoute: false, waitingForSignal: false });
    }
    if (!desiredLeg || activeLeg === desiredLeg) return;
    if (offline) return; // retried when signal returns (offline is a dependency)
    if (unavailableLeg.current === desiredLeg) return; // the driver chooses: Google Maps or Try again
    void fetchRouteRef.current("leg");
  }, [desiredLeg, activeLeg, offline, retryTick]);

  const retryNow = () => {
    unavailableLeg.current = null;
    failures.current = { leg: null, count: 0 };
    setRouteStatus("idle");
    setRetryTick((t) => t + 1);
  };

  // ── Progress, reroute and voice on every fix ──────────────────────────────
  const voiceRef = useRef(INITIAL_VOICE_STATE);
  const voiceSettingsRef = useRef(voice);
  voiceSettingsRef.current = voice;
  const say = (text: string) => {
    const v = voiceSettingsRef.current;
    // Voice pauses while the app is in the background (an OS limit).
    if (!NAV_VOICE_ENGINE_AVAILABLE || v.muted || !text || AppState.currentState !== "active") return;
    speakNavigation(text, v.language);
  };
  const sayRef = useRef(say);
  sayRef.current = say;

  // ── Passenger messages (Part 26): a short banner, spoken when voice is on ─
  // The chat is read while this screen is visible: the live stream (which
  // also tells the server not to push, so no system banner covers the map)
  // plus the 15 s safety-net poll. Only messages that arrive while the screen
  // is open show; history and a burst after a reconnect never storm.
  const screenVisible = useScreenVisible();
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

  const [chatBanner, setChatBanner] = useState<{ text: string; key: number } | null>(null);
  const chatPointer = useRef<number | null>(null);
  useEffect(() => {
    if (!chatLatched || !chatSnapshot) return;
    const r = chatArrivals(chatPointer.current, chatSnapshot.messages);
    chatPointer.current = r.pointer;
    // Off screen (the chat screen is on top, or the app is in the
    // background): the pointer still moves, so nothing replays later.
    const notice = screenVisible ? arrivalNotice(r.arrivals) : null;
    if (!notice) return;
    setChatBanner({ text: notice.banner, key: r.pointer });
    AccessibilityInfo.announceForAccessibilityWithOptions(notice.announcement, { queue: true });
    // Spoken only when voice guidance is on (an engine exists and it is not
    // muted). The chat text is English, so it is spoken with the English voice.
    const v = voiceSettingsRef.current;
    if (notice.speech && NAV_VOICE_ENGINE_AVAILABLE && !v.muted && AppState.currentState === "active") {
      // Queued behind any direction being spoken, not cutting it off.
      speakNavigation(notice.speech, "en", { queue: true });
    }
  }, [chatLatched, chatSnapshot?.messages, screenVisible]);
  useEffect(() => {
    if (!chatBanner) return;
    const t = setTimeout(() => setChatBanner(null), NAV_CHAT_BANNER_MS);
    return () => clearTimeout(t);
  }, [chatBanner]);
  const chatOpenedAt = useRef(0);
  const openChat = () => {
    const now = Date.now();
    if (now - chatOpenedAt.current < 1500) return; // one push per tap (rule 7)
    chatOpenedAt.current = now;
    setChatBanner(null);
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
    setOffRoute((prev) =>
      prev.offRoute === r.offRoute && prev.waitingForSignal === r.waitingForSignal
        ? prev
        : { offRoute: r.offRoute, waitingForSignal: r.waitingForSignal },
    );
    if (r.reroute) {
      void fetchRouteRef.current("reroute").then((newRoute) => {
        rerouteRef.current = rerouteFinished(rerouteRef.current, { newRoute });
        if (newRoute) setOffRoute({ offRoute: false, waitingForSignal: false });
      });
    }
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
  const arriveTrip = useArriveTrip();
  const completeTrip = useCompleteTrip();
  const actionInFlight = useRef(false);
  const invalidateTrip = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
  };
  const onMarkArrived = () => {
    // Rule 16: only for a trip fetched this session as accepted.
    if (phase.kind !== "navigate" || status !== "accepted" || actionInFlight.current || arriveTrip.isPending) return;
    actionInFlight.current = true;
    arriveTrip.mutate(
      { id: tripId },
      {
        onSuccess: invalidateTrip,
        onError: (e: unknown) => {
          invalidateTrip();
          Alert.alert("Could not confirm arrival", offlineAwareErrorMessage(e, "Try again."));
        },
        onSettled: () => {
          actionInFlight.current = false;
        },
      },
    );
  };
  const onCompleteTrip = () => {
    if (status !== "in_progress" || actionInFlight.current || completeTrip.isPending) return;
    Alert.alert("Complete trip?", "Confirm the passenger has been dropped off.", [
      { text: "Not yet", style: "cancel" },
      {
        text: "Complete",
        onPress: () => {
          if (actionInFlight.current) return;
          actionInFlight.current = true;
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
          completeTrip.mutate(
            { id: tripId },
            {
              onSuccess: () => {
                invalidateTrip();
                // The trip screen shows the completion and the rating.
                exitScreen();
              },
              onError: (e: unknown) => {
                invalidateTrip();
                Alert.alert("Could not complete", offlineAwareErrorMessage(e, "Could not complete the trip."));
              },
              onSettled: () => {
                actionInFlight.current = false;
              },
            },
          );
        },
      },
    ]);
  };

  // ── Map camera: heading-up, following the driver ──────────────────────────
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [following, setFollowing] = useState(true);
  const headingRef = useRef(0);
  const goodFix = isGoodFix(fix, Date.now()) ? fix : null;
  const onRoute = progress !== null && !offRoute.offRoute && active !== null;
  const cameraCenter = onRoute && progress ? progress.snapped : goodFix ?? fix;
  useEffect(() => {
    if (!following || !mapReady || !mapRef.current || !cameraCenter) return;
    let heading = headingRef.current;
    const routeHeading = onRoute && active && progress ? routeBearingAt(active.prepared, progress.alongM) : null;
    if (routeHeading !== null) heading = routeHeading;
    else if (fix?.headingDeg != null && fix.headingDeg >= 0 && (fix.speedMps ?? 0) > 1) heading = fix.headingDeg;
    headingRef.current = heading;
    mapRef.current.animateCamera(
      {
        center: { latitude: cameraCenter.lat, longitude: cameraCenter.lon },
        heading,
        pitch: 0,
        zoom: NAV_ZOOM,
      },
      { duration: 800 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraCenter?.lat, cameraCenter?.lon, following, mapReady]);
  const recenter = () => setFollowing(true);

  const routeLine = useMemo(
    () => (active ? active.prepared.points.map((p) => ({ latitude: p.lat, longitude: p.lon })) : []),
    [active],
  );

  // ── What the banner says ──────────────────────────────────────────────────
  const destination =
    sessionTrip && desiredLeg
      ? desiredLeg === "to_pickup"
        ? { lat: sessionTrip.pickupLat, lon: sessionTrip.pickupLon }
        : { lat: sessionTrip.dropoffLat, lon: sessionTrip.dropoffLon }
      : null;
  const steps = active?.route.steps ?? [];
  const nextStep = progress?.stepIndex != null ? steps[progress.stepIndex] ?? null : null;
  const placeName = desiredLeg ? PLACE[desiredLeg] : "destination";
  const etaS = active && progress ? remainingSeconds(active.route, progress.remainingM) : null;
  const etaClock =
    etaS !== null
      ? new Date(Date.now() + etaS * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : null;
  const straightLine = fix && destination ? directionTo(fix, destination) : null;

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
    bannerText = "Waiting for a precise GPS fix…";
  } else if (routeStatus === "waiting_gps") {
    bannerIcon = "crosshair";
    bannerText = "Waiting for GPS…";
  } else if (offline) {
    bannerIcon = "wifi-off";
    bannerText = "No signal. The route loads when it's back.";
  } else if (routeStatus === "rate_limited") {
    bannerIcon = "clock";
    bannerText = "Getting the route — retrying shortly…";
  } else if (routeStatus === "error") {
    bannerIcon = "alert-circle";
    bannerText = "Couldn't get the route. Retrying…";
  } else if (routeStatus === "unavailable") {
    bannerIcon = "alert-circle";
    bannerText = "Navigation unavailable.";
  } else {
    bannerIcon = "loader";
    bannerText = desiredLeg ? `Getting the route to the ${placeName}…` : "Loading trip…";
  }
  const weakGps = !!fix && !goodFix && !gpsDenied;

  const openGoogleMaps = () => {
    if (!destination) return;
    openExternalNavigation(destination.lat, destination.lon, desiredLeg === "to_dropoff" ? "Drop-off" : "Pickup");
  };

  const goToTrip = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/trip/${tripId}` as never);
  };

  const destPin = desiredLeg === "to_dropoff" ? mapStyle.dropoffPin : mapStyle.pickupPin;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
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
        showsMyLocationButton={false}
        showsCompass={false}
        toolbarEnabled={false}
        pitchEnabled={false}
      >
        <MapRoadLine coordinates={routeLine} />
        {destination && (
          <Marker
            coordinate={{ latitude: destination.lat, longitude: destination.lon }}
            title={desiredLeg === "to_dropoff" ? "Drop-off" : "Pickup"}
            anchor={{ x: 0.5, y: 0.5 }}
          >
            <View style={[styles.destPin, { backgroundColor: destPin.background }]}>
              <Feather name={desiredLeg === "to_dropoff" ? "map-pin" : "user"} size={16} color={destPin.icon} />
            </View>
          </Marker>
        )}
        {fix && (
          <Marker
            coordinate={{ latitude: fix.lat, longitude: fix.lon }}
            anchor={{ x: 0.5, y: 0.5 }}
            flat
            rotation={headingRef.current}
            title="You"
          >
            <View
              style={[
                styles.driverPin,
                { backgroundColor: mapStyle.vehiclePin.background, borderColor: mapStyle.vehiclePin.edge },
              ]}
            >
              <Feather name="navigation-2" size={18} color={mapStyle.vehiclePin.icon} />
            </View>
          </Marker>
        )}
      </MapView>

      {/* Top banner: maneuver, distance to it, instruction. */}
      <View style={[styles.topWrap, { top: insets.top + 8 }]} pointerEvents="box-none">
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

        {chatBanner && (
          <View style={[styles.chatBanner, { backgroundColor: colors.card, borderColor: colors.primary }]}>
            <Pressable
              key={chatBanner.key}
              onPress={openChat}
              accessibilityRole="button"
              accessibilityLabel={`${chatBanner.text}. Open chat`}
              style={styles.chatBannerMain}
            >
              <Feather name="message-circle" size={24} color={colors.primaryStrong} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.chatBannerText, { color: colors.foreground }]} numberOfLines={2}>
                  {chatBanner.text}
                </Text>
                <Text style={[styles.chatBannerHint, { color: colors.primaryStrong }]}>Tap to open chat</Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => setChatBanner(null)}
              accessibilityRole="button"
              accessibilityLabel="Dismiss message"
              style={styles.chatBannerClose}
            >
              <Feather name="x" size={20} color={colors.mutedForeground} />
            </Pressable>
          </View>
        )}

        {offRoute.offRoute && (
          <View style={[styles.notice, { backgroundColor: colors.warning }]} accessibilityLiveRegion="polite">
            <Feather name="alert-triangle" size={18} color={colors.warningForeground} />
            <Text style={styles.noticeTextDark}>
              {offRoute.waitingForSignal
                ? `Off route — reconnect to reroute${
                    straightLine
                      ? `. ${formatDistance(straightLine.distanceM)} ${straightLine.compass} to the ${placeName}`
                      : ""
                  }`
                : "Off route — finding a new route…"}
            </Text>
          </View>
        )}
        {weakGps && !offRoute.offRoute && (
          <View style={[styles.notice, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <Feather name="crosshair" size={16} color={colors.mutedForeground} />
            <Text style={[styles.noticeText, { color: colors.mutedForeground }]}>Weak GPS signal</Text>
          </View>
        )}

        {routeStatus === "unavailable" && destination && (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>
              Navigation unavailable. Open Google Maps instead?
            </Text>
            <View style={styles.row}>
              <Button
                title="Open Google Maps"
                onPress={openGoogleMaps}
                accessibilityHint={`Opens Google Maps with directions to the ${placeName}`}
                icon={<Feather name="external-link" size={17} color={colors.accentForeground} />}
                style={{ flex: 1 }}
                wrap
              />
              <Button title="Try again" variant="outline" onPress={retryNow} style={{ flex: 1 }} wrap />
            </View>
          </View>
        )}

        {showNudge && (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.accent }]}>
            <Text accessibilityRole="header" style={[styles.nudgeTitle, { color: colors.foreground }]}>
              {nudgeText(nudge!, "en")}
            </Text>
            {nudge === "pickup" ? (
              <Button
                title="I've arrived at pickup"
                size="lg"
                onPress={onMarkArrived}
                loading={arriveTrip.isPending}
                disabled={status !== "accepted"}
                accessibilityHint="Tells the passenger you have arrived at the pickup"
              />
            ) : (
              <Button
                title="Complete trip"
                size="lg"
                onPress={onCompleteTrip}
                loading={completeTrip.isPending}
                disabled={status !== "in_progress"}
                accessibilityHint="Asks you to confirm the passenger has been dropped off"
              />
            )}
          </View>
        )}
      </View>

      {!following && (
        <Pressable
          onPress={recenter}
          accessibilityRole="button"
          accessibilityLabel="Recenter the map on your vehicle"
          style={[styles.roundBtn, { backgroundColor: colors.card, bottom: insets.bottom + 108 }]}
        >
          <Feather name="crosshair" size={24} color={colors.primaryStrong} />
        </Pressable>
      )}

      {/* Task 41 (I1): bottom left, on the recenter button's row (above the
          bottom bar), with the right side kept clear for that 52 pt button.
          The maneuver card at the top stays uncovered. Nothing unless
          location is off during active work. */}
      <View
        pointerEvents="box-none"
        style={{ position: "absolute", left: 16, right: 16 + 52 + 12, bottom: insets.bottom + 108 }}
      >
        <LocationSettingsChip />
      </View>

      {/* Bottom bar: remaining distance and ETA, mute, back to the trip. */}
      <View
        style={[
          styles.bottomBar,
          { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: insets.bottom + 12 },
        ]}
      >
        <View
          style={{ flex: 1 }}
          accessible
          accessibilityLabel={
            progress && etaS !== null
              ? `${formatDistance(progress.remainingM)} to the ${placeName}, about ${Math.max(1, Math.round(etaS / 60))} minutes, arriving ${etaClock}`
              : `Route to the ${placeName}`
          }
        >
          <Text style={[styles.remaining, { color: colors.foreground }]}>
            {progress ? formatDistance(progress.remainingM) : "--"}
            {etaS !== null ? ` · ${Math.max(1, Math.round(etaS / 60))} min` : ""}
          </Text>
          <Text style={[styles.eta, { color: colors.mutedForeground }]}>
            {etaClock ? `Arrive ${etaClock} at the ${placeName}` : `To the ${placeName}`}
          </Text>
        </View>
        {/* Task 44: hold-to-send SOS, in the bottom bar (clear of the
            maneuver card, the recenter button and the settings chip). */}
        <SosButton />
        {NAV_VOICE_ENGINE_AVAILABLE && (
          <Pressable
            onPress={() => voice.setMuted(!voice.muted)}
            accessibilityRole="switch"
            accessibilityState={{ checked: !voice.muted }}
            accessibilityLabel={voice.muted ? "Voice guidance off. Tap to turn on" : "Voice guidance on. Tap to mute"}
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

      <Modal visible={tipVisible} transparent animationType="fade" onRequestClose={dismissTip}>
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
  card: { padding: 14, borderRadius: 18, borderWidth: 1, gap: 12, ...shadow },
  cardTitle: { fontSize: 17, lineHeight: 23, fontFamily: "Inter_600SemiBold" },
  nudgeTitle: { fontSize: 22, fontFamily: "Inter_700Bold" },
  row: { flexDirection: "row", gap: 10 },
  roundBtn: {
    position: "absolute",
    right: 16,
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
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 14,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    ...shadow,
  },
  remaining: { fontSize: 24, fontFamily: "Inter_700Bold" },
  eta: { fontSize: 14, fontFamily: "Inter_500Medium", marginTop: 2 },
  tripBtn: {
    minHeight: 48,
    minWidth: 88,
    paddingHorizontal: 16,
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

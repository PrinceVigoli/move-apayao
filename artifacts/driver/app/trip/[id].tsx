import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  Pressable,
  Linking,
  TextInput,
  Vibration,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import { useColors } from "@/hooks/useColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { StateView } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { font, minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { MapStatusBar } from "@/components/MapStatusBar";
import { RideOfferPanel } from "@/components/RideOfferPanel";
import { offerTripsQueryKey } from "@/components/RideOfferWatcher";
import { RouteMap } from "@/components/RouteMap";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { SosButton } from "@/components/SosButton";
import { PassengerMessages } from "@/components/trip/PassengerMessages";
import { PickupCodeSheet } from "@/components/trip/PickupCodeSheet";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import {
  cancelTrip as postCancelTrip,
  useGetTrip,
  useGetTripPassengerPhoto,
  useAcceptTrip,
  useDeclineTrip,
  useStartTrip,
  useRateTrip,
  useCancelTrip,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getGetMyTerminalQueueQueryKey,
  getGetProfileQueryKey,
  useGetProfile,
  type CancelTripResponse,
  type DeclineTripBodyReason,
  type DriverCancelReason,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { newWorkBlockedMessage } from "@/lib/driver-gates";
import * as Haptics from "expo-haptics";
import { cleanAddress } from "@/lib/clean-address";
import { driverGreeting } from "@/lib/greeting";
import { fareConfirmPollMs, offerTiles, tripPanelTexts } from "@/lib/offer-view";
import { startOfferRing, stopOfferRing } from "@/lib/offer-ring";
import { isDeviceOffline, offlineAwareErrorMessage } from "@/lib/offline-errors";
import { fareWaiting, startBody, startRefusal, type StartRefusal } from "@/lib/old-server";
import { NUDGE_RADIUS_M, breakAtDot } from "@/lib/navigation";
import { useIsOffline } from "@/lib/network";
import {
  FARE_DECLINED_MESSAGE,
  FARE_DECLINED_TITLE,
  alreadyRated,
  fareDeclined,
  fareWaitText,
  rereadAfterStart,
  sendTripStep,
  startFailure,
  tripMainAction,
  tripSecondAction,
} from "@/lib/trip-stage";
import { keepTripStep } from "@/lib/trip-step-cache";
import { ANSWER_TIMEOUT_MS, withinTime } from "@/lib/within-time";
import { FinishTripSheet } from "@/components/FinishTripSheet";
import { useArriveStep } from "@/hooks/useArriveStep";
import { useFinishTrip } from "@/hooks/useFinishTrip";
import { useNoteTripLoaded } from "@/hooks/useNoteTripLoaded";
import { usePageInFront } from "@/hooks/usePageInFront";
import { useSessionData } from "@/hooks/useSessionData";
import { useOfferSecondsLeft } from "@/hooks/useOfferSecondsLeft";
import { useRideRequest } from "@/hooks/useRideRequest";
import { uuidV4 } from "@/lib/trike-home";
import {
  OFFER_ENDED_MESSAGE,
  OFFER_ENDED_TITLE,
  OFFER_VIBRATION_PATTERN,
  claimTripScreen,
  isOfferGoneError,
  offerClock,
  offerEnded,
  overTripPollMs,
  retryTripRead,
  tripReadFailure,
} from "@/lib/ride-offer";
import { answerInList } from "@/lib/open-rides";
import { requestPanelLimit } from "@/lib/request-panel";
import { newerReadError } from "@/lib/ride-request";
import { passengerMessages } from "@/lib/passenger-messages";
import { passengerPhotoQuery } from "@/lib/passenger-photo";
import { canRatePassenger } from "@/lib/passenger-rating";
import { APP_VARIANT } from "@/lib/app-variant";
import { homeMapPadding } from "@/lib/home-layout";
import { TRIP_MAP_SHARE, panelOverMap, tripPanelHeight, tripPanelLimit } from "@/lib/map-region";
import { vehicleIconName } from "@/lib/vehicle-icon";
import { openExternalNavigation } from "@/lib/external-maps";
import { wasNavigationUsed } from "@/lib/navigation-resume";
import { useScreenVisible, useTripChatQuery } from "@/hooks/useTripChat";
import { CHAT_ACTIVE_STATUSES, CHAT_POLL_MS, CHAT_QUERY_STATUSES, chatEntryVisible, unreadCount } from "@/lib/chat-core";
import {
  CANCEL_DETAILS_MAX,
  DRIVER_CANCEL_REASONS,
  cancelKeyAfter,
  cancelTakesDriverOffline,
  cancelledTripNotice,
  classifyCancelError,
  driverCanCancel,
  driverCancelBody,
  driverCancelReady,
  distanceMeters,
  driverOfflineAlert,
  noShowDisplay,
  noShowDistanceHint,
} from "@/lib/cancel-reasons";

// The C-trike app navigates in-app only. The LGU build keeps the small arrows
// that open the phone's map app.
const IN_APP_NAVIGATION = APP_VARIANT === "trike";
// Part 26: driver-passenger chat is for trike trips only.
const CHAT_TRIP_CHAT = APP_VARIANT === "trike";

/** The back button and SOS over the top of the map, below the status bar. */
const TOP_CONTROLS = 64;

/** Time for the next ride request to open over this page, more than a slow phone needs. */
const NEXT_REQUEST_MS = 3_000;

/** Where a part of the panel ends, in the panel's scroll. */
const bottomOf = (e: LayoutChangeEvent) => e.nativeEvent.layout.y + e.nativeEvent.layout.height;

const PASSENGER_RATING_TAGS = ["Ready at pickup", "Polite", "Clear directions", "Late pickup", "Unsafe behavior"];

export default function DriverTripScreen() {
  const { id, rate } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const queryClient = useQueryClient();
  const { location, applyServerOffline } = useDriverStatus();
  const gate = useDriverGate();
  const offline = useIsOffline();
  const inFront = usePageInFront();
  const [leaving, setLeaving] = useState<"back" | "home" | null>(null);

  // D10: an offer that ends on screen (the countdown reaches 0, or the
  // server let it go) closes with a plain message and goes back to Home,
  // instead of leaving an Accept button that can only fail.
  const [wasOffer, setWasOffer] = useState(false);
  const tripQuery = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled: !!tripId,
      retry: retryTripRead,
      // Poll while the trip is live so a passenger cancelling mid-ride shows
      // up on the driver's screen within seconds.
      refetchInterval: (query) => {
        if (leaving) return false;
        const live = query.state.data?.trip;
        // An offer can be on screen from the list alone, before this answer is there.
        const status = live?.status ?? (wasOffer ? "matched" : undefined);
        return ["matched", "accepted", "arrived", "in_progress"].includes(status ?? "")
          ? fareConfirmPollMs(live)
          : overTripPollMs(query.state);
      },
    },
  });
  const { data, isLoading, isError } = tripQuery;
  const sessionTrip = useSessionData(tripQuery, !!tripId)?.trip;
  useNoteTripLoaded(tripId, sessionTrip);
  // The server's seconds left count from its answer (lib/ride-offer.ts OfferClock).
  const request = useRideRequest(tripId, { trip: data?.trip, answeredAt: tripQuery.dataUpdatedAt });
  const { trip, answeredAt } = request;
  // Rule 16: answer only an offer fetched this session, never a restored copy.
  // The list always is: it is not saved on the phone.
  const offerFresh = trip?.status === "matched" && (request.listed || sessionTrip?.status === "matched");

  // Leaving takes away every page on top of this one, so the next ride request
  // opens first and this page goes when the driver comes back to it.
  const nextRequest = request.next;
  useEffect(() => {
    if (!leaving || !inFront) return;
    const leave = () => {
      setLeaving(null);
      if (leaving === "home") router.dismissTo("/");
      else router.back();
    };
    if (!nextRequest) return leave();
    const timer = setTimeout(leave, NEXT_REQUEST_MS);
    return () => clearTimeout(timer);
  }, [leaving, inFront, nextRequest, router]);

  const acceptTrip = useAcceptTrip();
  const [accepting, setAccepting] = useState(false);
  const acceptInFlight = useRef(false);
  const declineInFlight = useRef(false);
  // Accepted or declined: the screen no longer treats the trip as an open offer.
  const offerAnswered = useRef(false);
  const declineTrip = useDeclineTrip();
  const startTrip = useStartTrip();
  const rateTrip = useRateTrip();
  const startInFlight = useRef(false);
  const [starting, setStarting] = useState(false);
  // Only on a server that is not updated yet (lib/old-server.ts).
  const [codeAsked, setCodeAsked] = useState(false);
  const [codeRefusal, setCodeRefusal] = useState<{ refusal: StartRefusal; error: string | null } | null>(null);
  const [rateVisible, setRateVisible] = useState(false);
  const [rating, setRating] = useState(0);
  const [ratingTags, setRatingTags] = useState<string[]>([]);
  const offerSeconds = useOfferSecondsLeft(trip, answeredAt);

  // This trip's screen is the one in front: a tapped "New ride request"
  // notification for it does not stack a second copy (focus, not app state,
  // so it holds while the app is in the background).
  useFocusEffect(
    useCallback(() => {
      if (!tripId) return;
      return claimTripScreen(tripId);
    }, [tripId]),
  );

  // The panel lies over the lower part of the map, more with a long offer.
  const [pageHeight, setPageHeight] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  // What the height of a running trip's panel follows (tripPanelHeight).
  const [footHeight, setFootHeight] = useState(0);
  const [passengerEnd, setPassengerEnd] = useState(0);
  const [placesEnd, setPlacesEnd] = useState(0);
  const { fontScale, height: windowHeight } = useWindowDimensions();
  // A driver who scrolled down to a button sees the top of the next stage.
  const panelScroll = useRef<ScrollView>(null);
  useEffect(() => {
    panelScroll.current?.scrollTo({ y: 0, animated: false });
  }, [trip?.status]);
  useEffect(() => {
    if (offerFresh) setWasOffer(true);
  }, [offerFresh]);
  // For an answer to Accept or Decline that comes late.
  const around = useRef({ front: false, next: false });
  useEffect(() => {
    around.current = { front: inFront, next: nextRequest };
  }, [inFront, nextRequest]);
  const offerClosed = useRef(false);
  /** `quiet`: the driver already said no, so there is nothing to tell. */
  const closeEndedOffer = ({ quiet = false } = {}) => {
    if (offerClosed.current) return;
    offerClosed.current = true;
    // The next request buzzes by itself, and nothing may cover it.
    const { front, next } = around.current;
    if (front) Vibration.cancel();
    void stopOfferRing(tripId);
    answerInList(queryClient, offerTripsQueryKey(), tripId);
    invalidate();
    if (!quiet && front && !next) Alert.alert(OFFER_ENDED_TITLE, OFFER_ENDED_MESSAGE);
    setLeaving("home");
  };
  const readErrorStatus = newerReadError(tripQuery, answeredAt);
  // For an answer to Accept that comes after the end.
  const requestGone = useRef(false);
  useEffect(() => {
    requestGone.current = request.gone;
    // The ride is taken, also when the answer to Accept was lost: a cancel from
    // here on is not an ended offer.
    if (["accepted", "arrived", "in_progress"].includes(trip?.status ?? "")) offerAnswered.current = true;
    // An accept in flight or an answered offer has not ended, even while the
    // trip read before it still says "matched".
    if (acceptInFlight.current || offerAnswered.current) return;
    const ended = offerEnded({
      wasOffer,
      status: trip?.status,
      // Read now, not from the ticking state, so a first frame never ends it.
      secondsLeft: trip ? offerClock.secondsLeft(trip, Date.now(), answeredAt) : 0,
      readErrorStatus,
    });
    // A decline on weak signal can take long: do not wait for it on a dead offer.
    if (ended || request.gone) closeEndedOffer({ quiet: declineInFlight.current });
    // closeEndedOffer is one-shot through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wasOffer, trip?.status, trip?.offerExpiresAt, offerSeconds, readErrorStatus, request.gone]);

  // Part 23 driver cancel (accepted or arrived) and the no-show flow.
  const cancelTrip = useCancelTrip({
    mutation: { mutationFn: ({ id, data }) => withinTime(postCancelTrip(id, data), ANSWER_TIMEOUT_MS) },
  });
  const [cancelVisible, setCancelVisible] = useState(false);
  const [noShowVisible, setNoShowVisible] = useState(false);
  const [cancelReason, setCancelReason] = useState<DriverCancelReason | null>(null);
  const [cancelDetails, setCancelDetails] = useState("");
  // Rule 6: made when the driver confirms, kept until the cancel succeeds.
  const cancelKey = useRef<string | null>(null);
  // Rule 7: one cancel in flight.
  const cancelInFlight = useRef(false);
  // Local time the server last said the no-show opens (a 409 NO_SHOW_WAIT).
  const [serverNoShowAt, setServerNoShowAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const sessionStatus = sessionTrip?.status;
  // Local time this session first saw the trip arrived: bounds a slow
  // device clock's delay of the no-show countdown (review M1).
  const [arrivedSeenAt, setArrivedSeenAt] = useState<number | null>(null);
  useEffect(() => {
    if (sessionStatus !== "arrived") return;
    setArrivedSeenAt((seen) => seen ?? Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sessionStatus]);
  // Rule 16: the cancel follows the trip as fetched this session.
  const canCancel = driverCanCancel(sessionStatus);
  const noShow = noShowDisplay(
    sessionTrip ?? { status: "" },
    nowMs,
    serverNoShowAt,
    arrivedSeenAt,
  );
  // Review I1: a vehicle_problem / driver_emergency cancel whose answer was
  // lost or is still awaited is read back from the refetched trip. One-shot
  // per screen, so the offline step and its alert run once.
  const cancelOutcomeUnknown = useRef(false);
  const offlineReflected = useRef(false);
  const noShowFarHint = trip
    ? noShowDistanceHint(location, { lat: trip.pickupLat, lon: trip.pickupLon })
    : null;
  const cancelReady = driverCancelReady(sessionStatus, cancelReason, cancelDetails, noShow);
  const cancelPending = cancelTrip.isPending;

  // Part 26 trip chat (Trike only). The chat is read here for the button
  // and its unread badge, every 15 s while the trip is live (a push in the
  // foreground refreshes it too). Rule 16: from the trip as fetched this
  // session, and only when that trip is this driver's (review m2; the
  // server refuses another driver's chat anyway).
  const profileQuery = useGetProfile({ query: { queryKey: getGetProfileQueryKey(), enabled: CHAT_TRIP_CHAT } });
  const myId = useSessionData(profileQuery, CHAT_TRIP_CHAT)?.user.id ?? null;
  const myTrip = !!myId && !!sessionTrip?.driverId && sessionTrip.driverId === myId;
  const passengerPhoto = useGetTripPassengerPhoto(tripId, {
    query: passengerPhotoQuery(tripId, sessionStatus),
  }).data?.avatarUrl;
  const chatStatus =
    CHAT_TRIP_CHAT && myTrip && sessionStatus && CHAT_QUERY_STATUSES.includes(sessionStatus) ? sessionStatus : null;
  // Paused under the chat or navigation screen and in the background (they
  // read the chat themselves): review m5.
  const screenVisible = useScreenVisible();

  // D1: the phone rings and buzzes while a fresh offer is on screen, and stops
  // when the screen closes or is covered, the app goes to the background, or the
  // offer ends.
  // Answered, and the server has not confirmed it yet: coming back to the
  // screen does not buzz or ring again.
  const answered = () => offerAnswered.current || acceptInFlight.current || declineInFlight.current;
  const buzzing = offerFresh && offerSeconds > 0 && screenVisible;
  useEffect(() => {
    if (!buzzing || answered()) return;
    Vibration.vibrate([...OFFER_VIBRATION_PATTERN], true);
    return () => Vibration.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buzzing]);
  useEffect(() => {
    if (!buzzing || !trip || answered()) return;
    void startOfferRing(trip);
    return () => void stopOfferRing(tripId);
    // The offer rings once; a new read of the same trip changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buzzing, tripId]);

  // The passenger did not take the new fare: say so and go Home. Only by the
  // screen in front (the navigation screen tells it itself), and not for a
  // trip opened later from the list.
  const wasLive = useRef(false);
  useEffect(() => {
    if (offerAnswered.current || sessionStatus === "accepted" || sessionStatus === "arrived") wasLive.current = true;
    if (!screenVisible || !wasLive.current || !fareDeclined(sessionTrip)) return;
    wasLive.current = false;
    invalidate();
    Alert.alert(FARE_DECLINED_TITLE, FARE_DECLINED_MESSAGE);
    router.dismissTo("/");
    // One-shot through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionTrip, sessionStatus, screenVisible]);

  const chatQuery = useTripChatQuery(tripId, {
    enabled: chatStatus !== null,
    refetchInterval:
      screenVisible && chatStatus && CHAT_ACTIVE_STATUSES.includes(chatStatus) ? CHAT_POLL_MS : false,
  });
  const chatData = chatQuery.data;
  const chatUnread = chatData ? unreadCount(chatData.messages, chatData.myLastReadId) : 0;
  const showChat =
    chatStatus !== null &&
    chatEntryVisible({
      status: chatStatus,
      hasDriver: myTrip,
      messageCount: chatData?.messages.length ?? 0,
      chatOpen: chatData?.chatOpen ?? false,
    });
  const chatOpenedAt = useRef(0);
  const openChat = () => {
    const now = Date.now();
    if (now - chatOpenedAt.current < 1500) return; // one push per tap (rule 7)
    chatOpenedAt.current = now;
    router.push(`/trip/${tripId}/chat` as never);
  };

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
  };

  // One navigation screen per tap (rule 7): a double tap must not push two.
  const navOpenedAt = useRef(0);
  const openNavigation = () => {
    const now = Date.now();
    if (now - navOpenedAt.current < 1500) return;
    navOpenedAt.current = now;
    router.push(`/trip/${tripId}/navigate` as never);
  };

  // Home's "Rate passenger" after a ride (ratePassengerPath).
  const fromHome = rate === "1";
  const [ratingSent, setRatingSent] = useState(false);
  const canRate = canRatePassenger(sessionTrip && data) && !ratingSent;
  const rateOpened = useRef(false);
  useEffect(() => {
    if (!fromHome || !canRate || rateOpened.current) return;
    rateOpened.current = true;
    setRateVisible(true);
  }, [fromHome, canRate]);

  const openCancel = () => {
    if (!canCancel) return;
    setCancelReason(null);
    setCancelDetails("");
    setCancelVisible(true);
  };

  const closeSheets = () => {
    if (cancelInFlight.current) return;
    setCancelVisible(false);
    setNoShowVisible(false);
  };

  // vehicle_problem / driver_emergency: the server ended the shift and
  // closed any queue entry; reflect it here, once.
  const reflectServerOffline = async (answer: CancelTripResponse | null) => {
    if (offlineReflected.current) return;
    offlineReflected.current = true;
    cancelOutcomeUnknown.current = false;
    await applyServerOffline();
    queryClient.invalidateQueries({ queryKey: getGetMyTerminalQueueQueryKey() });
    const { title, message } = driverOfflineAlert(answer);
    Alert.alert(title, message);
  };

  useEffect(() => {
    if ((cancelInFlight.current || cancelOutcomeUnknown.current) && sessionTrip && cancelTakesDriverOffline(sessionTrip)) {
      void reflectServerOffline(null);
    }
    // reflectServerOffline is recreated each render; the refs make it one-shot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionTrip]);

  const onCancelled = async (res: CancelTripResponse) => {
    setCancelVisible(false);
    setNoShowVisible(false);
    invalidate();
    cancelOutcomeUnknown.current = false;
    // A replay carries no driverOffline (the server's replay body is just
    // the trip), so read it from the trip the replay returns (review I1).
    if (res.driverOffline || (res.idempotentReplay && cancelTakesDriverOffline(res.trip))) {
      await reflectServerOffline(res);
    } else if (res.idempotentReplay) {
      // Already cancelled (Task 57 m12): the server answers with the reason
      // it first recorded, which may differ from this pick.
      Alert.alert(
        "Trip already cancelled",
        cancelledTripNotice(res.trip) ?? "This trip was cancelled.",
      );
    }
    setLeaving("back");
  };

  const sendCancel = (reason: DriverCancelReason, details: string) => {
    if (cancelInFlight.current || cancelPending) return;
    cancelInFlight.current = true;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const key = (cancelKey.current ??= uuidV4());
    cancelTrip.mutate(
      { id: tripId, data: driverCancelBody(reason, details, key) },
      {
        onSuccess: (res) => {
          cancelKey.current = cancelKeyAfter(key, "success");
          void onCancelled(res);
        },
        onError: (e: unknown) => {
          const failure = classifyCancelError(e);
          cancelKey.current = cancelKeyAfter(key, failure.kind);
          if (failure.code === "NO_SHOW_WAIT" && failure.remainingSeconds != null) {
            setServerNoShowAt(Date.now() + failure.remainingSeconds * 1000);
          }
          if (failure.kind === "changed") {
            invalidate();
            if (failure.code?.startsWith("NO_SHOW_")) {
              // The server's no-show check refused: wait, location, fake GPS or distance.
              setNoShowVisible(false);
              Alert.alert(
                failure.code === "NO_SHOW_LOCATION_MOCKED" ? "Fake location detected" : "Not yet",
                failure.message ?? "Try again in a moment.",
              );
              return;
            }
            setCancelVisible(false);
            setNoShowVisible(false);
            Alert.alert(
              "This trip already changed",
              failure.message ?? "Refresh to see the latest status.",
            );
            return;
          }
          if (failure.kind === "unknown") {
            // The cancel may have landed: the next fetch of the trip tells.
            cancelOutcomeUnknown.current = true;
            invalidate();
            // Read as cancelled while the answer was awaited: the screen shows it.
            if (knownTrip()?.status === "cancelled") return;
          }
          if (failure.kind === "invalid") invalidate();
          Alert.alert("Could not cancel", offlineAwareErrorMessage(e, "Try again."));
        },
        onSettled: () => {
          cancelInFlight.current = false;
        },
      },
    );
  };

  const submitCancel = () => {
    if (!cancelReady.ok || !cancelReason) return;
    sendCancel(cancelReason, cancelDetails);
  };

  // An answer that comes after the driver left this screen moves nothing.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const sendAccept = async () => {
    const result = await sendTripStep({
      send: () => acceptTrip.mutateAsync({ id: tripId }),
      known: knownStatus,
      readAgain: readTripAgain,
      wanted: "accepted",
    });
    acceptInFlight.current = false;
    if (result.done) {
      // The button stays busy until the trip reads as accepted.
      offerAnswered.current = true;
      answerInList(queryClient, offerTripsQueryKey(), tripId, true);
      invalidate();
      return;
    }
    if (left.current) return;
    setAccepting(false);
    const e = result.error;
    // D10: a late tap gets the plain "ended" message and goes Home.
    if (isOfferGoneError(e)) {
      closeEndedOffer();
      return;
    }
    // It ended while the answer was awaited.
    const readError = queryClient.getQueryState(getGetTripQueryKey(tripId))?.error as { status?: unknown } | null;
    const ended = offerEnded({
      wasOffer: true,
      status: result.status,
      secondsLeft: trip ? offerClock.secondsLeft(trip, Date.now(), answeredAt) : 0,
      readErrorStatus: typeof readError?.status === "number" ? readError.status : null,
    });
    if (ended || requestGone.current) {
      closeEndedOffer();
      return;
    }
    invalidate();
    Alert.alert("Could not accept", offlineAwareErrorMessage(e, "Trip no longer available."));
  };

  const onAccept = () => {
    // Taken already: a second tap would be told that the offer is gone.
    if (offerAnswered.current) return;
    if (!offerFresh || acceptInFlight.current || declineInFlight.current) return;
    // Task 36: a deferred gate (re-consent, municipality, location) blocks
    // new work, accepting an offer included.
    const blocked = newWorkBlockedMessage(gate);
    if (blocked) {
      Alert.alert("Could not accept", blocked);
      return;
    }
    acceptInFlight.current = true;
    // Answered: silence now, not when the server confirms.
    Vibration.cancel();
    void stopOfferRing(tripId);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setAccepting(true);
    void sendAccept();
  };

  const onDecline = (reason: DeclineTripBodyReason) => {
    if (offerAnswered.current) return;
    if (declineInFlight.current || acceptInFlight.current) return;
    if (!offerFresh) return;
    declineInFlight.current = true;
    // Answered: silence now, not when the server confirms.
    Vibration.cancel();
    void stopOfferRing(tripId);
    declineTrip.mutate(
      { id: tripId, data: { reason } },
      {
        onSuccess: () => {
          offerAnswered.current = true;
          answerInList(queryClient, offerTripsQueryKey(), tripId);
          invalidate();
          // The offer ended first and the screen is already closing.
          if (offerClosed.current) return;
          setLeaving("back");
        },
        onError: (e: any) => {
          if (offerClosed.current) return;
          // The offer ended while the driver chose a reason: nothing to decline.
          if (isOfferGoneError(e) || !trip || offerClock.secondsLeft(trip, Date.now(), answeredAt) <= 0) {
            closeEndedOffer();
            return;
          }
          Alert.alert("Could not decline", offlineAwareErrorMessage(e, "Try again."));
        },
        onSettled: () => {
          declineInFlight.current = false;
        },
      },
    );
  };

  const knownTrip = () => queryClient.getQueryData<typeof data>(getGetTripQueryKey(tripId))?.trip;
  const knownStatus = () => knownTrip()?.status;

  /** The trip's status now, for an answer that got lost. Offline it cannot be read. */
  const readTripAgain = async () => {
    if (isDeviceOffline()) return undefined;
    const fresh = await tripQuery.refetch();
    return fresh.isSuccess ? fresh.data.trip.status : undefined;
  };

  const arrival = useArriveStep(tripId, readTripAgain);

  const sendStart = async (code?: string) => {
    if (startInFlight.current) return;
    startInFlight.current = true;
    setStarting(true);
    const sentCode = code !== undefined;
    try {
      const result = await sendTripStep({
        send: () => startTrip.mutateAsync({ id: tripId, data: startBody(code) }).then(keepTripStep(queryClient, tripId)),
        known: knownStatus,
        readAgain: readTripAgain,
        wanted: "in_progress",
        reread: (e) => rereadAfterStart(e, sentCode),
      });
      invalidate();
      if (left.current) return;
      if (result.done) {
        setCodeAsked(false);
        // Part 25 / review I3: the drop-off leg follows on its own when the
        // driver was navigating this trip. The server's answer is in the trip
        // already, so the screen routes to the drop-off at once.
        if (IN_APP_NAVIGATION && wasNavigationUsed(tripId)) openNavigation();
        return;
      }
      const failure = startFailure(result.error, {
        sentCode,
        status: result.status,
        waitingShown: fareWaiting(knownTrip()),
      });
      if (failure.kind === "code") {
        setCodeRefusal(
          failure.message ? { refusal: startRefusal(result.error, sentCode), error: failure.message } : null,
        );
        setCodeAsked(true);
      } else if (failure.kind === "alert" && sentCode) {
        setCodeRefusal({ refusal: startRefusal(result.error, sentCode), error: failure.message });
      } else if (failure.kind === "alert") {
        Alert.alert("Could not start trip", failure.message);
      }
    } finally {
      startInFlight.current = false;
      setStarting(false);
    }
  };

  // Asked once, so a pocket tap cannot start the trip.
  const onStart = () => {
    if (startInFlight.current) return;
    Alert.alert("Start the trip?", "Only start when your passenger is on board.", [
      { text: "Not yet", style: "cancel" },
      { text: "Start trip", onPress: () => void sendStart() },
    ]);
  };

  const finish = useFinishTrip(tripId, {
    trip: sessionTrip,
    readAgain: readTripAgain,
    onFinished: () => router.dismissTo("/"),
  });

  const submitPassengerRating = () => {
    if (rating < 1) return Alert.alert("Select a rating", "Choose 1 to 5 stars.");
    const rated = () => {
      setRateVisible(false);
      setRatingSent(true);
      invalidate();
      if (fromHome) setLeaving("back");
    };
    rateTrip.mutate(
      { id: tripId, data: { rating, tags: ratingTags } },
      {
        onSuccess: rated,
        onError: (e: unknown) => {
          if (alreadyRated(e)) return rated();
          Alert.alert("Could not submit rating", offlineAwareErrorMessage(e, "Try again."));
        },
      },
    );
  };

  const controlsEnd = insets.top + TOP_CONTROLS;
  if (!trip) {
    const failed = !isLoading && isError;
    return (
      <View style={[styles.center, { backgroundColor: colors.background, paddingTop: controlsEnd }]}>
        {failed && tripReadFailure(readErrorStatus) === "ended" ? (
          // A request tapped in the notification list after its time.
          <StateView
            kind="empty"
            icon="clock"
            title={OFFER_ENDED_TITLE}
            body={OFFER_ENDED_MESSAGE}
            action={{ title: "Go to Home", onPress: () => router.dismissTo("/") }}
            fill
          />
        ) : failed ? (
          <StateView
            kind="error"
            title="Couldn't load this trip."
            body="Check your signal and try again."
            action={{ title: "Try again", onPress: () => void tripQuery.refetch() }}
            secondaryAction={{ title: "Go back", onPress: () => router.back() }}
            fill
          />
        ) : (
          <StateView kind="loading" title="Loading trip…" fill />
        )}
        {/* Task 44 (C16): this route gets no shared slot, so its own SOS. */}
        <SosButton style={{ position: "absolute", left: 16 + 44 + 12, top: insets.top + 8 }} />
      </View>
    );
  }

  const panelLimit = { maxHeight: tripPanelLimit({ pageHeight, top: controlsEnd }) };
  const requestLimit = { maxHeight: requestPanelLimit({ pageHeight: pageHeight || windowHeight, top: controlsEnd }) };

  const driverCoord = location
    ? { latitude: location.lat, longitude: location.lon }
    : null;
  // The driver's own vehicle on the map; the build's vehicle (any trike in
  // the Trike build) until the profile loads.
  const driverIcon = vehicleIconName({
    serviceClass: profileQuery.data?.driverProfile?.serviceClass,
    vehicleType: profileQuery.data?.driverProfile?.vehicleType,
    variant: APP_VARIANT,
  });
  const isMatched = trip.status === "matched";
  const isAccepted = trip.status === "accepted";
  const isArrived = trip.status === "arrived";
  const isActive = trip.status === "in_progress";
  const isRunning = isAccepted || isArrived || isActive;
  const isCancelled = trip.status === "cancelled";
  const waitingFare = fareWaiting(trip);
  const near = (lat: number, lon: number) =>
    location !== null && distanceMeters(location, { lat, lon }) <= NUDGE_RADIUS_M;
  // Without in-app navigation the button that moves the trip on is the main one.
  const mainAction = tripMainAction({
    status: trip.status,
    fareWaiting: waitingFare,
    nearPickup: !IN_APP_NAVIGATION || near(trip.pickupLat, trip.pickupLon),
    nearDropoff: !IN_APP_NAVIGATION || near(trip.dropoffLat, trip.dropoffLon),
  });
  const secondAction = tripSecondAction(mainAction);
  const atPickup = secondAction === "no_show";
  const waitText = fareWaitText(trip, offline);
  const passengerPhone = data?.passenger?.phone ?? null;
  const passengerName = data?.passenger?.fullName ?? "MOVE passenger";
  const messages =
    (isAccepted || isArrived) && chatData ? passengerMessages(chatData.messages, data?.passenger?.fullName) : [];
  const tiles = offerTiles(trip);
  const texts = tripPanelTexts(trip);

  const sheetHeight = isRunning
    ? { maxHeight: tripPanelHeight({ pageHeight, top: controlsEnd, footHeight, passengerEnd, placesEnd }) }
    : [styles.endedSheet, panelLimit];
  const tileStyle = [styles.statTile, { flexBasis: 130 * fontScale }];
  const roundButton = ({ pressed }: { pressed: boolean }) => [
    styles.circleAction,
    { backgroundColor: pressed ? colors.muted : colors.secondary },
  ];

  const chatLive = !!chatStatus && CHAT_ACTIVE_STATUSES.includes(chatStatus);
  const chatTitle = chatLive ? "Message your passenger" : "View chat";
  const chatLabel =
    chatUnread > 0 ? `${chatTitle}, ${chatUnread} unread message${chatUnread === 1 ? "" : "s"}` : chatTitle;
  const unreadBadge = chatUnread > 0 && (
    <View style={[styles.badge, { backgroundColor: colors.destructive, borderColor: colors.card }]}>
      <Text maxFontSizeMultiplier={1.2} style={[styles.badgeText, { color: colors.destructiveForeground }]}>
        {chatUnread > 9 ? "9+" : chatUnread}
      </Text>
    </View>
  );
  const chatButton = showChat ? (
    <Pressable
      onPress={openChat}
      accessibilityRole="button"
      accessibilityLabel={chatLabel}
      style={[styles.chatRow, { backgroundColor: colors.background, borderColor: colors.border }]}
    >
      <View style={[styles.chatIcon, { backgroundColor: colors.secondary }]}>
        <Feather name="message-circle" size={20} color={colors.primaryText} />
        {unreadBadge}
      </View>
      <Text style={[styles.chatRowText, { color: colors.foreground }]}>{chatTitle}</Text>
      <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
    </Pressable>
  ) : null;

  const stageButton = (action: typeof mainAction | typeof secondAction, main: boolean) => {
    // Rule 16: only for a trip fetched this session.
    const shared = { size: "lg", wrap: true, variant: main ? "default" : "outline", disabled: !sessionTrip } as const;
    const navigateIcon = (
      <Feather name="navigation" size={17} color={main ? colors.accentForeground : colors.foreground} />
    );
    switch (action) {
      case "navigate_pickup":
      case "navigate_dropoff":
        if (!IN_APP_NAVIGATION) return null;
        return (
          <Button
            {...shared}
            title={action === "navigate_pickup" ? "Navigate to pickup" : "Navigate to drop-off"}
            onPress={openNavigation}
            icon={navigateIcon}
            accessibilityHint="Opens turn-by-turn directions in MOVE"
          />
        );
      case "arrive":
        return <Button {...shared} title="I've arrived at pickup" onPress={arrival.send} loading={arrival.busy} />;
      case "start":
        return (
          <Button {...shared} title="Passenger on board · Start trip" onPress={onStart} loading={starting} />
        );
      case "complete":
        return <Button {...shared} title="Finish trip" onPress={finish.open} loading={finish.busy} />;
      case "no_show":
        return (
          <View style={{ gap: 6 }}>
            <Button
              title="Passenger not here? Cancel – no-show"
              variant="outline"
              wrap
              // Display only: the server checks the wait, a fresh fix
              // and the 150 m radius, and answers 409 otherwise.
              disabled={noShow.kind !== "ready" || cancelPending}
              accessibilityHint={noShow.hint}
              onPress={() => setNoShowVisible(true)}
            />
            <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
              {noShow.kind === "waiting"
                ? `Available in ${noShow.countdown}. Wait at the pickup for 5 minutes.`
                : noShow.hint}
            </Text>
            {!!noShowFarHint && (
              <Text style={[styles.hintText, { color: colors.destructiveText }]}>{noShowFarHint}</Text>
            )}
          </View>
        );
      default:
        return null;
    }
  };

  return (
    <View
      onLayout={(e) => setPageHeight(e.nativeEvent.layout.height)}
      style={[styles.container, { backgroundColor: colors.background }]}
    >
      <MapStatusBar />
      <RouteMap
        pickup={{ latitude: trip.pickupLat, longitude: trip.pickupLon }}
        dropoff={{ latitude: trip.dropoffLat, longitude: trip.dropoffLon }}
        routePolyline={trip.routePolyline}
        driver={driverCoord}
        driverIcon={driverIcon}
        // Part 24: follow the driver at street level while the trip is
        // active, with the pickup in view on the way to it; otherwise frame
        // the whole route.
        followDriver={isAccepted ? "with_pickup" : isRunning}
        // Framed in the part that the buttons and the panel leave free.
        mapPadding={homeMapPadding({
          pageHeight: (pageHeight || windowHeight) * TRIP_MAP_SHARE,
          top: controlsEnd,
          bottom: panelOverMap({ pageHeight, panelHeight }),
        })}
        recenterTop={insets.top + 12}
        interactive
        style={styles.map}
      />

      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={4}
        style={[
          styles.backBtn,
          { top: insets.top + 12, backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <Feather name="arrow-left" size={22} color={colors.foreground} />
      </Pressable>

      {/* Task 44: the hold-to-send SOS, on the map beside the back button
          (the recenter button is on the right; the top banners take no
          touches), so it never covers the sheet's actions. */}
      <SosButton style={{ position: "absolute", left: 16 + 44 + 12, top: insets.top + 8 }} />

      {isMatched ? (
        <View
          onLayout={(e) => setPanelHeight(e.nativeEvent.layout.height)}
          style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }, requestLimit]}
        >
          <LocationSettingsChip style={{ marginTop: space.md, marginHorizontal: space.xl }} />
          <RideOfferPanel
            trip={trip}
            secondsLeft={offerSeconds}
            limit={requestLimit.maxHeight}
            inFront={inFront}
            canAnswer={offerFresh}
            accepting={accepting}
            declining={declineTrip.isPending}
            onAccept={onAccept}
            onDecline={onDecline}
          />
        </View>
      ) : (
        <View
          onLayout={(e) => setPanelHeight(e.nativeEvent.layout.height)}
          style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }, sheetHeight]}
        >
          <ScrollView
            ref={panelScroll}
            style={styles.sheetScroll}
            contentContainerStyle={{
              padding: space.xl,
              paddingBottom: mainAction === "none" ? insets.bottom + space.xxl : space.lg,
            }}
          >
            <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />

            {/* Task 41 (I1): in the sheet's own flow, above the trip details, so it
                covers neither the back and recenter buttons on the map nor the
                action buttons further down the sheet. Nothing unless location is
                off during active work. */}
            <LocationSettingsChip style={{ marginBottom: 12 }} />

            <View style={styles.header}>
              <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
                {waitingFare
                  ? "Please wait"
                  : isAccepted
                    ? "Drive to pickup"
                    : isArrived
                      ? "You're at the pickup"
                      : isActive
                        ? "Active trip"
                        : isCancelled
                          ? "Trip cancelled"
                          : "Trip"}
              </Text>
              <StatusPill status={trip.status} />
            </View>
            {mainAction === "start" && (
              <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>Wait for your passenger</Text>
            )}

            {isCancelled && (
              // Only the server's neutral label: never the passenger's reason
              // code or details (Part 23).
              <Card style={styles.noticeCard}>
                <Feather name="x-circle" size={20} color={colors.mutedForeground} />
                <Text style={[styles.noticeText, { color: colors.foreground }]}>
                  {cancelledTripNotice(trip)}
                </Text>
              </Card>
            )}

            {isRunning && (
              <View onLayout={(e) => setPassengerEnd(bottomOf(e))} style={styles.passenger}>
                <View style={styles.passengerRow}>
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={[styles.passengerAvatar, { backgroundColor: colors.secondary }]}
                  >
                    <Text maxFontSizeMultiplier={1.2} style={[styles.passengerInitial, { color: colors.accent }]}>
                      {driverGreeting(passengerName).initial}
                    </Text>
                    {/* Over the letter, which stays when the photo does not come. */}
                    {!!passengerPhoto && (
                      <Image
                        source={{ uri: passengerPhoto }}
                        // Never written to the phone.
                        cachePolicy="memory"
                        contentFit="cover"
                        accessible={false}
                        style={StyleSheet.absoluteFill}
                      />
                    )}
                  </View>
                  <View style={[styles.passengerText, { flexBasis: 100 * fontScale }]}>
                    <Text style={[styles.passengerName, { color: colors.foreground }]}>{passengerName}</Text>
                    <Text
                      accessibilityLabel={texts.passengerA11y}
                      style={[styles.passengerMeta, { color: colors.mutedForeground }]}
                    >
                      {breakAtDot(texts.passenger)}
                    </Text>
                  </View>
                  <View style={styles.passengerActions}>
                    {showChat && (
                      <Pressable
                        onPress={openChat}
                        accessibilityRole="button"
                        accessibilityLabel={chatLabel}
                        style={roundButton}
                      >
                        <Feather name="message-circle" size={20} color={colors.primaryText} />
                        {unreadBadge}
                      </Pressable>
                    )}
                    {!!passengerPhone && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Call passenger"
                        style={roundButton}
                        onPress={() => Linking.openURL(`tel:${passengerPhone}`)}
                      >
                        <Feather name="phone" size={20} color={colors.primaryText} />
                      </Pressable>
                    )}
                  </View>
                </View>
                <PassengerMessages messages={messages} onOpen={openChat} />
                {atPickup && stageButton(secondAction, false)}
              </View>
            )}

            <Card onLayout={(e) => setPlacesEnd(bottomOf(e))} style={styles.detailsCard}>
              <View style={styles.locRow}>
                <Feather name="user" size={20} color={colors.primaryText} />
                <View style={{ flex: 1 }}>
                  <Text
                    style={[styles.locLabel, { color: colors.mutedForeground }]}
                  >
                    Pickup
                  </Text>
                  <Text style={[styles.locValue, { color: colors.foreground }]}>
                    {cleanAddress(trip.pickupAddress, "Pickup point")}
                  </Text>
                </View>
                {!IN_APP_NAVIGATION && (
                  <Pressable
                    onPress={() =>
                      openExternalNavigation(trip.pickupLat, trip.pickupLon, "Pickup")
                    }
                    accessibilityRole="button"
                    accessibilityLabel="Directions to the pickup in Google Maps"
                    style={[styles.navBtn, { backgroundColor: colors.secondary }]}
                  >
                    <Feather name="navigation-2" size={20} color={colors.primaryText} />
                  </Pressable>
                )}
              </View>

              <View style={[styles.divider, { backgroundColor: colors.border }]} />

              <View style={styles.locRow}>
                <Feather name="map-pin" size={20} color={colors.destructiveText} />
                <View style={{ flex: 1 }}>
                  <Text
                    style={[styles.locLabel, { color: colors.mutedForeground }]}
                  >
                    Drop-off
                  </Text>
                  <Text style={[styles.locValue, { color: colors.foreground }]}>
                    {cleanAddress(trip.dropoffAddress, "Destination")}
                  </Text>
                </View>
                {!IN_APP_NAVIGATION && (
                  <Pressable
                    onPress={() =>
                      openExternalNavigation(trip.dropoffLat, trip.dropoffLon, "Dropoff")
                    }
                    accessibilityRole="button"
                    accessibilityLabel="Directions to the drop-off in Google Maps"
                    style={[styles.navBtn, { backgroundColor: withAlpha(colors.destructiveText, 0.14) }]}
                  >
                    <Feather
                      name="navigation-2"
                      size={20}
                      color={colors.destructiveText}
                    />
                  </Pressable>
                )}
              </View>
            </Card>

            <StatRow style={styles.statsRow}>
              <StatTile
                label="Trip"
                value={tiles.trip}
                variant="flat"
                style={tileStyle}
              />
              <StatTile
                label="Fare"
                value={texts.fare}
                accessibilityLabel={texts.fareA11y}
                variant="flat"
                style={tileStyle}
              />
            </StatRow>
            {/* The driver says this number when he calls the office. */}
            <Text style={[styles.tripNumber, { color: colors.mutedForeground }]}>Trip #{trip.id}</Text>

            {/* Ended trips: the chat stays readable (and open 30 min after completion). */}
            {!isRunning && chatButton}

            {canRate && (
              <Button
                title="Rate passenger"
                variant="outline"
                wrap
                onPress={() => setRateVisible(true)}
                style={styles.secondAction}
              />
            )}
            {secondAction !== "none" && !atPickup && (
              <View style={styles.secondAction}>{stageButton(secondAction, false)}</View>
            )}
            {(isAccepted || isArrived) && (
              <Button
                title="Cancel trip"
                // Neutral, not red: on this screen red is for SOS only.
                variant="outline"
                onPress={openCancel}
                loading={cancelPending}
                // Rule 16: only a trip fetched this session.
                disabled={!canCancel}
                accessibilityHint="Opens the list of reasons to cancel this trip"
                style={{ marginTop: 9 }}
              />
            )}
          </ScrollView>
          {/* The stage's one main button, always in reach and clear of the
              phone's own bar. */}
          {mainAction !== "none" && (
            <View
              onLayout={(e) => setFootHeight(e.nativeEvent.layout.height)}
              style={[styles.footer, { borderTopColor: colors.border, paddingBottom: insets.bottom + space.md }]}
            >
              {mainAction === "wait_fare" ? (
                <View style={styles.waitRow} accessible accessibilityLiveRegion="polite">
                  <ActivityIndicator size="large" color={colors.accent} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.waitTitle, { color: colors.foreground }]}>{waitText.title}</Text>
                    <Text style={[styles.waitBody, { color: colors.mutedForeground }]}>{waitText.body}</Text>
                  </View>
                </View>
              ) : (
                stageButton(mainAction, true)
              )}
            </View>
          )}
        </View>
      )}
      <FinishTripSheet {...finish.sheet} />
      <PickupCodeSheet
        visible={codeAsked && isArrived}
        hidden={!inFront}
        busy={starting}
        refusal={codeRefusal?.refusal ?? null}
        error={codeRefusal?.error ?? null}
        onSubmit={(code) => void sendStart(code)}
        onClose={() => setCodeAsked(false)}
      />
      <BottomSheet
        // Gone once the trip reads as cancelled, also when the answer to the cancel was lost.
        visible={inFront && noShowVisible && !isCancelled}
        onRequestClose={closeSheets}
        title="Passenger not here?"
      >
        <Text style={[styles.sheetBody, { color: colors.mutedForeground }]}>
          {passengerPhone
            ? "Try calling the passenger first. If they still don't come, you can cancel. They'll be told you waited 5 minutes at the pickup."
            : "If the passenger still doesn't come, you can cancel. They'll be told you waited 5 minutes at the pickup."}
        </Text>
        {!!noShowFarHint && (
          <Text style={[styles.sheetBody, { color: colors.destructiveText }]}>{noShowFarHint}</Text>
        )}
        {!!passengerPhone && (
          <Button
            title="Call passenger"
            variant="outline"
            wrap
            icon={<Feather name="phone" size={17} color={colors.primaryText} />}
            onPress={() => Linking.openURL(`tel:${passengerPhone}`)}
          />
        )}
        <Button
          title="Cancel — passenger didn't show"
          variant="destructive"
          wrap
          loading={cancelPending}
          disabled={noShow.kind !== "ready"}
          accessibilityHint={noShow.kind === "ready" ? undefined : noShow.hint}
          onPress={() => sendCancel("passenger_no_show", "")}
        />
        <Button title="Keep waiting" variant="ghost" disabled={cancelPending} onPress={closeSheets} />
      </BottomSheet>
      <BottomSheet
        visible={inFront && cancelVisible && !isCancelled}
        onRequestClose={closeSheets}
        title="Cancel this trip?"
        subtitle="Choose a reason. The passenger sees only a short, neutral note."
        gap={10}
        showEnd={cancelReason === "other" && canCancel}
        footer={
          <>
            {!cancelReady.ok && !!cancelReady.message && !!cancelReason && (
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.hintText, { color: colors.destructiveText }]}
              >
                {cancelReady.message}
              </Text>
            )}
            <Button
              title="Cancel trip"
              variant="destructive"
              onPress={submitCancel}
              loading={cancelPending}
              disabled={!cancelReady.ok}
              accessibilityHint={cancelReady.ok ? undefined : (cancelReady.message ?? "Choose a reason first")}
            />
            <Button title="Keep trip" variant="ghost" disabled={cancelPending} onPress={closeSheets} />
          </>
        }
      >
        {!canCancel ? (
          <Text style={[styles.sheetBody, { color: colors.foreground }]}>
            This trip can no longer be cancelled in the app.
          </Text>
        ) : (
          <ChoiceGroup label="Reason" direction="column">
            {DRIVER_CANCEL_REASONS.map((option) => {
              const selected = cancelReason === option.code;
              const blocked =
                option.code === "passenger_no_show" && noShow.kind !== "ready";
              const hint = blocked
                ? noShow.hint
                : "hint" in option
                  ? option.hint
                  : undefined;
              const disabled = blocked || cancelPending;
              return (
                <ChoiceChip
                  key={option.code}
                  variant="card"
                  label={option.label}
                  description={hint}
                  selected={selected}
                  onPress={() => setCancelReason(option.code)}
                  disabled={disabled}
                  accessibilityLabel={option.label}
                  accessibilityHint={hint}
                />
              );
            })}
          </ChoiceGroup>
        )}
        {cancelReason === "other" && canCancel && (
          <TextInput
            value={cancelDetails}
            onChangeText={setCancelDetails}
            placeholder="What happened? (at least 5 characters)"
            placeholderTextColor={colors.mutedForeground}
            multiline
            maxLength={CANCEL_DETAILS_MAX}
            editable={!cancelPending}
            accessibilityLabel="Details for other reason, required"
            style={[
              styles.detailsInput,
              { color: colors.foreground, borderColor: colors.borderStrong, backgroundColor: colors.background },
            ]}
          />
        )}
      </BottomSheet>
      <BottomSheet
        visible={inFront && rateVisible}
        onRequestClose={() => setRateVisible(false)}
        title="Rate the passenger"
        subtitle="Feedback is private and helps resolve repeated service issues."
        gap={14}
        footer={
          <>
            <Button title="Submit rating" onPress={submitPassengerRating} loading={rateTrip.isPending} />
            <Button
              title="Skip"
              variant="ghost"
              onPress={() => {
                setRateVisible(false);
                if (fromHome) router.back();
              }}
            />
          </>
        }
      >
        <Text style={[styles.ratedName, { color: colors.foreground }]}>{passengerName}</Text>
        <View style={styles.starsRow} accessibilityRole="radiogroup" accessibilityLabel="Rating">
          {[1, 2, 3, 4, 5].map((star) => (
            <Pressable
              key={star}
              onPress={() => setRating(star)}
              accessibilityRole="radio"
              accessibilityLabel={`${star} ${star === 1 ? "star" : "stars"}`}
              accessibilityState={{ checked: star === rating }}
              style={styles.star}
            >
              <MaterialCommunityIcons
                name={star <= rating ? "star" : "star-outline"}
                size={38}
                color={star <= rating ? colors.accent : colors.borderStrong}
              />
            </Pressable>
          ))}
        </View>
        <View style={styles.tagWrap}>
          {PASSENGER_RATING_TAGS.map((tag) => {
            const selected = ratingTags.includes(tag);
            return (
              <ChoiceChip
                key={tag}
                role="checkbox"
                label={tag}
                selected={selected}
                onPress={() => setRatingTags((items) => selected ? items.filter((item) => item !== tag) : [...items, tag])}
              />
            );
          })}
        </View>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1 },
  map: { height: `${TRIP_MAP_SHARE * 100}%`, width: "100%" },
  backBtn: {
    position: "absolute",
    left: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  // The map ends at `TRIP_MAP_SHARE`: a short panel leaves no empty strip under it.
  endedSheet: { minHeight: "50%" },
  sheetScroll: { flexShrink: 1 },
  footer: { borderTopWidth: 1, paddingHorizontal: space.xl, paddingTop: space.md },
  secondAction: { marginTop: 14 },
  waitRow: { flexDirection: "row", alignItems: "center", gap: space.lg, minHeight: 56 },
  waitTitle: { ...typography.bodyStrong },
  waitBody: { ...typography.body, fontSize: 15, lineHeight: 21, marginTop: 2 },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: space.lg,
  },
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space.md,
    marginBottom: space.lg,
  },
  title: { ...typography.h2, fontSize: 22, lineHeight: 28, flexShrink: 1 },
  subtitle: { ...typography.body, marginTop: -space.sm, marginBottom: space.lg },
  detailsCard: { padding: space.lg },
  locRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  locLabel: { ...typography.overline, marginBottom: 2 },
  locValue: { ...typography.bodyStrong },
  navBtn: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  divider: { height: 1, marginVertical: 14, marginLeft: 32 },
  statsRow: { marginTop: 14, gap: space.sm },
  statTile: { padding: space.md },
  tripNumber: { ...typography.caption, marginTop: space.sm },
  ratedName: { ...typography.h3, textAlign: "center" },
  starsRow: { flexDirection: "row", justifyContent: "center", gap: space.xs, marginVertical: space.xs },
  star: { minWidth: 52, minHeight: 52, alignItems: "center", justifyContent: "center" },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  noticeCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, marginBottom: 14 },
  noticeText: { ...typography.bodyStrong, fontSize: 15, lineHeight: 21, flex: 1 },
  hintText: { ...typography.caption, fontFamily: font.regular, fontVariant: ["tabular-nums"] },
  sheetBody: { ...typography.body, fontSize: 15, lineHeight: 21 },
  detailsInput: {
    minHeight: 80,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    padding: space.md,
    fontFamily: font.regular,
    fontSize: 15,
    textAlignVertical: "top",
  },
  passenger: { gap: 14, marginBottom: 14 },
  passengerRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.md },
  passengerText: { flexGrow: 1, flexShrink: 1 },
  passengerActions: { flexDirection: "row", gap: space.sm },
  passengerAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  passengerInitial: { ...typography.h3 },
  passengerName: { ...typography.bodyStrong },
  passengerMeta: { ...typography.caption, fontFamily: font.regular, marginTop: 2 },
  circleAction: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  chatRow: {
    marginTop: 10,
    minHeight: 56,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  chatIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  chatRowText: { ...typography.bodyStrong, fontSize: 15, flex: 1 },
  badge: {
    position: "absolute",
    top: -4,
    right: -6,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 4,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontFamily: font.bold, fontSize: 12 },
});

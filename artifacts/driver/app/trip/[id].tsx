import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  Pressable,
  Linking,
  Platform,
  TextInput,
  Modal,
  KeyboardAvoidingView,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { RouteMap } from "@/components/RouteMap";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { SosButton } from "@/components/SosButton";
import { useSos } from "@/contexts/SosContext";
import { Feather } from "@expo/vector-icons";
import {
  useGetTrip,
  useAcceptTrip,
  useDeclineTrip,
  useCompleteTrip,
  useArriveTrip,
  useStartTrip,
  useRateTrip,
  useCancelTrip,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getGetEarningsQueryKey,
  getGetMyEarningsQueryKey,
  getGetMyTerminalQueueQueryKey,
  getGetProfileQueryKey,
  useGetProfile,
  type CancelTripResponse,
  type DriverCancelReason,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { newWorkBlockedMessage } from "@/lib/driver-gates";
import * as Haptics from "expo-haptics";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { useSessionData } from "@/hooks/useSessionData";
import { useOfferSecondsLeft } from "@/hooks/useOfferSecondsLeft";
import { uuidV4 } from "@/lib/trike-home";
import { isShiftCheckRequiredError } from "@/lib/shift-check";
import { APP_VARIANT } from "@/lib/app-variant";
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
  noShowDisplay,
  noShowDistanceHint,
} from "@/lib/cancel-reasons";

const OFFLINE_NOTICE = "You're offline. Go online when you're ready.";

// The Trike app navigates in-app (Part 25); Google Maps stays only as the
// navigation screen's fallback. The E-Jeep build keeps the hand-off.
const IN_APP_NAVIGATION = APP_VARIANT === "trike";
// Part 26: driver-passenger chat is for trike trips only.
const CHAT_TRIP_CHAT = APP_VARIANT === "trike";

const PASSENGER_RATING_TAGS = ["Ready at pickup", "Polite", "Clear directions", "Late pickup", "Unsafe behavior"];

export default function DriverTripScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  // Task 44: "Emergency" opens the SOS flow (Part 17).
  const sos = useSos();
  const queryClient = useQueryClient();
  const { location, applyServerOffline } = useDriverStatus();
  const gate = useDriverGate();

  const tripQuery = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled: !!tripId,
      // Poll while the trip is live so a passenger cancelling mid-ride shows
      // up on the driver's screen within seconds.
      refetchInterval: (query) => {
        const s = query.state.data?.trip?.status;
        return ["matched", "accepted", "arrived", "in_progress"].includes(s ?? "")
          ? 5000
          : false;
      },
    },
  });
  const { data, isLoading } = tripQuery;
  const trip = data?.trip;
  // Rule 16: accept only an offer fetched this session, never a restored copy.
  const sessionTrip = useSessionData(tripQuery, !!tripId)?.trip;
  const offerFresh = sessionTrip?.status === "matched";

  const acceptTrip = useAcceptTrip();
  const acceptInFlight = useRef(false);
  const declineTrip = useDeclineTrip();
  const completeTrip = useCompleteTrip();
  const arriveTrip = useArriveTrip();
  const startTrip = useStartTrip();
  const rateTrip = useRateTrip();
  const [pickupCode, setPickupCode] = useState("");
  const [rateVisible, setRateVisible] = useState(false);
  const [rating, setRating] = useState(0);
  const [ratingTags, setRatingTags] = useState<string[]>([]);
  // From the server's offerExpiresAt: 20 s for a terminal offer, 30 s for a
  // nearest offer (the server picks the TTL per offer mode).
  const offerSeconds = useOfferSecondsLeft(trip);

  // Part 23 driver cancel (accepted or arrived) and the no-show flow.
  const cancelTrip = useCancelTrip();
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
  // lost (unknown outcome) is read back from the refetched trip. One-shot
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
  const chatStatus =
    CHAT_TRIP_CHAT && myTrip && sessionStatus && CHAT_QUERY_STATUSES.includes(sessionStatus) ? sessionStatus : null;
  // Paused under the chat or navigation screen and in the background (they
  // read the chat themselves): review m5.
  const screenVisible = useScreenVisible();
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

  // A trip completed from the navigation screen's drop-off nudge comes back
  // here: ask for the passenger rating as the Complete button below does.
  const prevSessionStatus = useRef<string | undefined>(undefined);
  const ratePrompted = useRef(false);
  useEffect(() => {
    if (
      prevSessionStatus.current === "in_progress" &&
      sessionStatus === "completed" &&
      !ratePrompted.current
    ) {
      ratePrompted.current = true;
      setRateVisible(true);
    }
    prevSessionStatus.current = sessionStatus;
  }, [sessionStatus]);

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
  const reflectServerOffline = async (notice?: string) => {
    if (offlineReflected.current) return;
    offlineReflected.current = true;
    cancelOutcomeUnknown.current = false;
    await applyServerOffline();
    queryClient.invalidateQueries({ queryKey: getGetMyTerminalQueueQueryKey() });
    Alert.alert("You're offline", notice ?? OFFLINE_NOTICE);
  };

  useEffect(() => {
    if (cancelOutcomeUnknown.current && sessionTrip && cancelTakesDriverOffline(sessionTrip)) {
      void reflectServerOffline();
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
      await reflectServerOffline(res.notice);
    } else if (res.idempotentReplay) {
      // Already cancelled (Task 57 m12): the server answers with the reason
      // it first recorded, which may differ from this pick.
      Alert.alert(
        "Trip already cancelled",
        cancelledTripNotice(res.trip) ?? "This trip was cancelled.",
      );
    }
    router.back();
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

  const onAccept = () => {
    if (!offerFresh || acceptInFlight.current) return;
    // Task 36: a deferred gate (re-consent, municipality, location) blocks
    // new work, accepting an offer included.
    const blocked = newWorkBlockedMessage(gate);
    if (blocked) {
      Alert.alert("Could not accept", blocked);
      return;
    }
    acceptInFlight.current = true;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    acceptTrip.mutate(
      { id: tripId },
      {
        onSuccess: () => invalidate(),
        onError: (e: any) => {
          invalidate();
          // The app-wide handler opens the pre-shift check (Part 15).
          if (isShiftCheckRequiredError(e)) return;
          Alert.alert(
            "Could not accept",
            offlineAwareErrorMessage(e, "Trip no longer available."),
          );
        },
        onSettled: () => {
          acceptInFlight.current = false;
        },
      },
    );
  };

  const onDecline = () => {
    const decline = (reason: "too_far" | "vehicle_issue" | "other") =>
      declineTrip.mutate(
        { id: tripId, data: { reason } },
        {
          onSuccess: () => {
            invalidate();
            router.back();
          },
          onError: (e: any) =>
            Alert.alert(
              "Could not decline",
              offlineAwareErrorMessage(e, "Try again."),
            ),
        },
      );
    Alert.alert(
      "Why are you declining?",
      "The ride will be offered to another driver.",
      [
        { text: "Too far", onPress: () => decline("too_far") },
        { text: "Vehicle issue", onPress: () => decline("vehicle_issue") },
        { text: "Other", style: "destructive", onPress: () => decline("other") },
      ],
    );
  };

  const onArrive = () => {
    arriveTrip.mutate(
      { id: tripId },
      {
        onSuccess: invalidate,
        onError: (e: any) =>
          Alert.alert("Could not confirm arrival", offlineAwareErrorMessage(e, "Try again.")),
      },
    );
  };

  const onStart = () => {
    if (!/^\d{4}$/.test(pickupCode)) {
      return Alert.alert("Pickup PIN required", "Enter the 4-digit PIN shown to the passenger.");
    }
    startTrip.mutate(
      { id: tripId, data: { pickupCode } },
      {
        onSuccess: () => {
          setPickupCode("");
          invalidate();
          // Part 25 / review I3: the drop-off leg follows on its own when the
          // driver was navigating this trip. The screen reads the trip again
          // (rule 16) and routes to the drop-off once it is in progress.
          if (IN_APP_NAVIGATION && wasNavigationUsed(tripId)) openNavigation();
        },
        onError: (e: any) =>
          Alert.alert("Could not start trip", offlineAwareErrorMessage(e, "Check the PIN.")),
      },
    );
  };

  const onComplete = () => {
    Alert.alert(
      "Complete trip?",
      "Confirm the passenger has been dropped off.",
      [
        { text: "Not yet", style: "cancel" },
        {
          text: "Complete",
          onPress: () => {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            completeTrip.mutate(
              { id: tripId },
              {
                onSuccess: () => {
                  invalidate();
                  // Final review B minor 7: both earnings views count this trip.
                  queryClient.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
                  queryClient.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
                  ratePrompted.current = true;
                  Alert.alert(
                    "Trip completed",
                    "The expected cash fare was recorded. Follow the pilot cash-handling procedure.",
                  );
                  setRateVisible(true);
                },
                onError: (e: any) => {
                  const msg = offlineAwareErrorMessage(e, "Could not complete the trip.");
                  Alert.alert("Could not complete", msg);
                },
              },
            );
          },
        },
      ],
    );
  };

  const submitPassengerRating = () => {
    if (rating < 1) return Alert.alert("Select a rating", "Choose 1 to 5 stars.");
    rateTrip.mutate(
      { id: tripId, data: { rating, tags: ratingTags } },
      {
        onSuccess: () => {
          setRateVisible(false);
          invalidate();
          router.back();
        },
        onError: (e: any) =>
          Alert.alert("Could not submit rating", offlineAwareErrorMessage(e, "Try again.")),
      },
    );
  };

  if (isLoading || !trip) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Text style={{ color: colors.mutedForeground }}>Loading trip…</Text>
        {/* Task 44 (C16): this route gets no shared slot, so its own SOS. */}
        <SosButton style={{ position: "absolute", left: 16 + 44 + 12, top: insets.top + 8 }} />
      </View>
    );
  }

  const driverCoord = location
    ? { latitude: location.lat, longitude: location.lon }
    : null;
  const isMatched = trip.status === "matched";
  const isAccepted = trip.status === "accepted";
  const isArrived = trip.status === "arrived";
  const isActive = trip.status === "in_progress";
  const isCancelled = trip.status === "cancelled";
  const passengerPhone = data?.passenger?.phone ?? null;

  const chatLive = !!chatStatus && CHAT_ACTIVE_STATUSES.includes(chatStatus);
  const unreadLabel = chatUnread > 9 ? "9+" : String(chatUnread);
  const chatButton = showChat ? (
    <Pressable
      onPress={openChat}
      accessibilityRole="button"
      accessibilityLabel={
        (chatLive ? "Message your passenger" : "View chat") +
        (chatUnread > 0 ? `, ${chatUnread} unread message${chatUnread === 1 ? "" : "s"}` : "")
      }
      style={[styles.chatRow, { backgroundColor: colors.background, borderColor: colors.border }]}
    >
      <View style={[styles.chatIcon, { backgroundColor: colors.secondary }]}>
        <Feather name="message-circle" size={20} color={colors.primaryStrong} />
        {chatUnread > 0 && (
          <View style={[styles.badge, { backgroundColor: colors.destructive, borderColor: colors.card }]}>
            <Text style={styles.badgeText}>{unreadLabel}</Text>
          </View>
        )}
      </View>
      <Text style={[styles.chatRowText, { color: colors.foreground }]}>
        {chatLive ? "Message your passenger" : "View chat"}
      </Text>
      <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
    </Pressable>
  ) : null;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <RouteMap
        pickup={{ latitude: trip.pickupLat, longitude: trip.pickupLon }}
        dropoff={{ latitude: trip.dropoffLat, longitude: trip.dropoffLon }}
        routePolyline={trip.routePolyline}
        driver={driverCoord}
        // Part 24: follow the driver at street level while the trip is
        // active; otherwise frame the whole route.
        followDriver={isAccepted || isArrived || isActive}
        recenterTop={insets.top + 12}
        interactive
        style={styles.map}
      />

      <Pressable
        onPress={() => router.back()}
        style={[
          styles.backBtn,
          { top: insets.top + 12, backgroundColor: colors.card },
        ]}
      >
        <Feather name="arrow-left" size={22} color={colors.foreground} />
      </Pressable>

      {/* Task 44: the hold-to-send SOS, on the map beside the back button
          (the recenter button is on the right; the top banners take no
          touches), so it never covers the sheet's actions. */}
      <SosButton style={{ position: "absolute", left: 16 + 44 + 12, top: insets.top + 8 }} />

      <ScrollView
        style={[styles.sheet, { backgroundColor: colors.card }]}
        contentContainerStyle={{
          padding: 20,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <View style={[styles.grabber, { backgroundColor: colors.border }]} />

        {/* Task 41 (I1): in the sheet's own flow, above the trip details, so it
            covers neither the back and recenter buttons on the map nor the
            action buttons further down the sheet. Nothing unless location is
            off during active work. */}
        <LocationSettingsChip style={{ marginBottom: 12 }} />

        <View style={styles.header}>
          <Text style={[styles.title, { color: colors.foreground }]}>
            {isMatched
              ? "New ride request"
              : isAccepted
                ? "Drive to pickup"
                : isArrived
                  ? "Passenger pickup"
                  : isActive
                    ? "Active trip"
                    : isCancelled
                      ? "Trip cancelled"
                      : "Trip"}
          </Text>
          {isMatched ? (
            <View
              style={[styles.timer, { borderColor: colors.accent }]}
              accessible
              accessibilityLabel={`${offerSeconds} seconds left to respond`}
            >
              <Text style={[styles.timerText, { color: colors.accent }]}>
                {offerSeconds}
              </Text>
            </View>
          ) : (
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: colors.secondary },
              ]}
            >
              <Text
                style={[
                  styles.statusBadgeText,
                  { color: colors.primaryStrong },
                ]}
              >
                {trip.status.replace("_", " ")}
              </Text>
            </View>
          )}
        </View>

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

        <Card style={styles.detailsCard}>
          <View style={styles.locRow}>
            <Feather name="navigation" size={18} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text
                style={[styles.locLabel, { color: colors.mutedForeground }]}
              >
                Pickup
              </Text>
              <Text style={[styles.locValue, { color: colors.foreground }]}>
                {trip.pickupAddress || "Pickup point"}
              </Text>
            </View>
            {!IN_APP_NAVIGATION && (
              <Pressable
                onPress={() =>
                  openExternalNavigation(trip.pickupLat, trip.pickupLon, "Pickup")
                }
                accessibilityRole="button"
                accessibilityLabel="Directions to the pickup in Google Maps"
                style={[
                  styles.navBtn,
                  { backgroundColor: colors.primary + "18" },
                ]}
              >
                <Feather name="navigation-2" size={16} color={colors.primary} />
              </Pressable>
            )}
          </View>

          <View style={[styles.divider, { backgroundColor: colors.border }]} />

          <View style={styles.locRow}>
            <Feather name="map-pin" size={18} color={colors.destructive} />
            <View style={{ flex: 1 }}>
              <Text
                style={[styles.locLabel, { color: colors.mutedForeground }]}
              >
                Dropoff
              </Text>
              <Text style={[styles.locValue, { color: colors.foreground }]}>
                {trip.dropoffAddress || "Destination"}
              </Text>
            </View>
            {!IN_APP_NAVIGATION && (
              <Pressable
                onPress={() =>
                  openExternalNavigation(trip.dropoffLat, trip.dropoffLon, "Dropoff")
                }
                accessibilityRole="button"
                accessibilityLabel="Directions to the drop-off in Google Maps"
                style={[
                  styles.navBtn,
                  { backgroundColor: colors.destructive + "18" },
                ]}
              >
                <Feather
                  name="navigation-2"
                  size={16}
                  color={colors.destructive}
                />
              </Pressable>
            )}
          </View>
        </Card>

        <View style={styles.statsRow}>
          <View style={[styles.stat, { backgroundColor: colors.background }]}>
            <Feather name="navigation" size={17} color={colors.primaryStrong} />
            <Text style={[styles.statValue, { color: colors.foreground }]}>
              {trip.distanceKm?.toFixed(1) ?? "--"} km
            </Text>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
              trip distance
            </Text>
          </View>
          <View style={[styles.stat, { backgroundColor: colors.background }]}>
            <Text style={[styles.statValue, { color: colors.foreground }]}>
              ₱{trip.fareAmount?.toFixed(0) ?? "--"}
            </Text>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
              estimated fare
            </Text>
          </View>
          <View style={[styles.stat, { backgroundColor: colors.background }]}>
            <Feather name="briefcase" size={17} color={colors.primaryStrong} />
            <Text style={[styles.statValue, { color: colors.foreground }]}>
              Cash
            </Text>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
              payment
            </Text>
          </View>
        </View>

        <Card style={styles.fareCard}>
          <View style={styles.fareRow}>
            <Text style={[styles.fareLabel, { color: colors.mutedForeground }]}>
              Fare
            </Text>
            <Text style={[styles.fareValue, { color: colors.foreground }]}>
              {trip.fareAmount != null
                ? `₱${trip.fareAmount.toFixed(2)}`
                : "--"}
            </Text>
          </View>
          <View style={styles.fareRow}>
            <Text style={[styles.fareLabel, { color: colors.mutedForeground }]}>
              Distance
            </Text>
            <Text style={[styles.fareValueSm, { color: colors.foreground }]}>
              {trip.distanceKm != null
                ? `${trip.distanceKm.toFixed(1)} km`
                : "--"}
            </Text>
          </View>
        </Card>

        {/* Ended trips: the chat stays readable (and open 30 min after completion). */}
        {!(isAccepted || isArrived || isActive) && chatButton}

        {isMatched && (
          <View style={{ gap: 10, marginTop: 20 }}>
            <Button
              title="Accept ride"
              onPress={onAccept}
              loading={acceptTrip.isPending}
              // The countdown is display only: the server decides expiry
              // (rule 9). Accept stays enabled while the offer, fetched this
              // session, is still "matched"; a late tap gets the server's 409.
              disabled={!offerFresh}
            />
            <Button
              title="Decline"
              variant="ghost"
              onPress={onDecline}
              loading={declineTrip.isPending}
            />
          </View>
        )}

        {(isAccepted || isArrived || isActive) && (
          <>
            <View
              style={[
                styles.passengerCard,
                { backgroundColor: colors.background },
              ]}
            >
              <View
                style={[
                  styles.passengerAvatar,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Feather name="user" size={20} color={colors.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={[styles.passengerName, { color: colors.foreground }]}
                >
                  {data?.passenger?.fullName ?? "MOVE passenger"}
                </Text>
                <Text
                  style={[
                    styles.passengerMeta,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {trip.passengerCount ?? 1} passenger
                  {trip.passengerCount === 1 ? "" : "s"} · Trip #{trip.id}
                </Text>
              </View>
              {!!data?.passenger?.phone &&
                ["accepted", "arrived", "in_progress"].includes(trip.status) && (
                  <Pressable
                    accessibilityLabel="Call passenger"
                    style={[styles.circleAction, { borderColor: colors.border }]}
                    onPress={() => Linking.openURL(`tel:${data.passenger?.phone}`)}
                  >
                    <Feather name="phone" size={16} color={colors.primaryStrong} />
                  </Pressable>
                )}
            </View>
            {chatButton}
            {IN_APP_NAVIGATION &&
              (sessionStatus === "accepted" || sessionStatus === "in_progress") && (
                <Button
                  title={sessionStatus === "accepted" ? "Navigate to pickup" : "Navigate to drop-off"}
                  onPress={openNavigation}
                  icon={<Feather name="navigation" size={17} color={colors.accentForeground} />}
                  accessibilityHint="Opens turn-by-turn directions in MOVE"
                  style={{ marginTop: 14 }}
                />
              )}
            {IN_APP_NAVIGATION &&
              (sessionStatus === "accepted" ||
                sessionStatus === "arrived" ||
                sessionStatus === "in_progress") && (
                // Review I1: an escape hatch that never depends on our route server.
                <Button
                  title={
                    sessionStatus === "in_progress"
                      ? "Open drop-off in Google Maps"
                      : "Open pickup in Google Maps"
                  }
                  variant="outline"
                  wrap
                  onPress={() =>
                    sessionStatus === "in_progress"
                      ? openExternalNavigation(trip.dropoffLat, trip.dropoffLon, "Dropoff")
                      : openExternalNavigation(trip.pickupLat, trip.pickupLon, "Pickup")
                  }
                  icon={<Feather name="external-link" size={17} color={colors.foreground} />}
                  accessibilityHint="Opens directions in the Google Maps app instead of MOVE"
                  style={{ marginTop: 9 }}
                />
              )}
            {isAccepted && (
              <Button
                title="I've arrived at pickup"
                onPress={onArrive}
                loading={arriveTrip.isPending}
                style={{ marginTop: 14 }}
              />
            )}
            {isArrived && (
              <Card style={styles.pinEntryCard}>
                <Text style={[styles.pinEntryTitle, { color: colors.foreground }]}>Verify passenger pickup</Text>
                <Text style={[styles.passengerMeta, { color: colors.mutedForeground }]}>Ask the passenger for the 4-digit PIN before starting.</Text>
                <TextInput
                  value={pickupCode}
                  onChangeText={(value) => setPickupCode(value.replace(/\D/g, "").slice(0, 4))}
                  keyboardType="number-pad"
                  maxLength={4}
                  placeholder="0000"
                  placeholderTextColor={colors.mutedForeground}
                  style={[styles.pinInput, { color: colors.foreground, borderColor: colors.border }]}
                />
                <Button title="Verify & start trip" onPress={onStart} loading={startTrip.isPending} />
              </Card>
            )}
            {isArrived && (
              <View style={{ marginTop: 14, gap: 6 }}>
                <Button
                  title="Passenger not here?"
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
                  <Text style={[styles.hintText, { color: colors.destructive }]}>
                    {noShowFarHint}
                  </Text>
                )}
              </View>
            )}
            {isActive && (
              <Button
                title="Complete trip"
                onPress={onComplete}
                loading={completeTrip.isPending}
                style={{ marginTop: 14 }}
              />
            )}
            {(isAccepted || isArrived) && (
              <Button
                title="Cancel trip"
                variant="ghost"
                onPress={openCancel}
                loading={cancelPending}
                // Rule 16: only a trip fetched this session.
                disabled={!canCancel}
                accessibilityHint="Opens the list of reasons to cancel this trip"
                style={{ marginTop: 9 }}
              />
            )}
            <Button
              title="Emergency"
              variant="destructive"
              // Part 17: the same SOS flow (hold to alert the office, or
              // Call 911); with an SOS open, its screen.
              onPress={sos.open}
              accessibilityHint="Opens the SOS screen: hold to alert the MOVE office, or call 911"
              icon={<Feather name="alert-triangle" size={17} color="#fff" />}
              style={{ marginTop: 9 }}
            />
          </>
        )}
      </ScrollView>
      <Modal
        visible={noShowVisible}
        transparent
        animationType="slide"
        onRequestClose={closeSheets}
      >
        <View style={styles.modalOverlay}>
          <View
            accessibilityViewIsModal
            style={[styles.ratingSheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 24 }]}
          >
            <ScrollView contentContainerStyle={{ gap: 12 }}>
              <Text accessibilityRole="header" style={[styles.ratingTitle, { color: colors.foreground }]}>
                Passenger not here?
              </Text>
              <Text style={[styles.sheetBody, { color: colors.mutedForeground }]}>
                {passengerPhone
                  ? "Try calling the passenger first. If they still don't come, you can cancel. They'll be told you waited 5 minutes at the pickup."
                  : "If the passenger still doesn't come, you can cancel. They'll be told you waited 5 minutes at the pickup."}
              </Text>
              {!!noShowFarHint && (
                <Text style={[styles.sheetBody, { color: colors.destructive }]}>{noShowFarHint}</Text>
              )}
              {!!passengerPhone && (
                <Button
                  title="Call passenger"
                  variant="outline"
                  wrap
                  icon={<Feather name="phone" size={17} color={colors.primaryStrong} />}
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
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal
        visible={cancelVisible}
        transparent
        animationType="slide"
        onRequestClose={closeSheets}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={styles.modalOverlay}>
            <View
              accessibilityViewIsModal
              style={[
                styles.ratingSheet,
                { backgroundColor: colors.card, paddingBottom: insets.bottom + 24, maxHeight: "90%" },
              ]}
            >
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10 }}>
                <Text accessibilityRole="header" style={[styles.ratingTitle, { color: colors.foreground }]}>
                  Cancel this trip?
                </Text>
                <Text style={[styles.sheetBody, { color: colors.mutedForeground }]}>
                  Choose a reason. The passenger sees only a short, neutral note.
                </Text>
                {!canCancel ? (
                  <Text style={[styles.sheetBody, { color: colors.foreground }]}>
                    This trip can no longer be cancelled in the app.
                  </Text>
                ) : (
                  <View accessibilityRole="radiogroup">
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
                        <Pressable
                          key={option.code}
                          onPress={() => setCancelReason(option.code)}
                          disabled={disabled}
                          accessibilityRole="radio"
                          accessibilityLabel={option.label}
                          accessibilityHint={hint}
                          accessibilityState={{ selected, disabled }}
                          style={[
                            styles.reasonRow,
                            {
                              borderColor: colors.border,
                              backgroundColor: selected ? colors.secondary : "transparent",
                              opacity: blocked ? 0.55 : 1,
                            },
                          ]}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={[styles.reasonText, { color: colors.foreground }]}>
                              {option.label}
                            </Text>
                            {!!hint && (
                              <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
                                {hint}
                              </Text>
                            )}
                          </View>
                          <Feather
                            name={selected ? "check-circle" : "circle"}
                            size={20}
                            color={selected ? colors.accent : colors.mutedForeground}
                          />
                        </Pressable>
                      );
                    })}
                  </View>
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
                      { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.background },
                    ]}
                  />
                )}
                {!cancelReady.ok && !!cancelReady.message && !!cancelReason && (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[styles.hintText, { color: colors.destructive }]}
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
                  accessibilityHint={cancelReady.ok ? undefined : "Choose a reason first"}
                />
                <Button title="Keep trip" variant="ghost" disabled={cancelPending} onPress={closeSheets} />
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal visible={rateVisible} transparent animationType="slide" onRequestClose={() => setRateVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.ratingSheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 24 }]}>
            <Text style={[styles.ratingTitle, { color: colors.foreground }]}>Rate the passenger</Text>
            <Text style={[styles.passengerMeta, { color: colors.mutedForeground }]}>Feedback is private and helps resolve repeated service issues.</Text>
            <View style={styles.starsRow}>
              {[1, 2, 3, 4, 5].map((star) => (
                <Pressable key={star} onPress={() => setRating(star)}>
                  <Feather name="star" size={38} color={star <= rating ? colors.accent : colors.border} />
                </Pressable>
              ))}
            </View>
            <View style={styles.tagWrap}>
              {PASSENGER_RATING_TAGS.map((tag) => {
                const selected = ratingTags.includes(tag);
                return (
                  <Pressable
                    key={tag}
                    onPress={() => setRatingTags((items) => selected ? items.filter((item) => item !== tag) : [...items, tag])}
                    style={[styles.tag, { borderColor: selected ? colors.accent : colors.border }]}
                  >
                    <Text style={{ color: colors.foreground }}>{tag}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Button title="Submit rating" onPress={submitPassengerRating} loading={rateTrip.isPending} />
            <Button title="Skip" variant="ghost" onPress={() => { setRateVisible(false); router.back(); }} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  map: { height: "52%", width: "100%" },
  backBtn: {
    position: "absolute",
    left: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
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
    maxHeight: "70%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 16,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  title: { fontSize: 22, fontFamily: "Inter_700Bold" },
  timer: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: { fontFamily: "Inter_700Bold", fontSize: 17 },
  statusBadge: { borderRadius: 14, paddingHorizontal: 11, paddingVertical: 7 },
  statusBadgeText: {
    fontFamily: "Inter_700Bold",
    fontSize: 10,
    textTransform: "uppercase",
  },
  detailsCard: { padding: 16 },
  locRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  locLabel: { fontSize: 12, fontFamily: "Inter_500Medium", marginBottom: 2 },
  locValue: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  navBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  divider: { height: 1, marginVertical: 14, marginLeft: 30 },
  fareCard: { padding: 16, gap: 10, marginTop: 16 },
  fareRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  fareLabel: { fontSize: 14, fontFamily: "Inter_400Regular" },
  fareValue: { fontSize: 22, fontFamily: "Inter_700Bold" },
  fareValueSm: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  pinEntryCard: { padding: 14, gap: 10, marginTop: 14 },
  pinEntryTitle: { fontFamily: "Inter_700Bold", fontSize: 16 },
  pinInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    textAlign: "center",
    fontFamily: "Inter_700Bold",
    fontSize: 26,
    letterSpacing: 8,
  },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  ratingSheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, gap: 14 },
  ratingTitle: { fontFamily: "Inter_700Bold", fontSize: 22 },
  starsRow: { flexDirection: "row", justifyContent: "center", gap: 8, marginVertical: 8 },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  noticeCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, marginBottom: 14 },
  noticeText: { flex: 1, fontFamily: "Inter_600SemiBold", fontSize: 15, lineHeight: 21 },
  hintText: { fontFamily: "Inter_400Regular", fontSize: 13, lineHeight: 18 },
  sheetBody: { fontFamily: "Inter_400Regular", fontSize: 15, lineHeight: 21 },
  reasonRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderRadius: 8,
  },
  reasonText: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
  detailsInput: {
    minHeight: 80,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 15,
    textAlignVertical: "top",
  },
  statsRow: { flexDirection: "row", gap: 8, marginTop: 14 },
  stat: {
    flex: 1,
    minHeight: 76,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    padding: 7,
  },
  statValue: { fontFamily: "Inter_700Bold", fontSize: 13, marginTop: 3 },
  statLabel: { fontFamily: "Inter_400Regular", fontSize: 8, marginTop: 2 },
  passengerCard: {
    marginTop: 14,
    padding: 12,
    borderRadius: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  passengerAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  passengerName: { fontFamily: "Inter_700Bold", fontSize: 13 },
  passengerMeta: { fontFamily: "Inter_400Regular", fontSize: 10, marginTop: 3 },
  circleAction: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  chatRow: {
    marginTop: 10,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  chatIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  chatRowText: { flex: 1, fontFamily: "Inter_600SemiBold", fontSize: 15 },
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
  badgeText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 11 },
});

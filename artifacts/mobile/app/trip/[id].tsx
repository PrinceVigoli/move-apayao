import React, { useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  Alert,
  Modal,
  TextInput,
  Linking,
  Platform,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useModalInsets } from "@/hooks/useModalInsets";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useShowEnd } from "@/hooks/useShowEnd";
import { useStarNeeded } from "@/hooks/useStarNeeded";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { Skeleton } from "@/components/ui/Skeleton";
import { StarRating } from "@/components/ui/StarRating";
import { ErrorState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { TapOnce } from "@/components/ui/TapOnce";
import { GUTTER, radius, spacing } from "@/constants/theme";
import { RouteMap } from "@/components/RouteMap";
import { Feather } from "@expo/vector-icons";
import {
  useGetTrip,
  cancelTrip as sendCancelTrip,
  rateTrip as sendRateTrip,
  useCancelTrip,
  useRateTrip,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getGetPendingRatingQueryKey,
  type TripResponse,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  ANSWER_TIMEOUT_MS,
  answerWithin,
  gotNoReply,
  isDeviceDisconnected,
  mayHaveWorked,
  NO_ANSWER_CANCEL,
  NO_ANSWER_TITLE,
  offlineAwareErrorMessage,
} from "@/lib/offline-errors";
import { useRatingOnceOver } from "@/hooks/usePendingRating";
import { useSessionData } from "@/hooks/useSessionData";
import {
  CANCEL_DETAILS_MAX,
  cancelKeyAfter,
  cancelledTripNotice,
  classifyCancelError,
  isNoDriverCancel,
  passengerCancelBody,
  passengerCancelReady,
  passengerCancelReasons,
  uuidV4,
} from "@/lib/cancel-reasons";
import type { PassengerCancelReason } from "@workspace/api-client-react";
import { useScreenVisible, useTripChatQuery } from "@/hooks/useTripChat";
import { useTripTracking } from "@/hooks/useTripTracking";
import {
  pickupEtaSeconds,
  tripClassLabel,
  tripNoDriverMessage,
  tripNoDriverTitle,
} from "@/lib/ctrike-view";
import { oldServerCodeText } from "@/lib/old-server";
import { freshPosition } from "@/lib/tracking-retry";
import { alreadyRated, spokenPlate, tripPollMs, tripScreenView } from "@/lib/trip-view";
import { rebookParams } from "@/lib/rebook";
import {
  CHAT_ACTIVE_STATUSES,
  CHAT_POLL_MS,
  CHAT_QUERY_STATUSES,
  chatEntryVisible,
  unreadCount,
} from "@/lib/chat-core";
import { cleanAddress } from "@/lib/place-label";

function openInMaps(lat: number, lon: number, label: string) {
  const encodedLabel = encodeURIComponent(label);
  const url = Platform.select({
    ios: `maps://?q=${encodedLabel}&ll=${lat},${lon}`,
    android: `geo:${lat},${lon}?q=${lat},${lon}(${encodedLabel})`,
    default: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`,
  });
  Linking.openURL(url as string).catch(() =>
    Linking.openURL(
      `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`,
    ),
  );
}

const RATING_TAGS = [
  "Safe driving",
  "Polite",
  "Clean vehicle",
  "Easy pickup",
  "Good route",
  "Unsafe driving",
] as const;

export default function TripDetailScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const sheetInsets = useModalInsets();
  const colors = useColors();
  const queryClient = useQueryClient();

  const [rateVisible, setRateVisible] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [ratingTags, setRatingTags] = useState<string[]>([]);
  const starNeeded = useStarNeeded();
  const [cancelVisible, setCancelVisible] = useState(false);
  const [cancelReason, setCancelReason] = useState<PassengerCancelReason | null>(null);
  const [cancelDetails, setCancelDetails] = useState("");
  const cancelEnd = useShowEnd(cancelReason === "other");
  // Rule 6: made when the passenger confirms, kept until the cancel succeeds
  // (only an unknown outcome keeps it, so a retry is the same request).
  const cancelKey = useRef<string | null>(null);
  // Rule 7: one cancel in flight.
  const cancelInFlight = useRef(false);
  // When a cancel last had no answer: only a newer answer about it tells how it is.
  const unansweredAt = useRef(0);

  // In front and the app open. Under the tracking or chat screen this one rests:
  // they ask for the trip themselves.
  const tripScreenVisible = useScreenVisible();
  const tripQuery = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled: !!tripId,
      // Through the whole ride, so each step shows up within seconds without
      // a manual refresh. Stops once the trip is over.
      refetchInterval: (query) => (tripScreenVisible ? tripPollMs(query.state.data?.trip) : false),
    },
  });
  const { data, isLoading, isRefetching, refetch } = tripQuery;
  // The sheet stays closed to Back while it sends, so never without a limit.
  const cancelTrip = useCancelTrip({
    mutation: { mutationFn: ({ id, data }) => answerWithin(sendCancelTrip(id, data), ANSWER_TIMEOUT_MS) },
  });
  const rateTrip = useRateTrip({
    mutation: { mutationFn: ({ id, data }) => answerWithin(sendRateTrip(id, data), ANSWER_TIMEOUT_MS) },
  });

  const trip = data?.trip;
  useRatingOnceOver(trip?.status === "completed");
  // Rule 16: the cancel reasons follow the trip as fetched this session,
  // never a restored copy. Until then the Cancel button stays disabled.
  const sessionTrip = useSessionData(tripQuery, !!tripId)?.trip;
  const cancelReasons = passengerCancelReasons(sessionTrip?.status);
  const cancelReady = passengerCancelReady(sessionTrip?.status, cancelReason, cancelDetails);
  const cancelPending = cancelTrip.isPending;

  const openCancel = () => {
    if (!cancelReasons) return;
    setCancelReason(null);
    setCancelDetails("");
    setCancelVisible(true);
  };

  const closeCancel = () => {
    if (cancelInFlight.current) return;
    setCancelVisible(false);
  };

  // Close: back to where the passenger came from. With no screen to go back
  // to (opened from a notification at app start) go Home rather than do
  // nothing.
  const closeTrip = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  // "Book again": back to the c-trike booking screen (or open it) with the
  // same pickup, drop-off and passengers. After "Wrong pickup point" the
  // pickup is left empty there (rebookParams).
  const bookAgain = () => {
    if (!trip) return;
    Haptics.selectionAsync();
    router.dismissTo({ pathname: "/ctrike", params: { ...rebookParams(trip, Date.now()) } });
  };

  const refreshTrip = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
  };

  const submitCancel = () => {
    if (cancelInFlight.current || cancelPending) return;
    if (!cancelReady.ok || !cancelReason) return;
    cancelInFlight.current = true;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const key = (cancelKey.current ??= uuidV4());
    const wasDisconnected = isDeviceDisconnected();
    cancelTrip.mutate(
      { id: tripId, data: passengerCancelBody(cancelReason, cancelDetails, key) },
      {
        onSuccess: (res) => {
          cancelKey.current = cancelKeyAfter(key, "success");
          setCancelVisible(false);
          // The screen stays open and shows the cancelled ride at once, with
          // "Book again".
          queryClient.setQueryData<TripResponse>(getGetTripQueryKey(tripId), (old) =>
            old ? { ...old, trip: res.trip } : old,
          );
          refreshTrip();
          if (res.idempotentReplay) {
            // Already cancelled (Task 57 m12): the server answers with the
            // reason it first recorded, which may differ from this pick.
            Alert.alert(
              "Trip already cancelled",
              cancelledTripNotice(res.trip) ?? "This trip was cancelled.",
            );
          }
        },
        onError: (error: unknown) => {
          const failure = classifyCancelError(error);
          cancelKey.current = cancelKeyAfter(key, failure.kind);
          if (failure.kind === "changed") {
            // A lost race (the driver accepted, arrived or started): show the
            // trip as it is now.
            setCancelVisible(false);
            refetch();
            Alert.alert(
              "This trip already changed",
              failure.message ?? "Refresh to see the latest status.",
            );
            return;
          }
          // Without an answer the ride may be cancelled all the same.
          if (failure.kind === "invalid" || failure.kind === "unknown") refetch();
          // It is, and the screen shows it already.
          if (
            failure.kind === "unknown" &&
            queryClient.getQueryData<TripResponse>(getGetTripQueryKey(tripId))?.trip.status === "cancelled"
          ) {
            cancelKey.current = null;
            setCancelVisible(false);
            refreshTrip();
            return;
          }
          if (mayHaveWorked(error, wasDisconnected)) unansweredAt.current = Date.now();
          const answeredAt = queryClient.getQueryState(getGetTripQueryKey(tripId))?.dataUpdatedAt ?? 0;
          if (gotNoReply(error) && unansweredAt.current > answeredAt) {
            Alert.alert(NO_ANSWER_TITLE, NO_ANSWER_CANCEL);
            return;
          }
          Alert.alert("Could not cancel", offlineAwareErrorMessage(error));
        },
        onSettled: () => {
          cancelInFlight.current = false;
        },
      },
    );
  };

  const ratingSaved = () => {
    queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
    queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
    setRateVisible(false);
    setRating(0);
    setComment("");
    setRatingTags([]);
  };

  const submitRating = () => {
    if (rating < 1) {
      starNeeded.ask();
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    rateTrip.mutate(
      {
        id: tripId,
        data: { rating, comment: comment.trim() || undefined, tags: ratingTags },
      },
      {
        onSuccess: () => {
          ratingSaved();
          Alert.alert("Thank you!", "Your rating has been submitted.");
        },
        onError: (err: unknown) => {
          if (alreadyRated(err)) return ratingSaved();
          Alert.alert(
            "Rating failed",
            offlineAwareErrorMessage(
              err,
              "Could not submit your rating. Please try again.",
            ),
          );
        },
      },
    );
  };


  const MAP_W = 600;
  const MAP_H = 400;

  // Accepted: the driver's live position gives "N min away" (ruling D-4; no
  // server ETA exists). Only while this screen is in front, so it never runs
  // beside the track screen's own stream.
  const tracking = useTripTracking(tripId, trip?.status === "accepted" && tripScreenVisible);
  const driverLocation = freshPosition(tracking, trip?.driverId, performance.now());
  const pickupEta =
    trip && driverLocation
      ? pickupEtaSeconds(driverLocation, { lat: trip.pickupLat, lon: trip.pickupLon })
      : null;
  const view = trip ? tripScreenView(trip, data?.driver, pickupEta) : null;
  const driver = view?.driver ?? null;
  const oldServerCode = trip ? oldServerCodeText(trip) : null;
  const waiting = view?.stage === "searching" || view?.stage === "offered";
  // Driver chat (Part 26, trike trips only): the button and its unread badge.
  // While the trip is live and this screen is the one in front, the chat is
  // re-read every 15 s for the badge (a push refreshes it sooner). Paused
  // under the chat screen (which polls and streams itself) and in the
  // background, so the two screens never poll together (review m5).
  const chatQuery = useTripChatQuery(tripId, {
    enabled: !!tripId && driver !== null && CHAT_QUERY_STATUSES.includes(trip?.status ?? ""),
    refetchInterval:
      tripScreenVisible && CHAT_ACTIVE_STATUSES.includes(trip?.status ?? "") ? CHAT_POLL_MS : false,
  });
  const chat = chatQuery.data;
  const showChat = chatEntryVisible({
    status: trip?.status,
    hasDriver: driver !== null,
    messageCount: chat?.messages.length ?? 0,
    chatOpen: chat?.chatOpen ?? false,
  });
  const unread = chat ? unreadCount(chat.messages, chat.myLastReadId) : 0;
  // Spinner only for a user pull, not for the 5s background poll.
  const pull = usePullToRefresh(() => refetch());

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* Android modals cannot be swiped down: give a visible close button.
          Edge-to-edge Android draws under the status bar, iOS sheets do not. */}
      <ScreenHeader
        title="Trip details"
        subtitle={trip ? tripClassLabel(trip) : undefined}
        onBack={closeTrip}
        backIcon="down"
        right={trip ? <StatusPill status={trip.status} /> : undefined}
        style={[
          styles.modalHeader,
          { paddingTop: (Platform.OS === "android" ? insets.top : 0) + spacing.xs },
        ]}
      />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: GUTTER,
          paddingBottom: insets.bottom + 40,
          gap: spacing.md,
        }}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        {!trip && tripQuery.isError ? (
          <ErrorState
            title="Could not load this trip"
            message="Please try again in a moment."
            onRetry={() => refetch()}
            retrying={isRefetching}
            style={{ marginTop: spacing.lg }}
          />
        ) : isLoading || !trip || !view ? (
          <View
            style={{ gap: spacing.lg, marginTop: spacing.lg }}
            accessible
            accessibilityLabel="Loading trip details"
          >
            <Skeleton style={{ height: 120, width: "100%" }} />
            <Skeleton style={{ height: 200, width: "100%" }} />
          </View>
        ) : (
          <>
            {/* Where the ride is now, in words. */}
            {!isNoDriverCancel(trip) && (
              <View
                accessibilityLiveRegion="polite"
                style={[
                  (waiting || view.stage === "cancelled") && styles.stateCard,
                  waiting && { borderColor: colors.primary, backgroundColor: colors.card },
                  view.stage === "cancelled" && { borderColor: colors.border, backgroundColor: colors.card },
                ]}
              >
                {waiting && <ActivityIndicator color={colors.primary} />}
                {view.stage === "cancelled" && (
                  <Feather name="x-circle" size={22} color={colors.mutedForeground} />
                )}
                <View style={[{ gap: 2 }, (waiting || view.stage === "cancelled") && { flex: 1 }]}>
                  <AppText variant={waiting ? "subtitle" : "headline"} accessibilityRole="header">
                    {view.title}
                  </AppText>
                  {view.lines.map((line) => (
                    <AppText key={line} variant="body" tone="muted">
                      {line}
                    </AppText>
                  ))}
                </View>
              </View>
            )}
            {isNoDriverCancel(trip) && (
              <InlineNotice
                tone="error"
                title={tripNoDriverTitle(trip.requestedClass)}
                live="none"
              >
                {tripNoDriverMessage(trip.requestedClass)}
              </InlineNotice>
            )}
            {view.bookAgain && (
              <Button
                title="Book again"
                size="lg"
                variant={view.bookAgain === "main" ? "default" : "outline"}
                onPress={bookAgain}
                accessibilityHint="Opens c-trike booking with the same places"
                icon={
                  <Feather
                    name="refresh-cw"
                    size={18}
                    color={view.bookAgain === "main" ? colors.primaryForeground : colors.foreground}
                  />
                }
              />
            )}
            {view.stage === "cancelled" && (
              <Button title="Close" variant="ghost" onPress={closeTrip} />
            )}

            {driver && (
              <Card style={{ gap: spacing.sm }}>
                <View style={styles.identityCard}>
                  <View style={[styles.identityAvatar, { backgroundColor: colors.secondary }]}>
                    <AppText variant="headline" tone="primary">
                      {driver.name.charAt(0).toUpperCase()}
                    </AppText>
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText variant="bodyStrong">{driver.name}</AppText>
                    <AppText variant="bodySm" tone="primary">
                      {driver.ratingText}
                    </AppText>
                    {view.stage !== "arrived" && (
                      <AppText variant="bodyStrong">{driver.vehicleText}</AppText>
                    )}
                  </View>
                </View>
                {/* At the pickup: big enough to check from a few steps away. */}
                {view.stage === "arrived" && (
                  <>
                    <View
                      style={[styles.plateBox, { borderColor: colors.foreground }]}
                      accessible
                      accessibilityLabel={
                        driver.plate ? `Plate ${spokenPlate(driver.plate)}` : "Plate not set"
                      }
                    >
                      <AppText variant="overline" tone="muted">
                        Plate
                      </AppText>
                      {driver.plate ? (
                        <AppText style={styles.plate} numberOfLines={1} adjustsFontSizeToFit>
                          {driver.plate}
                        </AppText>
                      ) : (
                        <AppText variant="subtitle">Not set</AppText>
                      )}
                    </View>
                    <View
                      style={[styles.colourBox, { backgroundColor: colors.secondary }]}
                      accessible
                      accessibilityLabel={`Colour ${driver.colour ?? "not set"}`}
                    >
                      <AppText variant="overline" tone="muted">
                        Colour
                      </AppText>
                      <View style={styles.colourRow}>
                        <AppText variant="title">{driver.colour ?? "Not set"}</AppText>
                        {driver.swatch && (
                          <View
                            style={[
                              styles.swatch,
                              { backgroundColor: driver.swatch, borderColor: colors.borderStrong },
                            ]}
                          />
                        )}
                      </View>
                    </View>
                  </>
                )}
              </Card>
            )}

            {oldServerCode && (
              <Card tone="outlined">
                <AppText variant="bodyStrong" selectable>
                  {oldServerCode}
                </AppText>
              </Card>
            )}

            {(view.fare || view.distances.length > 0) && (
              <Card style={styles.fareCard}>
                {view.fare && (
                  <View style={styles.fareRow}>
                    <AppText variant="body" style={{ flexShrink: 1 }}>
                      {view.fare.label}
                    </AppText>
                    <AppText variant="title">{view.fare.value}</AppText>
                  </View>
                )}
                {view.distances.map((row) => (
                  <View key={row.label} style={styles.fareRow}>
                    <AppText variant="bodySm" tone="muted" style={{ flexShrink: 1 }}>
                      {row.label}
                    </AppText>
                    <AppText variant="bodyStrong">{row.value}</AppText>
                  </View>
                ))}
              </Card>
            )}

            {showChat && (
              <TapOnce
                onPress={() => router.push(`/trip/${tripId}/chat`)}
                accessibilityRole="button"
                accessibilityLabel={
                  unread > 0
                    ? `Chat with your driver, ${unread} unread ${unread === 1 ? "message" : "messages"}`
                    : "Chat with your driver"
                }
                style={({ pressed }) => [
                  styles.chatRow,
                  {
                    backgroundColor: pressed ? colors.secondary : colors.card,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={[styles.chatIcon, { backgroundColor: colors.secondary }]}>
                  <Feather name="message-circle" size={20} color={colors.primaryStrong} />
                </View>
                <AppText variant="bodyStrong" style={{ flex: 1 }}>
                  {CHAT_ACTIVE_STATUSES.includes(trip.status) ? "Message your driver" : "View chat"}
                </AppText>
                {unread > 0 && (
                  <View style={[styles.unreadBadge, { backgroundColor: colors.destructive }]}>
                    <AppText variant="caption" style={{ color: colors.destructiveForeground, fontFamily: "Inter_700Bold" }}>
                      {unread > 9 ? "9+" : String(unread)}
                    </AppText>
                  </View>
                )}
                <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
              </TapOnce>
            )}

            {driver?.phone && (
              <Button
                title="Call your driver"
                variant="outline"
                size="lg"
                onPress={() => Linking.openURL(`tel:${driver.phone}`)}
                icon={<Feather name="phone" size={18} color={colors.foreground} />}
              />
            )}

            {/* Embedded interactive route map */}
            <TapOnce
              accessibilityRole="button"
              accessibilityLabel={view.canTrack ? "Track on the map" : "Open in Maps"}
              onPress={() => {
                if (view.canTrack) {
                  router.push(`/trip/${tripId}/track`);
                } else {
                  openInMaps(
                    trip.dropoffLat,
                    trip.dropoffLon,
                    cleanAddress(trip.dropoffAddress) || "Dropoff",
                  );
                }
              }}
            >
              <Card style={styles.mapCard}>
                <RouteMap
                  pickup={{
                    latitude: trip.pickupLat,
                    longitude: trip.pickupLon,
                  }}
                  dropoff={{
                    latitude: trip.dropoffLat,
                    longitude: trip.dropoffLon,
                  }}
                  routePolyline={trip.routePolyline}
                  interactive={false}
                  style={StyleSheet.absoluteFill}
                />
                <View
                  style={[styles.mapHint, { backgroundColor: colors.card }]}
                  pointerEvents="none"
                >
                  <Feather
                    name={view.canTrack ? "navigation" : "external-link"}
                    size={14}
                    color={colors.primaryStrong}
                  />
                  <AppText variant="label" tone="primary">
                    {view.canTrack ? "Track on the map" : "Open in Maps"}
                  </AppText>
                </View>
              </Card>
            </TapOnce>

            <Card style={styles.detailsCard}>
              <View style={styles.locationRow}>
                <View style={[styles.locIcon, { backgroundColor: colors.tones.success.bg }]}>
                  <Feather name="navigation" size={18} color={colors.successText} />
                </View>
                <View style={styles.locationText}>
                  <AppText variant="caption" tone="muted">
                    Pickup
                  </AppText>
                  <AppText variant="bodyStrong">
                    {cleanAddress(trip.pickupAddress) || "Current Location"}
                  </AppText>
                </View>
              </View>

              <View style={[styles.divider, { backgroundColor: colors.border }]} />

              <View style={styles.locationRow}>
                <View style={[styles.locIcon, { backgroundColor: colors.secondary }]}>
                  <Feather name="map-pin" size={18} color={colors.primaryStrong} />
                </View>
                <View style={styles.locationText}>
                  <AppText variant="caption" tone="muted">
                    Drop-off
                  </AppText>
                  <AppText variant="bodyStrong">
                    {cleanAddress(trip.dropoffAddress) || "Destination"}
                  </AppText>
                </View>
              </View>
            </Card>

            {view.canTrack && (
              <Button
                title="Track on the map"
                variant="default"
                size="lg"
                onPress={() => router.push(`/trip/${tripId}/track`)}
                icon={
                  <Feather
                    name="navigation"
                    size={18}
                    color={colors.primaryForeground}
                  />
                }
                style={{ marginTop: spacing.xs }}
              />
            )}

            {view.cancelLabel ? (
              <Button
                title={view.cancelLabel}
                variant="destructiveOutline"
                onPress={openCancel}
                loading={cancelPending}
                // Rule 16: enabled only once the trip was fetched this session.
                disabled={!cancelReasons}
                accessibilityHint={
                  cancelReasons
                    ? "Opens the list of reasons to cancel"
                    : "Waiting for the latest trip status"
                }
              />
            ) : null}

            {trip.status === "completed" && (
              <Button
                title="View receipt"
                variant="outline"
                icon={<Feather name="file-text" size={18} color={colors.foreground} />}
                onPress={() => router.push(`/trip/${tripId}/receipt` as never)}
                style={{ marginTop: spacing.xs }}
              />
            )}

            {trip.status === "completed" &&
              (data?.myRating ? (
                <Card tone="outlined" style={styles.ratedRow}>
                  <AppText variant="bodyStrong">You rated this trip</AppText>
                  <StarRating value={data.myRating.rating} />
                  {!!data.myRating.comment && (
                    <AppText variant="bodySm" tone="muted" style={styles.ratedComment}>
                      “{data.myRating.comment}”
                    </AppText>
                  )}
                </Card>
              ) : (
                <Button
                  title="Rate trip"
                  variant="default"
                  icon={<Feather name="star" size={18} color={colors.primaryForeground} />}
                  onPress={() => {
                    starNeeded.clear();
                    setRateVisible(true);
                  }}
                />
              ))}
          </>
        )}
      </ScrollView>

      <Modal
        visible={cancelVisible && trip?.status !== "cancelled"}
        transparent
        animationType="slide"
        onRequestClose={closeCancel}
      >
        {/* The keyboard's height has the phone's bar in it, and the sheet keeps clear of that bar already. */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={-sheetInsets.bottom}>
          {/* The backdrop is behind the sheet, hidden from screen readers
              ("Keep my ride" closes it), so the sheet's own controls stay
              reachable (review M3). */}
          <BottomSheet
            onBackdropPress={closeCancel}
            footer={
              <>
                <Button
                  title={view?.cancelLabel ?? "Cancel ride"}
                  variant="destructive"
                  onPress={submitCancel}
                  loading={cancelPending}
                  disabled={!cancelReady.ok}
                  accessibilityHint={cancelReady.ok ? undefined : "Choose a reason first"}
                />
                <Button
                  title="Keep my ride"
                  variant="ghost"
                  onPress={closeCancel}
                  disabled={cancelPending}
                />
              </>
            }
          >
            <ScrollView
              {...cancelEnd}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: spacing.sm, gap: spacing.xs }}
            >
              <AppText variant="headline" accessibilityRole="header">
                Cancel this ride?
              </AppText>
              <AppText variant="bodySm" tone="muted" style={{ marginBottom: spacing.xs }}>
                {driver
                  ? "Choose a reason so service problems can be reviewed. Your driver sees only a short, neutral note."
                  : "Choose a reason so service problems can be reviewed."}
              </AppText>
              {!cancelReasons ? (
                <AppText variant="body">
                  This trip can no longer be cancelled in the app.
                </AppText>
              ) : (
                <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
                  {cancelReasons.map(({ code, label }) => {
                    const selected = cancelReason === code;
                    return (
                      <ChoiceChip
                        key={code}
                        shape="block"
                        role="radio"
                        label={label}
                        selected={selected}
                        onPress={() => setCancelReason(code)}
                        disabled={cancelPending}
                      />
                    );
                  })}
                </View>
              )}
              {cancelReason === "other" && !!cancelReasons && (
                <View style={{ marginTop: spacing.xs, gap: 6 }}>
                  <AppText variant="label" nativeID="cancel-details-label">
                    Tell us what happened (required)
                  </AppText>
                  <TextInput
                    value={cancelDetails}
                    onChangeText={setCancelDetails}
                    placeholder="At least 5 characters"
                    placeholderTextColor={colors.mutedForeground}
                    multiline
                    maxLength={CANCEL_DETAILS_MAX}
                    editable={!cancelPending}
                    accessibilityLabel="Details for other reason, required"
                    accessibilityLabelledBy="cancel-details-label"
                    style={[
                      styles.commentInput,
                      {
                        color: colors.foreground,
                        borderColor: colors.borderStrong,
                        backgroundColor: colors.background,
                      },
                    ]}
                  />
                  <AppText variant="caption" tone="muted">
                    {cancelDetails.trim().length}/{CANCEL_DETAILS_MAX}
                  </AppText>
                </View>
              )}
              {!cancelReady.ok && cancelReady.message && cancelReason && (
                <AppText
                  variant="bodySm"
                  tone="destructive"
                  style={{ marginTop: spacing.xxs }}
                  accessibilityLiveRegion="polite"
                >
                  {cancelReady.message}
                </AppText>
              )}
            </ScrollView>
          </BottomSheet>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={rateVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setRateVisible(false)}
      >
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={-sheetInsets.bottom}>
        <BottomSheet
          onBackdropPress={() => setRateVisible(false)}
          footer={
            <>
              <Button
                title="Submit rating"
                variant="default"
                size="lg"
                onPress={submitRating}
                loading={rateTrip.isPending}
              />
              <Button title="Not now" variant="ghost" onPress={() => setRateVisible(false)} />
            </>
          }
        >
          <ScrollView
            {...starNeeded.scroll}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: spacing.md }}
          >
          {/* The title scrolls too: with the keyboard open a small phone needs its room. */}
          <View style={styles.rateHeader}>
            <AppText variant="headline" accessibilityRole="header">
              Rate your trip
            </AppText>
            <AppText variant="bodySm" tone="muted">
              How was your ride?
            </AppText>
          </View>
          <StarRating
            value={rating}
            {...starNeeded.stars}
            onChange={(star) => {
              Haptics.selectionAsync();
              setRating(star);
              starNeeded.clear();
            }}
            style={styles.starsRow}
          />

          <View style={styles.tagWrap}>
            {RATING_TAGS.map((tag) => {
              const selected = ratingTags.includes(tag);
              return (
                <ChoiceChip
                  key={tag}
                  role="checkbox"
                  label={tag}
                  selected={selected}
                  onPress={() =>
                    setRatingTags((current) =>
                      selected
                        ? current.filter((item) => item !== tag)
                        : current.length < 5
                          ? [...current, tag]
                          : current,
                    )
                  }
                />
              );
            })}
          </View>

          <TextInput
            value={comment}
            onChangeText={setComment}
            placeholder="Add a comment (optional)"
            placeholderTextColor={colors.mutedForeground}
            accessibilityLabel="Comment, optional"
            maxLength={500}
            multiline
            style={[
              styles.commentInput,
              {
                color: colors.foreground,
                borderColor: colors.borderStrong,
                backgroundColor: colors.background,
              },
            ]}
          />
          </ScrollView>
        </BottomSheet>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  modalHeader: { paddingHorizontal: GUTTER, paddingBottom: spacing.xs },
  mapCard: { height: 200, padding: 0, overflow: "hidden" },
  stateCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderWidth: 1.5,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  ratedRow: { gap: spacing.xs },
  ratedComment: { fontStyle: "italic" },
  identityCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  identityAvatar: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  chatRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  chatIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadBadge: {
    minWidth: 24,
    minHeight: 24,
    borderRadius: 12,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  plateBox: {
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignItems: "center",
  },
  plate: { fontFamily: "Inter_700Bold", fontSize: 40, lineHeight: 48, letterSpacing: 2 },
  colourBox: {
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignItems: "center",
  },
  colourRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" },
  swatch: { width: 24, height: 24, borderRadius: radius.pill, borderWidth: 1 },
  mapHint: {
    position: "absolute",
    bottom: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.sm,
    opacity: 0.97,
  },
  detailsCard: { gap: 0 },
  locationRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  locIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  locationText: { flex: 1, gap: 2 },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: spacing.sm,
    marginLeft: 48,
  },
  fareCard: { gap: spacing.sm },
  fareRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  rateHeader: { gap: spacing.xxs, marginBottom: spacing.md },
  starsRow: {
    marginBottom: spacing.lg,
  },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginBottom: spacing.md },
  commentInput: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    fontSize: 16,
    lineHeight: 24,
    fontFamily: "Inter_400Regular",
    textAlignVertical: "top",
  },
});

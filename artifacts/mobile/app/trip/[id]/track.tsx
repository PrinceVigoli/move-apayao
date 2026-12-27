import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Alert,
  Linking,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ErrorState, LoadingState } from "@/components/ui/StateView";
import { TapOnce } from "@/components/ui/TapOnce";
import { PlateBoxes } from "@/components/PlateBoxes";
import { RouteMap } from "@/components/RouteMap";
import { vehicleKind } from "@/lib/vehicle-icon";
import { useGetTrip, getGetTripQueryKey, type Trip } from "@workspace/api-client-react";
import { useTripTracking } from "@/hooks/useTripTracking";
import { TripShareControl } from "@/components/TripShareControl";
import { nextTripConfirmed, tripStatusConfirmed } from "@/lib/trip-share";
import { useScreenVisible, useTripChatQuery } from "@/hooks/useTripChat";
import {
  CHAT_ACTIVE_STATUSES,
  CHAT_POLL_MS,
  CHAT_QUERY_STATUSES,
  chatEntryVisible,
  unreadCount,
} from "@/lib/chat-core";
import { driverMessageLine } from "@/lib/chat-copy";
import { pickupEtaSeconds } from "@/lib/ctrike-view";
import { trackSheetMaxHeight } from "@/lib/home-view";
import { cleanAddress } from "@/lib/place-label";
import { rebookParams } from "@/lib/rebook";
import { rememberRide, rideBarPercent, wayLeftText, type RideMemory } from "@/lib/ride-progress";
import {
  connectionText,
  fixAgeMs,
  freshPosition,
  progressPercent,
  progressWords,
  rememberStatus,
  trackPollMs,
  vehicleLook,
  type StatusMemory,
} from "@/lib/tracking-retry";
import { tripScreenView, tripStage, withNewerStatus } from "@/lib/trip-view";

export default function TrackDriverScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  // The map shows the vehicle in the part between the title bar and the sheet.
  const [sheetHeight, setSheetHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [barHeight, setBarHeight] = useState(0);
  // Measured: older phones leave their own bars out of the window height.
  const { height: windowHeight } = useWindowDimensions();
  const [pageHeight, setPageHeight] = useState(windowHeight);
  const tripQuery = useGetTrip(tripId, {
    query: { queryKey: getGetTripQueryKey(tripId), enabled: !!tripId },
  });
  const { data, isLoading, refetch } = tripQuery;
  const visible = useScreenVisible();
  // Rule 16: latched once the trip was fetched successfully this session.
  // Idempotent for the same inputs, so updating the ref in render is safe.
  const tripLatched = useRef(false);
  tripLatched.current = nextTripConfirmed(tripLatched.current, tripQuery, !!tripId);
  const trip = data?.trip;
  const enabled = !!trip && tripScreenView(trip, null).canTrack;
  const tracking = useTripTracking(tripId, enabled);
  const { tripStatus, connected } = tracking;
  // The newest of the trip and the stream; the end of the ride is final.
  const statusMemory = useRef<StatusMemory | null>(null);
  statusMemory.current = rememberStatus(statusMemory.current, {
    tripId,
    poll: trip ? { status: trip.status, at: tripQuery.dataUpdatedAt } : null,
    stream: tripStatus,
  });
  const status = (statusMemory.current.status ?? "requested") as Trip["status"];
  const rideMemory = useRef<RideMemory | null>(null);

  // A new status also brings a new driver, fare or reason: ask for the trip.
  useEffect(() => {
    if (tripStatus) void refetch();
  }, [tripStatus, refetch]);
  const pollMs = visible ? trackPollMs(trip, connected) : false;
  useEffect(() => {
    if (pollMs === false) return;
    const timer = setInterval(() => void refetch({ cancelRefetch: false }), pollMs);
    return () => clearInterval(timer);
  }, [pollMs, refetch]);

  // The age of the last position, on the phone's running clock.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!visible || !enabled) return;
    const timer = setInterval(() => setTick((n) => n + 1), 5_000);
    return () => clearInterval(timer);
  }, [visible, enabled]);

  const chatQuery = useTripChatQuery(tripId, {
    enabled: !!tripId && !!trip?.driverId && CHAT_QUERY_STATUSES.includes(status),
    refetchInterval: visible && CHAT_ACTIVE_STATUSES.includes(status) ? CHAT_POLL_MS : false,
  });
  if (!trip && !isLoading && tripQuery.isError)
    return (
      <View style={[styles.center, { backgroundColor: colors.background, padding: 20, gap: 12 }]}>
        <ErrorState
          title="Could not load this trip"
          message="Please try again in a moment."
          onRetry={() => tripQuery.refetch()}
          retrying={tripQuery.isRefetching}
          style={{ alignSelf: "stretch" }}
        />
        <Button title="Back" variant="ghost" onPress={() => router.back()} />
      </View>
    );
  if (isLoading || !trip)
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <LoadingState label="Loading live tracking…" />
      </View>
    );
  const now = performance.now();
  const fresh = freshPosition(tracking, trip.driverId, now);
  const eta =
    status === "accepted" && fresh
      ? pickupEtaSeconds(fresh, { lat: trip.pickupLat, lon: trip.pickupLon })
      : null;
  const view = tripScreenView(withNewerStatus(trip, status), data?.driver, eta);
  const driver = view.stage === "cancelled" ? null : view.driver;
  const ongoing = view.canTrack;
  // Never the position of a driver who had this ride before.
  const location = tracking.location?.driverId === trip.driverId ? tracking.location : null;
  const age = location ? fixAgeMs(tracking, now) : null;
  const look = ongoing ? vehicleLook(age) : "gone";
  const riding = view.stage === "riding";
  if (riding) {
    rideMemory.current = rememberRide(rideMemory.current, {
      tripId,
      polyline: trip.routePolyline,
      startKnown: tripStage(trip) === "riding",
      startedAt: trip.startedAt,
      position: fresh,
    });
  }
  const ride = riding ? rideMemory.current : null;
  const subtitle =
    view.stage === "accepted"
      ? eta !== null
        ? view.lines[0]
        : null
      : view.stage === "arrived"
        ? "Meet at pickup"
        : ride && ride.left !== null
          ? wayLeftText(ride.left)
          : null;
  const chat = chatQuery.data;
  const showChat = chatEntryVisible({
    status,
    hasDriver: driver !== null,
    messageCount: chat?.messages.length ?? 0,
    chatOpen: chat?.chatOpen ?? false,
  });
  const progress = (ride && rideBarPercent(ride)) ?? progressPercent(status);
  const unread = chat ? unreadCount(chat.messages, chat.myLastReadId) : 0;
  const message =
    chat && driver && ongoing
      ? driverMessageLine({
          ...chat,
          driverId: trip.driverId,
          firstName: driver.firstName,
          riding,
          startedAt: trip.startedAt,
        })
      : null;
  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const bookAgain = () =>
    router.dismissTo({ pathname: "/ctrike", params: { ...rebookParams(trip, Date.now()) } });
  return (
    <View
      onLayout={(e) => setPageHeight(e.nativeEvent.layout.height)}
      style={[styles.page, { backgroundColor: colors.background }]}
    >
      {/* The bar is dark green: the phone's clock and signal must be light. */}
      {visible && <StatusBar style="light" />}
      <RouteMap
        pickup={{ latitude: trip.pickupLat, longitude: trip.pickupLon }}
        dropoff={{ latitude: trip.dropoffLat, longitude: trip.dropoffLon }}
        routePolyline={trip.routePolyline}
        drivenMetres={ride?.driven}
        driver={location && look !== "gone" ? { latitude: location.lat, longitude: location.lon } : null}
        driverOld={look === "old"}
        driverKind={vehicleKind({
          serviceClass: trip.vehicleClass ?? trip.requestedClass,
          vehicleType: null,
        })}
        followDriver
        driverComing={view.stage === "accepted" || view.stage === "arrived"}
        insets={{ top: headerHeight, bottom: sheetHeight }}
        interactive
        style={StyleSheet.absoluteFill}
      />
      <View
        onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}
        style={[
          styles.top,
          // As high with one line of words as with two, so the map does not move.
          { minHeight: Math.max(105, insets.top + 76), paddingTop: insets.top + 8, backgroundColor: colors.primary },
        ]}
      >
        <IconButton
          icon="chevron-down"
          accessibilityLabel="Close"
          onPress={close}
          variant="onPrimary"
          iconSize={26}
        />
        <View style={{ alignItems: "center", flex: 1 }}>
          <Text
            style={[subtitle ? styles.topTitle : styles.topTitleAlone, { color: colors.primaryForeground }]}
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
          >
            {view.title}
          </Text>
          {subtitle && (
            <Text style={[riding ? styles.wayLeft : styles.eta, { color: colors.accent }]}>{subtitle}</Text>
          )}
        </View>
        <View style={styles.topIcon}>
          {ongoing && (
            <View
              style={[
                styles.liveDot,
                { backgroundColor: connected && look === "live" ? colors.accent : colors.warning },
              ]}
            />
          )}
        </View>
      </View>
      {/* On a small phone or with large text the panel scrolls, so the map stays in
          view; the three buttons stay under it. */}
      <View
        onLayout={(e) => setSheetHeight(e.nativeEvent.layout.height)}
        style={[
          styles.sheet,
          { maxHeight: trackSheetMaxHeight(pageHeight, headerHeight, barHeight), backgroundColor: colors.card },
        ]}
      >
        <ScrollView contentContainerStyle={styles.content} bounces={false}>
          {!driver && (
            <View style={{ gap: 8 }}>
              {view.lines.map((line) => (
                <Text key={line} style={[styles.line, { color: colors.foreground }]}>
                  {line}
                </Text>
              ))}
              {/* Once the trip itself is here with its reason, not only the stream's word. */}
              {view.bookAgain && trip.status === status && (
                <Button
                  title="Book again"
                  size="lg"
                  variant={view.bookAgain === "main" ? "default" : "outline"}
                  onPress={bookAgain}
                />
              )}
              {view.stage === "cancelled" && <Button title="Close" variant="ghost" onPress={close} />}
            </View>
          )}
          {driver && (
            <>
              <View style={styles.driverRow}>
                <View style={[styles.avatar, { backgroundColor: colors.secondary }]}>
                  <AppText variant="headline" tone="primary">
                    {driver.name.charAt(0).toUpperCase()}
                  </AppText>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.driverName, { color: colors.foreground }]}>
                    {driver.name}
                  </Text>
                  <View style={styles.verified}>
                    <Feather name="shield" size={14} color={colors.successText} />
                    <Text
                      style={[styles.verifiedText, { color: colors.mutedForeground }]}
                    >
                      Verified · {driver.vehicleText}
                    </Text>
                  </View>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={[styles.fare, { color: colors.foreground }]}>
                    {view.fare?.value}
                  </Text>
                  <Text style={[styles.tripId, { color: colors.mutedForeground }]}>
                    TRIP #{trip.id}
                  </Text>
                </View>
              </View>
              {view.stage === "arrived" ? (
                <View style={styles.check}>
                  <PlateBoxes driver={driver} compact />
                  <AppText variant="label" center>
                    {view.lines[0]}
                  </AppText>
                </View>
              ) : (
                <View style={styles.progress}>
                  <View
                    style={[styles.progressLine, { backgroundColor: colors.border }]}
                  />
                  <View
                    style={[
                      styles.progressDone,
                      { backgroundColor: colors.primary },
                      progress === 100 ? { right: 18 } : { width: `${progress}%` },
                    ]}
                  />
                  {progressWords(status).map(
                    (label, index) => (
                      <View key={label} style={styles.progressStep}>
                        <View
                          style={[
                            styles.progressDot,
                            {
                              backgroundColor:
                                index === 0 ||
                                (index === 1 && progress >= 45) ||
                                progress === 100
                                  ? colors.primary
                                  : colors.border,
                            },
                          ]}
                        >
                          {index === 0 && (
                            <Feather name="check" size={12} color={colors.primaryForeground} />
                          )}
                        </View>
                        <Text
                          maxFontSizeMultiplier={1.4}
                          style={[
                            styles.progressLabel,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {label}
                        </Text>
                      </View>
                    ),
                  )}
                </View>
              )}
              <View
                style={[styles.routeCard, { backgroundColor: colors.background }]}
              >
                <View style={styles.routeRow}>
                  <View
                    style={[styles.routeDot, { backgroundColor: colors.success }]}
                  />
                  <Text
                    style={[styles.routeText, { color: colors.foreground }]}
                    numberOfLines={2}
                  >
                    {cleanAddress(trip.pickupAddress) || "Pickup"}
                  </Text>
                </View>
                <View style={styles.routeRow}>
                  <View
                    style={[styles.routeDot, { backgroundColor: colors.destructive }]}
                  />
                  <Text
                    style={[styles.routeText, { color: colors.foreground }]}
                    numberOfLines={2}
                  >
                    {cleanAddress(trip.dropoffAddress) || "Drop-off"}
                  </Text>
                </View>
              </View>
            </>
          )}
          {status === "completed" && (
            <TapOnce
              accessibilityRole="button"
              accessibilityLabel="View receipt"
              onPress={() => router.push(`/trip/${tripId}/receipt` as never)}
              hitSlop={2}
              style={({ pressed }) => [
                styles.peerAction,
                { borderColor: colors.borderStrong, marginTop: 10 },
                pressed && { backgroundColor: colors.secondary },
              ]}
            >
              <Feather name="file-text" size={18} color={colors.primary} />
              <Text style={[styles.actionText, { color: colors.foreground }]}>
                View receipt
              </Text>
            </TapOnce>
          )}
          <TripShareControl
            tripId={trip.id}
            passengerId={trip.passengerId}
            status={status}
            vehicleClass={trip.vehicleClass ?? trip.requestedClass}
            tripFresh={tripStatusConfirmed(tripLatched.current, tripStatus)}
          />
          {ongoing && (
            <View style={styles.connection}>
              <View
                style={[
                  styles.connectionDot,
                  { backgroundColor: connected && look === "live" ? colors.success : colors.warning },
                ]}
              />
              <Text
                style={[styles.connectionText, { color: colors.mutedForeground }]}
              >
                {connectionText(tracking.state, age)}
              </Text>
            </View>
          )}
        </ScrollView>
        <View
          onLayout={(e) => setBarHeight(e.nativeEvent.layout.height)}
          style={[styles.actions, { paddingBottom: insets.bottom + 18 }]}
        >
          {/* Kept as a view of its own, or nothing would read the message out when it comes. */}
          <View accessibilityLiveRegion="polite" collapsable={false}>
            {message && (
              <TapOnce
                onPress={() => router.push(`/trip/${tripId}/chat`)}
                accessibilityRole="button"
                accessibilityLabel={message}
                accessibilityHint="Opens the chat"
                style={({ pressed }) => [
                  styles.message,
                  { backgroundColor: pressed ? colors.border : colors.secondary },
                ]}
              >
                <Feather name="message-circle" size={18} color={colors.primary} />
                <Text
                  maxFontSizeMultiplier={1.6}
                  numberOfLines={2}
                  style={[styles.messageText, { color: colors.foreground }]}
                >
                  {message}
                </Text>
              </TapOnce>
            )}
          </View>
          <View style={styles.buttons}>
            {driver && ongoing && (
              <TapOnce
                onPress={() =>
                  driver.phone
                    ? Linking.openURL(`tel:${driver.phone}`)
                    : Alert.alert("Call driver", "No phone number is available for this driver.")
                }
                accessibilityRole="button"
                accessibilityLabel="Call driver"
                hitSlop={2}
                style={({ pressed }) => [
                  styles.peerAction,
                  { borderColor: colors.borderStrong },
                  pressed && { backgroundColor: colors.secondary },
                ]}
              >
                <Feather name="phone" size={18} color={colors.primary} />
                <Text maxFontSizeMultiplier={1.3} style={[styles.actionText, { color: colors.foreground }]}>
                  Call
                </Text>
              </TapOnce>
            )}
            {showChat && (
              <TapOnce
                onPress={() => router.push(`/trip/${tripId}/chat`)}
                accessibilityRole="button"
                accessibilityLabel={unread > 0 ? `Message driver, ${unread} unread` : "Message driver"}
                hitSlop={2}
                style={({ pressed }) => [
                  styles.peerAction,
                  { borderColor: colors.borderStrong },
                  pressed && { backgroundColor: colors.secondary },
                ]}
              >
                <Feather name="message-circle" size={18} color={colors.primary} />
                <Text maxFontSizeMultiplier={1.3} style={[styles.actionText, { color: colors.foreground }]}>
                  Message
                </Text>
                {unread > 0 && (
                  <View style={[styles.badge, { backgroundColor: colors.destructive }]}>
                    <Text maxFontSizeMultiplier={1.3} style={[styles.badgeText, { color: colors.destructiveForeground }]}>
                      {unread > 9 ? "9+" : unread}
                    </Text>
                  </View>
                )}
              </TapOnce>
            )}
            <TapOnce
              onPress={() =>
                Alert.alert("Emergency assistance", "Call 911 now. You can also report this ride to the MOVE Apayao team.", [
                  { text: "Cancel", style: "cancel" },
                  { text: "Report this ride", onPress: () => router.push(`/report?tripId=${tripId}` as never) },
                  { text: "Call 911", style: "destructive", onPress: () => Linking.openURL("tel:911") },
                ])
              }
              accessibilityRole="button"
              accessibilityLabel="Emergency"
              style={[
                styles.action,
                styles.emergency,
                { backgroundColor: colors.destructive },
              ]}
            >
              <Feather name="alert-triangle" size={18} color="#fff" />
              <Text maxFontSizeMultiplier={1.2} style={styles.emergencyText}>Emergency</Text>
            </TapOnce>
          </View>
        </View>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  top: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 12,
  },
  topIcon: { width: 48, alignItems: "center" },
  topTitle: { fontFamily: "Inter_600SemiBold", fontSize: 15, lineHeight: 20, textAlign: "center" },
  topTitleAlone: { fontFamily: "Inter_700Bold", fontSize: 20, lineHeight: 26, textAlign: "center" },
  line: { fontFamily: "Inter_500Medium", fontSize: 16, lineHeight: 24 },
  badge: { minWidth: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: "center" },
  badgeText: { fontFamily: "Inter_700Bold", fontSize: 13, lineHeight: 20 },
  eta: { fontFamily: "Inter_700Bold", fontSize: 26, lineHeight: 32, marginTop: 2, textAlign: "center" },
  wayLeft: { fontFamily: "Inter_700Bold", fontSize: 17, lineHeight: 22, marginTop: 2, textAlign: "center" },
  liveDot: { width: 10, height: 10, borderRadius: 5 },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: "hidden",
    elevation: 14,
  },
  content: { paddingHorizontal: 18, paddingTop: 18 },
  driverRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
  },
  driverName: { fontFamily: "Inter_700Bold", fontSize: 17, lineHeight: 24 },
  verified: {
    flexDirection: "row",
    gap: 4,
    alignItems: "center",
    marginTop: 5,
  },
  verifiedText: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 18, flexShrink: 1 },
  fare: { fontFamily: "Inter_700Bold", fontSize: 22, lineHeight: 28 },
  tripId: {
    fontFamily: "Inter_600SemiBold",
    fontSize: 12,
    letterSpacing: 0.6,
    marginTop: 2,
  },
  // `check` stands in its place at the pickup. Both are equally high, so the map does not move.
  progress: {
    minHeight: 76,
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 20,
    position: "relative",
  },
  check: { minHeight: 86, gap: 3, marginTop: 10, paddingBottom: 4 },
  progressLine: {
    position: "absolute",
    top: 10,
    left: 18,
    right: 18,
    height: 2,
  },
  progressDone: { position: "absolute", top: 10, left: 18, height: 2 },
  progressStep: { width: "30%", alignItems: "center" },
  progressDot: {
    width: 21,
    height: 21,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  progressLabel: {
    fontFamily: "Inter_500Medium",
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 6,
  },
  routeCard: { borderRadius: 14, padding: 12, gap: 10 },
  routeRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  routeDot: { width: 10, height: 10, borderRadius: 5 },
  routeText: { fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 20, flex: 1 },
  actions: { paddingHorizontal: 18, paddingTop: 14 },
  message: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  messageText: { fontFamily: "Inter_500Medium", fontSize: 15, lineHeight: 20, flex: 1 },
  buttons: { flexDirection: "row", alignItems: "center", gap: 8 },
  action: {
    flex: 1,
    height: 46,
    borderWidth: 1,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  // Call, Message and View receipt: grow with the font (minHeight, wrapping
  // icon + label) instead of clipping in the fixed-height shared style. The
  // Emergency button keeps `action` exactly as it was.
  peerAction: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    alignContent: "center",
    columnGap: 6,
    rowGap: 2,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  actionText: {
    fontFamily: "Inter_600SemiBold",
    fontSize: 14,
    lineHeight: 18,
    flexShrink: 1,
    textAlign: "center",
  },
  emergency: { flex: 1.3, borderWidth: 0 },
  emergencyText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 11 },
  connection: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 12,
  },
  connectionDot: { width: 8, height: 8, borderRadius: 4 },
  connectionText: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 20, flexShrink: 1 },
});

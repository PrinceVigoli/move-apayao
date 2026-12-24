import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getListFixedLoopOperatorRunsQueryKey } from "@workspace/api-client-react";
import React, { useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  Platform,
} from "react-native";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { SosButton } from "@/components/SosButton";
import { driverTabBarHeight } from "@/lib/tab-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { RouteMap } from "@/components/RouteMap";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import {
  useGetEarnings,
  useGetProfile,
  useListTrips,
} from "@workspace/api-client-react";
import * as Haptics from "expo-haptics";
import { getManilaDate, useListFixedLoopOperatorRuns } from "@workspace/api-client-react";
import FixedLoopOperatorPanel from "@/components/FixedLoopOperatorPanel";
import { EtrikeRoutePanel } from "@/components/EtrikeRoutePanel";
import { lguHomeView } from "@/lib/driver-mode";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { APP_DISPLAY_NAME, APP_VARIANT } from "@/lib/app-variant";
import { OfflineMapSetupSheet, useOfflineMapPrompt } from "@/components/OfflineMapSetupSheet";
import { TrikeTerminalPanel } from "@/components/TrikeTerminalPanel";
import { useOfferSecondsLeft } from "@/hooks/useOfferSecondsLeft";
import { OFFER_TRIPS_PARAMS, offerTripsQueryKey } from "@/components/RideOfferWatcher";
import { RingOffNotice } from "@/components/RingOffNotice";
import { cleanAddress } from "@/lib/clean-address";
import { pesoText } from "@/lib/earnings-view";
import { OFFER_POLL_MS } from "@/lib/ride-offer";
import { driverGreeting } from "@/lib/greeting";
import { AlwaysLocationNotice } from "@/components/AlwaysLocationNotice";
import { offlineBlockedMessage } from "@/lib/trike-home";
import { vehicleIconName, vehicleKindLabel } from "@/lib/vehicle-icon";

/** "MOVE C-trike" / "MOVE LGU": the build's name without the trailing "Driver". */
const BRAND_NAME = APP_DISPLAY_NAME.replace(/ Driver$/, "");

export default function DriveScreen() {
  const offlineMap = useOfflineMapPrompt();
  const insets = useSafeAreaInsets();
  // Task 41 (I1): the location settings chip sits just above the floating
  // tab bar, centred, over the scroll content's bottom padding (Home 110,
  // Runs 120 above the inset; the chip's top edge is at 116). It covers no
  // control on the Home or Runs tab, and shows only during active work with
  // location off.
  const chipBottom = driverTabBarHeight(insets.bottom, Platform.OS === "web") + 8;
  return (
    <View style={{ flex: 1 }}>
      <DriveContent />
      <View pointerEvents="box-none" style={[styles.chipWrap, { bottom: chipBottom }]}>
        <LocationSettingsChip style={{ alignSelf: "center" }} />
      </View>
      <OfflineMapSetupSheet
        visible={offlineMap.visible}
        onDone={offlineMap.markDone}
        onLater={offlineMap.remindLater}
      />
    </View>
  );
}

/**
 * One screen component per mode, so no hook ever runs conditionally: the
 * C-trike build is always on-demand; the LGU build picks its mode from the
 * signed-in account.
 */
function DriveContent() {
  if (APP_VARIANT === "trike") return <OnDemandDriveScreen />;
  return <LguDriveContent />;
}

/** Task 44: the SOS button stays reachable in every state (Part 17), first in each state view. */
function AssignmentErrorView({ onRetry }: { onRetry: () => void }) {
  return (
    <StateView
      fill
      kind="error"
      title="Couldn't load your service assignment."
      body="Check your signal and try again."
      leading={<SosButton style={{ alignSelf: "center" }} />}
      action={{ title: "Try again", onPress: onRetry }}
    />
  );
}

/** MOVE LGU Driver: e-jeep runs or the e-trike route, from the account's service class. */
function LguDriveContent() {
  const profile = useGetProfile();
  const driver = useDriverStatus();
  // Today's e-jeep run list as saved on the device, read only (never fetched
  // here): it keeps an e-jeep driver's saved runs on an offline cold start.
  const savedRuns = useListFixedLoopOperatorRuns({ date: getManilaDate() }, { query: { queryKey: getListFixedLoopOperatorRunsQueryKey({ date: getManilaDate() }), enabled: false } });
  // Decided from data, not isLoading: offline, the profile query is paused
  // (pending, neither loading nor error), and the mode must never be guessed.
  const view = lguHomeView({
    profileLoaded: !!profile.data,
    serviceClass: profile.data?.driverProfile?.serviceClass,
    profileFailed: profile.isError,
    profilePaused: profile.fetchStatus === "paused",
    savedEjeepService: !!savedRuns.data?.service,
  });
  if (view === "error")
    return <AssignmentErrorView onRetry={() => { profile.refetch(); }} />;
  if (view === "waiting")
    return (
      <StateView
        fill
        kind="offline"
        title="Waiting for signal…"
        body="Your route or runs will show when the signal is back."
        leading={<SosButton style={{ alignSelf: "center", marginBottom: space.md }} />}
        secondaryAction={
          driver.isOnline
            ? { title: "Go offline", onPress: () => { void driver.goOffline(); }, loading: driver.toggling || driver.restoring }
            : undefined
        }
      />
    );
  // The mode is not known yet, so this is not "Loading your runs…".
  if (view === "loading")
    return (
      <StateView
        fill
        kind="loading"
        title="Loading…"
        leading={<SosButton style={{ alignSelf: "center" }} />}
      />
    );
  return view === "etrike" ? <EtrikeRoutePanel /> : <EjeepRunsContent />;
}

function EjeepRunsContent() {
  const profile = useGetProfile();
  // Only e-jeep mode ever calls the operator endpoints.
  const assignment = useListFixedLoopOperatorRuns({ date: getManilaDate() }, { query: { queryKey: getListFixedLoopOperatorRunsQueryKey({ date: getManilaDate() }), enabled: profile.data?.user.role === "driver", refetchInterval: useFixedLoopPoll(15_000) } });
  // Task 44: the SOS button stays reachable in every Runs state (Part 17),
  // first in each state view.
  if (profile.isLoading || assignment.isLoading)
    return (
      <StateView
        fill
        kind="loading"
        title="Loading your runs…"
        leading={<SosButton style={{ alignSelf: "center" }} />}
      />
    );
  if (profile.isError || assignment.isError)
    return <AssignmentErrorView onRetry={() => { profile.refetch(); assignment.refetch(); }} />;
  const service = assignment.data?.service;
  // Always the operator view; the panel needs a service, so an unassigned driver gets a notice.
  if (!service)
    return (
      <StateView
        fill
        kind="empty"
        icon="calendar"
        title="No service assigned yet"
        body="An administrator has not assigned you to an E-jeep service. Tap Refresh or check back soon."
        leading={<SosButton style={{ alignSelf: "center", marginBottom: space.md }} />}
        action={{ title: "Refresh", onPress: () => { assignment.refetch(); } }}
      />
    );
  return <FixedLoopOperatorPanel service={service} />;
}

function OnDemandDriveScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const router = useRouter();
  const { isOnline, location, toggling: switching, restoring, error, goOnline, goOffline } =
    useDriverStatus();
  // No tap while a saved shift is being restored either (review M2).
  const toggling = switching || restoring;
  // Manila day (final review B minor 4): the UTC date is yesterday before 08:00.
  const today = getManilaDate();
  const { data: profile } = useGetProfile();
  const { data: earnings } = useGetEarnings({
    startDate: today,
    endDate: today,
  });
  const { data, isRefetching, refetch } = useListTrips(
    OFFER_TRIPS_PARAMS,
    {
      query: {
        // This poll is how trip offers ("matched" trips) reach the driver, so
        // it is tagged live and never saved to the device. The tag keeps the
        // key prefix, so invalidating the trips list still reaches it. The
        // same query as the tabs layout's RideOfferWatcher (D1), which opens
        // a new offer by itself from any tab.
        queryKey: offerTripsQueryKey(),
        refetchInterval: isOnline ? OFFER_POLL_MS : false,
        enabled: isOnline,
      },
    },
  );
  const incoming = useMemo(
    () => data?.trips?.find((trip) => trip.status === "matched"),
    [data],
  );
  const active = useMemo(
    () =>
      data?.trips?.find((trip) =>
        ["accepted", "arrived", "in_progress"].includes(trip.status),
      ),
    [data],
  );
  const offerSeconds = useOfferSecondsLeft(incoming);
  // Display only: the countdown turns amber for the last 10 seconds.
  const timerColor = offerSeconds <= 10 ? colors.warning : colors.accent;
  const todayRow = earnings?.earnings?.[0];
  // D5: a plain "Hello" until the profile has loaded, never "Hello, Driver".
  const greeting = driverGreeting(profile?.user?.fullName);
  const myVehicle = {
    serviceClass: profile?.driverProfile?.serviceClass,
    vehicleType: profile?.driverProfile?.vehicleType,
    variant: APP_VARIANT,
  };
  const vehicleIcon = vehicleIconName(myVehicle);
  const vehicleLabel = vehicleKindLabel(myVehicle);
  const coord = location
    ? { latitude: location.lat, longitude: location.lon }
    : null;
  // Final review B-I1: no go-offline while a trip or walk-up is active, as
  // the E-Jeep panel does for a run. The trail would otherwise stop mid-trip.
  const work = useDriverGate().activeWork;
  const hasActiveWork = !!active || (work !== "unknown" && (work.trip || work.walkUp));
  const offlineBlocked = isOnline && hasActiveWork;
  const toggle = () => {
    if (offlineBlocked) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    isOnline ? goOffline() : goOnline();
  };

  // Presentation only: the online control is a lime call to action while
  // offline and a calm green "on" state while online.
  const switchFg = isOnline ? colors.foreground : colors.accentForeground;
  const switchSub = toggling
    ? "One moment…"
    : isOnline
      ? "Receiving ride requests"
      : "Start receiving ride requests";
  const pickupText = cleanAddress(incoming?.pickupAddress, "Pickup location");
  const dropoffText = cleanAddress(incoming?.dropoffAddress, "Destination");
  const fareText = pesoText(incoming?.fareAmount);

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={refetch}
            tintColor={colors.accent}
            colors={[colors.accentForeground]}
            progressBackgroundColor={colors.accent}
          />
        }
        contentContainerStyle={{
          paddingTop: insets.top + space.lg,
          paddingBottom: insets.bottom + 110,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text accessibilityRole="header" style={[styles.brand, { color: colors.foreground }]}>
              {BRAND_NAME} <Text style={{ color: colors.accent }}>Driver</Text>
            </Text>
            <View style={styles.greetingRow}>
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.avatar, { backgroundColor: colors.secondary }]}
              >
                {greeting.initial ? (
                  <Text style={[styles.avatarText, { color: colors.accent }]}>
                    {greeting.initial}
                  </Text>
                ) : (
                  <Feather name="user" size={22} color={colors.accent} />
                )}
              </View>
              <View style={styles.greetingText}>
                <Text style={[styles.greeting, { color: colors.foreground }]}>
                  {greeting.text}
                </Text>

              </View>
            </View>
          </View>
          <View style={styles.headerActions}>
            {/* Task 44: hold-to-send SOS (Part 17). */}
            <SosButton />
          </View>
        </View>

        <StatRow style={styles.section}>
          <StatTile
            label="Earnings today"
            // Unknown until loaded: never a false ₱0.
            value={pesoText(earnings ? (todayRow?.totalEarnings ?? 0) : null)}
            actionLabel="View breakdown"
            link
            onPress={() => router.push("/earnings")}
          />
          <StatTile
            label="Trips completed"
            value={earnings ? `${todayRow?.tripCount ?? 0}` : "--"}
            unit={todayRow?.tripCount === 1 ? "trip" : "trips"}
            actionLabel="View earnings"
            link
            onPress={() => router.push("/earnings")}
          />
        </StatRow>

        <Pressable
          onPress={toggle}
          disabled={toggling || offlineBlocked}
          accessibilityRole="switch"
          accessibilityLabel="Online for ride requests"
          accessibilityState={{ checked: isOnline, disabled: toggling || offlineBlocked }}
          style={({ pressed }) => [
            styles.onlineSwitch,
            styles.section,
            {
              backgroundColor: isOnline ? colors.secondary : colors.accent,
              borderColor: colors.accent,
              transform: [{ scale: pressed ? 0.98 : 1 }],
            },
            !isOnline && styles.raised,
          ]}
        >
          <View
            style={[
              styles.signal,
              { backgroundColor: isOnline ? withAlpha(colors.accent, 0.18) : withAlpha(colors.accentForeground, 0.12) },
            ]}
          >
            {toggling ? (
              <ActivityIndicator color={switchFg} />
            ) : (
              <Feather name={isOnline ? "radio" : "power"} size={24} color={isOnline ? colors.accent : switchFg} />
            )}
          </View>
          <View style={styles.onlineTextCol}>
            <Text style={[styles.onlineText, { color: switchFg }]}>
              {isOnline ? "You're online" : "Go online"}
            </Text>
            <Text style={[styles.onlineSub, { color: isOnline ? colors.secondaryForeground : switchFg }]}>
              {switchSub}
            </Text>
          </View>
          <View
            style={[
              styles.track,
              {
                backgroundColor: isOnline ? colors.accent : withAlpha(colors.accentForeground, 0.22),
                alignItems: isOnline ? "flex-end" : "flex-start",
              },
            ]}
          >
            <View style={[styles.knob, { backgroundColor: colors.accentForeground }]} />
          </View>
        </Pressable>
        {offlineBlocked && (
          <Notice tone="info" icon="lock" style={styles.noticeGap}>
            {offlineBlockedMessage({
              trip: !!active || (work !== "unknown" && work.trip),
              walkUp: work !== "unknown" && work.walkUp,
            })}
          </Notice>
        )}
        {error && (
          <Notice tone="error" style={styles.noticeGap}>
            {error}
          </Notice>
        )}
        <AlwaysLocationNotice style={styles.noticeGap} />
        {isOnline && <RingOffNotice style={styles.noticeGap} />}

        <TrikeTerminalPanel hasActiveTrip={!!active} hasOffer={!!incoming} />

        <Card tone={incoming ? "highlight" : "default"} padding={0} style={styles.section}>
          <View style={styles.mapHeader}>
            <Text accessibilityRole="header" style={[styles.mapTitle, { color: colors.foreground }]}>
              {incoming
                ? "New ride request"
                : active
                  ? "Active trip"
                  : isOnline
                    ? "Waiting for requests"
                    : "Your service area"}
            </Text>
            {incoming && (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.count, { backgroundColor: colors.accent }]}
              >
                <Text maxFontSizeMultiplier={1.2} style={[styles.countText, { color: colors.accentForeground }]}>1</Text>
              </View>
            )}
          </View>
          <View style={styles.map}>
            {/* Previews inside the page scroll: dragging on them scrolls the
                page (L1). The full-screen trip and navigation maps stay
                interactive. */}
            {incoming ? (
              // D2: the offer's pickup and drop-off with their pins, the road
              // route when the server has one, framed on the two.
              <RouteMap
                key={`offer-${incoming.id}`}
                pickup={{ latitude: incoming.pickupLat, longitude: incoming.pickupLon }}
                dropoff={{ latitude: incoming.dropoffLat, longitude: incoming.dropoffLon }}
                routePolyline={incoming.routePolyline}
                driver={coord}
                driverIcon={vehicleIcon}
                interactive={false}
                accessibilityLabel="Map of the ride request: pickup and drop-off"
                style={StyleSheet.absoluteFill}
              />
            ) : coord ? (
              // D3: centred on the driver's current position, with their vehicle.
              <RouteMap
                key="me"
                driver={coord}
                driverIcon={vehicleIcon}
                interactive={false}
                accessibilityLabel="Map of your position"
                style={StyleSheet.absoluteFill}
              />
            ) : (
              <View
                style={[
                  StyleSheet.absoluteFill,
                  styles.mapEmpty,
                  { backgroundColor: colors.muted },
                ]}
              >
                <Feather name="map-pin" size={30} color={colors.mutedForeground} />
                <Text style={[styles.mapEmptyText, { color: colors.mutedForeground }]}>
                  Go online to locate your vehicle
                </Text>
              </View>
            )}
          </View>
          {incoming && (
            <Pressable
              onPress={() => router.push(`/trip/${incoming.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`New ride request. Pickup: ${pickupText}. Drop-off: ${dropoffText}. Fare ${fareText}. ${offerSeconds} seconds left to respond.`}
              accessibilityHint="Opens the request"
              style={({ pressed }) => [
                styles.request,
                { backgroundColor: pressed ? colors.muted : colors.background },
              ]}
            >
              <View style={styles.offerTop}>
                <Text style={[styles.fareValue, { color: colors.foreground }]}>{fareText}</Text>
                <View
                  style={[
                    styles.timer,
                    { backgroundColor: withAlpha(timerColor, 0.14), borderColor: timerColor },
                  ]}
                >
                  <Feather name="clock" size={18} color={timerColor} />
                  <Text style={[styles.offerTimer, { color: timerColor }]}>{offerSeconds} s</Text>
                </View>
              </View>
              <View style={styles.stop}>
                <Feather name="circle" size={16} color={colors.success} style={styles.stopIcon} />
                <View style={styles.stopText}>
                  <Text style={[styles.routeLabel, { color: colors.mutedForeground }]}>Pickup</Text>
                  <Text style={[styles.routeAddress, { color: colors.foreground }]} numberOfLines={2}>
                    {pickupText}
                  </Text>
                </View>
              </View>
              <View style={styles.stop}>
                <Feather name="map-pin" size={16} color={colors.destructiveText} style={styles.stopIcon} />
                <View style={styles.stopText}>
                  <Text style={[styles.routeLabel, { color: colors.mutedForeground }]}>Drop-off</Text>
                  <Text style={[styles.routeAddress, { color: colors.foreground }]} numberOfLines={2}>
                    {dropoffText}
                  </Text>
                </View>
              </View>
              <View style={styles.openRow}>
                <Text style={[styles.openText, { color: colors.primaryText }]}>View request</Text>
                <Feather name="chevron-right" size={20} color={colors.primaryText} />
              </View>
            </Pressable>
          )}
          {active && (
            <Button
              title="Continue active trip"
              size="lg"
              wrap
              icon={<Feather name="navigation" size={18} color={colors.accentForeground} />}
              onPress={() => router.push(`/trip/${active.id}`)}
              style={styles.continue}
            />
          )}
        </Card>

        <Card
          style={[styles.section, styles.vehicle]}
          accessible
          accessibilityLabel={`Your vehicle: ${vehicleLabel}, Registered MOVE vehicle`}
        >
          <View style={[styles.vehicleIcon, { backgroundColor: colors.secondary }]}>
            <MaterialCommunityIcons name={vehicleIcon} size={24} color={colors.accent} />
          </View>
          <View style={styles.vehicleText}>
            <Text style={[styles.vehicleOverline, { color: colors.mutedForeground }]}>
              Your vehicle
            </Text>
            <Text style={[styles.vehicleName, { color: colors.foreground }]}>
              Registered MOVE vehicle
            </Text>
          </View>
        </Card>
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1 },
  chipWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  section: { marginHorizontal: space.screenX, marginTop: space.lg },
  header: {
    paddingHorizontal: space.screenX,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: space.md,
  },
  headerText: { flex: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  brand: { ...typography.h2 },
  greetingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    marginTop: space.lg,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { ...typography.h3, fontFamily: typography.h2.fontFamily },
  greetingText: { flex: 1 },
  greeting: { ...typography.h3 },
  onlineSwitch: {
    minHeight: 72,
    borderRadius: radius.xl,
    borderWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    paddingLeft: space.sm,
    paddingRight: space.lg,
  },
  raised: {
    elevation: 3,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  signal: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  onlineTextCol: { flex: 1, gap: 2 },
  onlineText: { ...typography.h2 },
  onlineSub: { ...typography.caption },
  track: {
    width: 52,
    height: 30,
    borderRadius: 15,
    padding: 3,
    justifyContent: "center",
  },
  knob: { width: 24, height: 24, borderRadius: 12 },
  noticeGap: { marginHorizontal: space.screenX, marginTop: space.sm },
  mapHeader: {
    minHeight: 52,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  mapTitle: { ...typography.h3, flexShrink: 1 },
  count: {
    minWidth: 26,
    minHeight: 26,
    borderRadius: 13,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: { ...typography.label },
  map: { height: 240 },
  mapEmpty: { alignItems: "center", justifyContent: "center", gap: 10, padding: space.lg },
  mapEmptyText: { ...typography.bodySm, textAlign: "center" },
  request: { padding: space.lg, gap: space.md },
  offerTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  fareValue: { ...typography.display },
  timer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  offerTimer: { ...typography.value },
  stop: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  stopIcon: { marginTop: 2 },
  stopText: { flex: 1, gap: 2 },
  routeLabel: { ...typography.overline },
  routeAddress: { ...typography.bodyStrong },
  openRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 2,
    minHeight: 24,
  },
  openText: { ...typography.label },
  continue: { margin: space.md },
  vehicle: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.lg,
  },
  vehicleIcon: {
    width: minTarget,
    height: minTarget,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  vehicleText: { flex: 1, gap: 2 },
  vehicleOverline: { ...typography.overline },
  vehicleName: { ...typography.bodyStrong },
});

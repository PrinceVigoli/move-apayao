import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getListFixedLoopOperatorRunsQueryKey } from "@workspace/api-client-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  useWindowDimensions,
} from "react-native";
import { LocationSettingsChip, WithLocationChip, useLocationSettingsNeeded } from "@/components/LocationSettingsChip";
import { SosButton } from "@/components/SosButton";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { RouteMap } from "@/components/RouteMap";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import {
  getGetCurrentWalkUpTripQueryKey,
  getGetProfileQueryKey,
  useGetCurrentWalkUpTrip,
  useGetEarnings,
  useGetProfile,
  useListTrips,
} from "@workspace/api-client-react";
import { getManilaDate, useListFixedLoopOperatorRuns } from "@workspace/api-client-react";
import FixedLoopOperatorPanel from "@/components/FixedLoopOperatorPanel";
import { EtrikeRoutePanel } from "@/components/EtrikeRoutePanel";
import { useAuth } from "@/contexts/AuthContext";
import { useDataView } from "@/hooks/useDataView";
import { forgetEtrikeRoute, useSavedEtrikeRoute } from "@/hooks/useSavedEtrikeRoute";
import { useTouchGuard } from "@/hooks/useTouchGuard";
import { ejeepHomeState, lguHomeView } from "@/lib/driver-mode";
import { endDutyBody, shouldRefetchProfileAfter } from "@/lib/etrike-route-view";
import { noAnswerRetryMs } from "@/lib/lgu-signal";
import { shiftWords } from "@/lib/shift-words";
import { dutyBusy } from "@/lib/shown-duty";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { QuestionSheet } from "@/components/ui/QuestionSheet";
import { StateView, type StateAction } from "@/components/ui/StateView";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { minTarget, radius, space, typography } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { NotAssignedView } from "@/components/NotAssignedView";
import {
  OtherTerminals,
  TrikeTerminalDetails,
  TrikeTerminalSheets,
  WalkUpButton,
  terminalStrips,
} from "@/components/TrikeTerminalPanel";
import { DriverMapHome } from "@/components/home/DriverMapHome";
import { OnlineButton } from "@/components/home/OnlineButton";
import { useHomePosition } from "@/hooks/useHomePosition";
import { useFinishedRide } from "@/hooks/useFinishedRide";
import { useRingSilence } from "@/hooks/useRingSilence";
import { useScreenVisible } from "@/hooks/useTripChat";
import { useNoSignal } from "@/hooks/useTrikeSignal";
import { useTrikeTerminal } from "@/hooks/useTrikeTerminal";
import { useOfferSecondsLeft } from "@/hooks/useOfferSecondsLeft";
import { OFFER_TRIPS_PARAMS, offerTripsQueryKey } from "@/components/RideOfferWatcher";
import { PaidNotice } from "@/components/PaidNotice";
import { RingOffNotice } from "@/components/RingOffNotice";
import { cleanAddress } from "@/lib/clean-address";
import { pesoText } from "@/lib/earnings-view";
import { clearFinishedRide, ratePassengerPath } from "@/lib/finished-ride";
import { earningsPill } from "@/lib/home-pill";
import { HOME_NO_POSITION_HINT } from "@/lib/home-position";
import { openRide } from "@/lib/open-rides";
import { offerPath } from "@/lib/ride-offer";
import { driverGreeting } from "@/lib/greeting";
import { AlwaysLocationNotice } from "@/components/AlwaysLocationNotice";
import {
  goOfflineQuestion,
  offlineBlockedMessage,
  onlineButtonLine,
  trikeHomeMain,
  trikeHomeNotice,
} from "@/lib/trike-home";
import { vehicleIconName, vehicleKindLabel } from "@/lib/vehicle-icon";

const WORDS = shiftWords(APP_VARIANT);

/**
 * One screen component per mode, so no hook ever runs conditionally: the
 * C-trike build is always on-demand; the LGU build picks its mode from the
 * signed-in account.
 */
export default function DriveScreen() {
  if (APP_VARIANT === "trike") return <OnDemandDriveScreen />;
  return <LguDriveContent />;
}

/** "End duty" for the views without a panel: it works in every state. Undefined off duty. */
function useEndDuty(): StateAction | undefined {
  const driver = useDriverStatus();
  if (driver.duty !== "on") return undefined;
  return { title: WORDS.end, onPress: () => { void driver.goOffline(); }, loading: dutyBusy(driver) };
}

/**
 * The same while the vehicle is not known yet. `asks`: this driver's e-trike
 * route is on the phone, so passengers may be waiting and one tap must not end
 * the duty. `page`: what Home shows; another one takes the question away.
 */
function useEtrikeEndDuty(asks: boolean, page: string) {
  const endDuty = useEndDuty();
  const onDuty = !!endDuty;
  const [asking, setAsking] = useState(false);
  // The duty can also end by itself.
  useEffect(() => setAsking(false), [onDuty, page]);
  // The question comes where the button was: a double tap must not answer it.
  const press = useTouchGuard(`${asking}|${onDuty}|${page}`);
  return {
    endDuty: endDuty && asks ? { ...endDuty, onPress: press(() => setAsking(true)) } : endDuty,
    question: (
      <QuestionSheet
        visible={asking && asks && !!endDuty}
        title="End duty?"
        body={endDutyBody(null)}
        keepTitle="Keep driving"
        endTitle={WORDS.end}
        onKeep={press(() => setAsking(false))}
        onEnd={press(() => {
          setAsking(false);
          endDuty?.onPress();
        })}
      />
    ),
  };
}

/** Task 44: the SOS button stays reachable in every state (Part 17), first in each state view. */
function AssignmentErrorView({
  endDuty,
  announce,
  onRetry,
}: {
  endDuty: StateAction | undefined;
  announce?: boolean;
  onRetry: () => void;
}) {
  return (
    <StateView
      fill
      kind="error"
      announce={announce}
      title="Couldn't load your work for today."
      body="Please try again."
      leading={<SosButton style={{ alignSelf: "center" }} />}
      action={{ title: "Try again", onPress: onRetry }}
      secondaryAction={endDuty}
    />
  );
}

/** MOVE LGU Driver: e-jeep runs or the e-trike route, from the account's service class. */
function LguDriveContent() {
  const profile = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), refetchInterval: (query) => noAnswerRetryMs(query.state) },
  });
  const profileView = useDataView(profile);
  // The e-trike route kept on this phone, for a start without signal.
  const savedRoute = useSavedEtrikeRoute(useAuth().user?.id);
  const notEtrike = !!profile.data && profile.data.driverProfile?.serviceClass !== "etrike";
  useEffect(() => {
    if (notEtrike) forgetEtrikeRoute();
  }, [notEtrike]);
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
    profileFailedByNetwork: profileView === "no_signal",
    savedEjeepService: !!savedRuns.data?.service,
    savedEtrikeRoute: savedRoute === undefined ? undefined : savedRoute !== null,
  });
  const { endDuty, question } = useEtrikeEndDuty(!!savedRoute, view);
  if (view === "error")
    return (
      <WithLocationChip>
        <AssignmentErrorView endDuty={endDuty} onRetry={() => { profile.refetch(); }} />
        {question}
      </WithLocationChip>
    );
  if (view === "waiting")
    return (
      <WithLocationChip>
        <StateView
          fill
          kind="offline"
          title="No signal"
          body="Your route or trips will show when it's back."
          leading={<SosButton style={{ alignSelf: "center", marginBottom: space.md }} />}
          secondaryAction={endDuty}
        />
        {question}
      </WithLocationChip>
    );
  // The mode is not known yet, so this is not "Loading your trips…".
  if (view === "loading")
    return (
      <WithLocationChip>
        <StateView
          fill
          kind="loading"
          title="Loading…"
          leading={<SosButton style={{ alignSelf: "center" }} />}
          secondaryAction={endDuty}
        />
        {question}
      </WithLocationChip>
    );
  return view === "etrike" ? <EtrikeRoutePanel /> : <EjeepRunsContent />;
}

function EjeepRunsContent() {
  const profile = useGetProfile();
  const endDuty = useEndDuty();
  // Only e-jeep mode ever calls the operator endpoints.
  const assignment = useListFixedLoopOperatorRuns({ date: getManilaDate() }, { query: { queryKey: getListFixedLoopOperatorRunsQueryKey({ date: getManilaDate() }), enabled: profile.data?.user.role === "driver", refetchInterval: useFixedLoopPoll(15_000) } });
  // Task 44: the SOS button stays reachable in every Runs state (Part 17),
  // first in each state view.
  const service = assignment.data?.service;
  const state = ejeepHomeState({
    service,
    view: useDataView(assignment),
    profileView: useDataView(profile),
    failed: assignment.isError,
    refused: assignment.isError && shouldRefetchProfileAfter(assignment.error),
  });
  // It has its own place for the location chip.
  if (state === "ready" && service) return <FixedLoopOperatorPanel service={service} />;
  return (
    <WithLocationChip>
      {state === "loading" ? (
        <StateView
          fill
          kind="loading"
          title="Loading your trips…"
          leading={<SosButton style={{ alignSelf: "center" }} />}
          secondaryAction={endDuty}
        />
      ) : state === "no_signal" ? (
        <StateView
          fill
          kind="offline"
          title="No signal"
          body="Your trips will show when it's back."
          leading={<SosButton style={{ alignSelf: "center", marginBottom: space.md }} />}
          secondaryAction={endDuty}
        />
      ) : state === "error" ? (
        <AssignmentErrorView endDuty={endDuty} announce={false} onRetry={() => { profile.refetch(); assignment.refetch(); }} />
      ) : (
        <NotAssignedView
          mode="ejeep"
          onCheck={() => {
            // The office may have moved this account to an e-trike instead.
            void profile.refetch();
            return assignment.refetch();
          }}
        />
      )}
    </WithLocationChip>
  );
}

/** The recenter button's size and its gap to the buttons under it. */
const RECENTER_ROOM = minTarget + space.md;

function OnDemandDriveScreen() {
  const colors = useColors();
  const router = useRouter();
  const window = useWindowDimensions();
  const { isOnline, duty, toggling: switching, restoring, error, needsAlwaysLocation, goOnline, goOffline } =
    useDriverStatus();
  const on = duty === "on";
  // No "Go online" while a saved shift is being restored either (review M2).
  const toggling = dutyBusy({ duty, toggling: switching, restoring });
  const position = useHomePosition();
  const ring = useRingSilence();
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Manila day (final review B minor 4): the UTC date is yesterday before 08:00.
  const today = getManilaDate();
  const { data: profile } = useGetProfile();
  const account = useAuth().user;
  const {
    data: earnings,
    dataUpdatedAt: earningsReadAt,
    isError,
    isFetching: earningsFetching,
    refetch: refetchEarnings,
  } = useGetEarnings({ startDate: today, endDate: today });
  // Both are only read here: RideOfferWatcher asks for the rides (off duty the
  // driver gate does), useTrikeTerminal for the walk-up, on and off duty.
  const offers = useListTrips(OFFER_TRIPS_PARAMS, {
    query: { queryKey: offerTripsQueryKey(), enabled: false },
  });
  const { data, dataUpdatedAt } = offers;
  const walkUpPoll = useGetCurrentWalkUpTrip({
    query: { queryKey: getGetCurrentWalkUpTripQueryKey(), enabled: false },
  });
  const noSignal = useNoSignal(offers, walkUpPoll);
  const incoming = useMemo(
    () => data?.trips?.find((trip) => trip.status === "matched"),
    [data],
  );
  const active = useMemo(() => openRide(data?.trips), [data]);
  const offerSeconds = useOfferSecondsLeft(incoming, dataUpdatedAt);
  const pickupText = cleanAddress(incoming?.pickupAddress, "Pickup location");
  const dropoffText = cleanAddress(incoming?.dropoffAddress, "Destination");
  const fareText = pesoText(incoming?.fareAmount);
  const paid = useFinishedRide({ detailsOpen, setDetailsOpen, request: !!incoming && offerSeconds > 0 });

  const terminal = useTrikeTerminal({ hasActiveTrip: !!active, hasOffer: !!incoming });

  const todayRow = earnings?.earnings?.[0];
  const trips = todayRow?.tripCount ?? 0;
  const pillDuty = { online: on, checking: duty === "checking", noSignal };
  const pill = earningsPill(
    earnings
      ? { ...pillDuty, state: "ready", pesos: todayRow?.totalEarnings ?? 0, trips }
      : { ...pillDuty, state: isError && !earningsFetching ? "error" : "loading" },
  );
  const openEarnings = () => router.push("/earnings");
  // One trip screen per tap (rule 7): a double tap must not push two.
  const tripOpenedAt = useRef(0);
  const openTrip = (id: number, path: string = offerPath(id)) => {
    const now = Date.now();
    if (now - tripOpenedAt.current < 1500) return;
    tripOpenedAt.current = now;
    router.push(path as never);
  };

  const myVehicle = {
    serviceClass: profile?.driverProfile?.serviceClass,
    vehicleType: profile?.driverProfile?.vehicleType,
    variant: APP_VARIANT,
  };
  const vehicleIcon = vehicleIconName(myVehicle);
  const vehicleLabel = vehicleKindLabel(myVehicle);

  // Final review B-I1: no go-offline while a trip or walk-up is active, as
  // the E-Jeep panel does for a run. The trail would otherwise stop mid-trip.
  const gate = useDriverGate();
  const work = gate.activeWork;
  const tripOpen = !!active || (work !== "unknown" && work.trip);
  const walkUpOpen = !!terminal.walkUp || (work !== "unknown" && work.walkUp);
  const offlineBlocked = on && (tripOpen || walkUpOpen);
  const [asked, setAsked] = useState(false);
  const toggle = () => {
    if (offlineBlocked) return;
    if (!on) void goOnline();
    else if (terminal.card.kind === "queued") setAsked(true);
    else void goOffline();
  };

  const notice = trikeHomeNotice({
    offer: !!incoming && offerSeconds > 0,
    paid: paid !== null,
    error: !!error,
    locationOff: useLocationSettingsNeeded(),
    offlineBlocked,
    queueDropped: !!terminal.droppedNotice,
    needsAlwaysLocation,
    isOnline: duty !== "off",
    positionKnown: position.point !== null,
  });
  const question = goOfflineQuestion({
    asked,
    canEnd: on && !offlineBlocked,
    request: notice === "offer",
    inFront: useScreenVisible(),
    card: terminal.card,
  });
  // Gone by itself: it does not come back when the request is over.
  useEffect(() => {
    if (asked && question === null) setAsked(false);
  }, [asked, question]);
  // The question comes where the switch is: a double tap must neither answer it nor ask it again.
  const press = useTouchGuard(String(question !== null));

  const main = trikeHomeMain({ tripId: active?.id, walkUp: !!terminal.walkUp });
  const line = onlineButtonLine({
    busy: toggling,
    on,
    isOnline,
    workOpen: tripOpen || walkUpOpen,
    locationOff: gate.locationOff,
    noSignal,
  });
  const onlineButton = duty === "checking" ? null : (
    <OnlineButton
      kind={on ? "on" : "go"}
      title={on ? "Online" : "Go online"}
      subtitle={line ?? undefined}
      busy={toggling}
      // In a line the driver is asked first, and that would cover the ride request.
      disabled={toggling || offlineBlocked || (terminal.card.kind === "queued" && notice === "offer")}
      onPress={press(toggle)}
      a11yLabel={["Online for ride requests", line].filter(Boolean).join(". ")}
      besideButton={terminal.walkUpOffered}
    />
  );

  // Notices are see-through: over the map they need a ground.
  const ground = [styles.noticeGround, { backgroundColor: colors.background }];
  const blockedText = offlineBlockedMessage({ trip: tripOpen, walkUp: walkUpOpen });

  const details = (
    <View style={styles.details}>
      {main !== "switch" && onlineButton}
      {/* The open sheet covers the notice on the map. */}
      {offlineBlocked && (
        <Notice tone="info" icon="lock">
          {blockedText}
        </Notice>
      )}
      <TrikeTerminalDetails terminal={terminal} offline={noSignal} />
      <OtherTerminals terminal={terminal} />
      <StatRow>
        <StatTile
          label="Earnings today"
          // Unknown until loaded: never a false ₱0.
          value={pesoText(earnings ? (todayRow?.totalEarnings ?? 0) : null)}
          actionLabel="View breakdown"
          link
          onPress={openEarnings}
        />
        <StatTile
          label="Trips completed"
          value={earnings ? `${trips}` : "--"}
          unit={trips === 1 ? "trip" : "trips"}
          actionLabel="View earnings"
          link
          onPress={openEarnings}
        />
      </StatRow>
      <AlwaysLocationNotice />
      {isOnline && <RingOffNotice ring={ring} />}
      <Card style={styles.vehicle} accessible accessibilityLabel={`Your vehicle: ${vehicleLabel}, Registered MOVE vehicle`}>
        <View style={[styles.vehicleIcon, { backgroundColor: colors.secondary }]}>
          <MaterialCommunityIcons name={vehicleIcon} size={24} color={colors.accent} />
        </View>
        <View style={styles.vehicleText}>
          <Text style={[styles.vehicleOverline, { color: colors.mutedForeground }]}>Your vehicle</Text>
          <Text style={[styles.vehicleName, { color: colors.foreground }]}>Registered MOVE vehicle</Text>
        </View>
      </Card>
    </View>
  );

  return (
    <>
      <DriverMapHome
        map={(padding) => (
          <RouteMap
            fill
            driver={position.point}
            driverIcon={vehicleIcon}
            near={position.near}
            followDriver
            mapPadding={padding}
            // At the bottom: the notices are at the top.
            recenterTop={window.height - padding.bottom - RECENTER_ROOM}
            accessibilityLabel={position.point ? "Map of your position" : "Map of Apayao"}
          />
        )}
        avatarInitials={driverGreeting(profile?.user?.fullName).initial ?? account?.initial ?? ""}
        onAvatar={() => router.push("/profile")}
        avatarA11y="Your profile"
        pill={{
          dot: pill.dot,
          tone: pill.tone,
          text: pill.text,
          a11y: pill.a11y,
          onPress: pill.retry ? () => void refetchEarnings() : openEarnings,
        }}
        notices={
          <>
            {notice === "offer" && incoming && (
              <View style={[ground, styles.offer, { borderColor: colors.accent }]}>
                <Text
                  accessibilityLabel={`New ride request. Pickup: ${pickupText}. Drop-off: ${dropoffText}. Fare ${fareText}. ${offerSeconds} seconds left to respond.`}
                  style={[styles.offerText, { color: colors.foreground }]}
                >
                  {`New ride request · ${offerSeconds} s`}
                </Text>
                <Button
                  title="View"
                  accessibilityLabel="View the ride request"
                  onPress={() => openTrip(incoming.id)}
                />
              </View>
            )}
            {notice === "paid" && paid && (
              <PaidNotice
                ride={paid}
                today={{ pesos: todayRow?.totalEarnings ?? 0, trips, readAt: earningsReadAt }}
                onRate={() => {
                  openTrip(paid.tripId, ratePassengerPath(paid.tripId));
                  clearFinishedRide();
                }}
                style={ground}
              />
            )}
            {notice === "error" && (
              <View style={ground}>
                <Notice tone="error">{error}</Notice>
              </View>
            )}
            {notice === "location_off" && <LocationSettingsChip />}
            {notice === "offline_blocked" && (
              <View style={ground}>
                <Notice tone="info" icon="lock">
                  {blockedText}
                </Notice>
              </View>
            )}
            {notice === "queue_dropped" && (
              <View style={ground}>
                <Notice tone="info" announce onDismiss={terminal.dismissDroppedNotice}>
                  {terminal.droppedNotice}
                </Notice>
              </View>
            )}
            {notice === "always_location" && <AlwaysLocationNotice style={[ground, styles.noticePadding]} />}
            {notice === "ring_off" && <RingOffNotice ring={ring} style={[ground, styles.noticePadding]} />}
            {notice === "no_position" && (
              <View style={ground}>
                <Notice tone="info" icon="map-pin">
                  {HOME_NO_POSITION_HINT}
                </Notice>
              </View>
            )}
          </>
        }
        // These two go by themselves after some seconds.
        noticesInFront={notice === "offer" || notice === "paid"}
        strips={terminalStrips(terminal, noSignal, () => setDetailsOpen(true))}
        primary={
          main === "trip" && active ? (
            <Button
              title="Continue active trip"
              size="lg"
              wrap
              icon={<Feather name="navigation" size={18} color={colors.accentForeground} />}
              onPress={() => openTrip(active.id)}
              style={styles.mainButton}
            />
          ) : main === "walk_up" ? (
            <Button
              title="Finish walk-up"
              size="lg"
              wrap
              icon={<Feather name="check" size={18} color={colors.accentForeground} />}
              onPress={terminal.openFare}
              disabled={terminal.walkUpBusy}
              accessibilityHint="Enter the fare and finish the trip"
              style={styles.mainButton}
            />
          ) : (
            onlineButton
          )
        }
        secondary={terminal.walkUpOffered ? <WalkUpButton terminal={terminal} /> : undefined}
        detailsTitle="Today"
        details={details}
        detailsOpen={detailsOpen}
        onDetailsOpenChange={setDetailsOpen}
      />
      <TrikeTerminalSheets terminal={terminal} />
      <QuestionSheet
        visible={question !== null}
        title="Go offline?"
        body={question ?? ""}
        keepTitle="Stay online"
        endTitle="Go offline"
        onKeep={press(() => setAsked(false))}
        onEnd={press(() => {
          setAsked(false);
          void goOffline();
        })}
      />
    </>
  );
}

const styles = StyleSheet.create({
  noticeGround: { borderRadius: radius.md },
  noticePadding: { padding: space.sm },
  offer: {
    borderWidth: 2,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  offerText: { ...typography.h3, flexShrink: 1 },
  mainButton: { minHeight: 72 },
  details: { gap: space.md },
  vehicle: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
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

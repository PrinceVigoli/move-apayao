import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  controlFixedLoopRun,
  getDriverManifest,
  getGetFixedLoopManifestQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  getManilaDate,
  manilaDatePlus,
  useGetFixedLoopManifest,
  useGetProfile,
  useListFixedLoopOperatorRuns,
  type FixedLoopOperatorService,
  type FixedLoopReservation,
  type FixedLoopRun,
} from "@workspace/api-client-react";
import { DriverMapHome } from "@/components/home/DriverMapHome";
import { BookedPassengerCard } from "@/components/ejeep/BookedPassengerCard";
import { EjeepBottomBar } from "@/components/ejeep/EjeepBottomBar";
import { EjeepSheet } from "@/components/ejeep/EjeepSheet";
import { LguRouteMap } from "@/components/LguRouteMap";
import { LocationSettingsChip, useLocationSettingsNeeded } from "@/components/LocationSettingsChip";
import { Notice } from "@/components/ui/Notice";
import { radius, space } from "@/constants/theme";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useBookedCard } from "@/hooks/useBookedCard";
import { useColors } from "@/hooks/useColors";
import { useDataView } from "@/hooks/useDataView";
import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { useHomePosition } from "@/hooks/useHomePosition";
import { useEjeepVoice } from "@/hooks/useLguVoice";
import { useMapRoutes } from "@/hooks/useMapRoutes";
import { usePassengerPins } from "@/hooks/usePassengerPins";
import { useRunTaps, useUnsentTaps } from "@/hooks/useRunTaps";
import { bookedPeople, bookedPlaces } from "@/lib/booked-near";
import { newWorkBlockedMessage } from "@/lib/driver-gates";
import { startDuty } from "@/lib/driver-mode";
import {
  barKey,
  boardingRefusal,
  cancelTripQuestion,
  ejeepBar,
  ejeepHomeNotice,
  ejeepLguStops,
  ejeepPill,
  ejeepStrips,
  ejeepTripState,
  endTripQuestion,
  firstName,
  isDayOver,
  isLate,
  isOver,
  isUnderWay,
  nextOnRoute,
  nextRunAfter,
  noTripText,
  pastNextStop,
  peopleBooked,
  placesOf,
  runsWithTaps,
  sendTripControl,
  sheetPassengers,
  shownTripId,
  tooEarlyText,
  tripName,
  unmarkedBookings,
  type EjeepMainAction,
  type PassengerAction,
} from "@/lib/ejeep-home";
import { driverGreeting } from "@/lib/greeting";
import { livePoint } from "@/lib/home-position";
import { runLine } from "@/lib/lgu-map";
import { setLocationCadence } from "@/lib/location-task";
import { ejeepLine } from "@/lib/map-routes";
import { isDeviceOffline } from "@/lib/offline-errors";
import { ejeepServerRules } from "@/lib/old-server";
import { addRunTap, dismissLostTaps, flushRunTaps, undoRunTap, unsentRunTaps } from "@/lib/run-taps";
import { tripCache } from "@/lib/run-taps-cache";
import { lostText, waitingText, type TapAction } from "@/lib/run-taps-core";
import { dutyBusy } from "@/lib/shown-duty";
import { AlwaysLocationNotice } from "./AlwaysLocationNotice";

const OFF_DUTY_LINE = "Passengers can't see your e-jeep.";

type ControlAction = "boarding" | "start" | "cancel" | "finish";

/** The phone's time, so the next trip and the hints follow it without a new answer. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 15_000);
    // Timers may have stood still in the background.
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") tick();
    });
    return () => {
      clearInterval(timer);
      app.remove();
    };
  }, []);
  return now;
}

/**
 * The e-jeep driver's home: the trip on a full-screen map, one main button for
 * each state, and "+ 1" and "− 1" while people get on and off. Every tap goes
 * through the tap list on the phone (lib/run-taps.ts), so it works without
 * signal. Which trip, and what is said: lib/ejeep-home.ts.
 */
export default function FixedLoopOperatorPanel({ service }: { service: FixedLoopOperatorService }) {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const driver = useDriverStatus();
  const onDuty = driver.duty === "on";
  const checking = driver.duty === "checking";
  const profile = useGetProfile();
  const account = useAuth().user;
  // Saved runs can be on screen before this session's profile is.
  const start = startDuty({ profileLoaded: !!profile.data, profileView: useDataView(profile) });
  const gate = useDriverGate();
  const position = useHomePosition();
  const locationOff = useLocationSettingsNeeded();
  const me = livePoint(position, gate.locationOff);
  const nowMs = useNow();

  const [detailsOpen, setDetailsOpen] = useState(false);
  /** The day and the trip looked at in Details. */
  const [day, setDay] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  /** The trip just driven: it stays, finished, until "Next trip". */
  const [kept, setKept] = useState<number | null>(null);

  const today = getManilaDate(new Date(nowMs));
  const poll = useFixedLoopPoll(15_000);
  const runsOf = (date: string) => ({
    query: { queryKey: getListFixedLoopOperatorRunsQueryKey({ date }), refetchInterval: poll },
  });
  const todays = useListFixedLoopOperatorRuns({ date: today }, runsOf(today));
  const todaysView = useDataView(todays);
  const departures = useListFixedLoopOperatorRuns({ date: day ?? today }, runsOf(day ?? today));
  const departuresView = useDataView(departures);
  // A trip nobody ended yesterday can still be ended. The driver gate keeps this list fresh.
  const yesterday = manilaDatePlus(today, -1);
  const yesterdays = useListFixedLoopOperatorRuns(
    { date: yesterday },
    { query: { queryKey: getListFixedLoopOperatorRunsQueryKey({ date: yesterday }), enabled: false } },
  );

  const unsent = useUnsentTaps();
  const runs = runsWithTaps(
    [...(yesterdays.data?.runs ?? []).filter((item) => isUnderWay(item.status)), ...(todays.data?.runs ?? [])],
    unsent,
  );
  const runId = shownTripId({ runs, chosen, kept, sheetOpen: detailsOpen, nowMs });
  const manifest = useGetFixedLoopManifest(runId ?? 0, {
    query: {
      queryKey: getGetFixedLoopManifestQueryKey(runId ?? 0),
      queryFn: ({ signal }) => getDriverManifest(runId ?? 0, { signal }),
      enabled: !!runId,
      refetchInterval: useFixedLoopPoll(5_000),
    },
  });
  const manifestView = useDataView(manifest);
  const taps = useRunTaps(runId, manifest.data);
  const load = taps.run?.load ?? null;
  const tickets = taps.run?.reservations ?? [];
  const rules = manifest.data ? ejeepServerRules(manifest.data) : null;
  const known: FixedLoopRun | undefined =
    manifest.data?.run ?? [...runs, ...(departures.data?.runs ?? [])].find((item) => item.id === runId);
  const run =
    known && taps.run
      ? { ...known, status: taps.run.status, currentStopIndex: taps.run.currentStopIndex }
      : (known ?? null);
  const status = run?.status ?? null;
  const active = isUnderWay(status);

  // The trip was read after the list: another phone or the office changed it.
  const read = manifest.data?.run;
  const listed = todays.data?.runs.find((item) => item.id === read?.id);
  const listIsOld = !!read && !!listed && listed.status !== read.status && manifest.dataUpdatedAt > todays.dataUpdatedAt;
  useEffect(() => {
    if (listIsOld && read) tripCache(queryClient).keepRun(read);
  }, [listIsOld, read, queryClient]);

  useEffect(() => {
    if (active && runId !== null) setKept(runId);
  }, [active, runId]);
  // The server shows a finished trip only until the day after it.
  const keptIsOld = !!read && read.id === kept && isOver(read.status) && read.serviceDate < yesterday;
  useEffect(() => {
    if (keptIsOld) setKept(null);
  }, [keptIsOld]);

  // Send the e-jeep position every 5 s while any run is boarding or on the road.
  const runInProgress = active || runs.some((item) => isUnderWay(item.status));
  useEffect(() => {
    setLocationCadence(runInProgress ? "run" : "idle").catch((e) => console.warn("[bg-location] cadence change failed:", e));
  }, [runInProgress]);
  useEffect(() => () => {
    setLocationCadence("run").catch(() => {});
  }, []);

  // --- What the driver does ------------------------------------------------------------------

  /**
   * Why the last step was refused. It goes when the trip or the duty changes.
   * `atEnd`: next to the buttons that end a trip. `early`: until it is time.
   */
  const [refusal, setRefusal] = useState<{ text: string; atEnd?: boolean; early?: boolean } | null>(null);
  useEffect(() => setRefusal(null), [runId, status, driver.isOnline]);
  const stillEarly = !!run && tooEarlyText(run, nowMs) !== null;
  useEffect(() => {
    if (!stillEarly) setRefusal((shown) => (shown?.early ? null : shown));
  }, [stillEarly]);

  const tap = async (action: TapAction) => {
    if (runId === null) return;
    setRefusal(null);
    const result = await addRunTap({ runId, ...action });
    if (!result.ok && result.reason === "full") setRefusal({ text: "No place left. 1 person was not counted." });
    if (!result.ok && result.reason === "signed_out") setRefusal({ text: "This tap was not saved. Sign in again." });
  };
  const undo = () => {
    void Haptics.selectionAsync();
    if (runId !== null) void undoRunTap(runId);
  };

  const pins = usePassengerPins(runId, !!run && !isOver(run.status));
  const places = run ? bookedPlaces({ run, reservations: tickets, me, pins, rules }) : [];
  const card = useBookedCard(places);

  const [busy, setBusy] = useState<ControlAction | null>(null);
  const acting = useRef(false);
  const act = async (action: ControlAction) => {
    if (!run || acting.current) return;
    setRefusal(null);
    // Task 36: a deferred gate blocks starting a run (new work). Moving or
    // ending a run already under way is never blocked (rule 13).
    if (action === "boarding") {
      const blocked = newWorkBlockedMessage(gate);
      if (blocked) {
        setRefusal({ text: blocked });
        return;
      }
    }
    acting.current = true;
    setBusy(action);
    try {
      const trips = tripCache(queryClient);
      const result = await sendTripControl({
        action,
        unsent: unsentRunTaps,
        flush: flushRunTaps,
        offline: isDeviceOffline,
        send: () =>
          controlFixedLoopRun(run.id, {
            action,
            ...(action === "cancel" || action === "finish" ? { confirmAlighted: true } : {}),
          }),
      });
      if ("run" in result) {
        trips.keepRun(result.run);
        // Home says how the trip went and has the next one.
        if (action === "finish") setDetails(false);
      } else {
        setRefusal({
          ...(action === "boarding" ? boardingRefusal(run, today, result.refused, Date.now()) : { text: result.refused }),
          atEnd: action === "cancel" || action === "finish",
        });
      }
      // Every list of trips too: a run starting or ending switches the precise
      // location mode now, not at the next poll (Part 24).
      trips.refresh(run.id, true);
    } finally {
      acting.current = false;
      setBusy(null);
    }
  };
  const askCancel = () => {
    if (!run) return;
    const question = cancelTripQuestion(run, today);
    Alert.alert(question.title, question.body, [
      { text: "Keep the trip", style: "cancel" },
      { text: "Nobody is on board. Cancel it", style: "destructive", onPress: () => void act("cancel") },
    ]);
  };

  const askEnd = () => {
    const question = endTripQuestion({
      load,
      openBookings: tickets.filter((ticket) => ticket.status === "confirmed").length,
    });
    Alert.alert(question.title, question.body, [
      { text: "Keep the trip", style: "cancel" },
      { text: "End this trip", style: "destructive", onPress: () => void act("finish") },
    ]);
  };
  const onPassenger = (booking: FixedLoopReservation, kind: PassengerAction) =>
    void tap(
      kind === "off"
        ? { kind, reservationId: booking.id }
        : { kind, reservationId: booking.id, name: booking.passengerName ?? "", places: placesOf(booking) },
    );

  const arrive = () => {
    const next = run?.stops[run.currentStopIndex + 1];
    if (!run || !next) return;
    // An old server does not move on before every booking so far has an answer.
    const open = rules?.answersBookingsBeforeArriving
      ? tickets.filter((ticket) => ticket.status === "confirmed" && ticket.pickupIndex <= run.currentStopIndex)
      : [];
    if (open.length > 0) {
      setRefusal({ text: `First mark ${firstName(open[0].passengerName)}: Hopped on or Not here.` });
      card.ask(open.map((ticket) => ticket.id));
      return;
    }
    void tap({ kind: "arrive", fromIndex: run.currentStopIndex, toName: next.name });
  };
  const nextTrip = () => {
    setKept(null);
    setChosen(null);
  };
  const onMain = (action: EjeepMainAction) => {
    if (action === "start_duty") void driver.goOnline();
    else if (action === "end_duty") {
      nextTrip();
      void driver.goOffline();
    } else if (action === "arrive") arrive();
    else if (action === "next_trip") nextTrip();
    else void act(action);
  };
  const setDetails = (open: boolean) => {
    setDetailsOpen(open);
    // Details opens with the trip of Home, and Home keeps a trip chosen there
    // only if that is one of today's that is still to come.
    setDay(null);
    if (shownTripId({ runs, chosen, kept, sheetOpen: false, nowMs }) !== chosen) setChosen(null);
  };

  // --- What the screen shows -------------------------------------------------------------------

  const roads = useMapRoutes(null);
  const polyline = run ? ejeepLine(roads, run.direction) : null;
  const stops = run?.stops ?? [];
  const stopPlaces = stops.map((s) => `${s.lat},${s.lon}`).join(";");
  const line = useMemo(
    () => runLine({ polyline, stops }),
    // The line is decoded again only when the road or the stops change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [polyline, stopPlaces],
  );
  const way = {
    line: line.find((l) => l.style === "road")?.points ?? null,
    me,
  };
  const said = useEjeepVoice({ run, reservations: tickets, ...way, places, opened: card.opened });

  const state = ejeepTripState({ onDuty, status });
  const nextRun = run ? nextRunAfter(runs, run, nowMs) : null;
  const dutyWaits = dutyBusy(driver);
  const dayOver = isDayOver({ state, onDuty, runs, run, view: todaysView, nowMs });
  const bar = ejeepBar({
    state,
    onDuty,
    checking,
    run,
    load,
    nextRun,
    nowMs,
    serviceOn: service.enabled,
    pastStop: !!run && pastNextStop({ run, ...way }),
    dayOver,
  });
  const pill = ejeepPill({
    state,
    onDuty,
    checking,
    noSignal: [todaysView, runId ? manifestView : null].some((view) => view === "saved" || view === "no_signal"),
    direction: run?.direction ?? null,
  });
  const next = run && nextOnRoute({ run, reservations: tickets, ...way });
  const unmarked = run ? unmarkedBookings({ run, reservations: tickets, ...way }) : [];
  /** "Next" opens the card for who it names or counts, else the details. */
  const openNext = () => {
    const ids = [...unmarked, ...(next?.booking ? [next.booking] : [])].map((booking) => booking.id);
    const answerable = ids.filter((id) => places.some((place) => place.booking.id === id));
    if (answerable.length > 0) card.ask(answerable);
    else setDetails(true);
  };
  const strips = ejeepStrips({
    state,
    run,
    late: !!run && isLate(run, nowMs),
    load,
    counted: rules?.sendsHops ?? false,
    next,
    notMarked: unmarked.length,
    booked: peopleBooked(taps.run?.reservations),
    noTrip: noTripText({ view: todaysView, trips: runs.length }),
    hasNextRun: nextRun !== null,
    dayOver,
  }).map((strip) => ({ ...strip, onPress: strip.key === "next" ? openNext : () => setDetails(true) }));
  const notice = ejeepHomeNotice({
    refused: refusal !== null,
    error: driver.error !== null,
    lost: taps.lost.length > 0,
    locationOff,
    waiting: taps.waiting > 0,
    refreshFailed: manifest.isError && manifestView === "fresh",
    needsAlwaysLocation: driver.needsAlwaysLocation,
    isOnline: driver.duty !== "off",
    positionKnown: position.point !== null,
  });
  // Notices are see-through: over the map they need a ground.
  const ground = [styles.noticeGround, { backgroundColor: colors.background }];
  const refused = refusal && (
    <Notice tone="error" onDismiss={() => setRefusal(null)}>
      {refusal.text}
    </Notice>
  );

  const before = taps.undo && "reservationId" in taps.undo.tap ? taps.undo.tap.reservationId : undefined;
  const passengers = sheetPassengers({
    run: run ?? { status: "scheduled", stops: [], currentStopIndex: 0 },
    reservations: tickets,
    rules,
    justTapped: taps.undo && {
      tap: taps.undo.tap,
      before: manifest.data?.reservations.find((booking) => booking.id === before)?.status ?? null,
    },
  });
  const lost = taps.lost.length > 0 && (
    <Notice tone="error" onDismiss={dismissLostTaps}>
      {taps.lost.map(lostText).join("\n")}
    </Notice>
  );
  const details = (
    <EjeepSheet
      notice={refusal?.atEnd ? lost : (refused ?? lost)}
      endNotice={refusal?.atEnd ? refused : null}
      run={run}
      passengers={passengers}
      manifestView={manifestView}
      manifestFailed={manifest.isError}
      onRetryManifest={() => void manifest.refetch()}
      onPassenger={onPassenger}
      onUndo={undo}
      today={today}
      day={day ?? today}
      onDay={(next) => {
        setDay(next);
        setChosen(null);
      }}
      trips={departures.data?.runs}
      tripsView={departuresView}
      onRetryTrips={() => void departures.refetch()}
      onTrip={setChosen}
      canEnd={status === "on_route" && !!rules?.canEndTrip}
      onEnd={askEnd}
      onCancel={askCancel}
      busy={busy !== null}
      duty={onDuty ? { busy: dutyWaits, locked: runInProgress, onEnd: () => onMain("end_duty") } : null}
    />
  );

  return (
    <DriverMapHome
      map={(padding) => (
        <LguRouteMap
          kind="ejeep"
          stops={run ? ejeepLguStops(run, tickets) : []}
          line={line}
          me={position.point}
          near={position.near}
          people={bookedPeople(tickets, pins)}
          onPersonPress={(id) => {
            if (places.some((place) => String(place.booking.id) === id)) card.ask([Number(id)]);
          }}
          fit={driver.isOnline || active ? "follow" : "route"}
          padding={padding}
          accessibilityLabel={run ? `Route map: ${tripName(run)}` : "Map"}
        />
      )}
      avatarInitials={driverGreeting(profile.data?.user.fullName).initial ?? account?.initial ?? ""}
      onAvatar={() => router.push("/profile")}
      avatarA11y="Your profile"
      pill={{ ...pill, onPress: () => setDetails(true) }}
      notices={
        <>
          {notice === "refused" && <View style={ground}>{refused}</View>}
          {notice === "error" && (
            <View style={ground}>
              <Notice tone="error">{driver.error}</Notice>
            </View>
          )}
          {notice === "lost" && <View style={ground}>{lost}</View>}
          {notice === "location_off" && <LocationSettingsChip />}
          {notice === "waiting" && (
            <View style={ground}>
              <Notice tone="warning" icon="upload-cloud">
                {waitingText(taps.waiting)}
              </Notice>
            </View>
          )}
          {notice === "refresh_failed" && (
            <View style={ground}>
              <Notice tone="warning" icon="alert-circle">
                Couldn't refresh. Showing saved information.
              </Notice>
            </View>
          )}
          {notice === "always_location" && <AlwaysLocationNotice style={[ground, styles.noticePadding]} />}
          {notice === "no_position" && (
            <View style={ground}>
              <Notice tone="info" icon="map-pin">
                Start duty to show your position on the map.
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
      strips={strips}
      primary={
        <EjeepBottomBar
          bar={bar}
          shownKey={barKey(runId, state, bar)}
          undo={taps.undo}
          onBoard={load?.onBoard ?? null}
          onUndo={undo}
          onHop={(kind) => {
            card.holdBack();
            void tap({ kind });
          }}
          onMain={onMain}
          busy={busy !== null}
          duty={{ busy: dutyWaits, startDisabled: start.disabled, note: start.note ?? OFF_DUTY_LINE }}
        />
      }
      bottomOverride={
        card.shown.length > 0 ? (
          <BookedPassengerCard
            shown={card.shown}
            stops={stops}
            onAnswer={onPassenger}
            onLater={card.later}
            undo={taps.undo}
            onBoard={load?.onBoard ?? null}
            onUndo={undo}
          />
        ) : undefined
      }
      detailsTitle="Trip details"
      details={details}
      detailsOpen={detailsOpen}
      onDetailsOpenChange={setDetails}
    />
  );
}

const styles = StyleSheet.create({
  noticeGround: { borderRadius: radius.md },
  noticePadding: { padding: space.sm },
});

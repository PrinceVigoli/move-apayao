import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import {
  bookingRequestId,
  controlFixedLoopRun,
  formatManilaDay,
  formatManilaTime,
  getDriverManifest,
  getGetFixedLoopAvailabilityQueryKey,
  getGetFixedLoopManifestQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  getManilaDate,
  manilaDatePlus,
  useGetFixedLoopAvailability,
  useGetFixedLoopManifest,
  useGetProfile,
  useListFixedLoopOperatorRuns,
  useRecordFixedLoopWalkIn,
  type FixedLoopOperatorService,
  type FixedLoopReservation,
  type FixedLoopRun,
} from "@workspace/api-client-react";
import { DriverMapHome } from "@/components/home/DriverMapHome";
import { EjeepBottomBar } from "@/components/ejeep/EjeepBottomBar";
import { UndoBar } from "@/components/ejeep/UndoBar";
import { LguRouteMap } from "@/components/LguRouteMap";
import { LocationSettingsChip, useLocationSettingsNeeded } from "@/components/LocationSettingsChip";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { Notice } from "@/components/ui/Notice";
import { SkeletonList, StateView } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { font, minTarget, radius, space, typography } from "@/constants/theme";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useColors } from "@/hooks/useColors";
import { useDataView } from "@/hooks/useDataView";
import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { useHomePosition } from "@/hooks/useHomePosition";
import { useMapRoutes } from "@/hooks/useMapRoutes";
import { useRunTaps, useUnsentTaps } from "@/hooks/useRunTaps";
import { APP_VARIANT } from "@/lib/app-variant";
import { reservationCancelNote } from "@/lib/cancel-reasons";
import { newWorkBlockedMessage } from "@/lib/driver-gates";
import { startDuty } from "@/lib/driver-mode";
import {
  ejeepBar,
  ejeepHomeNotice,
  ejeepLguStops,
  ejeepPill,
  ejeepStrips,
  ejeepTripState,
  firstName,
  isLate,
  isOver,
  isUnderWay,
  nextOnRoute,
  nextRunAfter,
  noTripText,
  pastNextStop,
  placesOf,
  runsWithTaps,
  sendTripControl,
  shownTripId,
  tripName,
  unmarkedBookings,
  type EjeepMainAction,
} from "@/lib/ejeep-home";
import { driverGreeting } from "@/lib/greeting";
import { runLine } from "@/lib/lgu-map";
import { setLocationCadence } from "@/lib/location-task";
import { ejeepLine } from "@/lib/map-routes";
import { NO_SIGNAL_BANNER, isDeviceOffline, offlineAwareErrorMessage } from "@/lib/offline-errors";
import { ejeepServerRules } from "@/lib/old-server";
import { addRunTap, dismissLostTaps, flushRunTaps, undoRunTap, unsentRunTaps } from "@/lib/run-taps";
import { tripCache } from "@/lib/run-taps-cache";
import { lostText, waitingText, type TapAction } from "@/lib/run-taps-core";
import { END_DUTY_BLOCKED, shiftWords } from "@/lib/shift-words";
import { statusLabel } from "@/lib/status-label";
import { AlwaysLocationNotice } from "./AlwaysLocationNotice";
import { FixedLoopPlacePicker } from "./FixedLoopPlacePicker";
import { PassengerPickupMap } from "./PassengerPickupMap";

const WORDS = shiftWords(APP_VARIANT);
const OFF_DUTY_LINE = "Passengers can't see your e-jeep.";

type ControlAction = "boarding" | "start" | "cancel";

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
  const profile = useGetProfile();
  // Saved runs can be on screen before this session's profile is.
  const start = startDuty({ profileLoaded: !!profile.data, profileView: useDataView(profile) });
  const gate = useDriverGate();
  const position = useHomePosition();
  const locationOff = useLocationSettingsNeeded();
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

  // Send the e-jeep position every 5 s while any run is boarding or on the road.
  const runInProgress = active || runs.some((item) => isUnderWay(item.status));
  useEffect(() => {
    setLocationCadence(runInProgress ? "run" : "idle").catch((e) => console.warn("[bg-location] cadence change failed:", e));
  }, [runInProgress]);
  useEffect(() => () => {
    setLocationCadence("run").catch(() => {});
  }, []);

  // --- What the driver does ------------------------------------------------------------------

  /** Why the last step was refused. It goes when the trip or the duty changes. */
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => setRefusal(null), [runId, status, driver.isOnline]);

  const tap = async (action: TapAction) => {
    if (runId === null) return;
    setRefusal(null);
    const result = await addRunTap({ runId, ...action });
    if (!result.ok && result.reason === "full") setRefusal("No place left. 1 person was not counted.");
    if (!result.ok && result.reason === "signed_out") setRefusal("This tap was not saved. Sign in again.");
  };
  const undo = () => {
    void Haptics.selectionAsync();
    if (runId !== null) void undoRunTap(runId);
  };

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
        setRefusal(blocked);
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
        send: () => controlFixedLoopRun(run.id, { action, ...(action === "cancel" ? { confirmAlighted: true } : {}) }),
      });
      if ("run" in result) trips.keepRun(result.run);
      else setRefusal(result.refused);
      // Every list of trips too: a run starting or ending switches the precise
      // location mode now, not at the next poll (Part 24).
      trips.refresh(run.id, true);
    } finally {
      acting.current = false;
      setBusy(null);
    }
  };
  const askCancel = () =>
    Alert.alert(
      "Cancel this trip?",
      "Do this only when nobody is on board. Every booking on this trip will be cancelled.",
      [
        { text: "Keep the trip", style: "cancel" },
        { text: "Nobody is on board. Cancel it", style: "destructive", onPress: () => void act("cancel") },
      ],
    );

  const arrive = () => {
    const next = run?.stops[run.currentStopIndex + 1];
    if (!run || !next) return;
    // An old server does not move on before every booking so far has an answer.
    const first = rules?.answersBookingsBeforeArriving
      ? tickets.find((ticket) => ticket.status === "confirmed" && ticket.pickupIndex <= run.currentStopIndex)
      : undefined;
    if (first) {
      setRefusal(`First mark ${firstName(first.passengerName)}: Hopped on or Not here.`);
      setDetails(true);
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
  const places = stops.map((s) => `${s.lat},${s.lon}`).join(";");
  const line = useMemo(
    () => runLine({ polyline, stops }),
    // The line is decoded again only when the road or the stops change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [polyline, places],
  );
  const way = {
    line: line.find((l) => l.style === "road")?.points ?? null,
    me: position.point,
  };

  const state = ejeepTripState({ onDuty: driver.isOnline, status });
  const nextRun = run ? nextRunAfter(runs, run, nowMs) : null;
  const dutyBusy = driver.toggling || driver.restoring;
  const bar = ejeepBar({
    state,
    onDuty: driver.isOnline,
    run,
    load,
    nextRun,
    nowMs,
    serviceOn: service.enabled,
    pastStop: !!run && pastNextStop({ run, ...way }),
  });
  const pill = ejeepPill({
    state,
    onDuty: driver.isOnline,
    noSignal: [todaysView, runId ? manifestView : null].some((view) => view === "saved" || view === "no_signal"),
    direction: run?.direction ?? null,
  });
  const strips = ejeepStrips({
    state,
    run,
    late: !!run && isLate(run, nowMs),
    load,
    counted: rules?.sendsHops ?? false,
    next: run && nextOnRoute({ run, reservations: tickets, ...way }),
    notMarked: run ? unmarkedBookings({ run, reservations: tickets, ...way }).length : 0,
    noTrip: noTripText({ view: todaysView, trips: runs.length }),
    hasNextRun: nextRun !== null,
  }).map((strip) => ({ ...strip, onPress: () => setDetails(true) }));
  const notice = ejeepHomeNotice({
    refused: refusal !== null,
    error: driver.error !== null,
    lost: taps.lost.length > 0,
    locationOff,
    waiting: taps.waiting > 0,
    refreshFailed: manifest.isError && manifestView === "fresh",
    needsAlwaysLocation: driver.needsAlwaysLocation,
    isOnline: driver.isOnline,
    positionKnown: position.point !== null,
  });
  // Notices are see-through: over the map they need a ground.
  const ground = [styles.noticeGround, { backgroundColor: colors.background }];
  const refused = refusal && (
    <Notice tone="error" onDismiss={() => setRefusal(null)}>
      {refusal}
    </Notice>
  );

  // --- The old details, until the details sheet replaces them ------------------------------------

  const [dropoff, setDropoff] = useState(1),
    [seats, setSeats] = useState<number[]>([]),
    [standing, setStanding] = useState<number[]>([]);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const walkIn = useRecordFixedLoopWalkIn();
  const pending = walkIn.isPending || busy !== null;
  const availability = useGetFixedLoopAvailability(
    runId ?? 0,
    { pickupIndex: run?.currentStopIndex ?? 0, dropoffIndex: dropoff },
    {
      query: {
        queryKey: getGetFixedLoopAvailabilityQueryKey(runId ?? 0, {
          pickupIndex: run?.currentStopIndex ?? 0,
          dropoffIndex: dropoff,
        }),
        enabled:
          !!run &&
          active &&
          dropoff > run.currentStopIndex &&
          dropoff < run.stops.length,
        refetchInterval: useFixedLoopPoll(10_000),
      },
    },
  );
  useEffect(() => {
    setSeats([]);
    setStanding([]);
    request.current = null;
    if (run && dropoff <= run.currentStopIndex)
      setDropoff(run.stops.length - 1);
  }, [runId, run?.currentStopIndex, dropoff]);
  useEffect(() => {
    if (!availability.data) return;
    const current = availability.data;
    setSeats((prev) => {
      const next = prev.filter((n) => current.availableSeats.includes(n));
      return next.length === prev.length ? prev : next;
    });
    setStanding((prev) => {
      const next = prev.filter((n) => current.availableStanding.includes(n));
      return next.length === prev.length ? prev : next;
    });
  }, [availability.data]);

  const refresh = () => {
    manifest.refetch();
    departures.refetch();
    availability.refetch();
  };
  const check = (ticket: FixedLoopReservation, kind: "board" | "no_show") =>
    void tap({ kind, reservationId: ticket.id, name: ticket.passengerName ?? "", places: placesOf(ticket) });
  const recordWalkIn = () => {
    if (!run || !active || pending || seats.length + standing.length === 0)
      return;
    const fingerprint = JSON.stringify({
      runId: run.id,
      pickup: run.currentStopIndex,
      dropoff,
      seats,
      standing,
    });
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, key: bookingRequestId() };
    walkIn.mutate(
      {
        id: run.id,
        data: {
          dropoffIndex: dropoff,
          // The stop the operator chose; refused if the run's stops changed.
          dropoffKey: run.stops[dropoff]?.key,
          seats,
          standing,
          requestId: request.current!.key,
        },
      },
      {
        onSuccess: () => {
          setSeats([]);
          setStanding([]);
          request.current = null;
          refresh();
        },
        onError: (error) => {
          refresh();
          setRefusal(offlineAwareErrorMessage(error, "This could not be saved. Try again."));
        },
      },
    );
  };
  const sectionTitle = (text: string) => (
    <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.foreground }]}>
      {text}
    </Text>
  );
  const details = (
    <View style={styles.details}>
      {refused}
      <UndoBar undo={taps.undo} onBoard={load?.onBoard ?? null} onUndo={undo} />
      {run && <Text style={[styles.tripName, { color: colors.foreground }]}>{tripName(run)}</Text>}
      {runId && manifestView === "no_signal" && (
        <Card padding={0}>
          <StateView
            kind="offline"
            title="No signal"
            body="This trip will load when it's back."
            style={styles.cardState}
          />
        </Card>
      )}
      {runId && manifestView === "saved" && !manifest.isError && (
        <Notice tone="warning" icon="wifi-off">
          {NO_SIGNAL_BANNER}
        </Notice>
      )}
      {runId && manifest.isError && manifestView !== "no_signal" && (
        <Card padding={0}>
          <StateView
            kind="error"
            title="Couldn't load this run."
            body={manifestView === "saved" ? "Check your signal and try again." : "Please try again."}
            action={{ title: "Try again", onPress: () => manifest.refetch() }}
            style={styles.cardState}
          />
        </Card>
      )}
      {runId && manifestView === "loading" && (
        <View accessible accessibilityLabel="Loading this run">
          <SkeletonList rows={1} rowHeight={220} />
        </View>
      )}
      <View style={{ gap: space.md }}>
        {sectionTitle("Daily runs")}
        <ScrollView
          horizontal
          contentContainerStyle={{ paddingBottom: space.xs }}
          showsHorizontalScrollIndicator={false}
        >
          <ChoiceGroup label="Day" style={styles.noWrap}>
            {Array.from({ length: 7 }, (_, i) =>
              manilaDatePlus(today, i),
            ).map((item) => (
              <ChoiceChip
                key={item}
                label={item === today ? "Today" : formatManilaDay(item)}
                selected={item === (day ?? today)}
                onPress={() => {
                  setDay(item);
                  setChosen(null);
                }}
              />
            ))}
          </ChoiceGroup>
        </ScrollView>
        {departures.data && departures.data.runs.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 10, paddingBottom: space.xs }}
          >
            {departures.data.runs.map((item) => {
              const selected = item.id === runId;
              const route = item.direction === "to_asc" ? "Pudtol → ASC" : "ASC → Pudtol";
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${formatManilaTime(item.departureAt)}, ${route}, ${statusLabel(item.status)}`}
                  onPress={() => {
                    setChosen(item.id);
                    setDropoff(item.stops.length - 1);
                  }}
                  style={({ pressed }) => [
                    styles.runChip,
                    {
                      borderColor: selected ? colors.accent : colors.border,
                      borderWidth: selected ? 2 : 1,
                      backgroundColor: pressed ? colors.muted : colors.card,
                    },
                  ]}
                >
                  <View style={styles.runChipTop}>
                    <Feather name="clock" size={18} color={colors.accent} />
                    <Text style={[styles.runChipTime, { color: colors.foreground }]}>
                      {formatManilaTime(item.departureAt)}
                    </Text>
                  </View>
                  <Text style={[styles.runChipRoute, { color: colors.foreground }]}>{route}</Text>
                  <StatusPill status={item.status} />
                </Pressable>
              );
            })}
          </ScrollView>
        ) : departuresView === "loading" ? (
          <View accessible accessibilityLabel="Loading runs">
            <SkeletonList rows={1} rowHeight={110} />
          </View>
        ) : departuresView === "error" ? (
          <Card padding={0}>
            <StateView
              kind="error"
              title="Couldn't load runs."
              body="Please try again."
              action={{ title: "Try again", onPress: () => departures.refetch() }}
              style={styles.cardState}
            />
          </Card>
        ) : departuresView === "fresh" ? (
          <Card padding={0}>
            <StateView
              kind="empty"
              icon="calendar"
              title="No runs scheduled for this date."
              body="Pick another day above."
              style={styles.cardState}
            />
          </Card>
        ) : (
          <Card padding={0}>
            <StateView
              kind="offline"
              title="No signal"
              body="Trips for this day will load when it's back."
              style={styles.cardState}
            />
          </Card>
        )}
      </View>
      {run && (
        <>
          <View style={{ gap: space.md }}>
            <View style={styles.manifestHead}>
              {sectionTitle("Passenger manifest")}
              <Text style={[styles.muted, { color: colors.mutedForeground }]}>
                {tickets.length} {tickets.length === 1 ? "booking" : "bookings"}
              </Text>
            </View>
            <PassengerPickupMap key={run.id} run={run} />
            {!tickets.length && (
              <Card style={{ gap: space.sm }}>
                <Feather name="users" size={26} color={colors.mutedForeground} />
                <Text style={[styles.cardTitle, { color: colors.foreground }]}>
                  A fresh start for this run
                </Text>
                <Text style={[styles.body, { color: colors.mutedForeground }]}>
                  Reservations and recorded walk-ins will appear here.
                </Text>
              </Card>
            )}
            {tickets.map((ticket) => {
              const canBoard =
                ticket.status === "confirmed" &&
                active &&
                (rules?.boardsAnywhere || ticket.pickupIndex === run.currentStopIndex);
              const canNoShow =
                ticket.status === "confirmed" &&
                run.status === "on_route" &&
                (rules?.boardsAnywhere || ticket.pickupIndex <= run.currentStopIndex);
              return (
                <Card key={ticket.id} style={{ gap: space.md }}>
                  <View style={styles.ticketHead}>
                    <View style={[styles.ticketAvatar, { backgroundColor: colors.secondary }]}>
                      <Feather name="user" size={21} color={colors.accent} />
                    </View>
                    <View style={{ flex: 1, gap: space.xs }}>
                      <Text style={[styles.cardTitle, { color: colors.foreground }]}>
                        {ticket.passengerName || "Passenger"}
                      </Text>
                      <View style={styles.ticketMeta}>
                        <StatusPill status={ticket.status} />
                        <Text style={[styles.caption, { color: colors.mutedForeground }]}>
                          {ticket.reference}
                        </Text>
                      </View>
                    </View>
                  </View>
                  <Text style={[styles.body, { color: colors.mutedForeground }]}>
                    {ticket.pickupName} → {ticket.dropoffName}
                  </Text>
                  <Text style={[styles.places, { color: colors.foreground }]}>
                    Seats {ticket.seats.join(", ") || "—"} · Standing{" "}
                    {ticket.standing.map((n) => `S${n}`).join(", ") || "—"}
                  </Text>
                  {!!reservationCancelNote(ticket) && (
                    // Part 23: the passenger's optional reason, for information
                    // only; the driver doesn't act on it.
                    <Text style={[styles.body, { color: colors.mutedForeground }]}>
                      {reservationCancelNote(ticket)}
                    </Text>
                  )}
                  {(canBoard || canNoShow) && (
                    <View style={styles.ticketActions}>
                      {canBoard && (
                        <Button
                          title="Hopped on"
                          disabled={pending}
                          onPress={() => check(ticket, "board")}
                          style={styles.ticketAction}
                          wrap
                        />
                      )}
                      {canNoShow && (
                        <Button
                          title="Not here"
                          variant="destructiveOutline"
                          disabled={pending}
                          onPress={() => check(ticket, "no_show")}
                          style={styles.ticketAction}
                          wrap
                        />
                      )}
                    </View>
                  )}
                </Card>
              );
            })}
          </View>
          {active && run.currentStopIndex < run.stops.length - 1 && (
            <Card style={{ gap: space.md }}>
              <View style={styles.walkInHead}>
                <Feather name="user-plus" size={22} color={colors.accent} />
                {sectionTitle("Record walk-ins")}
              </View>
              <Text style={[styles.body, { color: colors.mutedForeground }]}>
                Boarding at {run.stops[run.currentStopIndex]?.name}. Choose
                their drop-off and places.
              </Text>
              <ChoiceGroup label="Drop-off stop" direction="column">
                {run.stops.map(
                  (stop, index) =>
                    index > run.currentStopIndex && (
                      <ChoiceChip
                        key={stop.key}
                        variant="card"
                        label={stop.name}
                        selected={index === dropoff}
                        onPress={() => setDropoff(index)}
                        disabled={pending}
                        style={styles.dropoffRow}
                      />
                    ),
                )}
              </ChoiceGroup>
              {availability.isLoading ? (
                <StateView kind="loading" title="Checking free places…" style={styles.inlineState} />
              ) : availability.isError || !availability.data ? (
                <StateView
                  kind={availability.isError ? "error" : "empty"}
                  title={availability.isError ? "Couldn't load free places." : "Free places not loaded yet."}
                  body="Check your signal and try again."
                  action={{ title: "Try again", onPress: () => availability.refetch() }}
                  style={styles.inlineState}
                />
              ) : (
                <FixedLoopPlacePicker
                  availableSeats={availability.data.availableSeats}
                  availableStanding={availability.data.availableStanding}
                  seats={seats}
                  standing={standing}
                  onChange={(a, b) => {
                    setSeats(a);
                    setStanding(b);
                  }}
                  disabled={pending}
                />
              )}
              <Button
                title={`Record ${seats.length + standing.length} walk-in passenger${seats.length + standing.length === 1 ? "" : "s"}`}
                size="lg"
                wrap
                onPress={recordWalkIn}
                loading={walkIn.isPending}
                disabled={
                  pending ||
                  availability.isError ||
                  !availability.data ||
                  seats.length + standing.length === 0
                }
              />
            </Card>
          )}
          {!isOver(run.status) && (
            <Button
              title="Cancel this trip"
              variant="destructiveOutline"
              disabled={pending}
              onPress={askCancel}
            />
          )}
        </>
      )}
      {driver.isOnline && (
        <View style={{ gap: space.sm }}>
          <Button
            title={WORDS.end}
            variant="outline"
            size="lg"
            wrap
            onPress={() => onMain("end_duty")}
            loading={dutyBusy}
            disabled={pending || runInProgress}
          />
          {runInProgress && (
            // Says why "End duty" is disabled (same rule as Trike Home).
            <Notice tone="info" icon="lock" announce={false}>
              {END_DUTY_BLOCKED}
            </Notice>
          )}
        </View>
      )}
    </View>
  );

  return (
    <DriverMapHome
      map={(padding) => (
        <LguRouteMap
          kind="ejeep"
          stops={run ? ejeepLguStops(run, tickets) : []}
          line={line}
          me={position.point}
          people={[]}
          fit={driver.isOnline || active ? "follow" : "route"}
          padding={padding}
          accessibilityLabel={run ? `Route map: ${tripName(run)}` : "Map"}
        />
      )}
      avatarInitials={driverGreeting(profile.data?.user.fullName).initial ?? ""}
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
          {notice === "lost" && (
            <View style={ground}>
              <Notice tone="error" onDismiss={dismissLostTaps}>
                {taps.lost.map(lostText).join("\n")}
              </Notice>
            </View>
          )}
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
        </>
      }
      strips={strips}
      primary={
        <EjeepBottomBar
          bar={bar}
          shownKey={`${runId}|${state}`}
          // In Details its own Undo shows, and only one is read out.
          undo={detailsOpen ? null : taps.undo}
          onBoard={load?.onBoard ?? null}
          onUndo={undo}
          onHop={(kind) => void tap({ kind })}
          onMain={onMain}
          busy={busy !== null}
          duty={{ busy: dutyBusy, startDisabled: start.disabled, note: start.note ?? OFF_DUTY_LINE }}
        />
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
  details: { gap: space.lg },
  tripName: { ...typography.h2 },
  cardState: { paddingVertical: space.xl },
  sectionTitle: { ...typography.section, flexShrink: 1 },
  noWrap: { flexWrap: "nowrap" },
  runChip: { padding: space.lg, borderRadius: radius.lg, width: 186, gap: space.sm },
  runChipTop: { flexDirection: "row", alignItems: "center", gap: space.sm },
  runChipTime: { ...typography.h3, fontFamily: font.bold, fontSize: 19 },
  runChipRoute: { ...typography.bodySm, fontFamily: font.medium },
  muted: { ...typography.bodySm },
  manifestHead: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  cardTitle: { ...typography.bodyStrong, fontFamily: font.bold },
  body: { ...typography.bodySm },
  caption: { ...typography.caption },
  places: { ...typography.body, fontSize: 15 },
  ticketHead: { flexDirection: "row", gap: space.md, alignItems: "center" },
  ticketAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  ticketMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  ticketActions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  ticketAction: { flexGrow: 1, flexBasis: 140 },
  walkInHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  dropoffRow: { minHeight: minTarget, paddingVertical: space.md },
  inlineState: { paddingVertical: space.lg, paddingHorizontal: 0 },
});

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Modal, ScrollView, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  bookingRequestId,
  createFixedLoopPickup,
  createFixedLoopReservation,
  directionTown,
  fixedLoopDirection,
  formatManilaDay,
  formatManilaTime,
  getGetFixedLoopAvailabilityQueryKey,
  getGetFixedLoopServiceQueryKey,
  getListFixedLoopRunsQueryKey,
  getListMyFixedLoopReservationsQueryKey,
  getManilaDate,
  listMyFixedLoopReservations,
  manilaDatePlus,
  useGetFixedLoopAvailability,
  useGetFixedLoopService,
  useListFixedLoopRuns,
  type FixedLoopRun,
} from "@workspace/api-client-react";
import { RoutePointPicker, TAP_GUARD_MS } from "@/components/RoutePointPicker";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { IconButton } from "@/components/ui/IconButton";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { ListRow } from "@/components/ui/ListRow";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { GUTTER, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { useMapRoutes } from "@/hooks/useLiveMap";
import {
  alongOf,
  bookingPath,
  bookingProblem,
  CASH_COPY,
  CLOSED_COPY,
  closedWord,
  couldNotLoad,
  ejeepPin,
  findTrip,
  keepPlaces,
  nextDeparture,
  PASSED_COPY,
  pickupBody,
  placeText,
  positionKnown,
  reviewText,
  ROUTE_CHANGED_COPY,
  runLine,
  runOpen,
  startsHere,
  stopChoices,
  stopsNote,
  ticketStillOpen,
  type EjeepStart,
  type NextStep,
  type OffPlace,
  type OnPlace,
} from "@/lib/ejeep-booking";
import { DIRECTIONS } from "@/lib/home-view";
import { homeStops, type EjeepDirection } from "@/lib/live-map";
import type { LatLng } from "@/lib/map-focus";
import { useIsOffline } from "@/lib/network";
import { ANSWER_TIMEOUT_MS, answerWithin, isDeviceDisconnected, mayHaveWorked } from "@/lib/offline-errors";
import { pickupsOpen } from "@/lib/old-server";
import { NO_ROAD_LINE_COPY, type PickerPurpose } from "@/lib/route-point-copy";
import { FixedLoopPlacePicker } from "./FixedLoopPlacePicker";
import { FixedLoopStopList } from "./FixedLoopStopList";
import { FixedLoopVehicleCard } from "./FixedLoopVehicleCard";

const MAX_PEOPLE = 10;
/** After "the dot moved" the new road is waited for this long. */
const NEW_ROAD_WAIT_MS = 8_000;

/** The question that is open: "Where will you get on?" or "... off?". */
interface Asking {
  purpose: PickerPurpose;
  /** On the map; the stop list also opens by itself when there is no road to pick on. */
  how: "map" | "stops";
  /** Getting off follows getting on, and Back goes back to it. */
  flow: boolean;
  /** The first dot; left out: where the phone is. */
  initial?: LatLng | null;
  notice: string | null;
  n: number;
}

const stopPlace = (run: FixedLoopRun, index: number): OnPlace => ({ kind: "stop", index, key: run.stops[index]!.key });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** After the last trip has left, the timetable opens on tomorrow. */
function firstDay(): string {
  const now = new Date(Date.now() + 8 * 60 * 60_000);
  const late = now.getUTCHours() * 60 + now.getUTCMinutes() >= 1110;
  return late ? manilaDatePlus(getManilaDate(), 1) : getManilaDate();
}

export default function FixedLoopBookingScreen({
  start = null,
  onBack,
}: {
  /** "Pick me up here" from Home; null opens the timetable. */
  start?: EjeepStart | null;
  onBack: () => void;
}) {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
    router = useRouter(),
    client = useQueryClient();
  const scroll = useRef<ScrollView>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const today = getManilaDate(new Date(nowMs));
  const [date, setDate] = useState(() => (start ? getManilaDate() : firstDay()));
  const [direction, setDirection] = useState<EjeepDirection>("to_asc");
  /** The trip as it was when it was chosen; `run` below is the newest copy. */
  const [picked, setPicked] = useState<FixedLoopRun | null>(null);
  const [on, setOn] = useState<OnPlace | null>(null);
  const [off, setOff] = useState<OffPlace | null>(null);
  const [people, setPeople] = useState(1);
  const [seats, setSeats] = useState<number[]>([]),
    [standing, setStanding] = useState<number[]>([]);
  const [asking, setAsking] = useState<Asking | null>(null);
  const askedAt = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  /** Set until the trip for "Pick me up here" is found. */
  const [finding, setFinding] = useState(start);
  const [way, setWay] = useState<EjeepDirection | null>(null);
  const request = useRef<{ fingerprint: string; key: string; unanswered?: boolean } | null>(null);
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const mapRoutes = useMapRoutes();
  const fleet = useGetFixedLoopService({
    query: {
      queryKey: getGetFixedLoopServiceQueryKey(),
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  // The first answer since the page opened, or none in the end. `isFetchedAfterMount`
  // does not tell for this one: a live position is written into the kept answer
  // (useFixedLoopLive) and counts as fetched.
  const [fleetAsked, setFleetAsked] = useState(false);
  useEffect(() => {
    // Without signal the first question still waits to go out ("paused").
    if (fleet.fetchStatus === "idle") setFleetAsked(true);
  }, [fleet.fetchStatus]);
  const [retrying, setRetrying] = useState(false);
  const tryAgain = (query: { refetch: () => Promise<unknown> }) => {
    setRetrying(true);
    void query.refetch().finally(() => setRetrying(false));
  };
  const offline = useIsOffline();
  const noPosition = !positionKnown({ offline, isError: fleet.isError, dataUpdatedAt: fleet.dataUpdatedAt }, nowMs);
  const service = useMemo(() => {
    const latest = fleet.data?.service ?? null;
    // Without a new answer the last position is old: the e-jeep has moved on.
    return latest && noPosition ? { ...latest, location: null } : latest;
  }, [fleet.data, noPosition]);
  const departures = useListFixedLoopRuns(
    { date },
    {
      query: {
        queryKey: getListFixedLoopRunsQueryKey({ date }),
        enabled: !!service,
        refetchInterval: useFixedLoopPoll(20_000),
      },
    },
  );
  const runs = departures.data?.runs;
  const listed =
    picked &&
    (runs?.find((item) => item.id === picked.id) ??
      (service?.activeRun?.id === picked.id ? service.activeRun : picked));
  const seatLeg =
    listed && on?.kind === "stop" && off?.kind === "stop" && bookingPath(listed, on, off) === "seats"
      ? { pickupIndex: on.index, dropoffIndex: off.index }
      : null;
  const availability = useGetFixedLoopAvailability(
    listed?.id ?? 0,
    seatLeg ?? {},
    {
      query: {
        queryKey: getGetFixedLoopAvailabilityQueryKey(listed?.id ?? 0, seatLeg ?? {}),
        enabled: seatLeg !== null,
        refetchInterval: useFixedLoopPoll(10_000),
      },
    },
  );
  const run = (seatLeg && availability.data?.run) || listed;
  const line = useMemo(() => (run ? runLine(mapRoutes.data, run) : null), [mapRoutes.data, run]);
  const path = run ? bookingPath(run, on, off) : null;
  const candidates = (runs ?? []).filter((item) => item.direction === direction);
  const next = candidates.find((item) => item.bookingOpen);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (date < today) {
      setDate(today);
      leaveTrip();
    }
  }, [today, date]);
  useEffect(() => {
    if (!availability.data) return;
    const current = availability.data;
    setSeats((previous) => {
      const valid = previous.filter((n) => current.availableSeats.includes(n));
      return valid.length === previous.length ? previous : valid;
    });
    setStanding((previous) => {
      const valid = previous.filter((n) => current.availableStanding.includes(n));
      return valid.length === previous.length ? previous : valid;
    });
  }, [availability.data]);
  // An admin can change a trip's stops or the road while somebody is choosing.
  useEffect(() => {
    if (!run || !runOpen(run)) return;
    const kept = keepPlaces(run, line, on, off);
    if (kept.on !== on) setOn(kept.on);
    if (kept.off !== off) setOff(kept.off);
    if (kept.changed) setNotice(ROUTE_CHANGED_COPY);
    else if (kept.on !== on) setNotice(PASSED_COPY);
  }, [run, line, on, off]);

  const placeCount = seats.length + standing.length;
  const clearSeats = () => {
    setSeats([]);
    setStanding([]);
  };
  const leaveTrip = () => {
    setPicked(null);
    setOn(null);
    setOff(null);
    setAsking(null);
    setNotice(null);
    clearSeats();
  };
  const chooseRun = (value: FixedLoopRun) => {
    setPicked(value);
    // The whole trip to start with. On a running trip they must say where.
    setOn(value.bookingOpen ? stopPlace(value, 0) : null);
    setOff(value.bookingOpen ? stopPlace(value, value.stops.length - 1) : null);
    setNotice(null);
    clearSeats();
    request.current = null;
    scroll.current?.scrollTo({ y: 0, animated: true });
  };

  const ask = (purpose: PickerPurpose, more: Partial<Asking> = {}) => {
    const place = purpose === "on" ? on : off;
    const here = purpose === "on" && !!run && startsHere(run, Date.now());
    const initial =
      place?.kind === "spot" ? { latitude: place.point.lat, longitude: place.point.lon } : here ? undefined : null;
    setNotice(null);
    askedAt.current = performance.now();
    setAsking((last) => ({
      purpose,
      how: run && !pickupsOpen(run) ? "stops" : "map",
      flow: false,
      initial,
      notice: null,
      n: (last?.n ?? 0) + 1,
      ...more,
    }));
  };
  const onMap = asking?.how === "map" && line !== null;
  const closeAsking = () => {
    if (!asking) return;
    if (asking.how === "stops" && line) setAsking({ ...asking, how: "map" });
    else if (asking.purpose === "off" && asking.flow) ask("on", { flow: true });
    // Opened from Home and nothing chosen yet: back to Home.
    else if (start && asking.flow && !on && !off) onBack();
    else setAsking(null);
  };
  const answer = (place: OffPlace) => {
    // The second tap of a double tap was not meant for this question.
    if (!asking || !run || performance.now() - askedAt.current < TAP_GUARD_MS) return;
    // Without a seat to choose, the same number of people still wants to ride.
    if (placeCount > 0) setPeople(Math.min(MAX_PEOPLE, placeCount));
    clearSeats();
    if (asking.purpose === "off" || place.kind === "tell_driver") {
      setOff(place);
      setAsking(null);
      return;
    }
    setOn(place);
    const fits = off !== null && keepPlaces(run, line, place, off).off !== null;
    if (place.kind === "spot" || asking.flow || !fits) ask("off", { flow: true });
    else setAsking(null);
  };

  // "Pick me up here": find the trip, then ask on the map.
  const noAnswer = (query: { isError: boolean; isPending: boolean; fetchStatus: string }) =>
    query.isError || (query.isPending && query.fetchStatus === "paused");
  const found =
    finding && service
      ? findTrip({
          start: finding,
          way,
          service,
          runs,
          // The first try only: on a bad line what the phone kept is better than waiting on.
          oldRuns:
            (departures.isFetching && !departures.isFetchedAfterMount && departures.failureCount === 0) ||
            (fleet.isFetching && !fleetAsked && fleet.failureCount === 0),
          routes: mapRoutes.data ?? (noAnswer(mapRoutes) ? null : undefined),
          lastDay: date >= manilaDatePlus(today, service.bookingDays - 1),
          nowMs: Date.now(),
        })
      : null;
  useEffect(() => {
    if (!finding || !found) return;
    if (found.kind === "next_day") setDate(manilaDatePlus(date, 1));
    if (found.kind === "none") {
      setFinding(null);
      setDate(firstDay());
      setNotice(found.message);
      if (found.direction) setDirection(found.direction);
    }
    if (found.kind === "run") {
      const { spot } = finding;
      setFinding(null);
      setPicked(found.run);
      setDirection(found.run.direction);
      const here = startsHere(found.run, Date.now()) ? undefined : null;
      ask("on", { how: "map", flow: true, initial: spot ? { latitude: spot.lat, longitude: spot.lon } : here });
    }
  }, [finding, found?.kind, date]);

  const openTicketFor = async (runId: number) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    const mine = await answerWithin(listMyFixedLoopReservations({ active: true }), ANSWER_TIMEOUT_MS).catch(() => null);
    // An old server ignores `active`.
    const ticket = mine?.reservations.find((item) => item.run.id === runId && ticketStillOpen(item.status));
    sendingRef.current = false;
    if (!mounted.current) return;
    setSending(false);
    router.push((ticket ? `/reservation/${ticket.id}` : "/reservations") as never);
  };
  const goOn = (step: NextStep, trip: FixedLoopRun, later: FixedLoopRun | null) => {
    switch (step) {
      case "stops": {
        const purpose = on?.kind === "spot" ? "on" : "off";
        if (on?.kind === "spot") setOn(null);
        if (off?.kind === "spot") setOff(null);
        return ask(purpose, { how: "stops", notice: NO_ROAD_LINE_COPY });
      }
      case "start_over":
        setOn(null);
        setOff(null);
        return ask("on", { flow: true, initial: null, notice: ROUTE_CHANGED_COPY });
      case "pick_again":
        return ask("on", { initial: null });
      case "next_trip":
        if (!later) return leaveTrip();
        clearSeats();
        // As they were when the booking was sent: this e-jeep has not passed them.
        setOn(on);
        setOff(off);
        setNotice(null);
        return setPicked(later);
      case "choose_trip":
        return leaveTrip();
      case "other_way":
        leaveTrip();
        return setDirection(trip.direction === "to_asc" ? "to_pudtol" : "to_asc");
      case "ticket":
        return void openTicketFor(trip.id);
      case "tickets":
        return router.push("/reservations" as never);
    }
  };

  const book = async () => {
    if (sendingRef.current) return;
    if (!run || !on || !off || !path || (path === "seats" && placeCount === 0)) return;
    // The stops the passenger was shown: if an admin changed them since, the
    // server refuses (409) instead of booking the same numbers on other stops.
    const body =
      path === "seats" && on.kind === "stop" && off.kind === "stop"
        ? {
            runId: run.id,
            pickupIndex: on.index,
            dropoffIndex: off.index,
            pickupKey: on.key,
            dropoffKey: off.key,
            seats,
            standing,
          }
        : null;
    const fingerprint = JSON.stringify(body ?? pickupBody(run, on, off, people, ""));
    // The same choice keeps its id, so a retry after a lost answer books once.
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: bookingRequestId() };
    const send = (requestId: string) =>
      answerWithin(
        body
          ? createFixedLoopReservation({ ...body, requestId })
          : createFixedLoopPickup(pickupBody(run, on, off, people, requestId)),
        ANSWER_TIMEOUT_MS,
      );
    sendingRef.current = true;
    setSending(true);
    const refreshTickets = () =>
      client.invalidateQueries({ queryKey: getListMyFixedLoopReservationsQueryKey() });
    const wasDisconnected = isDeviceDisconnected();
    try {
      let { reservation } = await send(request.current.key);
      if (!ticketStillOpen(reservation.status)) {
        // The id belongs to a ticket that was cancelled since: this is a new booking.
        request.current = { fingerprint, key: bookingRequestId() };
        ({ reservation } = await send(request.current.key));
      }
      request.current = null;
      void refreshTickets();
      if (!mounted.current) return;
      if (body) void availability.refetch();
      const ticket = `/reservation/${reservation.id}` as never;
      // From Home: Back on the ticket goes to Home, not to a booked map.
      if (start) router.replace(ticket);
      else router.push(ticket);
    } catch (error) {
      if (request.current && mayHaveWorked(error, wasDisconnected)) request.current.unanswered = true;
      // The server first looks for this same request: it booked nothing.
      if (request.current && (error as { status?: unknown } | null)?.status === 409) request.current.unanswered = false;
      void refreshTickets();
      if (!mounted.current) return;
      if (body) void availability.refetch();
      void departures.refetch();
      const road = mapRoutes.refetch();
      const later = nextDeparture(runs ?? [], run);
      const problem = bookingProblem(error, { next: later, on, off, unanswered: request.current?.unanswered === true });
      if (problem.buttons.some(({ step }) => step === "start_over")) {
        setOn(null);
        setOff(null);
      }
      if (problem.dot) {
        await answerWithin(road, NEW_ROAD_WAIT_MS).catch(() => undefined);
        if (!mounted.current) return;
        const { purpose, point } = problem.dot;
        ask(purpose, { how: "map", initial: { latitude: point.lat, longitude: point.lon }, notice: problem.message });
        return;
      }
      Alert.alert(problem.title, problem.message, [
        { text: problem.buttons.length > 0 ? "Close" : "OK", style: "cancel" },
        ...problem.buttons.map(({ label, step }) => ({ text: label, onPress: () => goOn(step, run, later) })),
      ]);
    } finally {
      sendingRef.current = false;
      if (mounted.current) setSending(false);
    }
  };

  if (run && asking && onMap) {
    return (
      <RoutePointPicker
        key={`${asking.purpose}-${asking.n}`}
        service="ejeep"
        purpose={asking.purpose}
        line={line}
        stops={homeStops(mapRoutes.data, { filter: "ejeep", routeId: null, direction: run.direction })}
        vehicles={[service?.activeRun?.id === run.id ? ejeepPin(service) : null].filter((pin) => pin !== null)}
        initialPoint={asking.initial}
        minAlongM={asking.purpose === "off" && on ? alongOf(line!, on) : undefined}
        showGetOn={on?.kind !== "stop" || line!.stops[on.index]?.pinned === true}
        notice={asking.notice}
        onPoint={(point) => answer({ kind: "spot", point })}
        onChooseStop={(dot) => {
          // Back to the map finds the dot where it was.
          askedAt.current = performance.now();
          setAsking({ ...asking, how: "stops", notice: null, initial: dot ?? asking.initial });
        }}
        onTellDriver={asking.purpose === "off" ? () => answer({ kind: "tell_driver" }) : undefined}
        onClose={closeAsking}
      />
    );
  }

  // Asked on the map, but there is no road to show (or not yet).
  const stopsNotice = asking?.how === "map" && run ? stopsNote(run, { loading: mapRoutes.isFetching }) : asking?.notice;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={{
          paddingHorizontal: GUTTER,
          paddingTop: spacing.md,
          paddingBottom: insets.bottom + spacing.xl,
          gap: spacing.lg,
        }}
      >
        <ScreenHeader
          title="Reserve your place"
          subtitle="Your daily loop. Your place, reserved."
          onBack={onBack}
        />
        {fleet.isLoading && !couldNotLoad(fleet) ? (
          <LoadingState label="Finding the e-jeep…" />
        ) : !service ? (
          fleet.isError || !fleet.data ? (
            <ErrorState
              icon="jeepney"
              title="Could not find the e-jeep"
              message="Could not find the fixed-loop vehicle. Check your connection."
              onRetry={() => tryAgain(fleet)}
              retrying={retrying}
            />
          ) : (
            <EmptyState
              icon="jeepney"
              title="Your daily ride is coming soon"
              body="The operator is preparing this service."
              action={{ label: "Refresh", onPress: () => fleet.refetch() }}
            />
          )
        ) : finding ? (
          found?.kind === "ask" ? (
            <View style={styles.step}>
              <SectionHeader title="Going to:" />
              <View style={styles.stack}>
                {found.ways.map((option) => (
                  <ChoiceChip
                    key={option.direction}
                    shape="block"
                    role="button"
                    label={option.town}
                    description={option.detail}
                    accessibilityLabel={`Going to ${option.town}, ${option.detail}`}
                    selected={false}
                    onPress={() => setWay(option.direction)}
                  />
                ))}
              </View>
            </View>
          ) : couldNotLoad(departures) ? (
            <ErrorState
              title="Could not load departures"
              message="Check your connection and try again."
              onRetry={() => tryAgain(departures)}
              retrying={retrying}
            />
          ) : (
            <LoadingState label="Finding your trip…" />
          )
        ) : !run ? (
          <>
            {!!notice && <InlineNotice tone="info">{notice}</InlineNotice>}
            {/* The live card keeps its map here: Home no longer shows it, and
                this is where a passenger checks where the e-jeep is. */}
            <FixedLoopVehicleCard service={service} routes={mapRoutes.data} noUpdate={noPosition} />
            <View style={styles.step}>
              <SectionHeader step={1} title="Where are you heading?" />
              <View accessibilityRole="radiogroup" style={styles.stack}>
                {DIRECTIONS.map((option) => (
                  <ChoiceChip
                    key={option.direction}
                    shape="block"
                    label={option.label}
                    description={fixedLoopDirection(option.direction)}
                    accessibilityLabel={`Going to ${option.label}, ${fixedLoopDirection(option.direction)}`}
                    selected={direction === option.direction}
                    onPress={() => setDirection(option.direction)}
                  />
                ))}
              </View>
            </View>
            <View style={styles.step}>
              <SectionHeader step={2} title="Date and time" />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                accessibilityRole="radiogroup"
                contentContainerStyle={{ gap: spacing.xs, paddingVertical: 2 }}
              >
                {Array.from({ length: service.bookingDays }, (_, i) => manilaDatePlus(today, i)).map((day) => (
                  <ChoiceChip
                    key={day}
                    label={
                      day === today ? "Today" : day === manilaDatePlus(today, 1) ? "Tomorrow" : formatManilaDay(day)
                    }
                    selected={day === date}
                    onPress={() => setDate(day)}
                  />
                ))}
              </ScrollView>
              <View style={styles.inlineRow}>
                <Feather name="calendar" size={16} color={colors.mutedForeground} />
                <AppText variant="bodySm" tone="muted">
                  {formatManilaDay(date)} · Philippine time
                </AppText>
              </View>
              {departures.isLoading && !couldNotLoad(departures) ? (
                <LoadingState inline label="Loading departures…" />
              ) : departures.isError || !runs ? (
                <ErrorState
                  title="Could not load departures"
                  message="Check your connection and try again."
                  onRetry={() => tryAgain(departures)}
                  retrying={retrying}
                />
              ) : (
                <>
                  {next && (
                    <Button
                      title={`Next departure · ${formatManilaTime(next.departureAt)}`}
                      size="lg"
                      icon={<Feather name="clock" size={18} color={colors.primaryForeground} />}
                      onPress={() => chooseRun(next)}
                    />
                  )}
                  <AppText variant="bodySm" tone="muted">
                    Or choose a specific departure time:
                  </AppText>
                  <View style={styles.wrap}>
                    {candidates.map((item) => {
                      const moving = item.status === "on_route" && runOpen(item);
                      return (
                        <ChoiceChip
                          key={item.id}
                          role="button"
                          label={`${formatManilaTime(item.departureAt)}${moving ? " · on the road" : ""}`}
                          selected={false}
                          onPress={() => chooseRun(item)}
                          disabled={!runOpen(item)}
                          disabledReason={closedWord(item)}
                        />
                      );
                    })}
                  </View>
                  {!candidates.some(runOpen) && (
                    <InlineNotice tone="info" icon="calendar">
                      No more bookable departures in this direction on this date. Choose another day.
                    </InlineNotice>
                  )}
                </>
              )}
            </View>
            {direction === "to_asc" ? (
              <FixedLoopStopList title="Pudtol → ASC" road="Via Payanan Road" stops={service.outboundStops} />
            ) : (
              <FixedLoopStopList title="ASC → Pudtol" road="Via national highway" stops={service.returnStops} />
            )}
          </>
        ) : (
          <>
            <Card tone="tinted" style={styles.summary}>
              <View style={styles.inlineRow}>
                <Feather name="clock" size={18} color={colors.primaryStrong} />
                <AppText variant="subtitle" tone="primary" style={styles.flex}>
                  {formatManilaDay(run.serviceDate)} · {formatManilaTime(run.departureAt)}
                </AppText>
              </View>
              <AppText variant="bodyStrong">Going to {directionTown(run.direction)}</AppText>
              <AppText variant="bodySm">{fixedLoopDirection(run.direction)}</AppText>
              {(run.status === "on_route" || run.status === "boarding") && (
                <AppText variant="bodySm">
                  {run.status === "on_route" ? "This e-jeep is on the road now." : "Boarding now."}
                </AppText>
              )}
              <Button title="Change departure" variant="outline" onPress={leaveTrip} disabled={sending} />
            </Card>
            {!!notice && <InlineNotice tone="warning">{notice}</InlineNotice>}
            <View style={styles.step}>
              <SectionHeader step={3} title="Where will you get on?" />
              <ListRow
                appearance="card"
                icon="map-pin"
                title={on ? capital(placeText(run, line, on)) : "Choose where"}
                accessibilityLabel={`Get on: ${on ? placeText(run, line, on) : "choose where"}`}
                onPress={() => ask("on")}
                disabled={sending}
              />
              <AppText variant="caption" tone="muted">
                The time is when the e-jeep leaves {run.stops[0]?.name}. If you get on later along the road, follow the
                e-jeep on the map.
              </AppText>
            </View>
            <View style={styles.step}>
              <SectionHeader step={4} title="Where will you get off?" />
              <ListRow
                appearance="card"
                icon="flag"
                title={
                  !off ? "Choose where" : off.kind === "tell_driver" ? "I'll tell the driver" : capital(placeText(run, line, off))
                }
                subtitle={off?.kind === "tell_driver" ? "Your place is kept until the last stop." : undefined}
                accessibilityHint="Changes where you get off"
                onPress={() => ask("off")}
                disabled={sending || !on}
              />
            </View>
            {path === "seats" && (
              <View style={styles.step}>
                <SectionHeader step={5} title="Your seat" />
                {availability.isLoading ? (
                  <LoadingState inline label="Checking availability…" />
                ) : availability.isError || !availability.data ? (
                  <ErrorState
                    title="Availability could not be confirmed"
                    message="Check your connection and try again."
                    onRetry={() => availability.refetch()}
                    retrying={availability.isRefetching}
                  />
                ) : (
                  <FixedLoopPlacePicker
                    availableSeats={availability.data.availableSeats}
                    availableStanding={availability.data.availableStanding}
                    seats={seats}
                    standing={standing}
                    disabled={sending}
                    onChange={(a, b) => {
                      setSeats(a);
                      setStanding(b);
                    }}
                  />
                )}
              </View>
            )}
            {path === "pickups" && (
              <View style={styles.step}>
                <SectionHeader step={5} title="How many people?" />
                <View style={styles.people}>
                  <IconButton
                    icon="minus"
                    repeats
                    accessibilityLabel="Fewer people"
                    variant="tinted"
                    onPress={() => setPeople((n) => Math.max(1, n - 1))}
                    disabled={sending || people <= 1}
                  />
                  <AppText variant="numeral" center style={styles.peopleCount} accessibilityLiveRegion="polite">
                    {people}
                  </AppText>
                  <IconButton
                    icon="plus"
                    repeats
                    accessibilityLabel="More people"
                    variant="tinted"
                    onPress={() => setPeople((n) => Math.min(MAX_PEOPLE, n + 1))}
                    disabled={sending || people >= MAX_PEOPLE}
                  />
                </View>
                <AppText variant="bodySm" tone="muted">
                  Your ticket shows your seat or standing place.
                </AppText>
              </View>
            )}
            <Card style={styles.summary}>
              {path === "seats" && (
                <View style={styles.inlineRow}>
                  <Feather
                    name={placeCount > 0 ? "check-circle" : "circle"}
                    size={18}
                    color={placeCount > 0 ? colors.successText : colors.mutedForeground}
                  />
                  <AppText variant="bodyStrong" style={styles.flex} accessibilityLiveRegion="polite">
                    {seats.length} seat{seats.length === 1 ? "" : "s"} + {standing.length} standing place
                    {standing.length === 1 ? "" : "s"} selected
                  </AppText>
                </View>
              )}
              {(!runOpen(run) || (!!on && !!off && !path)) && <InlineNotice tone="error">{CLOSED_COPY}</InlineNotice>}
              <Button
                title="Review reservation"
                size="lg"
                onPress={() =>
                  on &&
                  off &&
                  Alert.alert(
                    "Review reservation",
                    reviewText({ run, line, on, off, people, seats, standing }),
                    [
                      { text: "Go back", style: "cancel" },
                      { text: "Confirm reservation", onPress: () => void book() },
                    ],
                  )
                }
                loading={sending}
                disabled={
                  !runOpen(run) ||
                  !path ||
                  (path === "seats" && (availability.isError || !availability.data || placeCount === 0))
                }
              />
              <AppText variant="caption" tone="muted">
                {CASH_COPY}
              </AppText>
            </Card>
          </>
        )}
      </ScrollView>
      <Modal visible={!!run && !!asking} transparent animationType="slide" onRequestClose={closeAsking}>
        <BottomSheet
          onBackdropPress={closeAsking}
          title={asking?.purpose === "off" ? "Where will you get off?" : "Where will you get on?"}
          maxHeight="80%"
          style={{
            backgroundColor: colors.background,
            paddingLeft: Math.max(insets.left, GUTTER),
            paddingRight: Math.max(insets.right, GUTTER),
            width: "100%",
            maxWidth: 900,
            alignSelf: "center",
          }}
        >
          <ScrollView accessibilityRole="radiogroup" contentContainerStyle={{ gap: spacing.xs }}>
            {!!stopsNotice && <InlineNotice tone="info">{stopsNotice}</InlineNotice>}
            {run && asking?.purpose === "off" && pickupsOpen(run) && (
              <ChoiceChip
                shape="block"
                label="I'll tell the driver"
                description="Your place is kept until the last stop."
                selected={off?.kind === "tell_driver"}
                onPress={() => answer({ kind: "tell_driver" })}
              />
            )}
            {run &&
              asking &&
              stopChoices(run, line, asking.purpose, on).map(({ index, name, reason }) => {
                const place = asking.purpose === "on" ? on : off;
                return (
                  <ChoiceChip
                    key={run.stops[index]!.key}
                    shape="block"
                    label={name}
                    selected={place?.kind === "stop" && place.index === index}
                    onPress={() => answer(stopPlace(run, index))}
                    disabled={reason !== null}
                    disabledReason={reason ?? undefined}
                  />
                );
              })}
          </ScrollView>
          <View style={{ marginTop: spacing.md }}>
            <Button title={line ? "Back to the map" : "Close"} variant="outline" onPress={closeAsking} />
          </View>
        </BottomSheet>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  step: { gap: spacing.sm },
  stack: { gap: spacing.xs },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  summary: { gap: spacing.sm },
  people: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  peopleCount: { minWidth: 48 },
});

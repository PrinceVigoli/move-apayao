import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import {
  getListFixedLoopOperatorRunsQueryKey,
  getGetFixedLoopManifestQueryKey,
  getGetFixedLoopAvailabilityQueryKey,
} from "@workspace/api-client-react";
import React, { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setLocationCadence } from "@/lib/location-task";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  bookingRequestId,
  fixedLoopDirection,
  formatManilaDay,
  formatManilaTime,
  getManilaDate,
  manilaDatePlus,
  useCheckInFixedLoopReservation,
  useControlFixedLoopRun,
  useGetFixedLoopAvailability,
  useGetFixedLoopManifest,
  useListFixedLoopOperatorRuns,
  useRecordFixedLoopWalkIn,
  useGetProfile,
  type ControlFixedLoopRunBodyAction,
  type FixedLoopOperatorService,
  type FixedLoopReservation,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { newWorkBlockedMessage } from "@/lib/driver-gates";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { Notice } from "@/components/ui/Notice";
import { SkeletonList, StateView } from "@/components/ui/StateView";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { StatusPill } from "@/components/ui/StatusPill";
import { font, minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { APP_DISPLAY_NAME } from "@/lib/app-variant";
import { statusLabel } from "@/lib/status-label";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { useShiftCheckStatus } from "@/hooks/useShiftCheckStatus";
import {
  SHIFT_CHECK_DONE_LINE,
  isShiftCheckRequiredError,
  manilaDateOf,
  shouldPromptRunsCheck,
  showDoneLine,
} from "@/lib/shift-check";
import { openShiftCheck } from "@/lib/shift-check-nav";
import { reservationCancelNote } from "@/lib/cancel-reasons";
import { FixedLoopPlacePicker } from "./FixedLoopPlacePicker";
import { PassengerPickupMap } from "./PassengerPickupMap";
import { SosButton } from "./SosButton";
import { vehicleIconName } from "@/lib/vehicle-icon";

const BRAND_NAME = APP_DISPLAY_NAME.replace(/ Driver$/, "");
/** This panel is the E-Jeep operator view, so its vehicle is always an e-jeep. */
const EJEEP_ICON = vehicleIconName({ serviceClass: "ejeep" });

/** Runs opened the pre-shift check for this user and Manila day (once per app session). */
let runsCheckPromptedKey: string | null = null;

export default function FixedLoopOperatorPanel({
  service,
}: {
  service: FixedLoopOperatorService;
}) {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
    driver = useDriverStatus();
  const profile = useGetProfile();
  const firstName = profile.data?.user.fullName?.split(" ")[0] || "Driver";
  // Part 15: the pre-shift check. Opening Runs before a shift opens it once
  // per session and day; Home shows the done line once it has passed.
  const shiftCheck = useShiftCheckStatus();
  const gate = useDriverGate();
  const work = gate.activeWork;
  const hasActiveWork = work === "unknown" ? ("unknown" as const) : work.trip || work.run || work.walkUp || work.sos;
  const userId = profile.data?.user.id ?? null;
  useEffect(() => {
    if (!userId) return;
    const promptKey = `${userId}:${manilaDateOf(Date.now())}`;
    if (
      shouldPromptRunsCheck({
        appOnline: driver.isOnline,
        busy: driver.toggling || driver.restoring,
        hasActiveWork,
        today: shiftCheck === undefined ? undefined : shiftCheck.today,
        alreadyPromptedKey: runsCheckPromptedKey,
        promptKey,
      })
    ) {
      runsCheckPromptedKey = promptKey;
      openShiftCheck("runs");
    }
  }, [userId, driver.isOnline, driver.toggling, driver.restoring, hasActiveWork, shiftCheck]);
  const [date, setDate] = useState(getManilaDate),
    [runId, setRunId] = useState<number | null>(null);
  const [dropoff, setDropoff] = useState(1),
    [seats, setSeats] = useState<number[]>([]),
    [standing, setStanding] = useState<number[]>([]);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const departures = useListFixedLoopOperatorRuns(
    { date },
    {
      query: {
        queryKey: getListFixedLoopOperatorRunsQueryKey({ date }),
        refetchInterval: useFixedLoopPoll(15_000),
      },
    },
  );
  const manifest = useGetFixedLoopManifest(runId ?? 0, {
    query: {
      queryKey: getGetFixedLoopManifestQueryKey(runId ?? 0),
      enabled: !!runId,
      refetchInterval: useFixedLoopPoll(5_000),
    },
  });
  const run = manifest.data?.run;
  const active = !!run && ["boarding", "on_route"].includes(run.status);
  // Send the e-jeep position every 5 s while any run is boarding or on the road.
  const runInProgress = !!departures.data?.runs.some((item) => ["boarding", "on_route"].includes(item.status));
  useEffect(() => {
    setLocationCadence(runInProgress ? "run" : "idle").catch((e) => console.warn("[bg-location] cadence change failed:", e));
  }, [runInProgress]);
  useEffect(() => () => {
    setLocationCadence("run").catch(() => {});
  }, []);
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
  const queryClient = useQueryClient();
  const control = useControlFixedLoopRun(),
    checkIn = useCheckInFixedLoopReservation(),
    walkIn = useRecordFixedLoopWalkIn();
  const pending = control.isPending || checkIn.isPending || walkIn.isPending;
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
  const failed = (error: unknown) => {
    refresh();
    // Boarding or start without today's check: the app-wide handler opens
    // the pre-shift check (Part 15, C19).
    if (isShiftCheckRequiredError(error)) return;
    Alert.alert(
      "Could not update run",
      offlineAwareErrorMessage(error, "Check your connection and retry."),
    );
  };
  const act = (action: ControlFixedLoopRunBodyAction) => {
    if (!run || pending) return;
    // Task 36: a deferred gate blocks starting a run (new work). Moving or
    // ending a run already under way is never blocked (rule 13).
    if (action === "boarding") {
      const blocked = newWorkBlockedMessage(gate);
      if (blocked) {
        Alert.alert("Could not start run", blocked);
        return;
      }
    }
    const send = () =>
      control.mutate(
        {
          id: run.id,
          data: {
            action,
            expectedStopIndex: run.currentStopIndex,
            ...(action === "cancel" ? { confirmAlighted: true } : {}),
          },
        },
        {
          onSuccess: () => {
            refresh();
            // Every operator-runs list (any date), including the gate
            // context's active-work queries: a run starting or ending
            // switches the precise location mode now, not at the next
            // 30 s poll (Part 24).
            void queryClient.invalidateQueries({
              queryKey: getListFixedLoopOperatorRunsQueryKey(),
            });
          },
          onError: failed,
        },
      );
    if (action === "next_stop")
      Alert.alert(
        "Confirm arrival and alighting?",
        `Confirm you have arrived at ${run.stops[run.currentStopIndex + 1]?.name} and passengers getting off here have alighted. Their places will be released.`,
        [
          { text: "Not yet", style: "cancel" },
          { text: "Confirm", onPress: send },
        ],
      );
    else if (action === "cancel")
      Alert.alert(
        "Cancel this departure?",
        "Confirm all onboard passengers have alighted. All affected reservations will be cancelled and their places released.",
        [
          { text: "Keep run", style: "cancel" },
          {
            text: "Confirm empty and cancel",
            style: "destructive",
            onPress: send,
          },
        ],
      );
    else send();
  };
  const check = (ticket: FixedLoopReservation, action: "board" | "no_show") => {
    const send = () =>
      checkIn.mutate(
        { id: ticket.id, data: { action } },
        { onSuccess: refresh, onError: failed },
      );
    if (action === "no_show")
      Alert.alert(
        "Confirm no-show?",
        `Release the places reserved by ${ticket.passengerName || "this passenger"} (${ticket.reference})?`,
        [
          { text: "Keep reservation", style: "cancel" },
          { text: "Confirm no-show", style: "destructive", onPress: send },
        ],
      );
    else send();
  };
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
        onError: failed,
      },
    );
  };
  const tickets = manifest.data?.reservations ?? [];
  const onboard = tickets.filter((ticket) => ticket.status === "boarded");
  const seated = onboard.reduce(
      (total, ticket) => total + ticket.seats.length,
      0,
    ),
    standingCount = onboard.reduce(
      (total, ticket) => total + ticket.standing.length,
      0,
    );
  // Prefer an active run, then the next scheduled departure. Never mutate a run by selection.
  useEffect(() => {
    if (runId || !departures.data?.runs.length) return;
    const runs = departures.data.runs;
    const next =
      runs.find((item) => ["boarding", "on_route"].includes(item.status)) ??
      runs.find(
        (item) =>
          item.status === "scheduled" &&
          new Date(item.departureAt).getTime() >= Date.now(),
      ) ??
      runs.find((item) => item.status === "scheduled") ??
      runs[0];
    setRunId(next.id);
  }, [runId, departures.data]);
  const sectionTitle = (text: string) => (
    <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.foreground }]}>
      {text}
    </Text>
  );
  const today = getManilaDate();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{
        paddingHorizontal: space.screenX,
        paddingTop: insets.top + space.lg,
        paddingBottom: insets.bottom + 120,
        gap: space.xl,
      }}
    >
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text accessibilityRole="header" style={[styles.brand, { color: colors.foreground }]}>
            {BRAND_NAME} <Text style={{ color: colors.accent }}>Driver</Text>
          </Text>
          <Text style={[styles.greeting, { color: colors.foreground }]}>Hello, {firstName}</Text>
        </View>
        {/* Task 44: hold-to-send SOS on the Runs screen (Part 17). */}
        <SosButton style={{ marginLeft: "auto" }} />
      </View>
      <Text style={[styles.hero, { color: colors.foreground }]}>
        {run?.status === "boarding"
          ? "Let's get everyone onboard."
          : run?.status === "on_route"
            ? "A good journey ahead."
            : "Ready for your next run?"}
      </Text>
      <Card style={{ gap: space.md }}>
        <View style={styles.gpsRow}>
          <View
            style={[
              styles.gpsIcon,
              { backgroundColor: driver.isOnline ? withAlpha(colors.accent, 0.16) : colors.muted },
            ]}
          >
            <Feather
              name={driver.isOnline ? "navigation" : "map-pin"}
              size={20}
              color={driver.isOnline ? colors.accent : colors.mutedForeground}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.gpsTitle, { color: colors.foreground }]}>
              {driver.isOnline ? "You're online" : "You're offline"}
            </Text>
            <Text
              style={[
                styles.gpsSub,
                { color: driver.isOnline ? colors.primaryText : colors.mutedForeground },
              ]}
            >
              {driver.isOnline ? "GPS sharing on" : "GPS sharing off"}
            </Text>
          </View>
        </View>
        <Button
          title={driver.isOnline ? "Go offline" : "Go online"}
          variant={driver.isOnline ? "outline" : "default"}
          size="lg"
          icon={
            <Feather
              name="power"
              size={18}
              color={driver.isOnline ? colors.foreground : colors.accentForeground}
            />
          }
          onPress={() =>
            driver.isOnline ? driver.goOffline() : driver.goOnline()
          }
          loading={driver.toggling || driver.restoring}
          disabled={pending || (driver.isOnline && active)}
        />
        {driver.isOnline && active && (
          // Says why "Go offline" is disabled (same rule as Trike Home).
          <Notice tone="info" icon="lock" announce={false}>
            You can go offline after this run ends.
          </Notice>
        )}
      </Card>
      {driver.error && <Notice tone="error">{driver.error}</Notice>}
      {showDoneLine(shiftCheck?.today, Date.now()) && (
        <Notice tone="success" announce={false}>
          {SHIFT_CHECK_DONE_LINE}
        </Notice>
      )}
      {!service.enabled && (
        <Notice tone="warning" announce={false}>
          This service has not been enabled by the operator.
        </Notice>
      )}
      {runId && manifest.isError && (
        <Card padding={0}>
          <StateView
            kind="error"
            title="Couldn't load this run."
            body="Check your signal and try again."
            action={{ title: "Try again", onPress: () => manifest.refetch() }}
            style={styles.cardState}
          />
        </Card>
      )}
      {runId && manifest.isLoading && (
        <View accessible accessibilityLabel="Loading this run">
          <SkeletonList rows={1} rowHeight={220} />
        </View>
      )}
      {run && (
        <Card tone="secondary" padding={space.xl} style={[styles.runCard, { borderColor: colors.primary }]}>
          <View style={styles.runTop}>
            <Text style={[styles.runOverline, { color: colors.secondaryForeground }]}>
              {run.status === "scheduled" ? "Your departure" : statusLabel(run.status)}
            </Text>
            <MaterialCommunityIcons name={EJEEP_ICON} size={24} color={colors.accent} />
          </View>
          <Text style={[styles.runTime, { color: colors.foreground }]}>
            {formatManilaTime(run.departureAt)}
          </Text>
          <Text style={[styles.runDirection, { color: colors.foreground }]}>
            {fixedLoopDirection(run.direction)}
          </Text>
          <Text style={[styles.runVia, { color: colors.secondaryForeground }]}>
            {run.direction === "to_asc"
              ? "Via Payanan Road"
              : "Via national highway"}{" "}
            · {service.unitLabel}
          </Text>
          <StatRow style={[styles.runMetrics, { borderTopColor: withAlpha(colors.secondaryForeground, 0.2) }]}>
            {[
              { value: `${seated} / 19`, label: "Seated onboard", spoken: `Seated onboard, ${seated} of 19` },
              { value: `${standingCount} / 10`, label: "Standing onboard", spoken: `Standing onboard, ${standingCount} of 10` },
            ].map((metric) => (
              <StatTile
                key={metric.label}
                label={metric.label}
                value={metric.value}
                accessibilityLabel={metric.spoken}
                variant="flat"
                style={[styles.metric, { backgroundColor: withAlpha(colors.background, 0.35) }]}
              />
            ))}
          </StatRow>
          <View style={styles.stopRow}>
            <Feather name="map-pin" size={20} color={colors.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.stopLabel, { color: colors.secondaryForeground }]}>
                Current stop
              </Text>
              <Text style={[styles.stopName, { color: colors.foreground }]}>
                {run.stops[run.currentStopIndex]?.name}
              </Text>
            </View>
          </View>
          {run.status === "scheduled" && (
            <Button
              title="Open boarding"
              size="lg"
              disabled={pending || !driver.isOnline || !service.enabled}
              onPress={() => act("boarding")}
            />
          )}
          {run.status === "boarding" && (
            <Button
              title="Confirm departure"
              size="lg"
              disabled={pending || !driver.isOnline}
              onPress={() => act("start")}
            />
          )}
          {run.status === "on_route" &&
            run.currentStopIndex < run.stops.length - 1 && (
              <>
                <View style={styles.stopRow}>
                  <Feather name="arrow-right-circle" size={20} color={colors.accent} />
                  <Text style={[styles.nextStop, { color: colors.foreground }]}>
                    Next: {run.stops[run.currentStopIndex + 1]?.name}
                  </Text>
                </View>
                <Button
                  title="Confirm arrival & alighting"
                  size="lg"
                  wrap
                  disabled={pending}
                  onPress={() => act("next_stop")}
                />
              </>
            )}
          {run.status === "scheduled" && !driver.isOnline && (
            <Notice tone="warning" announce={false}>
              Go online to open boarding and share the vehicle location.
            </Notice>
          )}
        </Card>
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
            ).map((day) => (
              <ChoiceChip
                key={day}
                label={day === today ? "Today" : formatManilaDay(day)}
                selected={day === date}
                onPress={() => {
                  setDate(day);
                  setRunId(null);
                }}
              />
            ))}
          </ChoiceGroup>
        </ScrollView>
        {departures.isLoading ? (
          <View accessible accessibilityLabel="Loading runs">
            <SkeletonList rows={1} rowHeight={110} />
          </View>
        ) : departures.isError ? (
          <Card padding={0}>
            <StateView
              kind="error"
              title="Couldn't load runs."
              body="Check your signal and try again."
              action={{ title: "Try again", onPress: () => departures.refetch() }}
              style={styles.cardState}
            />
          </Card>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 10, paddingBottom: space.xs }}
          >
            {departures.data?.runs.map((item) => {
              const selected = item.id === runId;
              const route = item.direction === "to_asc" ? "Pudtol → ASC" : "ASC → Pudtol";
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${formatManilaTime(item.departureAt)}, ${route}, ${statusLabel(item.status)}`}
                  onPress={() => {
                    setRunId(item.id);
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
        )}
        {!departures.isLoading &&
          !departures.isError &&
          !departures.data?.runs.length && (
            <Card padding={0}>
              <StateView
                kind="empty"
                icon="calendar"
                title="No runs scheduled for this date."
                body="Pick another day above."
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
                ticket.pickupIndex === run.currentStopIndex;
              const canNoShow =
                ticket.status === "confirmed" &&
                run.status === "on_route" &&
                ticket.pickupIndex <= run.currentStopIndex;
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
                          title="Confirm boarded"
                          disabled={pending}
                          onPress={() => check(ticket, "board")}
                          style={styles.ticketAction}
                          wrap
                        />
                      )}
                      {canNoShow && (
                        <Button
                          title="Mark no-show"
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
          {!["completed", "cancelled"].includes(run.status) && (
            <Button
              title="Cancel this run"
              variant="destructiveOutline"
              disabled={pending}
              onPress={() => act("cancel")}
            />
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  headerText: { flex: 1, gap: space.xs },
  brand: { ...typography.h2 },
  greeting: { ...typography.h3, fontFamily: font.medium },
  hero: { ...typography.h2, marginTop: -space.sm },
  gpsRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  gpsIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  gpsTitle: { ...typography.h3 },
  gpsSub: { ...typography.caption },
  cardState: { paddingVertical: space.xl },
  runCard: { gap: space.md },
  runTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  runOverline: { ...typography.overline, flex: 1 },
  runTime: { ...typography.display, fontSize: 36, lineHeight: 42 },
  runDirection: { ...typography.h2, fontSize: 22, lineHeight: 28 },
  runVia: { ...typography.bodySm },
  runMetrics: { borderTopWidth: 1, paddingTop: space.lg },
  metric: { flexBasis: 120, borderWidth: 0 },
  stopRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  stopLabel: { ...typography.overline },
  stopName: { ...typography.h3 },
  nextStop: { ...typography.bodyStrong, flex: 1 },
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

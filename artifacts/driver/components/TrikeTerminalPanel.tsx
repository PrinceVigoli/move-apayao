/**
 * Trike Driver Home (Part 11, Task 26): the nearest-terminal queue card and
 * walk-up trips. Rendered only by the trike variant; the E-Jeep app never
 * mounts it, so it never calls the trike-only endpoints.
 *
 * Rule 16: Join, Walk-up start and Finish act only on data fetched this
 * session (useSessionData). Rule 7: each action has a single-flight key, and
 * its button is disabled while the request is pending.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Modal,
  TextInput,
  Alert,
  ActivityIndicator,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import {
  useListDriverTerminals,
  getListDriverTerminalsQueryKey,
  useGetMyTerminalQueue,
  getGetMyTerminalQueueQueryKey,
  useJoinTerminalQueue,
  useLeaveTerminalQueue,
  useGetCurrentWalkUpTrip,
  getGetCurrentWalkUpTripQueryKey,
  useStartWalkUpTrip,
  useCompleteWalkUpTrip,
  useCancelWalkUpTrip,
  getGetEarningsQueryKey,
  getGetMyEarningsQueryKey,
  type CurrentWalkUpTripResponse,
  type DriverQueueResponse,
  type WalkUpTrip,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useSessionData } from "@/hooks/useSessionData";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { Button } from "@/components/ui/Button";
import { APP_VARIANT } from "@/lib/app-variant";
import { isOfflineFailure, offlineAwareErrorMessage } from "@/lib/offline-errors";
import {
  QUEUE_POLL_MS,
  WALK_UP_PASSENGER_COUNTS,
  createSingleFlight,
  formatElapsed,
  httpStatus,
  parseFare,
  queueCardState,
  queueDropNotice,
  roundCoord,
  walkUpKeyAfter,
  walkUpRequestKey,
  type WalkUpRequestKey,
} from "@/lib/trike-home";
import { isShiftCheckRequiredError } from "@/lib/shift-check";
import { space } from "@/constants/theme";

/**
 * A 409 that is not SHIFT_CHECK_REQUIRED (already queued, walk-up open...).
 * That one opens the pre-shift check through the app-wide handler (Part 15)
 * and is no conflict to resolve here.
 */
const isConflict = (e: unknown) => httpStatus(e) === 409 && !isShiftCheckRequiredError(e);

interface PanelProps {
  /** An accepted, arrived or in-progress app trip (from the Home trips poll). */
  hasActiveTrip: boolean;
  /** A pending trip offer; only used to keep the dropped-from-queue notice quiet. */
  hasOffer: boolean;
}

export function TrikeTerminalPanel(props: PanelProps) {
  if (APP_VARIANT !== "trike") return null;
  return <Panel {...props} />;
}

function Panel({ hasActiveTrip, hasOffer }: PanelProps) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { isOnline, location } = useDriverStatus();
  const [flight] = useState(createSingleFlight);

  // --- Queries (never persisted: see lib/query-persist-rules.ts) ---------
  const queueKey = getGetMyTerminalQueueQueryKey();
  const queueQuery = useGetMyTerminalQueue({
    query: { queryKey: queueKey, enabled: isOnline, refetchInterval: isOnline ? QUEUE_POLL_MS : false },
  });
  const queue = useSessionData(queueQuery, isOnline);

  const terminalParams = location ? { lat: roundCoord(location.lat), lon: roundCoord(location.lon) } : undefined;
  const terminalsQuery = useListDriverTerminals(terminalParams, {
    query: {
      queryKey: getListDriverTerminalsQueryKey(terminalParams),
      enabled: isOnline && queue?.queue === null,
      refetchInterval: isOnline ? QUEUE_POLL_MS : false,
      // GPS moves the key; keep the last list (fetched this session) meanwhile.
      placeholderData: keepPreviousData,
    },
  });
  const terminals = useSessionData(terminalsQuery, isOnline && queue?.queue === null);

  const walkUpKey = getGetCurrentWalkUpTripQueryKey();
  // Always on in the trike app: an open walk-up must show after a restart,
  // online or not (rule 13: going offline never closes it).
  const walkUpQuery = useGetCurrentWalkUpTrip({
    query: { queryKey: walkUpKey, refetchInterval: QUEUE_POLL_MS },
  });
  const walkUpData = useSessionData(walkUpQuery, true);
  const walkUp = walkUpData?.walkUp ?? null;
  const walkUpOpen = walkUpData === undefined ? undefined : walkUp !== null;

  // --- Mutations ----------------------------------------------------------
  const join = useJoinTerminalQueue();
  const leave = useLeaveTerminalQueue();
  const start = useStartWalkUpTrip();
  const complete = useCompleteWalkUpTrip();
  const cancel = useCancelWalkUpTrip();

  // --- Dropped-from-queue notice -------------------------------------------
  const intentionalLeave = useRef(false);
  const prevQueue = useRef<DriverQueueResponse | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const message = queueDropNotice({
      prev: prevQueue.current,
      next: queue,
      intentional: intentionalLeave.current,
      hasActiveWork: hasActiveTrip || hasOffer || walkUpOpen === true,
    });
    if (message) setNotice(message);
    if (queue?.queue) {
      intentionalLeave.current = false;
      setNotice(null);
    }
    prevQueue.current = queue;
  }, [queue, hasActiveTrip, hasOffer, walkUpOpen]);

  const card = queueCardState({
    online: isOnline,
    terminals,
    queue,
    walkUpOpen,
    hasActiveTrip,
  });

  // --- Actions --------------------------------------------------------------
  const onJoin = (terminalId: number) =>
    flight.run("join", async () => {
      try {
        const res = await join.mutateAsync({ id: terminalId });
        queryClient.setQueryData(queueKey, res);
        setNotice(null);
      } catch (e) {
        if (isConflict(e)) {
          // Already queued (a retried join that won earlier) is a success.
          const fresh = await queueQuery.refetch();
          if (fresh.data?.queue) return;
        }
        terminalsQuery.refetch();
        if (isShiftCheckRequiredError(e)) return; // the check screen opens
        Alert.alert("Could not join the queue", offlineAwareErrorMessage(e, "Please try again."));
      }
    });

  const onLeave = () =>
    Alert.alert("Leave the queue?", "You will lose your place in line.", [
      { text: "Stay", style: "cancel" },
      {
        text: "Leave",
        style: "destructive",
        onPress: () =>
          flight.run("leave", async () => {
            intentionalLeave.current = true;
            try {
              await leave.mutateAsync();
              queryClient.setQueryData<DriverQueueResponse>(queueKey, { queue: null });
              terminalsQuery.refetch();
            } catch (e) {
              intentionalLeave.current = false;
              Alert.alert("Could not leave the queue", offlineAwareErrorMessage(e, "Please try again."));
            }
          }),
      },
    ]);

  // Walk-up start, idempotent on clientRequestId (rule 6). The key is bound
  // to the passenger count: a retry of the same count after an ambiguous
  // failure replays, a different count gets a new key, and Close (with no
  // request in flight) drops it. See walkUpRequestKey / walkUpKeyAfter.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [passengers, setPassengers] = useState(1);
  const startKey = useRef<WalkUpRequestKey | null>(null);
  const closePicker = () => {
    startKey.current = walkUpKeyAfter(startKey.current, "closed", flight.isRunning("walkup-start"));
    setPickerOpen(false);
  };
  const onStart = () =>
    flight.run("walkup-start", async () => {
      const key = walkUpRequestKey(startKey.current, passengers);
      startKey.current = key;
      try {
        const res = await start.mutateAsync({
          data: { passengerCount: key.passengers, clientRequestId: key.id },
        });
        startKey.current = walkUpKeyAfter(key, "success");
        intentionalLeave.current = true; // the server closes the queue entry (walk_up)
        if (res.walkUp.status === "in_progress") {
          queryClient.setQueryData<CurrentWalkUpTripResponse>(walkUpKey, { walkUp: res.walkUp });
        } else {
          // A replay of an older, already closed walk-up: read the truth.
          walkUpQuery.refetch();
        }
        queryClient.invalidateQueries({ queryKey: queueKey });
        setPickerOpen(false);
      } catch (e) {
        const status = httpStatus(e);
        if (isOfflineFailure(e) || status === null || status >= 500) {
          // The request may have landed: keep the key so a same-count retry replays.
          startKey.current = walkUpKeyAfter(key, "unknown");
          Alert.alert("Could not start the walk-up trip", offlineAwareErrorMessage(e, "Please try again."));
          return;
        }
        startKey.current = walkUpKeyAfter(key, "rejected");
        if (isShiftCheckRequiredError(e)) {
          // The check screen opens over the picker (app-wide handler).
          setPickerOpen(false);
          return;
        }
        if (isConflict(e)) {
          const fresh = await walkUpQuery.refetch();
          if (fresh.data?.walkUp) {
            setPickerOpen(false);
            return;
          }
        }
        Alert.alert("Could not start the walk-up trip", offlineAwareErrorMessage(e, "Please try again."));
      }
    });

  // Finish with fare entry, then a confirmation.
  const [fareOpen, setFareOpen] = useState(false);
  const [fareText, setFareText] = useState("");
  const [fareError, setFareError] = useState<string | null>(null);

  const afterClose = async (e: unknown, title: string) => {
    if (isConflict(e) || httpStatus(e) === 404) {
      const fresh = await walkUpQuery.refetch();
      if (!fresh.data?.walkUp) {
        setFareOpen(false);
        Alert.alert("Walk-up trip already closed", "This walk-up trip was already finished or cancelled.");
        return;
      }
    }
    Alert.alert(title, offlineAwareErrorMessage(e, "Please try again."));
  };

  const finish = (trip: WalkUpTrip, fare: number) =>
    flight.run("walkup-finish", async () => {
      try {
        await complete.mutateAsync({ id: trip.id, data: { fare } });
        queryClient.setQueryData<CurrentWalkUpTripResponse>(walkUpKey, { walkUp: null });
        queryClient.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
        // Final review B minor 7: the Trike earnings screen too.
        queryClient.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
        setFareOpen(false);
        setFareText("");
      } catch (e) {
        await afterClose(e, "Could not finish the walk-up trip");
      }
    });

  const onFinishPress = (trip: WalkUpTrip) => {
    const parsed = parseFare(fareText);
    if (!parsed.ok) {
      setFareError(parsed.error);
      return;
    }
    setFareError(null);
    const pax = `${trip.passengerCount} passenger${trip.passengerCount === 1 ? "" : "s"}`;
    Alert.alert("Finish walk-up trip?", `Fare collected: ₱${parsed.value.toFixed(2)} for ${pax}.`, [
      { text: "Back", style: "cancel" },
      { text: "Finish", onPress: () => finish(trip, parsed.value) },
    ]);
  };

  const onCancelWalkUp = (trip: WalkUpTrip) =>
    Alert.alert("Cancel this walk-up trip?", "It will not count in your earnings.", [
      { text: "Keep trip", style: "cancel" },
      {
        text: "Cancel trip",
        style: "destructive",
        onPress: () =>
          flight.run("walkup-cancel", async () => {
            try {
              await cancel.mutateAsync({ id: trip.id });
              queryClient.setQueryData<CurrentWalkUpTripResponse>(walkUpKey, { walkUp: null });
              setFareOpen(false);
            } catch (e) {
              await afterClose(e, "Could not cancel the walk-up trip");
            }
          }),
      },
    ]);

  // --- Render --------------------------------------------------------------
  const cardStyle = [styles.card, { backgroundColor: colors.card, borderColor: colors.border }];

  return (
    <View style={styles.wrap}>
      {walkUp ? (
        <WalkUpInProgress
          trip={walkUp}
          busy={complete.isPending || cancel.isPending}
          onFinish={() => {
            setFareError(null);
            setFareOpen(true);
          }}
          onCancel={() => onCancelWalkUp(walkUp)}
        />
      ) : null}

      {card.kind !== "hidden" && !walkUp ? (
        <View style={cardStyle} accessibilityRole="summary">
          <View style={styles.cardHeader}>
            <Feather name="map-pin" size={20} color={colors.accent} />
            <Text style={[styles.overline, { color: colors.mutedForeground }]}>NEAREST TERMINAL</Text>
          </View>
          {card.kind === "loading" ? (
            <ActivityIndicator color={colors.accent} accessibilityLabel="Loading terminals" style={{ marginVertical: 12 }} />
          ) : card.kind === "no_terminal" ? (
            <Text style={[styles.body, { color: colors.mutedForeground }]}>No open terminals right now.</Text>
          ) : card.kind === "queued" ? (
            <>
              <Text style={[styles.title, { color: colors.foreground }]}>{card.terminalName}</Text>
              <Text
                style={[styles.place, { color: colors.primaryStrong }]}
                accessibilityLiveRegion="polite"
                accessibilityLabel={card.label.replace("·", ",")}
              >
                {card.label}
              </Text>
              <Button
                title="Leave"
                variant="outline"
                size="lg"
                onPress={onLeave}
                loading={leave.isPending}
                accessibilityHint="Leaves the terminal queue. You will lose your place."
                style={styles.action}
              />
            </>
          ) : (
            <>
              <Text style={[styles.title, { color: colors.foreground }]}>{card.terminal.name}</Text>
              <Text style={[styles.body, { color: colors.mutedForeground }]}>
                {card.distanceLabel} away · {card.terminal.waitingCount} waiting
              </Text>
              {card.hint ? (
                <Text style={[styles.body, { color: colors.warning }]} accessibilityLiveRegion="polite">
                  {card.hint}
                </Text>
              ) : null}
              <Button
                title="Join queue"
                size="lg"
                onPress={() => onJoin(card.terminal.id)}
                disabled={!card.canJoin}
                loading={join.isPending}
                accessibilityHint={card.canJoin ? `Joins the queue at ${card.terminal.name}` : card.hint ?? undefined}
                style={styles.action}
              />
            </>
          )}
          {notice ? (
            <Pressable
              onPress={() => setNotice(null)}
              accessibilityRole="button"
              accessibilityLabel={`${notice} Dismiss`}
              style={[styles.notice, { borderColor: colors.border }]}
            >
              <Feather name="info" size={16} color={colors.mutedForeground} />
              <Text style={[styles.noticeText, { color: colors.mutedForeground }]}>{notice}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {isOnline && !walkUp ? (
        <Button
          title="Walk-up trip"
          variant="secondary"
          size="lg"
          icon={<Feather name="user-plus" size={18} color={colors.secondaryForeground} />}
          onPress={() => {
            setPassengers(1);
            setPickerOpen(true);
          }}
          disabled={walkUpOpen !== false || hasActiveTrip}
          accessibilityHint="Records a trip for a passenger without the app"
          style={styles.walkUpButton}
        />
      ) : null}

      {/* Passenger count picker */}
      <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={closePicker}>
        <View style={styles.backdrop}>
          <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
              Walk-up trip
            </Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>How many passengers?</Text>
            <View style={styles.chips} accessibilityRole="radiogroup">
              {WALK_UP_PASSENGER_COUNTS.map((n) => {
                const selected = n === passengers;
                return (
                  <Pressable
                    key={n}
                    onPress={() => setPassengers(n)}
                    accessibilityRole="radio"
                    accessibilityLabel={`${n} passenger${n === 1 ? "" : "s"}`}
                    accessibilityState={{ selected, checked: selected }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected ? colors.accent : colors.background,
                        borderColor: selected ? colors.accent : colors.input,
                      },
                    ]}
                  >
                    <Text style={[styles.chipText, { color: selected ? colors.accentForeground : colors.foreground }]}>{n}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Button title="Start walk-up trip" size="lg" onPress={onStart} loading={start.isPending} disabled={walkUpOpen !== false || hasActiveTrip} />
            <Button title="Close" variant="ghost" onPress={closePicker} disabled={start.isPending} />
          </View>
        </View>
      </Modal>

      {/* Finish with fare entry */}
      <Modal visible={fareOpen && !!walkUp} transparent animationType="fade" onRequestClose={() => setFareOpen(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
              Finish walk-up trip
            </Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]} nativeID="fareLabel">
              Fare collected (₱)
            </Text>
            <TextInput
              value={fareText}
              onChangeText={(t) => {
                setFareText(t);
                if (fareError) setFareError(null);
              }}
              keyboardType="decimal-pad"
              placeholder="e.g. 30"
              placeholderTextColor={colors.mutedForeground}
              accessibilityLabel="Fare collected in pesos"
              accessibilityLabelledBy="fareLabel"
              maxLength={10}
              style={[
                styles.input,
                { color: colors.foreground, borderColor: fareError ? colors.destructive : colors.input, backgroundColor: colors.background },
              ]}
            />
            {fareError ? (
              <Text style={[styles.body, { color: colors.destructive }]} accessibilityLiveRegion="assertive">
                {fareError}
              </Text>
            ) : null}
            <Button
              title="Finish trip"
              size="lg"
              onPress={() => walkUp && onFinishPress(walkUp)}
              loading={complete.isPending}
              disabled={cancel.isPending}
            />
            <Button
              title="Cancel walk-up"
              variant="ghost"
              onPress={() => walkUp && onCancelWalkUp(walkUp)}
              loading={cancel.isPending}
              disabled={complete.isPending}
            />
            <Button title="Back" variant="ghost" onPress={() => setFareOpen(false)} disabled={complete.isPending || cancel.isPending} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

function WalkUpInProgress({
  trip,
  busy,
  onFinish,
  onCancel,
}: {
  trip: WalkUpTrip;
  busy: boolean;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const colors = useColors();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = formatElapsed(trip.startedAt, now);
  const pax = `${trip.passengerCount} passenger${trip.passengerCount === 1 ? "" : "s"}`;
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.accent }]}>
      <View style={styles.cardHeader}>
        <Feather name="user-check" size={20} color={colors.accent} />
        <Text style={[styles.overline, { color: colors.mutedForeground }]}>WALK-UP TRIP IN PROGRESS</Text>
      </View>
      <Text
        style={[styles.elapsed, { color: colors.foreground }]}
        accessibilityLabel={`Elapsed time ${elapsed}`}
      >
        {elapsed}
      </Text>
      <Text style={[styles.body, { color: colors.mutedForeground }]}>{pax}</Text>
      <Button title="Finish" size="lg" onPress={onFinish} disabled={busy} accessibilityHint="Enter the fare and finish the trip" style={styles.action} />
      <Button title="Cancel walk-up" variant="ghost" onPress={onCancel} disabled={busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: space.screenX, marginTop: space.lg, gap: space.md },
  card: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 6 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  overline: { fontFamily: "Inter_600SemiBold", fontSize: 11, letterSpacing: 0.7, flexShrink: 1 },
  title: { fontFamily: "Inter_700Bold", fontSize: 18, marginTop: 4 },
  body: { fontFamily: "Inter_500Medium", fontSize: 14 },
  place: { fontFamily: "Inter_700Bold", fontSize: 22 },
  elapsed: { fontFamily: "Inter_700Bold", fontSize: 34, fontVariant: ["tabular-nums"] },
  action: { marginTop: 10 },
  walkUpButton: {},
  notice: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  noticeText: { flex: 1, fontFamily: "Inter_500Medium", fontSize: 13 },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, padding: 20, paddingBottom: 32, gap: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginVertical: 6 },
  chip: { minWidth: 56, minHeight: 56, borderRadius: 16, borderWidth: 1.5, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  chipText: { fontFamily: "Inter_700Bold", fontSize: 20 },
  input: { borderWidth: 1.5, borderRadius: 14, minHeight: 56, paddingHorizontal: 16, fontSize: 22, fontFamily: "Inter_600SemiBold" },
});

/**
 * C-trike Home (Part 11, Task 26): the terminal queue and walk-up trips. The
 * views are in components/TrikeTerminalPanel.tsx. Used only by the C-trike
 * build's Home; the LGU app never calls the trike-only endpoints.
 *
 * Rule 16: Join, Walk-up start and Finish act only on data fetched this
 * session (useSessionData). Rule 7: each action has a single-flight key, and
 * its button is disabled while the request is pending.
 */
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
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
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { useSessionData } from "@/hooks/useSessionData";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { isOfflineFailure, offlineAwareErrorMessage } from "@/lib/offline-errors";
import {
  QUEUE_POLL_MS,
  TERMINALS_POLL_MS,
  createSingleFlight,
  httpStatus,
  parseFare,
  queueCardState,
  queueDropNotice,
  terminalsFrom,
  walkUpEnded,
  walkUpKeyAfter,
  walkUpPollMs,
  walkUpRequestKey,
  type WalkUpRequestKey,
} from "@/lib/trike-home";
import { isOlderServerCheckError } from "@/lib/older-server-check";

/**
 * A 409 to resolve here (already queued, walk-up open...). An older server's
 * SHIFT_CHECK_REQUIRED is not one: it gets a plain message (offline-errors).
 */
const isConflict = (e: unknown) => httpStatus(e) === 409 && !isOlderServerCheckError(e);

interface TrikeTerminalInput {
  /** An accepted, arrived or in-progress app trip (from the Home trips poll). */
  hasActiveTrip: boolean;
  /** A pending trip offer; only used to keep the dropped-from-queue notice quiet. */
  hasOffer: boolean;
}

export type TrikeTerminal = ReturnType<typeof useTrikeTerminal>;

export function useTrikeTerminal({ hasActiveTrip, hasOffer }: TrikeTerminalInput) {
  const queryClient = useQueryClient();
  const { isOnline, location } = useDriverStatus();
  const [flight] = useState(createSingleFlight);

  // --- Queries (never persisted: see lib/query-persist-rules.ts) ---------
  const queueKey = getGetMyTerminalQueueQueryKey();
  const queueQuery = useGetMyTerminalQueue({
    query: { queryKey: queueKey, enabled: isOnline, refetchInterval: isOnline ? QUEUE_POLL_MS : false },
  });
  const queue = useSessionData(queueQuery, isOnline);

  // Asked without a position, or every move would ask again: terminalsFrom.
  const terminalsQuery = useListDriverTerminals(undefined, {
    query: {
      queryKey: getListDriverTerminalsQueryKey(),
      enabled: isOnline && queue?.queue === null,
      refetchInterval: TERMINALS_POLL_MS,
    },
  });
  const terminals = useSessionData(terminalsQuery, isOnline && queue?.queue === null);

  const walkUpKey = getGetCurrentWalkUpTripQueryKey();
  // Always on in the trike app: an open walk-up must show after a restart,
  // online or not (rule 13: going offline never closes it).
  const walkUpQuery = useGetCurrentWalkUpTrip({
    query: { queryKey: walkUpKey, refetchInterval: (query) => walkUpPollMs(query.state.status, isOnline) },
  });
  useRefetchOnReturn(() => walkUpQuery.refetch({ cancelRefetch: false }));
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
    terminals: terminalsFrom(terminals, location),
    queue,
    walkUpOpen,
    hasActiveTrip,
  });

  /** The server's answer to a tap shows at once; the next read also stops one from before it. */
  const keepWalkUp = (walkUp: WalkUpTrip | null) => {
    queryClient.setQueryData<CurrentWalkUpTripResponse>(walkUpKey, { walkUp });
    void walkUpQuery.refetch();
  };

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
          keepWalkUp(res.walkUp);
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
          void walkUpQuery.refetch();
          Alert.alert("Could not start the walk-up trip", offlineAwareErrorMessage(e, "Please try again."));
          return;
        }
        startKey.current = walkUpKeyAfter(key, "rejected");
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

  // However the walk-up ended, also when the answer to Finish was lost: its
  // typed fare must not wait in the next one's sheet, and today's earnings
  // changed (the Trike earnings screen too, final review B minor 7).
  const openWalkUpId = walkUpData === undefined ? undefined : (walkUp?.id ?? null);
  const lastWalkUpId = useRef<number | null>(null);
  useEffect(() => {
    const ended = walkUpEnded(lastWalkUpId.current, openWalkUpId);
    if (openWalkUpId !== undefined) lastWalkUpId.current = openWalkUpId;
    if (!ended) return;
    setFareOpen(false);
    setFareText("");
    setFareError(null);
    queryClient.invalidateQueries({ queryKey: getGetEarningsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetMyEarningsQueryKey() });
  }, [openWalkUpId, queryClient]);

  const afterClose = async (e: unknown, title: string) => {
    const asked = walkUpQuery.refetch();
    if (isConflict(e) || httpStatus(e) === 404) {
      const fresh = await asked;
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
        keepWalkUp(null);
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
              keepWalkUp(null);
            } catch (e) {
              await afterClose(e, "Could not cancel the walk-up trip");
            }
          }),
      },
    ]);

  return {
    /** The terminal card; hidden while a walk-up is open, as it is offline. */
    card: walkUp ? ({ kind: "hidden" } as const) : card,
    /** The place in the queue was lost. */
    droppedNotice: card.kind === "hidden" || walkUp ? null : notice,
    dismissDroppedNotice: () => setNotice(null),
    joinQueue: onJoin,
    joining: join.isPending,
    leaveQueue: onLeave,
    leaving: leave.isPending,

    walkUp,
    walkUpBusy: complete.isPending || cancel.isPending,
    /** "＋ Walk-up" shows: on duty, and no trip of any kind is open. */
    walkUpOffered: isOnline && !walkUp && !hasActiveTrip,
    canStartWalkUp: walkUpOpen === false && !hasActiveTrip,
    openPicker: () => {
      setPassengers(1);
      setPickerOpen(true);
    },
    openFare: () => {
      setFareError(null);
      setFareOpen(true);
    },
    cancelWalkUp: onCancelWalkUp,

    /** For TrikeTerminalSheets. */
    sheets: {
      pickerOpen,
      closePicker,
      passengers,
      setPassengers,
      startWalkUp: onStart,
      starting: start.isPending,
      fareOpen,
      closeFare: () => setFareOpen(false),
      fareText,
      setFareText: (text: string) => {
        setFareText(text);
        if (fareError) setFareError(null);
      },
      fareError,
      finishWalkUp: onFinishPress,
      finishing: complete.isPending,
      cancelling: cancel.isPending,
    },
  };
}

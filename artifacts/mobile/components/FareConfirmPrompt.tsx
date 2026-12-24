import React, { useEffect, useRef, useState } from "react";
import { Alert, Modal, ScrollView, StyleSheet, Vibration, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  confirmTripFare,
  getGetTripQueryKey,
  getListTripsQueryKey,
  type ConfirmTripFareBody,
  type Trip,
  type TripResponse,
} from "@workspace/api-client-react";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import {
  fareQuestionView,
  secondsUntil,
  sendFareAnswer,
  wayToTrip,
  type FareDeadline,
} from "@/lib/fare-confirm";

/** It covers whatever the passenger was tapping: a tap this soon was not meant for it. */
const TAP_GUARD_MS = 700;

/**
 * Full screen: the driver who accepted is farther away, so the fare went up.
 * Mounted at the root while the question is open (lib/passenger-gates.ts) and
 * keyed by the question, so a new one starts clean. No answer keeps the ride,
 * so Android Back does nothing.
 */
export function FareConfirmPrompt({
  trip,
  deadline,
  onClose,
  onRefresh,
}: {
  trip: Trip;
  deadline: FareDeadline;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const [sending, setSending] = useState<ConfirmTripFareBody["decision"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const shownAt = useRef(performance.now());
  const [secondsLeft, setSecondsLeft] = useState(() => secondsUntil(deadline, performance.now()));

  useEffect(() => {
    Vibration.vibrate(500);
  }, []);

  const deadlineAt = deadline.at;
  useEffect(() => {
    const tick = () => setSecondsLeft(secondsUntil(deadline, performance.now()));
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadlineAt]);

  const over = secondsLeft === 0;
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  useEffect(() => {
    if (over) refreshRef.current();
  }, [over]);

  // "Ride cancelled", "No charge" and "Book again" are on the trip screen.
  const showTrip = () => {
    const tripPath = `/trip/${trip.id}` as const;
    const way = wayToTrip(pathname, trip.id);
    if (way === "back") router.dismissTo(tripPath);
    else if (way === "open") router.push(tripPath);
  };
  // A cancel without an answer may have worked. When the question ends, the
  // trip screen says what happened, instead of the question just going away.
  const cancelUnsure = useRef(false);
  const gone = useRef(false);
  const showUnsureTrip = () => {
    if (!cancelUnsure.current) return;
    cancelUnsure.current = false;
    showTrip();
  };
  const showUnsureTripRef = useRef(showUnsureTrip);
  showUnsureTripRef.current = showUnsureTrip;
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      showUnsureTripRef.current();
    };
  }, []);

  const view = fareQuestionView(trip);
  if (!view) return null;

  const answer = async (decision: ConfirmTripFareBody["decision"]) => {
    if (inFlight.current || performance.now() - shownAt.current < TAP_GUARD_MS) return;
    if (decision === "keep" && over) {
      // The server has kept the ride by now; without signal it cannot say so.
      onClose();
      onRefresh();
      return;
    }
    inFlight.current = true;
    setSending(decision);
    setError(null);
    const outcome = await sendFareAnswer(decision, (body) => confirmTripFare(trip.id, body));
    inFlight.current = false;
    setSending(null);
    if (outcome.kind === "failed") {
      cancelUnsure.current ||= decision === "cancel";
      if (gone.current) showUnsureTrip();
      else setError(outcome.message);
      return;
    }
    if (outcome.kind !== "changed") cancelUnsure.current = false;
    if (outcome.kind === "closed" || outcome.kind === "changed") {
      if (outcome.kind === "closed") onClose();
      onRefresh();
      Alert.alert(outcome.kind === "closed" ? "Your ride was kept" : "Trip changed", outcome.message);
      return;
    }
    // An older answer still on its way must not open the question again.
    const queryKey = getGetTripQueryKey(trip.id);
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<TripResponse>(queryKey, (old) => (old ? { ...old, trip: outcome.trip } : old));
    onClose();
    void queryClient.invalidateQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
    if (outcome.kind === "cancelled") showTrip();
  };

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={() => {}}>
      <View style={[styles.fill, { backgroundColor: colors.background }]}>
        <ScrollView
          style={styles.fill}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + spacing.xl }]}
        >
          <AppText variant="title" accessibilityRole="header">
            {view.title}
          </AppText>
          <AppText variant="body" tone="muted">
            {view.why}
          </AppText>
          <Card style={styles.card}>
            <View style={styles.row} accessible accessibilityLabel={`Estimate ${view.estimate}`}>
              <AppText variant="body">Estimate</AppText>
              <AppText variant="subtitle" tone="muted" style={styles.struck}>
                {view.estimate}
              </AppText>
            </View>
            <View style={styles.row} accessible accessibilityLabel={`New fare ${view.newFare}`}>
              <AppText variant="subtitle">New fare</AppText>
              <AppText variant="display">{view.newFare}</AppText>
            </View>
          </Card>
        </ScrollView>
        <View style={[styles.actions, { paddingBottom: insets.bottom + spacing.md }]}>
          <AppText variant="body" style={styles.center}>
            If you do nothing, your ride is kept.{over ? "" : ` ${secondsLeft} s`}
          </AppText>
          {error && <InlineNotice tone="error">{error}</InlineNotice>}
          <Button
            title={view.keep}
            size="lg"
            onPress={() => void answer("keep")}
            loading={sending === "keep"}
            disabled={sending !== null}
          />
          <Button
            title={view.cancel}
            size="lg"
            variant="destructiveOutline"
            onPress={() => void answer("cancel")}
            loading={sending === "cancel"}
            disabled={sending !== null}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md },
  card: { gap: spacing.sm },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  struck: { textDecorationLine: "line-through" },
  actions: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm },
  center: { textAlign: "center" },
});

import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getGetFixedLoopReservationQueryKey } from "@workspace/api-client-react";
import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useModalInsets } from "@/hooks/useModalInsets";
import { useQueryClient } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import {
  fixedLoopDirection,
  formatManilaDay,
  formatManilaTime,
  cancelFixedLoopReservation,
  getListMyFixedLoopReservationsQueryKey,
  useCancelFixedLoopReservation,
  useGetFixedLoopReservation,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useShowEnd } from "@/hooks/useShowEnd";
import { positionKnown } from "@/lib/ejeep-booking";
import {
  dropoffText,
  placesText,
  sharingWindow,
  ticketEndText,
  ticketLive,
  ticketNotice,
  ticketPill,
} from "@/lib/ejeep-ticket";
import { updatedText } from "@/lib/live-map";
import { useIsOffline } from "@/lib/network";
import {
  ANSWER_TIMEOUT_MS,
  answerWithin,
  gotNoReply,
  isDeviceDisconnected,
  mayHaveWorked,
  NO_ANSWER_CANCEL,
  NO_ANSWER_TITLE,
  offlineAwareErrorMessage,
} from "@/lib/offline-errors";
import { ticketCancellable } from "@/lib/old-server";
import { Button } from "@/components/ui/Button";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { ErrorState, LoadingState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { radius, spacing, type as typeScale } from "@/constants/theme";
import { PassengerLocationSharing } from "@/components/PassengerLocationSharing";
import { useRatingOnceOver } from "@/hooks/usePendingRating";
import { useSessionData } from "@/hooks/useSessionData";
import {
  CANCEL_DETAILS_MAX,
  RESERVATION_CANCEL_REASONS,
} from "@/lib/cancel-reasons";
import type { ReservationCancelReason } from "@workspace/api-client-react";

/** Sharing opens by the clock, not by an answer from the server. */
const CLOCK_MS = 15_000;

export default function ReservationScreen() {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
    sheetInsets = useModalInsets(),
    router = useRouter(),
    client = useQueryClient();
  const params = useLocalSearchParams<{ id: string }>(),
    id = Number(params.id);
  const valid = Number.isInteger(id) && id > 0;
  const query = useGetFixedLoopReservation(id, {
    query: {
      queryKey: getGetFixedLoopReservationQueryKey(id),
      enabled: valid,
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  const offline = useIsOffline();
  // The sheet stays closed to Back while it sends, so never without a limit.
  const cancel = useCancelFixedLoopReservation({
    mutation: { mutationFn: ({ id, data }) => answerWithin(cancelFixedLoopReservation(id, data), ANSWER_TIMEOUT_MS) },
  });
  const ticket = query.data?.reservation;
  useRatingOnceOver(ticket?.status === "completed");
  // Rule 16: cancel only a ticket fetched this session, never a restored copy.
  const sessionTicket = useSessionData(query, valid)?.reservation;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState<ReservationCancelReason | null>(null);
  const [details, setDetails] = useState("");
  const cancelEnd = useShowEnd(reason === "other");
  // Rule 7: one cancel in flight.
  const inFlight = useRef(false);
  // When a cancel last had no answer: only a newer answer about it tells how it is.
  const unansweredAt = useRef(0);
  const openCancel = () => {
    setReason(null);
    setDetails("");
    setCancelOpen(true);
  };
  const closeCancel = () => {
    if (!inFlight.current) setCancelOpen(false);
  };
  const submitCancel = () => {
    if (inFlight.current || cancel.isPending) return;
    inFlight.current = true;
    const trimmed = details.trim();
    // Part 23: the reason is optional. Details are typed only under
    // "Other", so they go only with "Other" (review M2).
    const data = reason
      ? { reason, ...(reason === "other" && trimmed ? { details: trimmed } : {}) }
      : {};
    const wasDisconnected = isDeviceDisconnected();
    cancel.mutate(
      { id, data },
      {
        onSuccess: () => {
          setCancelOpen(false);
          query.refetch();
          client.invalidateQueries({
            queryKey: getListMyFixedLoopReservationsQueryKey(),
          });
        },
        onError: (error) => {
          const status = (error as { status?: unknown } | null)?.status;
          // Without an answer it may be cancelled all the same.
          query.refetch();
          if (status === 409) setCancelOpen(false);
          // It is, and the screen shows it already.
          if (
            (status === undefined || gotNoReply(error)) &&
            client.getQueryData<typeof query.data>(getGetFixedLoopReservationQueryKey(id))?.reservation.status === "cancelled"
          ) {
            setCancelOpen(false);
            client.invalidateQueries({ queryKey: getListMyFixedLoopReservationsQueryKey() });
            return;
          }
          if (mayHaveWorked(error, wasDisconnected)) unansweredAt.current = Date.now();
          const answeredAt = client.getQueryState(getGetFixedLoopReservationQueryKey(id))?.dataUpdatedAt ?? 0;
          if (gotNoReply(error) && unansweredAt.current > answeredAt) {
            Alert.alert(NO_ANSWER_TITLE, NO_ANSWER_CANCEL);
            return;
          }
          Alert.alert(
            "Could not cancel",
            offlineAwareErrorMessage(
              error,
              "Check your connection and try again.",
            ),
          );
        },
        onSettled: () => {
          inFlight.current = false;
        },
      },
    );
  };
  // Spinner only for a user pull, not for the 10s background poll.
  const pull = usePullToRefresh(() => query.refetch());
  const sharing = ticket ? sharingWindow(ticket, nowMs) : { state: "off" as const };
  // Location sharing has its own filled button; keep one obvious primary.
  const sharingFirst = sharing.state === "open";
  const endText = ticket ? ticketEndText(ticket) : null;
  const notice =
    ticket && ticketLive(ticket)
      ? ticketNotice(
          ticket,
          positionKnown({ offline, isError: query.isError, dataUpdatedAt: query.dataUpdatedAt }, nowMs),
          nowMs,
        )
      : null;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Screen gap={spacing.md} refreshing={pull.refreshing} onRefresh={valid ? pull.onRefresh : undefined}>
        <ScreenHeader title="Your reservation" onBack={() => router.back()} />
        {ticket ? (
          <>
            {/* The ticket stays: the driver asks for its reference. Without signal the banner says so. */}
            {query.isError && !offline && (
              <InlineNotice tone="warning">
                {`Can't update right now. ${updatedText(query.dataUpdatedAt, nowMs)}`}
              </InlineNotice>
            )}
            <Card style={styles.ticket}>
              <View style={styles.ticketTop}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="overline" tone="muted">
                    Reference
                  </AppText>
                  <AppText selectable variant="title" tone="primary">
                    {ticket.reference}
                  </AppText>
                </View>
                <StatusPill status={ticket.status} {...ticketPill(ticket)} />
              </View>
              <View style={{ gap: 2 }}>
                <AppText variant="headline">
                  {formatManilaDay(ticket.run.serviceDate)} ·{" "}
                  {formatManilaTime(ticket.run.departureAt)}
                </AppText>
                <AppText variant="bodySm" tone="muted">
                  {fixedLoopDirection(ticket.run.direction)}
                </AppText>
              </View>
              <View style={[styles.divider, { backgroundColor: colors.border }]} />
              <DetailRow label="Get on" value={ticket.pickupName} />
              <DetailRow label="Get off" value={dropoffText(ticket)} />
              <DetailRow label="Your place" value={placesText(ticket)} />
              <DetailRow label="Vehicle" value={ticket.run.unitLabel} />
            </Card>
            {endText && ticket.status !== "completed" && (
              <InlineNotice tone="info">{endText}</InlineNotice>
            )}
            {notice && (
              <>
                <InlineNotice
                  tone={notice.tone}
                  icon={notice.tone === "info" ? "check-square" : undefined}
                  live={notice.tone === "info" ? "none" : "polite"}
                >
                  {notice.text}
                </InlineNotice>
                <Button
                  title="Track the e-jeep"
                  size="lg"
                  variant={sharingFirst ? "outline" : "default"}
                  icon={
                    <Feather
                      name="navigation"
                      size={18}
                      color={sharingFirst ? colors.foreground : colors.primaryForeground}
                    />
                  }
                  onPress={() => router.push(`/reservation/${id}/track` as never)}
                />
              </>
            )}
            {sharing.state !== "off" && (
              <PassengerLocationSharing reservationId={id} notYet={sharing.state === "early" ? sharing.text : null} />
            )}
            {ticket.status === "completed" && (
              <Button
                title="View receipt"
                variant="outline"
                icon={<Feather name="file-text" size={18} color={colors.foreground} />}
                onPress={() =>
                  router.push(`/reservation/${id}/receipt` as never)
                }
              />
            )}
            <Button
              title="My reservations"
              variant="outline"
              onPress={() => router.push("/reservations" as never)}
            />
            {ticketCancellable(ticket) && (
              <View style={{ gap: spacing.xxs }}>
                <Button
                  title="Cancel reservation"
                  variant="destructiveOutline"
                  loading={cancel.isPending}
                  disabled={!sessionTicket || !ticketCancellable(sessionTicket)}
                  onPress={openCancel}
                />
                {/* An old server closes it when the trip leaves. */}
                {ticket.canCancel !== undefined && (
                  <AppText variant="caption" tone="muted" style={{ textAlign: "center" }}>
                    You can cancel until you are on board.
                  </AppText>
                )}
              </View>
            )}
          </>
        ) : valid && query.isLoading ? (
          <LoadingState label="Loading your reservation…" />
        ) : (
          <ErrorState
            title="This reservation could not be loaded"
            message={offline ? "No signal. Try again when it's back." : "Please try again in a moment."}
            onRetry={() => query.refetch()}
            retrying={query.isRefetching}
          />
        )}
      </Screen>
      <Modal
        visible={cancelOpen && ticket?.status !== "cancelled"}
        transparent
        animationType="slide"
        onRequestClose={closeCancel}
      >
        {/* The keyboard's height has the phone's bar in it, and the sheet keeps clear of that bar already. */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={-sheetInsets.bottom}>
          {/* Backdrop behind the sheet is hidden from screen readers; "Keep
              reservation" closes it (review M3). */}
          <BottomSheet
            onBackdropPress={closeCancel}
            footer={
              <>
                <Button
                  title="Cancel reservation"
                  variant="destructive"
                  loading={cancel.isPending}
                  onPress={submitCancel}
                />
                <Button
                  title="Keep reservation"
                  variant="ghost"
                  disabled={cancel.isPending}
                  onPress={closeCancel}
                />
              </>
            }
          >
            <ScrollView
              {...cancelEnd}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: spacing.sm, gap: spacing.xs }}
            >
              <AppText variant="headline" accessibilityRole="header">
                Cancel reservation?
              </AppText>
              <AppText variant="bodySm" tone="muted" style={{ marginBottom: spacing.xs }}>
                Your place goes to other passengers. A reason is optional.
              </AppText>
              <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
                {RESERVATION_CANCEL_REASONS.map(({ code, label }) => {
                  const selected = reason === code;
                  return (
                    <ChoiceChip
                      key={code}
                      shape="block"
                      role="radio"
                      label={label}
                      selected={selected}
                      onPress={() => setReason(selected ? null : code)}
                      disabled={cancel.isPending}
                      accessibilityHint={selected ? "Tap again to clear" : undefined}
                    />
                  );
                })}
              </View>
              {reason === "other" && (
                <TextInput
                  value={details}
                  onChangeText={setDetails}
                  placeholder="Anything to add? (optional)"
                  placeholderTextColor={colors.mutedForeground}
                  multiline
                  maxLength={CANCEL_DETAILS_MAX}
                  editable={!cancel.isPending}
                  accessibilityLabel="Details, optional"
                  style={[
                    styles.details,
                    typeScale.body,
                    {
                      color: colors.foreground,
                      borderColor: colors.borderStrong,
                      backgroundColor: colors.background,
                    },
                  ]}
                />
              )}
            </ScrollView>
          </BottomSheet>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <AppText variant="bodySm" tone="muted" style={styles.detailLabel}>
        {label}
      </AppText>
      <AppText variant="bodyStrong" style={styles.detailValue}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  ticket: { gap: spacing.sm, padding: spacing.lg },
  ticketTop: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: spacing.xxs },
  detailRow: { flexDirection: "row", flexWrap: "wrap", columnGap: spacing.sm, rowGap: 2 },
  detailLabel: { minWidth: 96, flexShrink: 0, paddingTop: 2 },
  detailValue: { flex: 1, minWidth: 140 },
  details: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginTop: spacing.xs,
    textAlignVertical: "top",
  },
});

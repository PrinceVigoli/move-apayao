import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getGetFixedLoopReservationQueryKey } from "@workspace/api-client-react";
import React, { useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import {
  fixedLoopDirection,
  formatManilaDay,
  formatManilaTime,
  getListMyFixedLoopReservationsQueryKey,
  useCancelFixedLoopReservation,
  useGetFixedLoopReservation,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { Button } from "@/components/ui/Button";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { ErrorState, LoadingState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { radius, spacing, type as typeScale } from "@/constants/theme";
import { PassengerLocationSharing } from "@/components/PassengerLocationSharing";
import { useSessionData } from "@/hooks/useSessionData";
import {
  CANCEL_DETAILS_MAX,
  RESERVATION_CANCEL_REASONS,
} from "@/lib/cancel-reasons";
import type { ReservationCancelReason } from "@workspace/api-client-react";
export default function ReservationScreen() {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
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
  const cancel = useCancelFixedLoopReservation();
  const ticket = query.data?.reservation;
  // Rule 16: cancel only a ticket fetched this session, never a restored copy.
  const sessionTicket = useSessionData(query, valid)?.reservation;
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState<ReservationCancelReason | null>(null);
  const [details, setDetails] = useState("");
  // Rule 7: one cancel in flight.
  const inFlight = useRef(false);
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
          if (status === 409) {
            setCancelOpen(false);
            query.refetch();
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
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Screen gap={spacing.md} refreshing={query.isRefetching} onRefresh={valid ? () => query.refetch() : undefined}>
        <ScreenHeader title="Your reservation" onBack={() => router.back()} />
        {query.isLoading ? (
          <LoadingState label="Loading your reservation…" />
        ) : !valid || query.isError || !ticket ? (
          <ErrorState
            title="This reservation could not be loaded."
            message="Check your connection and try again."
            onRetry={() => query.refetch()}
            retrying={query.isRefetching}
          />
        ) : (
          <>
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
                <StatusPill status={ticket.status} />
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
              <DetailRow label="Pickup" value={ticket.pickupName} />
              <DetailRow label="Drop-off" value={ticket.dropoffName} />
              <DetailRow
                label="Seats"
                value={ticket.seats.length ? ticket.seats.join(", ") : "None"}
              />
              <DetailRow
                label="Standing places"
                value={
                  ticket.standing.length
                    ? ticket.standing.map((n) => `S${n}`).join(", ")
                    : "None"
                }
              />
              <DetailRow label="Vehicle" value={ticket.run.unitLabel} />
            </Card>
            {["confirmed", "boarded"].includes(ticket.status) && (
              <InlineNotice tone="info" icon="check-square" live="none">
                {`Show this reference to the driver for check-in. The time shown is departure from ${ticket.run.stops[0]?.name}; follow the vehicle location for pickup at your selected stop.`}
              </InlineNotice>
            )}
            <Button
              title="Track the e-jeep"
              size="lg"
              icon={<Feather name="navigation" size={18} color={colors.primaryForeground} />}
              onPress={() => router.push("/(tabs)" as never)}
            />
            {ticket.status === "confirmed" &&
              ["scheduled", "boarding", "on_route"].includes(
                ticket.run.status,
              ) && <PassengerLocationSharing reservationId={id} />}
            {ticket.status === "completed" && (
              <Button
                title="Receipt"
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
            {ticket.status === "confirmed" && ticket.run.bookingOpen && (
              <Button
                title="Cancel reservation"
                variant="destructiveOutline"
                loading={cancel.isPending}
                disabled={
                  !(
                    sessionTicket?.status === "confirmed" &&
                    sessionTicket.run.bookingOpen
                  )
                }
                onPress={openCancel}
              />
            )}
          </>
        )}
      </Screen>
      <Modal
        visible={cancelOpen}
        transparent
        animationType="slide"
        onRequestClose={closeCancel}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          {/* Backdrop behind the sheet is hidden from screen readers; "Keep
              reservation" closes it (review M3). */}
          <BottomSheet onBackdropPress={closeCancel} padBottomInset={false}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: insets.bottom + spacing.sm, gap: spacing.xs }}
            >
              <AppText variant="headline" accessibilityRole="header">
                Cancel reservation?
              </AppText>
              <AppText variant="bodySm" tone="muted" style={{ marginBottom: spacing.xs }}>
                Your selected places will be released for other passengers.
                A reason is optional.
              </AppText>
              <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
                {RESERVATION_CANCEL_REASONS.map(({ code, label }) => {
                  const selected = reason === code;
                  return (
                    <Pressable
                      key={code}
                      onPress={() => setReason(selected ? null : code)}
                      disabled={cancel.isPending}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityHint={selected ? "Tap again to clear" : undefined}
                      accessibilityState={{ selected, disabled: cancel.isPending }}
                      style={({ pressed }) => [
                        styles.reason,
                        {
                          borderColor: selected ? colors.primary : colors.borderStrong,
                          borderWidth: selected ? 2 : 1,
                          backgroundColor: selected
                            ? colors.secondary
                            : pressed
                              ? colors.muted
                              : colors.card,
                        },
                      ]}
                    >
                      <AppText variant="body" style={{ flex: 1 }}>
                        {label}
                      </AppText>
                      <Feather
                        name={selected ? "check-circle" : "circle"}
                        size={20}
                        color={selected ? colors.primary : colors.mutedForeground}
                      />
                    </Pressable>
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
              <Button
                title="Cancel reservation"
                variant="destructive"
                loading={cancel.isPending}
                onPress={submitCancel}
                style={{ marginTop: spacing.sm }}
              />
              <Button
                title="Keep reservation"
                variant="ghost"
                disabled={cancel.isPending}
                onPress={closeCancel}
              />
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
  reason: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 52,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  details: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginTop: spacing.xs,
    textAlignVertical: "top",
  },
});

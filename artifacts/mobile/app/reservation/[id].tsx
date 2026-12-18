import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getGetFixedLoopReservationQueryKey } from "@workspace/api-client-react";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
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
      <View
        style={{
          paddingTop: insets.top + 12,
          padding: 18,
          flexDirection: "row",
          gap: 14,
          alignItems: "center",
        }}
      >
        <Pressable accessibilityLabel="Back" onPress={() => router.back()}>
          <Feather name="arrow-left" size={24} color={colors.foreground} />
        </Pressable>
        <Text
          style={{
            color: colors.foreground,
            fontFamily: "Inter_700Bold",
            fontSize: 23,
          }}
        >
          Your reservation
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={{
          padding: 20,
          paddingBottom: insets.bottom + 32,
          gap: 16,
        }}
      >
        {query.isLoading ? (
          <ActivityIndicator color={colors.primary} />
        ) : !valid || query.isError || !ticket ? (
          <View style={{ gap: 14 }}>
            <Text style={{ color: colors.mutedForeground }}>
              This reservation could not be loaded.
            </Text>
            <Button
              title="Retry"
              variant="outline"
              onPress={() => query.refetch()}
            />
          </View>
        ) : (
          <>
            <View
              style={{
                backgroundColor: colors.card,
                borderRadius: 18,
                padding: 22,
                gap: 14,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Text
                selectable
                style={{
                  color: colors.primaryStrong,
                  fontFamily: "Inter_700Bold",
                  fontSize: 25,
                }}
              >
                {ticket.reference}
              </Text>
              <Text
                style={{
                  color: colors.foreground,
                  fontFamily: "Inter_600SemiBold",
                  textTransform: "capitalize",
                }}
              >
                {ticket.status.replace("_", " ")}
              </Text>
              <Text
                style={{
                  color: colors.foreground,
                  fontFamily: "Inter_700Bold",
                  fontSize: 20,
                }}
              >
                {formatManilaDay(ticket.run.serviceDate)} ·{" "}
                {formatManilaTime(ticket.run.departureAt)}
              </Text>
              <Text style={{ color: colors.mutedForeground }}>
                {fixedLoopDirection(ticket.run.direction)}
              </Text>
              <Text style={{ color: colors.foreground, lineHeight: 23 }}>
                Pickup: {ticket.pickupName}
                {"\n"}Drop-off: {ticket.dropoffName}
              </Text>
              <Text style={{ color: colors.foreground }}>
                Seats: {ticket.seats.length ? ticket.seats.join(", ") : "None"}
              </Text>
              <Text style={{ color: colors.foreground }}>
                Standing places:{" "}
                {ticket.standing.length
                  ? ticket.standing.map((n) => `S${n}`).join(", ")
                  : "None"}
              </Text>
              <Text style={{ color: colors.mutedForeground }}>
                {ticket.run.unitLabel}
              </Text>
            </View>
            {["confirmed", "boarded"].includes(ticket.status) && (
              <Text style={{ color: colors.mutedForeground, lineHeight: 22 }}>
                Show this reference to the driver for check-in. The time shown
                is departure from {ticket.run.stops[0]?.name}; follow the
                vehicle location for pickup at your selected stop.
              </Text>
            )}
            {ticket.status === "confirmed" && ticket.run.bookingOpen && (
              <Button
                title="Cancel reservation"
                variant="outline"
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
            {ticket.status === "confirmed" &&
              ["scheduled", "boarding", "on_route"].includes(
                ticket.run.status,
              ) && <PassengerLocationSharing reservationId={id} />}
            {ticket.status === "completed" && (
              <Button
                title="Receipt"
                variant="outline"
                onPress={() =>
                  router.push(`/reservation/${id}/receipt` as never)
                }
              />
            )}
            <Button
              title="Track the e-jeep"
              onPress={() => router.push("/(tabs)" as never)}
            />
            <Button
              title="My reservations"
              variant="outline"
              onPress={() => router.push("/reservations" as never)}
            />
          </>
        )}
      </ScrollView>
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
          <View
            style={{
              flex: 1,
              backgroundColor: "rgba(0,0,0,0.45)",
              justifyContent: "flex-end",
            }}
          >
            {/* Backdrop behind the sheet, hidden from screen readers; "Keep
                reservation" closes it (review M3). */}
            <Pressable
              style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
              onPress={closeCancel}
              importantForAccessibility="no"
              accessibilityElementsHidden
            />
            <View
              accessibilityViewIsModal
              style={{
                backgroundColor: colors.card,
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                paddingHorizontal: 22,
                paddingTop: 24,
                maxHeight: "90%",
              }}
            >
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingBottom: insets.bottom + 12, gap: 6 }}
              >
                <Text
                  accessibilityRole="header"
                  style={{
                    color: colors.foreground,
                    fontFamily: "Inter_700Bold",
                    fontSize: 22,
                  }}
                >
                  Cancel reservation?
                </Text>
                <Text style={{ color: colors.mutedForeground, lineHeight: 21, marginBottom: 10 }}>
                  Your selected places will be released for other passengers.
                  A reason is optional.
                </Text>
                <View accessibilityRole="radiogroup">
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
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          minHeight: 52,
                          paddingVertical: 12,
                          paddingHorizontal: 8,
                          borderTopWidth: 1,
                          borderColor: colors.border,
                          borderRadius: 8,
                          backgroundColor: selected ? colors.secondary : "transparent",
                        }}
                      >
                        <Text
                          style={{
                            flex: 1,
                            color: colors.foreground,
                            fontFamily: "Inter_500Medium",
                            fontSize: 15,
                          }}
                        >
                          {label}
                        </Text>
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
                    style={{
                      minHeight: 80,
                      borderWidth: 1,
                      borderRadius: 12,
                      padding: 12,
                      marginTop: 8,
                      fontSize: 15,
                      textAlignVertical: "top",
                      color: colors.foreground,
                      borderColor: colors.border,
                      backgroundColor: colors.background,
                    }}
                  />
                )}
                <Button
                  title="Cancel reservation"
                  variant="destructive"
                  loading={cancel.isPending}
                  onPress={submitCancel}
                  style={{ marginTop: 14 }}
                />
                <Button
                  title="Keep reservation"
                  variant="ghost"
                  disabled={cancel.isPending}
                  onPress={closeCancel}
                />
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

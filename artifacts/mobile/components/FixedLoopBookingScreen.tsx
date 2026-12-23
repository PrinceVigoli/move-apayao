import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import {
  getGetFixedLoopServiceQueryKey,
  getListFixedLoopRunsQueryKey,
  getGetFixedLoopAvailabilityQueryKey,
} from "@workspace/api-client-react";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Modal, ScrollView, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  bookingRequestId,
  fixedLoopDirection,
  formatManilaDay,
  formatManilaTime,
  getListMyFixedLoopReservationsQueryKey,
  getManilaDate,
  manilaDatePlus,
  useCreateFixedLoopReservation,
  useGetFixedLoopAvailability,
  useGetFixedLoopService,
  useListFixedLoopRuns,
  type FixedLoopRun,
  type FixedLoopStop,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { ListRow } from "@/components/ui/ListRow";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { GUTTER, spacing } from "@/constants/theme";
import { FixedLoopPlacePicker } from "./FixedLoopPlacePicker";
import { FixedLoopStopList } from "./FixedLoopStopList";
import { FixedLoopVehicleCard } from "./FixedLoopVehicleCard";

export default function FixedLoopBookingScreen({ onBack }: { onBack: () => void }) {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
    router = useRouter(),
    client = useQueryClient();
  const scroll = useRef<ScrollView>(null);
  const [today, setToday] = useState(getManilaDate);
  const [date, setDate] = useState(() => {
    const now = new Date(Date.now() + 8 * 60 * 60_000);
    return now.getUTCHours() * 60 + now.getUTCMinutes() >= 1110
      ? manilaDatePlus(getManilaDate(), 1)
      : getManilaDate();
  });
  const [direction, setDirection] = useState<"to_asc" | "to_pudtol">("to_asc");
  const [runId, setRunId] = useState<number | null>(null);
  const [pickupIndex, setPickupIndex] = useState(0),
    [dropoffIndex, setDropoffIndex] = useState(1);
  const [seats, setSeats] = useState<number[]>([]),
    [standing, setStanding] = useState<number[]>([]);
  const [stopModal, setStopModal] = useState<"pickup" | "dropoff" | null>(null);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const fleet = useGetFixedLoopService({
    query: {
      queryKey: getGetFixedLoopServiceQueryKey(),
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  const departures = useListFixedLoopRuns(
    { date },
    {
      query: {
        queryKey: getListFixedLoopRunsQueryKey({ date }),
        enabled: !!fleet.data?.service,
        refetchInterval: useFixedLoopPoll(20_000),
      },
    },
  );
  const selectedRun = departures.data?.runs.find((run) => run.id === runId);
  const availability = useGetFixedLoopAvailability(
    runId ?? 0,
    { pickupIndex, dropoffIndex },
    {
      query: {
        queryKey: getGetFixedLoopAvailabilityQueryKey(runId ?? 0, {
          pickupIndex,
          dropoffIndex,
        }),
        enabled: !!runId && !!selectedRun && dropoffIndex > pickupIndex,
        refetchInterval: useFixedLoopPoll(10_000),
      },
    },
  );
  const create = useCreateFixedLoopReservation();
  const run = availability.data?.run ?? selectedRun;
  const candidates = (departures.data?.runs ?? []).filter(
    (item) => item.direction === direction,
  );
  const next = candidates.find((item) => item.bookingOpen);
  useEffect(() => {
    const timer = setInterval(() => setToday(getManilaDate()), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (date < today) {
      setDate(today);
      setRunId(null);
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
      const valid = previous.filter((n) =>
        current.availableStanding.includes(n),
      );
      return valid.length === previous.length ? previous : valid;
    });
  }, [availability.data]);
  // An admin can shorten a departure's stop list before anyone books it.
  const stopCount = run?.stops.length ?? 0;
  useEffect(() => {
    if (stopCount < 2 || dropoffIndex < stopCount) return;
    setPickupIndex(0);
    setDropoffIndex(stopCount - 1);
  }, [stopCount, dropoffIndex]);
  const chooseRun = (value: FixedLoopRun) => {
    setRunId(value.id);
    setPickupIndex(0);
    setDropoffIndex(value.stops.length - 1);
    setSeats([]);
    setStanding([]);
    request.current = null;
    scroll.current?.scrollTo({ y: 0, animated: true });
  };
  const reserve = () => {
    if (
      !run ||
      !run.bookingOpen ||
      create.isPending ||
      seats.length + standing.length === 0
    )
      return;
    // The stops the passenger was shown: if an admin changed this
    // departure's stops since, the server refuses (409) instead of booking
    // the same indexes on other stops.
    const pickupKey = run.stops[pickupIndex]?.key;
    const dropoffKey = run.stops[dropoffIndex]?.key;
    const fingerprint = JSON.stringify({
      runId: run.id,
      pickupIndex,
      dropoffIndex,
      pickupKey,
      dropoffKey,
      seats,
      standing,
    });
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, key: bookingRequestId() };
    create.mutate(
      {
        data: {
          runId: run.id,
          pickupIndex,
          dropoffIndex,
          pickupKey,
          dropoffKey,
          seats,
          standing,
          requestId: request.current!.key,
        },
      },
      {
        onSuccess: ({ reservation }) => {
          client.invalidateQueries({
            queryKey: getListMyFixedLoopReservationsQueryKey(),
          });
          availability.refetch();
          request.current = null;
          router.push(`/reservation/${reservation.id}` as never);
        },
        onError: (error) => {
          availability.refetch();
          departures.refetch();
          client.invalidateQueries({
            queryKey: getListMyFixedLoopReservationsQueryKey(),
          });
          Alert.alert(
            "Could not confirm reservation",
            offlineAwareErrorMessage(
              error,
              "Check your connection and your reservations before trying again.",
            ),
            [
              { text: "OK" },
              {
                text: "My reservations",
                onPress: () => router.push("/reservations" as never),
              },
            ],
          );
        },
      },
    );
  };
  const changeStop = (index: number) => {
    if (stopModal === "pickup") {
      setPickupIndex(index);
      if (dropoffIndex <= index) setDropoffIndex((run?.stops.length ?? 2) - 1);
    } else setDropoffIndex(index);
    setSeats([]);
    setStanding([]);
    setStopModal(null);
    request.current = null;
  };
  const placeCount = seats.length + standing.length;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={{
          paddingHorizontal: GUTTER,
          paddingTop: insets.top + spacing.md,
          paddingBottom: insets.bottom + spacing.xl,
          gap: spacing.lg,
        }}
      >
        <ScreenHeader
          title="Reserve your place"
          subtitle="Your daily loop. Your place, reserved."
          onBack={onBack}
        />
        {fleet.isLoading ? (
          <LoadingState label="Finding the E-jeep…" />
        ) : !fleet.data?.service || fleet.isError ? (
          fleet.isError ? (
            <ErrorState
              icon="truck"
              title="Could not find the E-jeep"
              message="Could not find the fixed-loop vehicle. Check your connection."
              onRetry={() => fleet.refetch()}
              retrying={fleet.isRefetching}
            />
          ) : (
            <EmptyState
              icon="truck"
              title="Your daily ride is coming soon"
              body="The operator is preparing this service."
              action={{ label: "Refresh", onPress: () => fleet.refetch() }}
            />
          )
        ) : (
          <>
            {/* The live card keeps its map here: Home no longer shows it, and
                this is where a passenger checks where the e-jeep is. */}
            {!runId && <FixedLoopVehicleCard service={fleet.data.service} />}
            {!runId ? (
              <>
                <View style={styles.step}>
                  <SectionHeader step={1} title="Where are you heading?" />
                  <View accessibilityRole="radiogroup" style={styles.stack}>
                    <ChoiceChip
                      shape="block"
                      icon="arrow-right"
                      label="Pudtol → ASC"
                      description="via Payanan Road"
                      accessibilityLabel="Pudtol → ASC · via Payanan Road"
                      selected={direction === "to_asc"}
                      onPress={() => setDirection("to_asc")}
                    />
                    <ChoiceChip
                      shape="block"
                      icon="arrow-left"
                      label="ASC → Pudtol"
                      description="via national highway"
                      accessibilityLabel="ASC → Pudtol · via national highway"
                      selected={direction === "to_pudtol"}
                      onPress={() => setDirection("to_pudtol")}
                    />
                  </View>
                </View>
                <View style={styles.step}>
                  <SectionHeader step={2} title="Select date & departure" />
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    accessibilityRole="radiogroup"
                    contentContainerStyle={{ gap: spacing.xs, paddingVertical: 2 }}
                  >
                    {Array.from(
                      { length: fleet.data.service.bookingDays },
                      (_, i) => manilaDatePlus(today, i),
                    ).map((day) => (
                      <ChoiceChip
                        key={day}
                        label={
                          day === today
                            ? "Today"
                            : day === manilaDatePlus(today, 1)
                              ? "Tomorrow"
                              : formatManilaDay(day)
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
                  {departures.isLoading ? (
                    <LoadingState inline label="Loading departures…" />
                  ) : departures.isError ? (
                    <ErrorState
                      title="Could not load departures"
                      message="Check your connection and try again."
                      onRetry={() => departures.refetch()}
                      retrying={departures.isRefetching}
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
                        {candidates.map((item) => (
                          <ChoiceChip
                            key={item.id}
                            role="button"
                            label={formatManilaTime(item.departureAt)}
                            selected={false}
                            onPress={() => chooseRun(item)}
                            disabled={!item.bookingOpen}
                            disabledReason="Closed"
                          />
                        ))}
                      </View>
                      {!next && (
                        <InlineNotice tone="info" icon="calendar">
                          No more bookable departures in this direction on this
                          date. Choose another day.
                        </InlineNotice>
                      )}
                    </>
                  )}
                </View>
                {direction === "to_asc" ? (
                  <FixedLoopStopList
                    title="Pudtol → ASC"
                    road="Via Payanan Road"
                    stops={fleet.data.service.outboundStops}
                  />
                ) : (
                  <FixedLoopStopList
                    title="ASC → Pudtol"
                    road="Via national highway"
                    stops={fleet.data.service.returnStops}
                  />
                )}
              </>
            ) : run ? (
              <>
                <Card tone="tinted" style={styles.summary}>
                  <View style={styles.inlineRow}>
                    <Feather name="clock" size={18} color={colors.primaryStrong} />
                    <AppText variant="subtitle" tone="primary" style={{ flex: 1 }}>
                      {formatManilaDay(run.serviceDate)} ·{" "}
                      {formatManilaTime(run.departureAt)}
                    </AppText>
                  </View>
                  <AppText variant="bodySm">
                    {fixedLoopDirection(run.direction)}
                  </AppText>
                  <Button
                    title="Change departure"
                    variant="outline"
                    onPress={() => {
                      setRunId(null);
                      setSeats([]);
                      setStanding([]);
                    }}
                  />
                </Card>
                <View style={styles.step}>
                  <SectionHeader step={3} title="Pickup & drop-off" />
                  <View style={styles.stack}>
                    <ListRow
                      appearance="card"
                      icon="map-pin"
                      title="Pickup"
                      subtitle={run.stops[pickupIndex]?.name ?? "Choose a stop"}
                      accessibilityLabel={`Pickup · ${run.stops[pickupIndex]?.name ?? "Choose a stop"}`}
                      onPress={() => setStopModal("pickup")}
                      disabled={create.isPending}
                    />
                    <ListRow
                      appearance="card"
                      icon="flag"
                      title="Drop-off"
                      subtitle={run.stops[dropoffIndex]?.name ?? "Choose a stop"}
                      accessibilityLabel={`Drop-off · ${run.stops[dropoffIndex]?.name ?? "Choose a stop"}`}
                      onPress={() => setStopModal("dropoff")}
                      disabled={create.isPending}
                    />
                  </View>
                  <AppText variant="caption" tone="muted">
                    Times are departures from {run.stops[0]?.name}. For
                    intermediate stops, follow the E-jeep's live location for
                    pickup.
                  </AppText>
                </View>
                <View style={styles.step}>
                  <SectionHeader step={4} title="Choose a place" />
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
                      disabled={create.isPending || !run.bookingOpen}
                      onChange={(a, b) => {
                        setSeats(a);
                        setStanding(b);
                      }}
                    />
                  )}
                </View>
                <Card style={styles.summary}>
                  <View style={styles.inlineRow}>
                    <Feather
                      name={placeCount > 0 ? "check-circle" : "circle"}
                      size={18}
                      color={placeCount > 0 ? colors.successText : colors.mutedForeground}
                    />
                    <AppText variant="bodyStrong" style={{ flex: 1 }} accessibilityLiveRegion="polite">
                      {seats.length} seat{seats.length === 1 ? "" : "s"} +{" "}
                      {standing.length} standing place
                      {standing.length === 1 ? "" : "s"} selected
                    </AppText>
                  </View>
                  {!run.bookingOpen && (
                    <InlineNotice tone="error">
                      Reservations for this run have closed. Choose another
                      departure.
                    </InlineNotice>
                  )}
                  <Button
                    title="Review reservation"
                    size="lg"
                    onPress={() =>
                      Alert.alert(
                        "Review reservation",
                        `${formatManilaDay(run.serviceDate)} · ${formatManilaTime(run.departureAt)}\n${run.stops[pickupIndex]?.name} → ${run.stops[dropoffIndex]?.name}\nSeats: ${seats.join(", ") || "None"}\nStanding: ${standing.map((n) => `S${n}`).join(", ") || "None"}`,
                        [
                          { text: "Go back", style: "cancel" },
                          { text: "Confirm reservation", onPress: reserve },
                        ],
                      )
                    }
                    loading={create.isPending}
                    disabled={
                      !run.bookingOpen ||
                      availability.isError ||
                      !availability.data ||
                      seats.length + standing.length === 0
                    }
                  />
                  <AppText variant="caption" tone="muted">
                    The operator confirms the fare. No online payment is
                    collected here.
                  </AppText>
                </Card>
              </>
            ) : (
              <LoadingState label="Loading departure…" />
            )}
          </>
        )}
      </ScrollView>
      <Modal
        visible={!!stopModal}
        transparent
        animationType="slide"
        onRequestClose={() => setStopModal(null)}
      >
        <BottomSheet
          onBackdropPress={() => setStopModal(null)}
          title={`Choose ${stopModal === "pickup" ? "pickup" : "drop-off"} stop`}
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
          <ScrollView
            accessibilityRole="radiogroup"
            contentContainerStyle={{ gap: spacing.xs }}
          >
            {run?.stops.map((stop: FixedLoopStop, index: number) => (
              <ChoiceChip
                key={stop.key ?? `${index}`}
                shape="block"
                label={stop.name}
                selected={
                  index === (stopModal === "pickup" ? pickupIndex : dropoffIndex)
                }
                onPress={() => changeStop(index)}
                disabled={
                  stopModal === "pickup"
                    ? index === run.stops.length - 1
                    : index <= pickupIndex
                }
                disabledReason={
                  stopModal === "pickup"
                    ? "Last stop: no drop-off after it"
                    : index === pickupIndex
                      ? "Your pickup stop"
                      : "Before your pickup"
                }
              />
            ))}
          </ScrollView>
          <View style={{ marginTop: spacing.md }}>
            <Button
              title="Close"
              variant="outline"
              onPress={() => setStopModal(null)}
            />
          </View>
        </BottomSheet>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  step: { gap: spacing.sm },
  stack: { gap: spacing.xs },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  inlineRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  summary: { gap: spacing.sm },
});

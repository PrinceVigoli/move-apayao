import React from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { TapOnce } from "@/components/ui/TapOnce";
import { statusLabel } from "@/lib/status-labels";
import { cleanAddress } from "@/lib/place-label";
import { tripClassLabel } from "@/lib/ctrike-view";
import { formatReceiptMoment } from "@/lib/receipt-view";
import { tripListFare } from "@/lib/trip-view";
import { radius, spacing } from "@/constants/theme";
import { useListTrips, getListTripsQueryKey } from "@workspace/api-client-react";

export default function HistoryScreen() {
  const colors = useColors();
  const router = useRouter();

  const { data, isLoading, isRefetching, refetch } = useListTrips(
    { limit: 30 },
    { query: { queryKey: getListTripsQueryKey({ limit: 30 }) } },
  );
  // A ride may have ended while its own page was open.
  useRefetchOnReturn(() => refetch({ cancelRefetch: false }));
  // Spinner only for a user pull, not for background refetches.
  const pull = usePullToRefresh(() => refetch());

  return (
    <Screen gap={spacing.md} refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <ScreenHeader title="C-trike trips" onBack={() => router.back()} />
      {isLoading ? (
        <View style={{ gap: spacing.sm }} accessibilityLabel="Loading your trips" accessible>
          {[0, 1, 2].map((key) => (
            <Card key={key}>
              <Skeleton style={{ height: 80, width: "100%" }} />
            </Card>
          ))}
        </View>
      ) : !data ? (
        <ErrorState
          title="Could not load your trips"
          message="Check your connection and try again."
          onRetry={() => refetch()}
          retrying={isRefetching}
        />
      ) : data.trips.length ? (
        <View style={{ gap: spacing.sm }}>
          {data.trips.map((trip) => {
            const dropoff = cleanAddress(trip.dropoffAddress) || "Unknown drop-off";
            const when = formatReceiptMoment(trip.createdAt);
            const fare = tripListFare(trip);
            const vehicle = tripClassLabel(trip);
            return (
              <Card key={trip.id} style={styles.card}>
                <TapOnce
                  onPress={() => router.push(`/trip/${trip.id}`)}
                  accessibilityRole="button"
                  accessibilityLabel={`Trip to ${dropoff}. ${statusLabel(trip.status)}. ${when}. ${fare}${vehicle ? `. ${vehicle}` : ""}`}
                  accessibilityHint="Opens trip details"
                  style={({ pressed }) => [
                    styles.tripRow,
                    pressed && { backgroundColor: colors.secondary },
                  ]}
                >
                  <View style={[styles.tripIcon, { backgroundColor: colors.secondary }]}>
                    <Feather name="navigation" size={18} color={colors.primaryStrong} />
                  </View>
                  <View style={styles.tripDetails}>
                    <AppText variant="bodyStrong" numberOfLines={2}>
                      {dropoff}
                    </AppText>
                    <AppText variant="bodySm" tone="muted">
                      {when}
                    </AppText>
                    <View style={styles.metaRow}>
                      <StatusPill status={trip.status} />
                      <AppText variant="label">
                        {fare}
                        {vehicle ? ` · ${vehicle}` : ""}
                      </AppText>
                    </View>
                  </View>
                  <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
                </TapOnce>
                {trip.status === "completed" && (
                  <View style={[styles.actions, { borderTopColor: colors.border }]}>
                    <Button
                      title="View receipt"
                      variant="ghost"
                      size="sm"
                      icon={<Feather name="file-text" size={16} color={colors.primaryStrong} />}
                      onPress={() =>
                        router.push(`/trip/${trip.id}/receipt` as never)
                      }
                    />
                  </View>
                )}
              </Card>
            );
          })}
        </View>
      ) : (
        <EmptyState
          icon="map"
          title="No trips booked yet"
          body="Your trip history will appear here."
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { padding: 0 },
  tripRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    minHeight: 72,
  },
  tripIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  tripDetails: { flex: 1, gap: spacing.xxs },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.xs,
    marginTop: 2,
  },
  actions: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs,
    alignItems: "flex-end",
  },
});

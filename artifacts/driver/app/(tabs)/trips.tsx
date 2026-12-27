import React from "react";
import { View, Text, StyleSheet, Pressable, RefreshControl } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { useListTrips } from "@workspace/api-client-react";
import { ExportTripsButton } from "@/components/ExportTripsSheet";
import { PageTitle, TabScreen } from "@/components/ui/TabScreen";
import { SkeletonList, StateView } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { radius, space, typography } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { cleanAddress } from "@/lib/clean-address";
import { tripListDay } from "@/lib/earnings-view";
import { noCharge, tripListFare } from "@/lib/offer-view";
import { statusLabel } from "@/lib/status-label";

export default function DriverTripsScreen() {
  const colors = useColors();
  const router = useRouter();
  const { data, isLoading, isError, refetch } = useListTrips({ limit: 50 });
  useRefetchOnReturn(() => refetch({ cancelRefetch: false }));
  // Spinner only for a pull of the driver, not each time the tab opens.
  const pull = usePullToRefresh(() => refetch());
  const trips = data?.trips ?? [];
  return (
    <TabScreen
      refreshControl={
        <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={colors.accent} />
      }
    >
      <PageTitle
        eyebrow="Driver activity"
        title="Your trips"
        subtitle="Requests, active rides, and completed journeys."
        right={<ExportTripsButton />}
      />
      {/* Earnings counts them too, so its numbers are higher than this list. */}
      {APP_VARIANT === "trike" && (
        <Text style={[styles.walkUps, { color: colors.foreground }]}>Walk-up rides are under Earnings.</Text>
      )}
      {trips.length > 0 ? (
        <View style={styles.list}>
          {trips.map((trip) => {
            const done = trip.status === "completed";
            const destination = cleanAddress(trip.dropoffAddress, "Trip destination");
            const day = tripListDay(trip.createdAt);
            const fare = tripListFare(trip);
            const free = noCharge(trip);
            return (
              <Pressable
                key={trip.id}
                onPress={() => router.push(`/trip/${trip.id}`)}
                accessibilityRole="button"
                accessibilityLabel={`${destination}, ${day}, ${statusLabel(trip.status)}, ${fare.a11y}`}
                accessibilityHint="Opens the trip details"
                style={({ pressed }) => [
                  styles.row,
                  {
                    backgroundColor: pressed ? colors.muted : colors.card,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View
                  style={[styles.icon, { backgroundColor: done ? colors.secondary : colors.muted }]}
                >
                  <Feather
                    name={done ? "check" : "navigation"}
                    size={18}
                    color={done ? colors.primaryText : colors.accent}
                  />
                </View>
                <View style={styles.textCol}>
                  <Text style={[styles.address, { color: colors.foreground }]} numberOfLines={2}>
                    {destination}
                  </Text>
                  <View style={styles.metaRow}>
                    <Text style={[styles.meta, { color: colors.mutedForeground }]}>{day}</Text>
                    <StatusPill status={trip.status} />
                    {free && <Text style={[styles.meta, { color: colors.foreground }]}>{fare.text}</Text>}
                  </View>
                </View>
                {/* Words here would take the room of the address with large text. */}
                {!free && <Text style={[styles.fare, { color: colors.foreground }]}>{fare.text}</Text>}
                <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
              </Pressable>
            );
          })}
        </View>
      ) : isLoading ? (
        <View accessible accessibilityLabel="Loading your trips">
          <SkeletonList rows={4} />
        </View>
      ) : isError ? (
        <StateView
          kind="error"
          title="Couldn't load your trips."
          body="Check your signal and try again."
          action={{ title: "Try again", onPress: () => void refetch() }}
        />
      ) : (
        <StateView
          kind="empty"
          icon="map"
          title="No trips yet"
          body="Go online to receive ride requests."
        />
      )}
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  // Close to the title block, which keeps room below itself.
  walkUps: { ...typography.bodySm, marginTop: -space.md, marginBottom: space.xl },
  list: { gap: space.md },
  row: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.md,
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  textCol: { flex: 1, gap: space.xs },
  address: { ...typography.bodyStrong, fontSize: 15, lineHeight: 21 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  meta: { ...typography.caption },
  fare: { ...typography.h3 },
});

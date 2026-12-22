import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import React from "react";
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import {
  getGetFixedLoopServiceQueryKey,
  getListFixedLoopRunsQueryKey,
  getManilaDate,
  useGetFixedLoopService,
  useGetProfile,
  useListFixedLoopRuns,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useManilaGreeting } from "@/hooks/useManilaGreeting";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useServiceChoice } from "@/hooks/useServiceChoice";
import { FixedLoopVehicleCard } from "@/components/FixedLoopVehicleCard";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

/** One half of the 2-up service picker. */
function ServiceTile({
  icon,
  title,
  kicker,
  body,
  accessibilityLabel,
  onPress,
  stacked,
}: {
  stacked?: boolean;
  icon: FeatherName;
  title: string;
  kicker: string;
  body: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      style={[styles.tile, stacked && styles.tileStacked]}
    >
      <View style={[styles.tileIcon, { backgroundColor: colors.secondary }]}>
        <Feather name={icon} size={22} color={colors.primaryStrong} />
      </View>
      <View style={{ gap: 2 }}>
        <AppText variant="subtitle">{title}</AppText>
        <AppText variant="overline" tone="primary">
          {kicker}
        </AppText>
      </View>
      <AppText variant="bodySm" tone="muted">
        {body}
      </AppText>
    </Card>
  );
}

export default function HomeScreen() {
  const colors = useColors(),
    router = useRouter();
  const greeting = useManilaGreeting(),
    profile = useGetProfile();
  const { setService } = useServiceChoice();
  const date = getManilaDate();
  // Side by side the tiles get ~120dp of text width on a 360dp phone; stack
  // them when the text is large or the screen is narrow.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const stackTiles = fontScale >= 1.3 || windowWidth < 340;
  const fleet = useGetFixedLoopService({
    query: {
      queryKey: getGetFixedLoopServiceQueryKey(),
      refetchInterval: useFixedLoopPoll(10_000),
    },
  });
  const service = fleet.data?.service;
  const runs = useListFixedLoopRuns(
    { date },
    {
      query: {
        queryKey: getListFixedLoopRunsQueryKey({ date }),
        enabled: !!service,
        refetchInterval: useFixedLoopPoll(20_000),
      },
    },
  );
  const nextRun = runs.data?.runs.find(
    (run) =>
      run.bookingOpen && new Date(run.departureAt).getTime() > Date.now(),
  );
  const firstName = profile.data?.user.fullName?.split(" ")[0] || "there";
  const openEjeep = () => {
    setService("ejeep");
    router.push("/(tabs)/trips");
  };
  const openTrike = () => {
    setService("trike");
    router.push("/(tabs)/trips");
  };
  const openSchedules = () => {
    setService("ejeep");
    router.push("/trips");
  };
  // Spinner only for a user pull, not for the 10s/20s background polls.
  const pull = usePullToRefresh(() =>
    Promise.all([fleet.refetch(), runs.refetch()]),
  );

  return (
    <Screen
      tabBar
      gap={spacing.xl}
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
    >
      {/* Brand bar */}
      <View style={styles.brandRow}>
        <AppText
          variant="headline"
          tone="primary"
          accessibilityRole="header"
          accessibilityLabel="MOVE Apayao"
        >
          MOVE{" "}
          <AppText variant="headline" tone="primary" style={styles.brandLight}>
            Apayao
          </AppText>
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open profile"
          onPress={() => router.push("/profile")}
          style={({ pressed }) => [
            styles.avatar,
            { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          {profile.data?.user.avatarUrl ? (
            <Image
              source={{ uri: profile.data.user.avatarUrl }}
              style={styles.avatarImage}
              accessibilityLabel="Your profile photo"
            />
          ) : (
            <AppText
              variant="headline"
              style={{ color: colors.accentForeground }}
            >
              {firstName[0]?.toUpperCase()}
            </AppText>
          )}
        </Pressable>
      </View>

      {/* Greeting */}
      <View style={{ gap: spacing.xxs }}>
        <AppText variant="bodyStrong" tone="muted">
          {greeting}, {firstName}
        </AppText>
        <AppText variant="display" tone="primary" accessibilityRole="header">
          Your daily ride.
        </AppText>
        <AppText variant="body" tone="muted">
          Pudtol–Luna fixed loop
        </AppText>
      </View>

      {/* Service picker */}
      <View style={{ gap: spacing.sm }}>
        <SectionHeader title="How do you want to ride?" size="label" />
        <View style={[styles.tiles, stackTiles && styles.tilesStacked]}>
          <ServiceTile
            icon="calendar"
            title="E-jeep"
            kicker="Scheduled loop"
            body="Reserve a seat on the Pudtol–Luna loop"
            accessibilityLabel="E-jeep, scheduled loop. Reserve a seat on the Pudtol–Luna loop"
            onPress={openEjeep}
            stacked={stackTiles}
          />
          <ServiceTile
            icon="navigation"
            title="Trike"
            kicker="Ride now"
            body="Book a C-trike or E-trike"
            accessibilityLabel="Trike, ride now. Book a C-trike or E-trike"
            onPress={openTrike}
            stacked={stackTiles}
          />
        </View>
      </View>

      {/* E-jeep hero */}
      {fleet.isLoading ? (
        <LoadingState label="Finding the E-jeep…" />
      ) : service && !fleet.isError ? (
        <FixedLoopVehicleCard
          service={service}
          nextRun={nextRun}
          departuresLoading={runs.isLoading}
          departuresError={runs.isError}
          onRetryDepartures={() => runs.refetch()}
          onReserve={() => {
            setService("ejeep");
            router.push("/trips");
          }}
        />
      ) : fleet.isError ? (
        <ErrorState
          icon="truck"
          title="Could not find the E-jeep"
          message="Check your connection and try again."
          onRetry={() => fleet.refetch()}
        />
      ) : (
        <EmptyState
          icon="truck"
          title="Your daily ride is coming soon"
          body="Departures will appear once the operator has configured the service."
          action={{ label: "Refresh", onPress: () => fleet.refetch() }}
        />
      )}

      {/* Plan your trip */}
      <View style={{ gap: spacing.sm }}>
        <SectionHeader title="Plan your trip" />
        <Card style={styles.listCard}>
          <ListRow
            icon="clock"
            title="Departure schedules"
            subtitle="Choose a day and departure time"
            onPress={openSchedules}
            divider
          />
          <ListRow
            icon="map-pin"
            title="Pickup & drop-off stops"
            subtitle="Explore both directions of the daily loop"
            onPress={() => router.push("/routes")}
            divider
          />
          <ListRow
            icon="bookmark"
            title="My reservations"
            subtitle="Your tickets, all in one place"
            onPress={() => router.push("/reservations" as never)}
          />
        </Card>
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/feedback" as never)}
        style={({ pressed }) => [
          styles.feedback,
          pressed && { backgroundColor: colors.secondary },
        ]}
      >
        <Feather name="message-square" size={18} color={colors.primaryStrong} />
        <AppText variant="label" tone="primary">
          Help us improve your ride
        </AppText>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  brandLight: { fontFamily: "Inter_400Regular" },
  avatar: {
    width: MIN_TARGET,
    height: MIN_TARGET,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImage: { width: MIN_TARGET, height: MIN_TARGET },
  tiles: { flexDirection: "row", gap: spacing.sm },
  tilesStacked: { flexDirection: "column" },
  // In a column, size from content (flex: 1 would use a 0 basis).
  tileStacked: { flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  tile: { flex: 1, gap: spacing.sm, padding: spacing.md },
  tileIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  listCard: { paddingVertical: spacing.xxs },
  feedback: {
    minHeight: MIN_TARGET,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    alignSelf: "center",
  },
});

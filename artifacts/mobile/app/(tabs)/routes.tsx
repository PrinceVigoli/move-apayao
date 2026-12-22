import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getGetFixedLoopServiceQueryKey } from "@workspace/api-client-react";
import React from "react";
import { StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useGetFixedLoopService } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { radius, spacing } from "@/constants/theme";

export default function FixedLoopRoutesScreen() {
  const colors = useColors();
  const query = useGetFixedLoopService({ query: { queryKey: getGetFixedLoopServiceQueryKey(), refetchInterval: useFixedLoopPoll(15_000) } });
  const service = query.data?.service;
  // Spinner only for a user pull, not for the 15s background poll.
  const pull = usePullToRefresh(() => query.refetch());
  return (
    <Screen tabBar refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <ScreenHeader
        title="Loop stops"
        subtitle="Pickup and drop-off choices follow the direction of travel."
      />
      {query.isLoading ? (
        <LoadingState label="Loading stops…" />
      ) : !service ? (
        query.isError ? (
          <ErrorState
            title="Could not load stops"
            message="Check your connection and try again."
            onRetry={() => query.refetch()}
            retrying={query.isRefetching}
          />
        ) : (
          <EmptyState
            icon="map-pin"
            title="Stops are coming soon"
            body="The operator is preparing this service."
            action={{ label: "Refresh", onPress: () => query.refetch() }}
          />
        )
      ) : (
        [
          { title: "Pudtol → ASC", road: "Via Payanan Road", stops: service.outboundStops },
          { title: "ASC → Pudtol", road: "Via national highway", stops: service.returnStops },
        ].map((direction) => (
          <Card key={direction.title} style={styles.card}>
            <View style={styles.cardHead}>
              <View style={[styles.dirIcon, { backgroundColor: colors.secondary }]}>
                <Feather name="navigation" size={18} color={colors.primaryStrong} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="headline" accessibilityRole="header">
                  {direction.title}
                </AppText>
                <AppText variant="bodySm" tone="primary">
                  {direction.road}
                </AppText>
              </View>
            </View>
            <View>
              {direction.stops.map((stop, index) => {
                const last = index === direction.stops.length - 1;
                const end = index === 0 || last;
                return (
                  <View
                    key={stop.key}
                    style={styles.stopRow}
                    accessible
                    accessibilityLabel={`Stop ${index + 1}: ${stop.name}`}
                  >
                    <View style={styles.rail}>
                      <View
                        style={[
                          styles.dot,
                          {
                            backgroundColor: end ? colors.primary : colors.card,
                            borderColor: colors.primary,
                          },
                        ]}
                      >
                        <AppText
                          variant="caption"
                          style={{
                            color: end ? colors.primaryForeground : colors.primaryStrong,
                            fontFamily: "Inter_700Bold",
                          }}
                        >
                          {index + 1}
                        </AppText>
                      </View>
                      {!last && <View style={[styles.line, { backgroundColor: colors.border }]} />}
                    </View>
                    <AppText variant="body" style={styles.stopName}>
                      {stop.name}
                    </AppText>
                  </View>
                );
              })}
            </View>
          </Card>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md, padding: spacing.lg },
  cardHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dirIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  stopRow: { flexDirection: "row", gap: spacing.sm, alignItems: "stretch" },
  rail: { minWidth: 28, alignItems: "center" },
  dot: {
    minWidth: 28,
    minHeight: 28,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  line: { width: 2, flex: 1, minHeight: 12 },
  stopName: { flex: 1, paddingTop: 2, paddingBottom: spacing.sm },
});

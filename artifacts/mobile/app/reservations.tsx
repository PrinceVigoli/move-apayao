import { useFixedLoopPoll } from "@/hooks/useFixedLoopLive";
import { getListMyFixedLoopReservationsQueryKey } from "@workspace/api-client-react";
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { fixedLoopDirection, formatManilaDay, formatManilaTime, useListMyFixedLoopReservations } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { useIsOffline } from "@/lib/network";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { dropoffText, placesText, ticketPill } from "@/lib/ejeep-ticket";
import { updatedText } from "@/lib/live-map";
import { statusLabel } from "@/lib/status-labels";
import { spacing } from "@/constants/theme";

export default function ReservationsScreen() {
  const colors = useColors(), router = useRouter(), offline = useIsOffline();
  const [offset, setOffset] = useState(0);
  const query = useListMyFixedLoopReservations({ limit: 20, offset }, { query: { queryKey: getListMyFixedLoopReservationsQueryKey({ limit: 20, offset }), refetchInterval: useFixedLoopPoll(10_000) } });
  // While the live stream is connected the poll is slow.
  useRefetchOnReturn(() => query.refetch({ cancelRefetch: false }));
  const count = query.data?.reservations.length ?? 0;
  const prevDisabled = offset === 0 || query.isLoading;
  const nextDisabled = query.isError || query.isLoading || count < 20;
  // Spinner only for a user pull, not for the 10s background poll.
  const pull = usePullToRefresh(() => query.refetch());
  return (
    <Screen gap={spacing.md} refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <ScreenHeader title="My reservations" onBack={() => router.back()} />
      {/* Without signal the banner says so. */}
      {query.data && query.isError && !offline && (
        <InlineNotice tone="warning">{`Can't update right now. ${updatedText(query.dataUpdatedAt, Date.now())}`}</InlineNotice>
      )}
      {query.isLoading ? (
        <LoadingState label="Loading your reservations…" />
      ) : !query.data ? (
        <ErrorState
          title="Could not load reservations"
          message="Check your connection and try again."
          onRetry={() => query.refetch()}
          retrying={query.isRefetching}
        />
      ) : !query.data.reservations.length ? (
        offset === 0 ? (
          <EmptyState
            icon="bookmark"
            title="No reservations yet"
            body="When you reserve a place on the E-jeep, your ticket will appear here."
          />
        ) : (
          <EmptyState icon="bookmark" title="No reservations on this page" />
        )
      ) : (
        query.data.reservations.map((ticket) => {
          const when = `${formatManilaDay(ticket.run.serviceDate)} · ${formatManilaTime(ticket.run.departureAt)}`;
          return (
            <Card
              key={ticket.id}
              onPress={() => router.push(`/reservation/${ticket.id}` as never)}
              accessibilityLabel={`${when}. ${ticketPill(ticket).label ?? statusLabel(ticket.status)}. ${ticket.reference}. ${ticket.pickupName} to ${dropoffText(ticket)}`}
              accessibilityHint="Opens this reservation"
              style={styles.ticket}
            >
              <View style={styles.ticketTop}>
                <AppText variant="subtitle" style={{ flex: 1 }}>{when}</AppText>
                <StatusPill status={ticket.status} {...ticketPill(ticket)} />
              </View>
              <AppText variant="bodySm" tone="muted">
                {fixedLoopDirection(ticket.run.direction)} · Ref {ticket.reference}
              </AppText>
              <View style={styles.route}>
                <Feather name="map-pin" size={16} color={colors.primaryStrong} />
                <AppText variant="body" style={{ flex: 1 }}>
                  {ticket.pickupName} → {dropoffText(ticket)}
                </AppText>
              </View>
              <View style={styles.footer}>
                <AppText variant="caption" tone="muted" style={{ flex: 1 }}>
                  {placesText(ticket)}
                </AppText>
                <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
              </View>
            </Card>
          );
        })
      )}
      {(!prevDisabled || !nextDisabled) && (
        <View style={styles.pager}>
          <Button
            title="Previous"
            variant="outline"
            icon={<Feather name="chevron-left" size={18} color={prevDisabled ? colors.mutedForeground : colors.foreground} />}
            disabled={prevDisabled}
            onPress={() => setOffset((value) => Math.max(0, value - 20))}
            style={styles.pagerButton}
          />
          <Button
            title="Next"
            variant="outline"
            disabled={nextDisabled}
            onPress={() => setOffset((value) => value + 20)}
            style={styles.pagerButton}
          />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  ticket: { gap: spacing.xs },
  ticketTop: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  route: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  footer: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  pager: { flexDirection: "row", gap: spacing.sm },
  pagerButton: { flex: 1 },
});

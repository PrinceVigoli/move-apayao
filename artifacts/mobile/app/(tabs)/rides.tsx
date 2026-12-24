import React from "react";
import { StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { ActiveRideCards } from "@/components/ActiveRideCard";
import { Card } from "@/components/ui/Card";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { spacing } from "@/constants/theme";

/** My rides: what is on now or coming up, then e-jeep reservations and c-trike trip history. */
export default function RidesScreen() {
  const router = useRouter();
  return (
    <Screen tabBar gap={spacing.md}>
      <ScreenHeader title="My rides" size="display" />
      <ActiveRideCards />
      <Card style={styles.listCard}>
        <ListRow
          icon="bookmark"
          title="E-jeep tickets"
          subtitle="Your reservations, all in one place"
          onPress={() => router.push("/reservations" as never)}
          divider
        />
        <ListRow
          icon="clock"
          title="C-trike trips"
          subtitle="Trip history and receipts"
          onPress={() => router.push("/history" as never)}
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  listCard: { paddingVertical: spacing.xxs },
});

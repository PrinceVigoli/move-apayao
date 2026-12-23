import React from "react";
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useGetProfile } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useManilaGreeting } from "@/hooks/useManilaGreeting";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useServiceChoice } from "@/hooks/useServiceChoice";
import { AppText } from "@/components/ui/AppText";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Screen } from "@/components/ui/Screen";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";
import {
  HOME_SERVICE_CARDS,
  homeCardAccessibilityLabel,
  type HomeServiceCard,
} from "@/lib/home-cards";
import type { ServiceChoice } from "@/lib/service-choice";

/** One of the three service cards (E-jeep, E-trike, C-trike). */
function ServiceTile({
  card,
  lastUsed,
  onPress,
  stacked,
}: {
  card: HomeServiceCard;
  lastUsed: ServiceChoice | null;
  onPress: () => void;
  stacked?: boolean;
}) {
  const colors = useColors();
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={homeCardAccessibilityLabel(card, lastUsed)}
      style={[styles.tile, stacked && styles.tileStacked]}
    >
      <View style={[styles.tileIcon, { backgroundColor: colors.secondary }]}>
        <MaterialCommunityIcons name={card.icon} size={24} color={colors.primaryStrong} />
      </View>
      <View style={{ gap: 2 }}>
        <AppText variant="subtitle">{card.title}</AppText>
        <AppText variant="bodySm" tone="muted">
          {card.description}
        </AppText>
      </View>
      {lastUsed === card.service && <Badge label="Last used" capitalize={false} />}
    </Card>
  );
}

export default function HomeScreen() {
  const colors = useColors(),
    router = useRouter();
  const greeting = useManilaGreeting(),
    profile = useGetProfile();
  const { service, setService } = useServiceChoice();
  // Side by side the tiles get little text width on a 360dp phone; stack
  // them when the text is large or the screen is narrow.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const stackTiles = fontScale >= 1.3 || windowWidth < 340;
  const firstName = profile.data?.user.fullName?.split(" ")[0] || "there";
  const openCard = (card: HomeServiceCard) => {
    setService(card.service);
    router.push(card.href as never);
  };
  // Spinner only for a user pull, not for background refetches.
  const pull = usePullToRefresh(() => profile.refetch());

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
          How do you want to ride?
        </AppText>
      </View>

      {/* Service picker */}
      <View style={[styles.tiles, stackTiles && styles.tilesStacked]}>
        {HOME_SERVICE_CARDS.map((card) => (
          <ServiceTile
            key={card.service}
            card={card}
            lastUsed={service}
            onPress={() => openCard(card)}
            stacked={stackTiles}
          />
        ))}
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

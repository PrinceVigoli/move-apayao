import React from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useActiveRide } from "@/hooks/useActiveRide";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { TapOnce } from "@/components/ui/TapOnce";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";
import { moreRidesText, type ActiveRideCard } from "@/lib/active-ride";
import { vehicleIconName } from "@/lib/vehicle-icon";

const SERVICE = { trip: "ctrike", wait: "etrike", ticket: "ejeep" } as const;

/**
 * The passenger's rides that are on now or coming up; a tap opens the ride.
 * Nothing is drawn when there is none. `limit` shows only the first ones,
 * with "+1 more" to My rides (Home). My rides also says when a list did not
 * load, so nobody thinks a ride is gone.
 */
export function ActiveRideCards({ limit }: { limit?: number }) {
  return <ActiveRideList limit={limit} {...useActiveRide()} />;
}

/** The same cards, for a page that asks for the rides itself. */
export function ActiveRideList({
  limit,
  cards,
  saved,
  failed,
}: ReturnType<typeof useActiveRide> & { limit?: number }) {
  const router = useRouter();
  const showFailed = failed && limit === undefined;
  if (cards.length === 0 && !showFailed) return null;
  const shown = cards.slice(0, limit ?? cards.length);
  const more = moreRidesText(cards.length - shown.length);
  return (
    <View style={styles.list}>
      {showFailed && (
        <InlineNotice tone="warning">{"Could not load your active rides. Trying again…"}</InlineNotice>
      )}
      {shown.map((card) => (
        <RideCard
          key={`${card.kind}-${card.id}`}
          card={card}
          saved={saved}
          onPress={() => router.push(card.href as never)}
        />
      ))}
      {more && (
        <TapOnce
          onPress={() => router.push("/rides" as never)}
          accessibilityRole="button"
          accessibilityLabel={`${more}. Opens My rides`}
          style={styles.more}
        >
          <AppText variant="label" tone="primary">
            {more}
          </AppText>
        </TapOnce>
      )}
    </View>
  );
}

function RideCard({ card, saved, onPress }: { card: ActiveRideCard; saved: boolean; onPress: () => void }) {
  const colors = useColors();
  const heading = saved ? `${card.heading} · ${SAVED_LABEL}` : card.heading;
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={[heading, card.title, card.detail, card.ends].filter(Boolean).join(". ")}
      accessibilityHint="Opens this ride"
      style={styles.card}
    >
      <View style={[styles.icon, { backgroundColor: colors.secondary }]}>
        <MaterialCommunityIcons
          name={vehicleIconName({ serviceClass: SERVICE[card.kind] })}
          size={24}
          color={colors.primaryStrong}
        />
      </View>
      <View style={styles.text}>
        <AppText variant="caption" tone="muted">
          {heading}
        </AppText>
        <AppText variant="bodyStrong" numberOfLines={card.heading === "Late" ? undefined : 2}>
          {card.title}
        </AppText>
        {card.detail && (
          <AppText variant="bodySm" tone="muted" numberOfLines={2}>
            {card.detail}
          </AppText>
        )}
        {card.ends && (
          <AppText variant="bodySm" tone="muted">
            {card.ends}
          </AppText>
        )}
      </View>
      <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
    </Card>
  );
}

const SAVED_LABEL = "Saved · no signal";

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  card: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, gap: 2 },
  more: { minHeight: MIN_TARGET, alignItems: "center", justifyContent: "center" },
});

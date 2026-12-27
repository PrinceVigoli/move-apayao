import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { routeProblemText, type StraightWay } from "@/lib/navigation";

interface RouteNotLoadingCardProps {
  place: "pickup" | "dropoff";
  /** Null without a GPS position. */
  straight: StraightWay | null;
  offline: boolean;
  /** A request is out. */
  retrying: boolean;
  onRetry: () => void;
}

/** The navigation screen's one failure message: where to go, and "Try again". */
export function RouteNotLoadingCard({ place, straight, offline, retrying, onRetry }: RouteNotLoadingCardProps) {
  const colors = useColors();
  const { title, line } = routeProblemText({ place, straight, offline });
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.top}>
        <View style={[styles.icon, { backgroundColor: colors.secondary }]}>
          <Feather name={offline ? "wifi-off" : "alert-circle"} size={30} color={colors.accent} />
        </View>
        <View style={styles.text}>
          {/* Only the title is spoken by itself: the distance changes with every fix. */}
          <Text
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            style={[styles.title, { color: colors.foreground }]}
          >
            {title}
          </Text>
          <Text style={[styles.line, { color: colors.foreground }]}>{line}</Text>
        </View>
      </View>
      <Button
        title="Try again"
        variant="outline"
        onPress={onRetry}
        loading={retrying}
        // It loads by itself when signal is back.
        disabled={offline}
        accessibilityHint="Asks for the route again"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    gap: space.md,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  top: { flexDirection: "row", alignItems: "center", gap: 14 },
  icon: { width: 52, height: 52, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, gap: 2 },
  title: { ...typography.title },
  line: { ...typography.h3 },
});

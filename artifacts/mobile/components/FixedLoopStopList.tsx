import React from "react";
import { StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { FixedLoopStop } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { radius, spacing } from "@/constants/theme";

/** One direction of the e-jeep loop: its road and numbered stops on a rail. */
export function FixedLoopStopList({
  title,
  road,
  stops,
}: {
  title: string;
  road: string;
  stops: readonly FixedLoopStop[];
}) {
  const colors = useColors();
  return (
    <Card style={styles.card}>
      <View style={styles.cardHead}>
        <View style={[styles.dirIcon, { backgroundColor: colors.secondary }]}>
          <Feather name="navigation" size={18} color={colors.primaryStrong} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <AppText variant="headline" accessibilityRole="header">
            {title}
          </AppText>
          <AppText variant="bodySm" tone="primary">
            {road}
          </AppText>
        </View>
      </View>
      <View>
        {stops.map((stop, index) => {
          const last = index === stops.length - 1;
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

import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Button } from "@/components/ui/Button";
import { font, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import type { FinishedRide } from "@/lib/finished-ride";
import { paidLine, type TodayRead } from "@/lib/paid-line";

/** C-trike Home after a ride: what the driver got, and today with it. */
export function PaidNotice({
  ride,
  today,
  onRate,
  style,
}: {
  ride: FinishedRide;
  today: TodayRead;
  onRate: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const line = paidLine(ride, today);
  return (
    <View style={[styles.box, { borderColor: colors.success }, style]}>
      <View style={styles.words}>
        <Text
          accessibilityLiveRegion="polite"
          accessibilityLabel={line.titleA11y}
          style={[styles.title, { color: colors.foreground }]}
        >
          {line.title}
        </Text>
        {/* Its place is kept until the sum with this ride is read, so nothing moves. */}
        <Text
          accessibilityLabel={line.todayA11y}
          accessibilityElementsHidden={!line.todayKnown}
          importantForAccessibility={line.todayKnown ? "auto" : "no-hide-descendants"}
          style={[styles.today, { color: colors.foreground, opacity: line.todayKnown ? 1 : 0 }]}
        >
          {line.today}
        </Text>
      </View>
      <Button title="Rate passenger" variant="outline" wrap onPress={onRate} style={styles.button} />
    </View>
  );
}

const styles = StyleSheet.create({
  // Large words and the button do not fit in one row: the button goes under them.
  box: {
    borderWidth: 2,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  words: { flexGrow: 1, flexShrink: 1, gap: 2 },
  title: { ...typography.h3, fontFamily: font.bold },
  today: { ...typography.bodySm },
  button: { flexGrow: 1 },
});

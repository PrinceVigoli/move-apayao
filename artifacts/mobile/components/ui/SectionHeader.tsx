import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { TapOnce } from "@/components/ui/TapOnce";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

export interface SectionHeaderProps {
  title: string;
  /** One short line under the title. */
  subtitle?: string;
  /** Step number shown in a circle before the title (booking flows). */
  step?: number;
  /** Optional text action on the right ("See all"). 48dp target. */
  action?: { label: string; onPress: () => void; accessibilityHint?: string };
  /** `headline` (20px, default) or `label` (14px, quieter grouping). */
  size?: "headline" | "label";
  style?: StyleProp<ViewStyle>;
}

/**
 * Section title with consistent size and spacing; announced as a heading.
 */
export function SectionHeader({
  title,
  subtitle,
  step,
  action,
  size = "headline",
  style,
}: SectionHeaderProps) {
  const colors = useColors();
  return (
    <View style={[styles.row, style]}>
      {step != null && (
        <View
          style={[styles.step, { backgroundColor: colors.primary }]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <AppText variant="label" tone="onPrimary">
            {step}
          </AppText>
        </View>
      )}
      <View style={styles.text}>
        <AppText
          variant={size === "label" ? "overline" : "headline"}
          tone={size === "label" ? "muted" : "default"}
          accessibilityRole="header"
          accessibilityLabel={step != null ? `Step ${step}: ${title}` : undefined}
        >
          {title}
        </AppText>
        {!!subtitle && (
          <AppText variant="bodySm" tone="muted">
            {subtitle}
          </AppText>
        )}
      </View>
      {action && (
        <TapOnce
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityHint={action.accessibilityHint}
          style={({ pressed }) => [
            styles.action,
            pressed && { backgroundColor: colors.secondary },
          ]}
        >
          <AppText variant="label" tone="primary">
            {action.label}
          </AppText>
        </TapOnce>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  text: { flex: 1, gap: 2 },
  step: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  action: {
    minHeight: MIN_TARGET,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    justifyContent: "center",
  },
});

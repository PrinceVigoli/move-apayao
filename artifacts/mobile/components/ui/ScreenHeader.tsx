import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { AppText } from "@/components/ui/AppText";
import { IconButton } from "@/components/ui/IconButton";
import { spacing } from "@/constants/theme";

export interface ScreenHeaderProps {
  title: string;
  /** One short line under the title. */
  subtitle?: string;
  /**
   * Show a 48dp back button that calls this. Pass the screen's existing back
   * handler (usually `() => router.back()`); this component never navigates
   * by itself.
   */
  onBack?: () => void;
  /** `back` (arrow-left, label "Back") or `close` (x, label "Close") for modals. */
  backIcon?: "back" | "close" | "down";
  /** Override the back button's spoken label. */
  backLabel?: string;
  /** Right-hand slot: an IconButton or a small Button. */
  right?: React.ReactNode;
  /** `title` (24px, default) or `display` (32px, tab roots like Home). */
  size?: "title" | "display";
  style?: StyleProp<ViewStyle>;
}

const BACK = {
  back: { icon: "arrow-left", label: "Back" },
  close: { icon: "x", label: "Close" },
  down: { icon: "chevron-down", label: "Close" },
} as const;

/**
 * The one page-header pattern: optional back IconButton, left-aligned title
 * (announced as a header) with an optional subtitle, and an optional right
 * slot. Place it as the first child of <Screen>; Screen already handles the
 * top safe-area inset.
 */
export function ScreenHeader({
  title,
  subtitle,
  onBack,
  backIcon = "back",
  backLabel,
  right,
  size = "title",
  style,
}: ScreenHeaderProps) {
  const back = BACK[backIcon];
  return (
    <View style={[styles.row, style]}>
      {onBack && (
        <IconButton
          icon={back.icon}
          onPress={onBack}
          accessibilityLabel={backLabel ?? back.label}
          iconSize={24}
          style={styles.back}
        />
      )}
      <View style={styles.text}>
        <AppText variant={size} accessibilityRole="header">
          {title}
        </AppText>
        {!!subtitle && (
          <AppText variant="bodySm" tone="muted">
            {subtitle}
          </AppText>
        )}
      </View>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: 48,
  },
  // Pull the icon's circle to the gutter so the arrow lines up with content.
  back: { marginLeft: -spacing.sm },
  text: { flex: 1, gap: 2 },
});

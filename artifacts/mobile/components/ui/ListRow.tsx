import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { TapOnce } from "@/components/ui/TapOnce";
import { radius, spacing } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Leading Feather icon, shown in a tinted rounded square. */
  icon?: FeatherName;
  /** Custom leading element (avatar, number badge). Overrides `icon`. */
  leading?: React.ReactNode;
  /** Custom trailing element (value text, StatusPill). Shown before the chevron. */
  trailing?: React.ReactNode;
  onPress?: () => void;
  /** Show a chevron. Defaults to true when onPress is set. */
  chevron?: boolean;
  /** Draw a hairline divider under the row (for rows stacked inside a Card). */
  divider?: boolean;
  /** `destructive` colours the title/icon red (Sign out, Delete). */
  tone?: "default" | "destructive";
  /**
   * `plain`: transparent row, for stacking inside a Card. `card`: the row is
   * its own bordered surface (standalone links on Home).
   */
  appearance?: "plain" | "card";
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * One tappable row: icon + title + optional subtitle + chevron, at least 56dp
 * tall, with a pressed background. Use for settings rows, quick links and
 * list items that open a detail screen. Title and subtitle wrap (no
 * truncation) so large font sizes stay readable.
 *
 * The accessibility label defaults to "title, subtitle"; pass one when the
 * row needs a different spoken summary.
 */
export function ListRow({
  title,
  subtitle,
  icon,
  leading,
  trailing,
  onPress,
  chevron,
  divider,
  tone = "default",
  appearance = "plain",
  disabled,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ListRowProps) {
  const colors = useColors();
  const destructive = tone === "destructive";
  const showChevron = chevron ?? !!onPress;
  const iconColor = destructive ? colors.destructive : colors.primaryStrong;
  const iconBg = destructive ? colors.tones.destructive.bg : colors.secondary;
  const isCard = appearance === "card";

  const content = (
    <>
      {leading ??
        (icon ? (
          <View style={[styles.iconWrap, { backgroundColor: iconBg }]}>
            <Feather name={icon} size={20} color={iconColor} />
          </View>
        ) : null)}
      <View style={styles.text}>
        <AppText
          variant="bodyStrong"
          style={destructive ? { color: colors.destructive } : undefined}
        >
          {title}
        </AppText>
        {!!subtitle && (
          <AppText variant="bodySm" tone="muted">
            {subtitle}
          </AppText>
        )}
      </View>
      {trailing}
      {showChevron && (
        <Feather
          name="chevron-right"
          size={20}
          color={destructive ? colors.destructive : colors.mutedForeground}
        />
      )}
    </>
  );

  const surface: StyleProp<ViewStyle> = [
    styles.row,
    isCard && {
      backgroundColor: colors.card,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
    },
    divider && {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
  ];

  if (!onPress) {
    return (
      <View
        style={[surface, style]}
        accessible
        accessibilityLabel={accessibilityLabel ?? [title, subtitle].filter(Boolean).join(", ")}
        testID={testID}
      >
        {content}
      </View>
    );
  }

  return (
    <TapOnce
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? [title, subtitle].filter(Boolean).join(", ")}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [
        surface,
        pressed && !disabled && { backgroundColor: colors.secondary },
        disabled && { opacity: 0.6 },
        style,
      ]}
    >
      {content}
    </TapOnce>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, gap: 2 },
});

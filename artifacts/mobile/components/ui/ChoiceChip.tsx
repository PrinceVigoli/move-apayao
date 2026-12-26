import React from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export interface ChoiceChipProps {
  label: string;
  /** Second line (e.g. "7:30 AM · 12 seats left"). */
  description?: string;
  /** Ignored for `role="button"` (nothing is selected; the tap acts). */
  selected: boolean;
  onPress: () => void;
  /**
   * `radio` for pick-one groups (wrap them in a View with
   * accessibilityRole="radiogroup"), `checkbox` for multi-select tags,
   * `button` for a chip whose tap acts straight away (e.g. a departure time
   * that opens the next step): announced as a button, no checked state.
   */
  role?: "radio" | "checkbox" | "button";
  disabled?: boolean;
  /** Short reason shown when disabled ("Closed", "Full"). Readable, not faded. */
  disabledReason?: string;
  /** Optional leading icon. */
  icon?: FeatherName;
  /** `pill` (wraps in rows of chips) or `block` (full-width option row). */
  shape?: "pill" | "block";
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * One selectable option. Selection is shown three ways (border, tint and a
 * check icon), never by colour alone. Unselected chips use `borderStrong`
 * (>= 3:1) so their edge is visible outdoors. Minimum 48dp tall.
 *
 * Disabled options stay readable: muted surface, full-contrast muted text and
 * an explicit reason, instead of a 45% opacity fade.
 */
export function ChoiceChip({
  label,
  description,
  selected,
  onPress,
  role = "radio",
  disabled = false,
  disabledReason,
  icon,
  shape = "pill",
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ChoiceChipProps) {
  const colors = useColors();
  const block = shape === "block";
  const isButton = role === "button";
  const on = !isButton && selected;
  const fg = disabled
    ? colors.mutedForeground
    : on
      ? colors.primaryStrong
      : colors.foreground;
  const spokenLabel =
    accessibilityLabel ??
    [label, description, disabled ? disabledReason : undefined]
      .filter(Boolean)
      .join(", ");
  const indicator =
    role === "checkbox"
      ? on
        ? "check-square"
        : "square"
      : on
        ? "check-circle"
        : "circle";
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={spokenLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={
        isButton
          ? { disabled }
          : role === "checkbox"
            ? { checked: on, disabled }
            : { selected: on, checked: on, disabled }
      }
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        block ? styles.block : styles.pill,
        {
          borderColor: disabled
            ? colors.border
            : on
              ? colors.primary
              : colors.borderStrong,
          borderWidth: on ? 2 : 1,
          backgroundColor: disabled
            ? colors.muted
            : on
              ? colors.secondary
              : pressed
                ? colors.muted
                : colors.card,
        },
        style,
      ]}
    >
      {((block && !isButton) || on) && (
        <Feather
          name={block ? indicator : "check"}
          size={block ? 20 : 16}
          color={disabled ? colors.mutedForeground : on ? colors.primary : colors.mutedForeground}
        />
      )}
      {icon && !block && !on && <Feather name={icon} size={16} color={fg} />}
      <View style={block ? styles.blockText : styles.pillText}>
        <AppText variant="label" style={{ color: fg }}>
          {label}
          {disabled && disabledReason && !block ? ` · ${disabledReason}` : ""}
        </AppText>
        {!!description && (
          <AppText variant="caption" tone="muted">
            {description}
          </AppText>
        )}
        {block && disabled && !!disabledReason && (
          <AppText variant="caption" tone="muted">
            {disabledReason}
          </AppText>
        )}
      </View>
      {icon && block && <Feather name={icon} size={18} color={fg} />}
      {isButton && block && !icon && !disabled && (
        <Feather name="chevron-right" size={20} color={colors.mutedForeground} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: MIN_TARGET,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  pill: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  // A word that is wider than the row breaks, also with the check mark before it.
  pillText: { flexShrink: 1 },
  block: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    alignSelf: "stretch",
    minHeight: 56,
  },
  blockText: { flex: 1, gap: 2 },
});

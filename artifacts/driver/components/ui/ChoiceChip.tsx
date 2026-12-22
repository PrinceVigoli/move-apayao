import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { minTarget, radius, space, typography } from "@/constants/theme";
import { UiIcon, type IconSpec } from "./Icon";

interface ChoiceChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
  /** "radio" (one of a group, default) or "checkbox" (any number). */
  role?: "radio" | "checkbox";
  /** "chip" (compact pill, default) or "card" (full-width option with a description). */
  variant?: "chip" | "card";
  /** Second line, shown on the card variant. */
  description?: string;
  /** Leading icon: a Feather name, or `{ mci }` for a MaterialCommunityIcons glyph. */
  icon?: IconSpec;
  disabled?: boolean;
  /** Spoken label; defaults to label + description. */
  accessibilityLabel?: string;
  /** Spoken hint, e.g. "Opens a date range picker". */
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * A selectable option: period chips, export ranges, vehicle type, voice
 * options, day chips, drop-off rows, rating tags. Selected = accent edge on a
 * secondary fill with a check; unselected = borderStrong edge (visible at
 * 3:1). Always at least 48 dp tall, with role radio/checkbox and its
 * checked state. Wrap a radio set in `<ChoiceGroup>`.
 */
export function ChoiceChip({
  label,
  selected,
  onPress,
  role = "radio",
  variant = "chip",
  description,
  icon,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  style,
}: ChoiceChipProps) {
  const colors = useColors();
  const isCard = variant === "card";
  const spoken = accessibilityLabel ?? (description ? `${label}, ${description}` : label);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={spoken}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: selected, disabled }}
      style={({ pressed }) => [
        isCard ? styles.card : styles.chip,
        {
          backgroundColor: selected ? colors.secondary : pressed ? colors.muted : "transparent",
          borderColor: selected ? colors.accent : colors.borderStrong,
          borderWidth: selected ? 2 : 1.5,
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      {isCard ? (
        <View
          style={[
            styles.mark,
            role === "radio" ? styles.markRadio : styles.markBox,
            {
              borderColor: selected ? colors.accent : colors.borderStrong,
              backgroundColor: selected ? colors.accent : "transparent",
            },
          ]}
        >
          {selected ? <Feather name="check" size={14} color={colors.accentForeground} /> : null}
        </View>
      ) : selected ? (
        <Feather name="check" size={16} color={colors.accent} />
      ) : null}
      {icon ? (
        <UiIcon icon={icon} size={18} color={selected ? colors.accent : colors.mutedForeground} />
      ) : null}
      <View style={isCard ? styles.cardText : styles.chipText}>
        <Text
          style={[
            isCard ? styles.cardLabel : styles.chipLabel,
            { color: selected ? colors.secondaryForeground : colors.foreground },
          ]}
        >
          {label}
        </Text>
        {isCard && description ? (
          <Text style={[styles.description, { color: colors.mutedForeground }]}>{description}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Wraps a set of radio ChoiceChips so screen readers announce them as one group. */
export function ChoiceGroup({
  children,
  label,
  direction = "row",
  style,
}: {
  children: React.ReactNode;
  /** Spoken name of the group ("Vehicle type"). */
  label?: string;
  /** "row" wraps chips; "column" stacks cards. */
  direction?: "row" | "column";
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[direction === "row" ? styles.groupRow : styles.groupCol, style]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: minTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
  },
  chipText: { flexShrink: 1 },
  chipLabel: { ...typography.label },
  card: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.md,
  },
  mark: { width: 22, height: 22, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  markRadio: { borderRadius: 11 },
  markBox: { borderRadius: 6 },
  cardText: { flex: 1, gap: 2 },
  cardLabel: { ...typography.bodyStrong },
  description: { ...typography.caption },
  groupRow: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  groupCol: { gap: space.sm },
});

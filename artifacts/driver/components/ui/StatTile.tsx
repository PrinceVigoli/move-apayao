import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { radius, space, typography } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

interface StatTileProps {
  label: string;
  /** Pre-formatted value ("₱450", "12"). */
  value: string;
  /** Small unit after the value ("trips", "km"). */
  unit?: string;
  icon?: FeatherName;
  /** Caption under the value, e.g. "View breakdown". Shown with a chevron when pressable. */
  actionLabel?: string;
  /** Makes the whole tile one target (role "link" when `link`, else "button"). */
  onPress?: () => void;
  /** Announce as a link (navigates to another screen). */
  link?: boolean;
  /** Spoken label; defaults to "label, value unit". */
  accessibilityLabel?: string;
  /** `flat` (no border, muted fill) for tiles inside a Card. */
  variant?: "card" | "flat";
  style?: StyleProp<ViewStyle>;
}

/**
 * A labelled number: label (12 px uppercase), value (22 px bold), optional
 * unit, icon and action caption. Text wraps at large font sizes. Lay tiles
 * out with `<StatRow>` so they share the width and wrap together.
 */
export function StatTile({
  label,
  value,
  unit,
  icon,
  actionLabel,
  onPress,
  link = false,
  accessibilityLabel,
  variant = "card",
  style,
}: StatTileProps) {
  const colors = useColors();
  const spoken = accessibilityLabel ?? `${label}, ${value}${unit ? ` ${unit}` : ""}`;
  const surface: ViewStyle =
    variant === "card"
      ? { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }
      : { backgroundColor: colors.muted, borderColor: colors.border, borderWidth: 1 };

  const content = (
    <>
      <View style={styles.labelRow}>
        {icon ? <Feather name={icon} size={16} color={colors.primaryText} /> : null}
        <Text style={[styles.label, { color: colors.mutedForeground }]}>{label}</Text>
      </View>
      <Text style={[styles.value, { color: colors.foreground }]}>
        {value}
        {unit ? <Text style={[styles.unit, { color: colors.mutedForeground }]}> {unit}</Text> : null}
      </Text>
      {actionLabel ? (
        <View style={styles.actionRow}>
          <Text style={[styles.action, { color: colors.primaryText }]}>{actionLabel}</Text>
          {onPress ? <Feather name="chevron-right" size={16} color={colors.primaryText} /> : null}
        </View>
      ) : null}
    </>
  );

  if (!onPress) {
    return (
      <View style={[styles.tile, surface, style]} accessible accessibilityLabel={spoken}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={link ? "link" : "button"}
      accessibilityLabel={actionLabel ? `${spoken}. ${actionLabel}` : spoken}
      style={({ pressed }) => [styles.tile, surface, pressed && { borderColor: colors.borderStrong }, style]}
    >
      {content}
    </Pressable>
  );
}

/** Lays StatTiles side by side; they wrap to new rows at large font sizes. */
export function StatRow({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.md },
  tile: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: 48,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.xs,
  },
  // Wraps, so a label too long to sit beside its icon moves under it rather
  // than breaking inside a word (D9).
  labelRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  label: { ...typography.overline, flexShrink: 1 },
  value: { ...typography.value },
  unit: { ...typography.caption, fontSize: 15 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: space.xs },
  action: { ...typography.caption, fontFamily: "Inter_600SemiBold" },
});

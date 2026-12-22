import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { radius, space, typography } from "@/constants/theme";
import { UiIcon, type IconSpec } from "./Icon";

interface ListRowProps {
  label: string;
  /** Value shown under the label (stacked) or on the right (`inlineValue`). Wraps, never truncates. */
  value?: string | null;
  /** Secondary line under the label/value. */
  subtitle?: string | null;
  /** Leading icon: a Feather name, or `{ mci }` for a MaterialCommunityIcons glyph. */
  icon?: IconSpec;
  /** Custom leading element (avatar, status dot); overrides `icon`. */
  leading?: React.ReactNode;
  /** Custom trailing element (a StatusPill, a switch); shown before the chevron. */
  trailing?: React.ReactNode;
  /** Put the value on the right of the label instead of under it. */
  inlineValue?: boolean;
  /** Makes the row a button (accessibilityRole "button") with a chevron. */
  onPress?: () => void;
  /** The row opens something outside the app: external-link icon, role "link". */
  external?: boolean;
  /** Spoken label; defaults to label, value and subtitle joined. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Draw a separator under the row (for rows stacked inside one Card). */
  divider?: boolean;
  /** Red label and icon for a destructive row. */
  destructive?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * One row of a list or settings card: icon, label, optional value/subtitle,
 * trailing chevron (or external-link icon). At least 52 dp tall. Text wraps
 * at large font sizes instead of clipping.
 */
export function ListRow({
  label,
  value,
  subtitle,
  icon,
  leading,
  trailing,
  inlineValue = false,
  onPress,
  external = false,
  accessibilityLabel,
  accessibilityHint,
  divider = false,
  destructive = false,
  disabled = false,
  style,
}: ListRowProps) {
  const colors = useColors();
  const labelColor = destructive ? colors.destructiveText : colors.foreground;
  const spoken =
    accessibilityLabel ?? [label, value, subtitle].filter((s): s is string => !!s).join(", ");

  const body = (
    <>
      {leading ??
        (icon ? (
          <View style={[styles.iconWrap, { backgroundColor: colors.muted }]}>
            <UiIcon icon={icon} size={18} color={destructive ? colors.destructiveText : colors.primaryText} />
          </View>
        ) : null)}
      <View style={[styles.textCol, inlineValue && styles.inlineCol]}>
        <Text style={[styles.label, { color: labelColor }, inlineValue && styles.inlineLabel]}>{label}</Text>
        {value ? (
          <Text
            style={[
              inlineValue ? styles.inlineValue : styles.value,
              { color: inlineValue ? colors.foreground : colors.mutedForeground },
            ]}
          >
            {value}
          </Text>
        ) : null}
        {subtitle ? (
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>{subtitle}</Text>
        ) : null}
      </View>
      {trailing}
      {onPress ? (
        <Feather
          name={external ? "external-link" : "chevron-right"}
          size={20}
          color={colors.mutedForeground}
        />
      ) : null}
    </>
  );

  const rowStyle = [
    styles.row,
    divider && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    style,
  ];

  if (!onPress) {
    return (
      <View style={rowStyle} accessible accessibilityLabel={spoken}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={external ? "link" : "button"}
      accessibilityLabel={spoken}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        ...rowStyle,
        pressed && { backgroundColor: colors.muted },
        disabled && { opacity: 0.45 },
      ]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.md,
    paddingHorizontal: space.xs,
    borderRadius: radius.sm,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  textCol: { flex: 1, gap: 2 },
  inlineCol: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space.md,
    rowGap: 2,
  },
  label: { ...typography.bodyStrong },
  inlineLabel: { flexShrink: 1 },
  value: { ...typography.bodySm },
  inlineValue: { ...typography.body, marginLeft: "auto", textAlign: "right", flexShrink: 1 },
  subtitle: { ...typography.caption, width: "100%" },
});

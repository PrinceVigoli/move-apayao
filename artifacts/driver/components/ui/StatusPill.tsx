import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useColors } from "@/hooks/useColors";
import { radius, space, typography, withAlpha } from "@/constants/theme";
import { statusLabel, statusTone, type StatusTone } from "@/lib/status-label";

export type { StatusTone };

interface StatusPillProps {
  /** A raw API status ("in_progress"): label and tone come from lib/status-label. */
  status?: string | null;
  /** Explicit text; overrides the status label. */
  label?: string;
  /** Explicit tone; overrides the status tone. */
  tone?: StatusTone;
  style?: StyleProp<ViewStyle>;
}

/**
 * Small status pill: tinted fill, coloured text (every pairing at least
 * 4.5:1 on card and background). Pass a raw `status`, or a `label` + `tone`.
 * Wraps instead of clipping at large font sizes.
 */
export function StatusPill({ status, label, tone, style }: StatusPillProps) {
  const colors = useColors();
  const t = tone ?? statusTone(status);
  const text = label ?? statusLabel(status);
  const fg =
    t === "success"
      ? colors.success
      : t === "warning"
        ? colors.warning
        : t === "danger"
          ? colors.destructiveText
          : t === "info"
            ? colors.accent
            : colors.mutedForeground;
  return (
    <View
      style={[
        styles.pill,
        { backgroundColor: withAlpha(fg, 0.14), borderColor: withAlpha(fg, 0.4) },
        style,
      ]}
    >
      <Text style={[styles.text, { color: fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: "flex-start",
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    maxWidth: "100%",
  },
  text: { ...typography.label, fontSize: 13, lineHeight: 18 },
});

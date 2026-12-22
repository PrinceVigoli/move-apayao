import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { useColors } from "@/hooks/useColors";
import type { StatusTone } from "@/constants/colors";
import { radius } from "@/constants/theme";

type Variant =
  | "default"
  | "success"
  | "warning"
  | "destructive"
  | "outline"
  | "secondary"
  | "info";

interface BadgeProps {
  label: string;
  variant?: Variant;
  /**
   * Capitalise the first letter of each word (legacy behaviour for raw enum
   * labels). StatusPill passes already-formatted labels with this off.
   */
  capitalize?: boolean;
  /** Optional leading icon (12–14dp). */
  icon?: React.ReactNode;
}

const TONE: Record<Exclude<Variant, "outline">, StatusTone> = {
  default: "brand",
  success: "success",
  warning: "warning",
  destructive: "destructive",
  secondary: "neutral",
  info: "info",
};

/**
 * Status pill.
 *
 * Uses a tinted background with strongly-coloured text rather than white on a
 * saturated fill: these pills carry trip status, so they have to be legible
 * at a glance outdoors. Every tone pairing (colors.tones) clears 4.5:1.
 * The palette is light-only, so there is no dark-mode branch.
 *
 * Prefer <StatusPill status={...}/> for API enums: it maps "in_progress" to
 * "In progress" and picks the tone for you.
 */
export function Badge({
  label,
  variant = "default",
  capitalize = true,
  icon,
}: BadgeProps) {
  const colors = useColors();
  const isOutline = variant === "outline";
  const tone = isOutline ? null : colors.tones[TONE[variant]];

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: isOutline ? "transparent" : tone!.bg,
          borderColor: isOutline ? colors.borderStrong : "transparent",
          borderWidth: isOutline ? 1 : 0,
        },
      ]}
      accessibilityRole="text"
    >
      {icon}
      <Text
        style={[
          styles.text,
          { color: isOutline ? colors.mutedForeground : tone!.fg },
          capitalize && styles.capitalize,
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    alignSelf: "flex-start",
  },
  text: {
    fontSize: 13,
    lineHeight: 17,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.2,
  },
  capitalize: { textTransform: "capitalize" },
});

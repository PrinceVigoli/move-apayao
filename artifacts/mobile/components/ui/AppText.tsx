import React from "react";
import { Text, type TextProps } from "react-native";
import { useColors } from "@/hooks/useColors";
import { type, type TypeVariant } from "@/constants/theme";

export type TextTone =
  | "default"
  | "muted"
  | "primary"
  | "onPrimary"
  | "onPrimaryMuted"
  | "destructive"
  | "success"
  | "warning";

export interface AppTextProps extends TextProps {
  /** Type-scale entry (font family, size, line height). Default `body`. */
  variant?: TypeVariant;
  /** Semantic colour. Default `default` (foreground). */
  tone?: TextTone;
  /** Centre the text. */
  center?: boolean;
}

/**
 * Text with the app's type scale and an Inter family baked in.
 *
 * Use it instead of a bare `<Text>` so Android never falls back to Roboto and
 * sizes stay on the scale. Font scaling is left ON (the RN default) — layouts
 * around it must use minHeight, not fixed heights. Pass `accessibilityRole=
 * "header"` on page and section titles (ScreenHeader/SectionHeader do this).
 */
export function AppText({
  variant = "body",
  tone = "default",
  center,
  style,
  ...props
}: AppTextProps) {
  const colors = useColors();
  const color =
    tone === "muted"
      ? colors.mutedForeground
      : tone === "primary"
        ? colors.primaryStrong
        : tone === "onPrimary"
          ? colors.primaryForeground
          : tone === "onPrimaryMuted"
            ? colors.onPrimaryMuted
            : tone === "destructive"
              ? colors.destructive
              : tone === "success"
                ? colors.successText
                : tone === "warning"
                  ? colors.warningStrong
                  : colors.foreground;
  return (
    <Text
      {...props}
      style={[type[variant], { color }, center && { textAlign: "center" }, style]}
    />
  );
}

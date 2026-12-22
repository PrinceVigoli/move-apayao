import React from "react";
import { View, StyleSheet, type ViewProps } from "react-native";
import { useColors } from "@/hooks/useColors";
import { radius, space } from "@/constants/theme";

export type CardTone = "default" | "highlight" | "secondary";

interface CardProps extends ViewProps {
  children: React.ReactNode;
  /**
   * Kept for API compatibility. The app is dark-only, where shadows don't
   * show, so separation always comes from the border.
   */
  elevation?: "raised" | "flat";
  /**
   * - default: card surface with a hairline-strength border.
   * - highlight: accent border, for the thing that needs attention now
   *   (an incoming offer, the active trip or run).
   * - secondary: green-tinted surface, for confirmations and "you're set".
   */
  tone?: CardTone;
  /** Inner padding in dp. Defaults to 16; pass 0 for edge-to-edge content (maps, lists). */
  padding?: number;
}

/**
 * Surface container. The driver app is dark-only (app.json
 * userInterfaceStyle "dark"; useColors always returns the dark palette), so
 * there is one look: card fill, 1 dp border, radius.lg corners.
 */
export function Card({
  children,
  style,
  elevation: _elevation,
  tone = "default",
  padding = space.lg,
  ...props
}: CardProps) {
  const colors = useColors();
  const backgroundColor = tone === "secondary" ? colors.secondary : colors.card;
  const borderColor = tone === "highlight" ? colors.accent : colors.border;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor,
          borderColor,
          borderWidth: tone === "highlight" ? 2 : 1,
          padding,
        },
        style,
      ]}
      {...props}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    overflow: "hidden",
  },
});

import React from "react";
import {
  StyleSheet,
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { TapOnce } from "@/components/ui/TapOnce";
import { radius, shadow, spacing } from "@/constants/theme";

interface CardProps extends ViewProps {
  children: React.ReactNode;
  /** `flat` drops the shadow — use inside an already-elevated sheet. */
  elevation?: "raised" | "flat";
  /**
   * `default`: white card with hairline + soft shadow. `tinted`: light-green
   * brand surface (highlights, hero). `outlined`: no shadow, visible border
   * (lists inside sheets, secondary info).
   */
  tone?: "default" | "tinted" | "outlined";
  /**
   * Makes the whole card one pressable target with a pressed background.
   * Give it an accessibilityLabel that summarises the card's content.
   */
  onPress?: () => void;
  /** Only used with onPress. */
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Surface container.
 *
 * A card is separated from the page by a soft shadow and a hairline rather
 * than a hard border, which keeps busy screens (trip details, home) from
 * looking like a stack of boxes. The palette is light-only (useColors), so
 * the card no longer switches style on the system dark-mode setting.
 */
export function Card({
  children,
  style,
  elevation = "raised",
  tone = "default",
  onPress,
  disabled,
  ...props
}: CardProps) {
  const colors = useColors();
  const base: StyleProp<ViewStyle> = [
    styles.card,
    {
      backgroundColor: tone === "tinted" ? colors.secondary : colors.card,
      borderColor: colors.border,
      borderWidth: tone === "outlined" ? 1 : StyleSheet.hairlineWidth,
    },
    tone === "default" && elevation === "raised" && styles.raised,
  ];

  if (onPress) {
    return (
      <TapOnce
        accessibilityRole="button"
        {...props}
        onPress={onPress}
        disabled={disabled}
        accessibilityState={{ disabled: !!disabled, ...props.accessibilityState }}
        style={({ pressed }) => [
          base,
          pressed &&
            !disabled && {
              backgroundColor:
                tone === "tinted" ? colors.muted : colors.secondary,
            },
          style,
        ]}
      >
        {children}
      </TapOnce>
    );
  }

  return (
    <View style={[base, style]} {...props}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: spacing.md,
    borderRadius: radius.lg,
    overflow: "hidden",
  },
  raised: shadow.card,
});

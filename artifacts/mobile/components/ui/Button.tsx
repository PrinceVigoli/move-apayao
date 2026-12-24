import React, { useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Animated,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { TapOnce } from "@/components/ui/TapOnce";
import * as Haptics from "expo-haptics";
import { radius, shadow } from "@/constants/theme";

interface ButtonProps {
  onPress: () => void;
  title: string;
  /**
   * `default` primary fill · `secondary` light-green fill · `outline` ·
   * `ghost` (text only) · `destructive` red fill · `destructiveOutline` red
   * outline for a destructive action that should not dominate the screen.
   */
  variant?:
    | "default"
    | "secondary"
    | "outline"
    | "ghost"
    | "destructive"
    | "destructiveOutline";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  style?: any;
  accessibilityHint?: string;
}

/**
 * Primary action control.
 *
 * Filled variants carry a soft shadow so the main action stands out from the
 * surface it sits on — on a busy map screen a flat button competes with
 * everything else. Pressing darkens the fill and scales the button down
 * slightly: on a phone your thumb covers the control, so the confirmation
 * has to be visible around your finger, not under it.
 *
 * Sizing uses `minHeight` and lets the title wrap to two lines, so long
 * labels ("Next departure · 7:30 AM") stay readable at large system font
 * sizes instead of being truncated. `sm` is 44dp tall with hitSlop to a 48dp
 * touch target.
 *
 * Coloured text (ghost/outline) uses `primaryStrong` rather than `primary`:
 * the button-surface colour isn't dark enough to read as small text on a
 * light background.
 */
export function Button({
  onPress,
  title,
  variant = "default",
  size = "md",
  loading = false,
  disabled = false,
  icon,
  style,
  accessibilityHint,
}: ButtonProps) {
  const colors = useColors();
  const scale = useRef(new Animated.Value(1)).current;

  const isFilled = variant === "default" || variant === "destructive";
  const isOutline = variant === "outline" || variant === "destructiveOutline";
  const inactive = disabled || loading;

  const handlePress = () => {
    if (inactive) return;
    Haptics.selectionAsync();
    onPress();
  };

  const animate = (to: number) =>
    Animated.spring(scale, {
      toValue: to,
      useNativeDriver: true,
      speed: 40,
      bounciness: 0,
    }).start();

  const backgroundColor = (pressed: boolean) => {
    if (disabled && (isFilled || variant === "secondary")) return colors.muted;
    switch (variant) {
      case "default":
        return pressed ? colors.primaryStrong : colors.primary;
      case "destructive":
        return pressed ? colors.destructiveStrong : colors.destructive;
      case "secondary":
        return pressed ? colors.muted : colors.secondary;
      case "destructiveOutline":
        return pressed ? colors.tones.destructive.bg : "transparent";
      default:
        return pressed ? colors.secondary : "transparent";
    }
  };

  const textColor = disabled
    ? colors.mutedForeground
    : variant === "default"
      ? colors.primaryForeground
      : variant === "secondary"
        ? colors.secondaryForeground
        : variant === "destructive"
          ? colors.destructiveForeground
          : variant === "destructiveOutline"
            ? colors.destructive
            : variant === "ghost"
              ? colors.primaryStrong
              : colors.foreground;

  const borderColor = !isOutline
    ? "transparent"
    : disabled
      ? colors.border
      : variant === "destructiveOutline"
        ? colors.destructive
        : colors.borderStrong;

  const minHeight = size === "sm" ? 44 : size === "lg" ? 56 : 48;
  const fontSize = size === "sm" ? 15 : size === "lg" ? 17 : 16;

  return (
    <Animated.View style={[{ transform: [{ scale }] }, style]}>
      <TapOnce
        onPress={handlePress}
        onPressIn={() => !inactive && animate(0.97)}
        onPressOut={() => animate(1)}
        disabled={inactive}
        hitSlop={size === "sm" ? 2 : undefined}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: inactive, busy: loading }}
        style={({ pressed }) => [
          styles.button,
          {
            backgroundColor: backgroundColor(pressed && !inactive),
            borderColor,
            borderWidth: isOutline ? 1.5 : 0,
            minHeight,
            paddingHorizontal: size === "sm" ? 14 : 18,
            borderRadius: radius.lg,
          },
          isFilled && !disabled && styles.raised,
        ]}
      >
        {loading ? (
          <ActivityIndicator
            color={textColor}
            accessibilityLabel="Loading"
          />
        ) : (
          <View style={styles.content}>
            {icon && <View style={styles.iconContainer}>{icon}</View>}
            <Text
              style={[
                styles.text,
                { color: textColor, fontSize, lineHeight: fontSize + 5 },
              ]}
              numberOfLines={2}
            >
              {title}
            </Text>
          </View>
        )}
      </TapOnce>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
    paddingVertical: 10,
  },
  raised: shadow.raised,
  content: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 1,
  },
  iconContainer: { marginRight: 8 },
  text: {
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.1,
    textAlign: "center",
    flexShrink: 1,
  },
});

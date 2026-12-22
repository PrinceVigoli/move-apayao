import React, { useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Animated,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { font, minTarget, radius } from "@/constants/theme";
import * as Haptics from "expo-haptics";

export type ButtonVariant =
  | "default"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive"
  | "destructiveOutline";

interface ButtonProps {
  onPress: () => void;
  title: string;
  /**
   * - default: the screen's one primary action (lime fill).
   * - secondary: a filled but quieter action.
   * - outline: a secondary action with a visible edge.
   * - ghost: a low-emphasis action ("Back", "Keep waiting").
   * - destructive: a red fill, for the final step of a destructive flow.
   * - destructiveOutline: red label and edge, for an action that starts a
   *   destructive flow ("Cancel this run", "Sign out", "Mark no-show").
   */
  variant?: ButtonVariant;
  /** Every size is at least 48 dp tall; `lg` (56) for the main action on a screen. */
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  style?: any;
  accessibilityHint?: string;
  /** Spoken label when it should say more than `title`. Defaults to `title`. */
  accessibilityLabel?: string;
  /** Let a long label wrap instead of truncating (large font sizes). */
  wrap?: boolean;
}

/**
 * Primary action control.
 *
 * Filled variants carry a soft shadow so the main action stands out from the
 * surface it sits on — on a busy map screen a flat button competes with
 * everything else. Pressing scales the button down slightly: on a phone your
 * thumb covers the control, so the confirmation has to be visible around your
 * finger, not under it.
 *
 * Coloured text (ghost/outline) uses `primaryStrong` rather than `primary`:
 * the button-surface colour isn't dark enough to read as text on the dark
 * surfaces. Outline edges use `borderStrong` (3:1 against the surface).
 *
 * `destructive` labels are bold 19 px (WCAG large text): white on the red
 * fill is about 4:1, which passes AA only at that size.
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
  accessibilityLabel,
  wrap = false,
}: ButtonProps) {
  const colors = useColors();
  const scale = useRef(new Animated.Value(1)).current;

  const isFilled = variant === "default" || variant === "destructive";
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

  const backgroundColor =
    variant === "default"
      ? colors.accent
      : variant === "secondary"
        ? colors.secondary
        : variant === "destructive"
          ? colors.destructive
          : "transparent";

  const textColor =
    variant === "default"
      ? colors.accentForeground
      : variant === "secondary"
        ? colors.secondaryForeground
        : variant === "destructive"
          ? colors.destructiveForeground
          : variant === "destructiveOutline"
            ? colors.destructiveText
            : variant === "ghost"
              ? colors.primaryStrong
              : colors.foreground;

  const borderColor =
    variant === "outline"
      ? colors.borderStrong
      : variant === "destructiveOutline"
        ? colors.destructiveText
        : "transparent";
  const bordered = variant === "outline" || variant === "destructiveOutline";

  // sm is a compact label, never a smaller target: every size clears 48 dp.
  const height = size === "lg" ? 56 : minTarget;
  // White on the red fill is about 4:1: enough only for large text (WCAG AA
  // counts 14 pt bold, about 18.7 px, as large). So a destructive label is
  // always bold at 19 px, and may wrap to a second line instead of truncating.
  const largeLabel = variant === "destructive";
  const fontSize = largeLabel ? 19 : size === "sm" ? 14 : size === "lg" ? 17 : 16;

  return (
    <Animated.View style={[{ transform: [{ scale }] }, style]}>
      <Pressable
        onPress={handlePress}
        onPressIn={() => !inactive && animate(0.97)}
        onPressOut={() => animate(1)}
        disabled={inactive}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: inactive, busy: loading }}
        style={[
          styles.button,
          {
            backgroundColor,
            borderColor,
            borderWidth: bordered ? 1.5 : 0,
            // minHeight, not height: at large font scales the label grows
            // the button instead of being clipped.
            minHeight: height,
            paddingVertical: 6,
            paddingHorizontal: size === "sm" ? 14 : 18,
            borderRadius: radius.lg,
            opacity: disabled ? 0.45 : 1,
          },
          isFilled && !disabled && styles.raised,
        ]}
      >
        {loading ? (
          <ActivityIndicator color={textColor} />
        ) : (
          <View style={styles.content}>
            {icon && <View style={styles.iconContainer}>{icon}</View>}
            <Text
              style={[
                styles.text,
                { color: textColor, fontSize },
                largeLabel && { fontFamily: font.bold },
              ]}
              numberOfLines={wrap || largeLabel ? undefined : 1}
            >
              {title}
            </Text>
          </View>
        )}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: {
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
  },
  raised: {
    elevation: 3,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 1,
  },
  iconContainer: { marginRight: 8 },
  text: {
    fontFamily: font.semibold,
    letterSpacing: 0.1,
    textAlign: "center",
    flexShrink: 1,
  },
});

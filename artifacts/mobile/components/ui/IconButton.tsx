import React from "react";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { TapOnce } from "@/components/ui/TapOnce";
import { useColors } from "@/hooks/useColors";
import { MIN_TARGET, hitSlopFor, radius } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export interface IconButtonProps {
  icon: FeatherName;
  onPress: () => void;
  /** Plus and minus: every fast tap counts. */
  repeats?: boolean;
  /** Required: icon-only controls must say what they do ("Back", "Trip history"). */
  accessibilityLabel: string;
  accessibilityHint?: string;
  /**
   * `plain`: icon only, pressed tint. `tinted`: secondary (light green) disc.
   * `filled`: primary disc with white icon. `onPrimary`: translucent disc for
   * use on a primary-coloured header.
   */
  variant?: "plain" | "tinted" | "filled" | "onPrimary";
  /**
   * Visual diameter. Anything under MIN_TARGET (48) gets hitSlop so the touch
   * target is still 48dp. Default 48.
   */
  size?: number;
  iconSize?: number;
  /** Override the icon colour. */
  color?: string;
  disabled?: boolean;
  selected?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Round icon-only button with a guaranteed 48dp touch target, a pressed
 * state and a required accessibility label. Use for back arrows, close (x),
 * input clear buttons, password show/hide, steppers and toolbar icons.
 */
export function IconButton({
  icon,
  onPress,
  repeats = false,
  accessibilityLabel,
  accessibilityHint,
  variant = "plain",
  size = MIN_TARGET,
  iconSize,
  color,
  disabled = false,
  selected,
  style,
  testID,
}: IconButtonProps) {
  const colors = useColors();
  const bg =
    variant === "tinted"
      ? colors.secondary
      : variant === "filled"
        ? colors.primary
        : variant === "onPrimary"
          ? "rgba(255,255,255,0.16)"
          : "transparent";
  const pressedBg =
    variant === "filled"
      ? colors.primaryStrong
      : variant === "onPrimary"
        ? "rgba(255,255,255,0.28)"
        : variant === "tinted"
          ? colors.muted
          : colors.secondary;
  const fg =
    color ??
    (variant === "filled" || variant === "onPrimary"
      ? colors.primaryForeground
      : variant === "tinted"
        ? colors.primaryStrong
        : colors.foreground);
  const Press = repeats ? Pressable : TapOnce;
  return (
    <Press
      onPress={onPress}
      disabled={disabled}
      hitSlop={size < MIN_TARGET ? hitSlopFor(size) : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, selected }}
      testID={testID}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: radius.pill,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed && !disabled ? pressedBg : bg,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      <View pointerEvents="none">
        <Feather
          name={icon}
          size={iconSize ?? Math.round(Math.min(size, MIN_TARGET) * 0.5)}
          color={fg}
        />
      </View>
    </Press>
  );
}

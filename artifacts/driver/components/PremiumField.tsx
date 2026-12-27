import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { minTarget, radius, space, typography } from "@/constants/theme";

type Props = TextInputProps & {
  /** The box itself, to put the cursor in it. */
  ref?: React.Ref<TextInput>;
  icon: React.ComponentProps<typeof Feather>["name"];
  secure?: boolean;
  /**
   * Visible label above the field. A placeholder alone disappears once the
   * field is filled; the label keeps saying what the field is. Also used as
   * the spoken label unless `accessibilityLabel` is given.
   */
  label?: string;
  /** Helper or error line under the field. */
  hint?: string;
  /** Show `hint` as an error (red text, red edge). */
  invalid?: boolean;
  /** Style of the outer wrapper (label + field + hint). */
  containerStyle?: StyleProp<ViewStyle>;
};

/**
 * Text field with a leading icon, optional visible label and a show/hide
 * password toggle (48 dp, labelled). Grows with the system font size
 * (minHeight 56) instead of clipping.
 */
export function PremiumField({
  icon,
  secure,
  label,
  hint,
  invalid = false,
  containerStyle,
  style,
  accessibilityLabel,
  ...props
}: Props) {
  const colors = useColors();
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const edge = invalid ? colors.destructiveText : focused ? colors.accent : colors.borderStrong;
  return (
    <View style={[styles.wrap, containerStyle]}>
      {label ? (
        <Text
          style={[styles.label, { color: colors.foreground }]}
          accessibilityElementsHidden
          importantForAccessibility="no"
        >
          {label}
        </Text>
      ) : null}
      <View
        style={[
          styles.shell,
          { backgroundColor: colors.card, borderColor: edge, borderWidth: focused || invalid ? 2 : 1.5 },
        ]}
      >
        <Feather name={icon} size={19} color={colors.mutedForeground} />
        <TextInput
          {...props}
          accessibilityLabel={accessibilityLabel ?? label ?? props.placeholder}
          accessibilityHint={props.accessibilityHint ?? hint}
          secureTextEntry={secure && !visible}
          placeholderTextColor={colors.mutedForeground}
          onFocus={(e) => {
            setFocused(true);
            props.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            props.onBlur?.(e);
          }}
          style={[styles.input, { color: colors.foreground }, style]}
        />
        {secure && (
          <Pressable
            onPress={() => setVisible((value) => !value)}
            accessibilityRole="button"
            accessibilityLabel={visible ? "Hide password" : "Show password"}
            style={styles.eye}
          >
            <Feather name={visible ? "eye-off" : "eye"} size={20} color={colors.mutedForeground} />
          </Pressable>
        )}
      </View>
      {hint ? (
        <Text style={[styles.hint, { color: invalid ? colors.destructiveText : colors.mutedForeground }]}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  label: { ...typography.label },
  shell: {
    minHeight: 56,
    borderRadius: radius.md,
    paddingLeft: space.lg,
    paddingRight: space.xs,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  input: {
    flex: 1,
    minHeight: 52,
    paddingVertical: space.md,
    paddingRight: space.md,
    fontFamily: typography.body.fontFamily,
    fontSize: 16,
  },
  eye: {
    width: minTarget,
    height: minTarget,
    alignItems: "center",
    justifyContent: "center",
  },
  hint: { ...typography.caption },
});

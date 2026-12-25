import React, { useId, useState } from "react";
import {
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { IconButton } from "@/components/ui/IconButton";
import { MIN_TARGET, radius, spacing, type as typeScale } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export type FormFieldProps = TextInputProps & {
  /** The box itself, to put the cursor in it. */
  ref?: React.Ref<TextInput>;
  /** Visible label above the input. Strongly recommended (placeholders vanish). */
  label?: string;
  /** Leading icon (same as PremiumField's `icon`). */
  icon?: FeatherName;
  /** Password field with an accessible show/hide toggle. */
  secure?: boolean;
  /** Helper text under the field. */
  hint?: string;
  /** Error text under the field; also turns the outline red. */
  error?: string;
  /** Style for the outer wrapper (label + field + hint). */
  containerStyle?: StyleProp<ViewStyle>;
};

/**
 * Text input with a visible label, a 3:1 outline (`borderStrong`), a focus
 * colour, and an accessible show/hide-password IconButton.
 *
 * Drop-in compatible with PremiumField (`icon`, `secure`, all TextInput
 * props; `style` still styles the TextInput). It grows with the font size
 * (minHeight, not a fixed height). The label is linked for screen readers,
 * and `accessibilityLabel` defaults to the label (or the placeholder).
 */
export function FormField({
  label,
  icon,
  secure,
  hint,
  error,
  containerStyle,
  style,
  onFocus,
  onBlur,
  multiline,
  editable,
  ...props
}: FormFieldProps) {
  const colors = useColors();
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const id = useId().replace(/:/g, "");
  const labelId = `field-label-${id}`;
  const outline = error
    ? colors.destructive
    : focused
      ? colors.primary
      : colors.borderStrong;
  return (
    <View style={[styles.wrapper, containerStyle]}>
      {!!label && (
        <AppText variant="label" nativeID={labelId}>
          {label}
        </AppText>
      )}
      <View
        style={[
          styles.shell,
          {
            backgroundColor: editable === false ? colors.muted : colors.card,
            borderColor: outline,
            borderWidth: focused || error ? 2 : 1,
            alignItems: multiline ? "flex-start" : "center",
          },
        ]}
      >
        {icon && (
          <Feather
            name={icon}
            size={19}
            color={focused ? colors.primaryStrong : colors.mutedForeground}
            style={multiline ? styles.multilineIcon : undefined}
          />
        )}
        <TextInput
          accessibilityLabel={label ?? props.placeholder}
          accessibilityLabelledBy={label ? labelId : undefined}
          accessibilityHint={error ?? hint}
          {...props}
          multiline={multiline}
          editable={editable}
          secureTextEntry={secure ? !visible : props.secureTextEntry}
          placeholderTextColor={colors.mutedForeground}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[
            styles.input,
            // Single-line inputs get no lineHeight: on Android it offsets the
            // typed text from the placeholder/cursor (worst with secureTextEntry).
            multiline
              ? typeScale.body
              : { fontFamily: typeScale.body.fontFamily, fontSize: typeScale.body.fontSize },
            { color: colors.foreground },
            multiline && styles.multiline,
            style,
          ]}
        />
        {secure && (
          <IconButton
            icon={visible ? "eye-off" : "eye"}
            onPress={() => setVisible((value) => !value)}
            accessibilityLabel={visible ? "Hide password" : "Show password"}
            color={colors.mutedForeground}
            size={40}
            iconSize={19}
            style={styles.trailing}
          />
        )}
      </View>
      {!!error ? (
        <AppText variant="caption" tone="destructive" accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="caption" tone="muted">
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 6 },
  shell: {
    minHeight: 56,
    borderRadius: radius.md + 2,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    flexDirection: "row",
    gap: spacing.sm,
  },
  input: {
    flex: 1,
    minHeight: MIN_TARGET,
    paddingVertical: spacing.sm,
    paddingRight: spacing.xs,
  },
  multiline: { minHeight: 96, textAlignVertical: "top" },
  multilineIcon: { marginTop: 16 },
  trailing: { marginRight: -2 },
});

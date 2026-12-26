import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, TextInput } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { AppText } from "@/components/ui";
import { MIN_TARGET, radius, type } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { DRIVER_NOTE_MAX } from "@/lib/driver-note";

const LABEL = "How will the driver find you? (optional)";
/** Android opens no keyboard for a field that is still sliding in. */
const FOCUS_DELAY_MS = 400;

/**
 * The field for the note to the driver. The label is inside the box, so the
 * field takes little room above the price, and a tap on it is a tap in the field.
 */
export function DriverNoteField({
  value,
  onChangeText,
  onFocus,
  onBlur,
  opensKeyboard = false,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Put the cursor in it as soon as it is there. */
  opensKeyboard?: boolean;
}) {
  const colors = useColors();
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!opensKeyboard) return;
    const timer = setTimeout(() => input.current?.focus(), FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [opensKeyboard]);
  const startTyping = () => {
    // Closed with Back, the keyboard is gone but the cursor is still here, and asking for the cursor again opens nothing.
    if (input.current?.isFocused() && !KeyboardController.isVisible()) input.current.blur();
    input.current?.focus();
  };
  return (
    <Pressable
      accessible={false}
      focusable={false}
      onPress={startTyping}
      style={[
        styles.box,
        {
          backgroundColor: colors.background,
          borderColor: focused ? colors.primary : colors.borderStrong,
          borderWidth: focused ? 2 : 1,
        },
      ]}
    >
      {/* The field itself says it to a screen reader. */}
      <AppText variant="caption" tone="muted" importantForAccessibility="no" accessibilityElementsHidden>
        {LABEL}
      </AppText>
      <TextInput
        ref={input}
        value={value}
        onChangeText={(text) => onChangeText(text.replace(/\n/g, " "))}
        placeholder="Beside the blue sari-sari store"
        placeholderTextColor={colors.mutedForeground}
        maxLength={DRIVER_NOTE_MAX}
        multiline
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        accessibilityLabel={LABEL}
        onFocus={() => {
          setFocused(true);
          onFocus?.();
        }}
        onBlur={() => {
          setFocused(false);
          onBlur?.();
        }}
        style={[styles.input, { color: colors.foreground }]}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: MIN_TARGET, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 6 },
  input: { ...type.body, padding: 0, textAlignVertical: "top" },
});

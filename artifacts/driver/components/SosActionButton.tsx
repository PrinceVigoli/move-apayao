import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { SOS_ACTION_DISABLED_TEXT, SOS_ACTION_TONES, type SosActionTone } from "@/lib/sos-core";

interface SosActionButtonProps {
  title: string;
  /** solid: the one main action. outline: other actions. plain: leaving the screen. */
  tone: SosActionTone;
  icon?: React.ComponentProps<typeof Feather>["name"];
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  a11yHint?: string;
}

/**
 * A button on the SOS screen. That screen is light in every theme, so the
 * app's own Button (made for dark surfaces) cannot be read on it (D10).
 * Colours and their contrast: lib/sos-core SOS_ACTION_TONES.
 */
export function SosActionButton({
  title,
  tone,
  icon,
  onPress,
  loading = false,
  disabled = false,
  a11yHint,
}: SosActionButtonProps) {
  const look = SOS_ACTION_TONES[tone];
  const inactive = disabled || loading;
  const text = disabled ? SOS_ACTION_DISABLED_TEXT : look.text;
  const edge = disabled ? SOS_ACTION_DISABLED_TEXT : look.edge;
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync().catch(() => undefined);
        onPress();
      }}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={a11yHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: look.background ? (disabled ? "#FFFFFF" : look.background) : "transparent",
          borderColor: tone === "plain" || !edge ? "transparent" : edge,
        },
        pressed && styles.pressed,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={text} />
      ) : (
        <>
          {icon && <Feather name={icon} size={20} color={text} />}
          <Text style={[styles.title, { color: text }]}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    // minHeight: a long or enlarged label grows the button, never clips.
    minHeight: 56,
    borderRadius: 16,
    borderWidth: 2,
    paddingHorizontal: 18,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  pressed: { opacity: 0.8 },
  title: { fontFamily: "Inter_700Bold", fontSize: 18, textAlign: "center", flexShrink: 1 },
});

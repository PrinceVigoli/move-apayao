import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useColors } from "@/hooks/useColors";
import { radius, space, typography, withAlpha } from "@/constants/theme";
import { onlineSignShows } from "@/lib/home-layout";

interface OnlineButtonProps {
  /** "go": off, a bright call to action. "on": a calm "you're on" state. */
  kind: "go" | "on";
  title: string;
  subtitle?: string;
  /** The change is being sent. */
  busy: boolean;
  /** It cannot change now; the screen says why. */
  disabled: boolean;
  onPress: () => void;
  a11yLabel: string;
  /** Another button stands beside it: the second line runs on under the small switch. */
  besideButton?: boolean;
}

/** The big switch at the bottom of Home that starts and ends the driver's shift. */
export function OnlineButton({
  kind,
  title,
  subtitle,
  busy,
  disabled,
  onPress,
  a11yLabel,
  besideButton = false,
}: OnlineButtonProps) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const on = kind === "on";
  const textColor = on ? colors.foreground : colors.accentForeground;
  const name = (
    // Beside "Walk-up" a larger "Online" would break in two.
    <Text maxFontSizeMultiplier={1.2} style={[styles.title, besideButton && styles.titleInRow, { color: textColor }]}>
      {title}
    </Text>
  );
  const smallSwitch = (
    <View
      style={[
        styles.track,
        {
          backgroundColor: on ? colors.accent : withAlpha(colors.accentForeground, 0.22),
          alignItems: on ? "flex-end" : "flex-start",
        },
      ]}
    >
      <View style={[styles.knob, { backgroundColor: colors.accentForeground }]} />
    </View>
  );
  return (
    <Pressable
      onPress={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        onPress();
      }}
      disabled={disabled || busy}
      accessibilityRole="switch"
      accessibilityLabel={a11yLabel}
      accessibilityState={{ checked: on, disabled: disabled || busy, busy }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: on ? colors.secondary : colors.accent,
          borderColor: colors.accent,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
      ]}
    >
      {onlineSignShows({ besideButton, fontScale }) && (
        <View
          style={[
            styles.signal,
            { backgroundColor: on ? withAlpha(colors.accent, 0.18) : withAlpha(colors.accentForeground, 0.12) },
          ]}
        >
          {busy ? (
            <ActivityIndicator color={textColor} />
          ) : (
            <Feather name={on ? "radio" : "power"} size={22} color={on ? colors.accent : textColor} />
          )}
        </View>
      )}
      <View style={styles.textCol}>
        {besideButton ? (
          <View style={styles.titleRow}>
            {name}
            {smallSwitch}
          </View>
        ) : (
          name
        )}
        {subtitle ? (
          <Text style={[styles.subtitle, { color: on ? colors.secondaryForeground : textColor }]}>{subtitle}</Text>
        ) : null}
      </View>
      {!besideButton && smallSwitch}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 72,
    borderRadius: radius.xl,
    borderWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  signal: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  textCol: { flex: 1, gap: 2 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  title: { ...typography.h2 },
  titleInRow: { flex: 1 },
  subtitle: { ...typography.caption },
  track: { width: 52, height: 30, borderRadius: 15, padding: 3, justifyContent: "center" },
  knob: { width: 24, height: 24, borderRadius: 12 },
});

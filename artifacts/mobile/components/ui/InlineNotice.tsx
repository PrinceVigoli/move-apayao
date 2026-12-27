import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { TapOnce } from "@/components/ui/TapOnce";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export type NoticeTone = "info" | "success" | "warning" | "error";

const TONE = {
  info: { tone: "info", icon: "info" },
  success: { tone: "success", icon: "check-circle" },
  warning: { tone: "warning", icon: "alert-triangle" },
  error: { tone: "destructive", icon: "alert-circle" },
} as const;

export interface InlineNoticeProps {
  tone?: NoticeTone;
  /** Optional bold first line. */
  title?: string;
  /** The message. A string or custom text nodes. */
  children: React.ReactNode;
  /** Override the default icon for the tone. */
  icon?: FeatherName;
  /** Optional text action under the message (48dp target). */
  action?: { label: string; onPress: () => void; accessibilityLabel?: string };
  /**
   * Announce changes to screen readers. Default: "assertive" for `error`,
   * "polite" otherwise. Pass "none" for static explainer text.
   */
  live?: "polite" | "assertive" | "none";
  style?: StyleProp<ViewStyle>;
}

/**
 * Tinted banner (icon + text) for form errors, GPS warnings,
 * "booking closed" messages and sharing status. Colour is never the only
 * cue: each tone has its own icon, and every text/background pairing clears
 * 4.5:1.
 */
export function InlineNotice({
  tone = "info",
  title,
  children,
  icon,
  action,
  live,
  style,
}: InlineNoticeProps) {
  const colors = useColors();
  const cfg = TONE[tone];
  const palette = colors.tones[cfg.tone];
  const liveRegion = live ?? (tone === "error" ? "assertive" : "polite");
  return (
    <View
      style={[styles.box, { backgroundColor: palette.bg }, style]}
      accessibilityLiveRegion={liveRegion}
      // Or the texts are no children of the box on Android, and nothing reads them out.
      collapsable={false}
      accessibilityRole={tone === "error" ? "alert" : undefined}
    >
      <Feather name={icon ?? cfg.icon} size={20} color={palette.fg} style={styles.icon} />
      <View style={styles.text}>
        {!!title && (
          <AppText variant="label" style={{ color: palette.fg }}>
            {title}
          </AppText>
        )}
        {typeof children === "string" ? (
          <AppText variant="bodySm" style={{ color: palette.fg }}>
            {children}
          </AppText>
        ) : (
          children
        )}
        {action && (
          <TapOnce
            onPress={action.onPress}
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel}
            hitSlop={4}
            style={styles.action}
          >
            <AppText
              variant="label"
              style={{ color: palette.fg, textDecorationLine: "underline" }}
            >
              {action.label}
            </AppText>
          </TapOnce>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.sm + 2,
    borderRadius: radius.md,
    alignItems: "flex-start",
  },
  icon: { marginTop: 1 },
  text: { flex: 1, gap: 2 },
  action: { minHeight: MIN_TARGET - 8, justifyContent: "center", alignSelf: "flex-start" },
});

import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { minTarget, radius, space, typography, withAlpha } from "@/constants/theme";

export type NoticeTone = "error" | "warning" | "info" | "success";

interface NoticeProps {
  tone?: NoticeTone;
  /** The message. Plain, friendly, one or two sentences. */
  children: React.ReactNode;
  /** Optional bold first line. */
  title?: string;
  /** Override the tone's icon. */
  icon?: React.ComponentProps<typeof Feather>["name"];
  /** Shows a 48 dp close button when given. */
  onDismiss?: () => void;
  /**
   * Announce the notice when it appears. Defaults to true for errors
   * (accessibilityRole "alert"); pass false for a notice already on screen
   * when the page opens.
   */
  announce?: boolean;
  style?: StyleProp<ViewStyle>;
}

const ICONS: Record<NoticeTone, React.ComponentProps<typeof Feather>["name"]> = {
  error: "alert-circle",
  warning: "alert-triangle",
  info: "info",
  success: "check-circle",
};

/**
 * Inline callout for status the driver should notice but not act on
 * urgently: an error under a form, "you can't go offline yet", saved data
 * while offline. Text stays in readable colours (error text uses
 * destructiveText, never the red fill colour).
 */
export function Notice({
  tone = "info",
  children,
  title,
  icon,
  onDismiss,
  announce,
  style,
}: NoticeProps) {
  const colors = useColors();
  const accent =
    tone === "error"
      ? colors.destructiveText
      : tone === "warning"
        ? colors.warning
        : tone === "success"
          ? colors.success
          : colors.borderStrong;
  const iconColor = tone === "info" ? colors.foreground : accent;
  const textColor = tone === "error" ? colors.destructiveText : colors.foreground;
  const isAlert = announce ?? tone === "error";
  return (
    <View
      // Without it Android has the texts beside this view, and says nothing.
      collapsable={false}
      accessibilityRole={isAlert ? "alert" : undefined}
      accessibilityLiveRegion={isAlert ? "polite" : "none"}
      style={[
        styles.box,
        { borderColor: accent, backgroundColor: tone === "info" ? colors.muted : withAlpha(accent, 0.1) },
        style,
      ]}
    >
      <Feather name={icon ?? ICONS[tone]} size={18} color={iconColor} style={styles.icon} />
      <View style={styles.textCol}>
        {title ? <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text> : null}
        {typeof children === "string" || typeof children === "number" ? (
          <Text style={[styles.body, { color: textColor }]}>{children}</Text>
        ) : (
          children
        )}
      </View>
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          hitSlop={8}
          style={styles.close}
        >
          <Feather name="x" size={18} color={colors.mutedForeground} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  icon: { marginTop: 1 },
  textCol: { flex: 1, gap: 2 },
  title: { ...typography.label },
  body: { ...typography.bodySm },
  close: {
    minWidth: minTarget,
    minHeight: minTarget,
    marginVertical: -space.md,
    marginRight: -space.md,
    alignItems: "center",
    justifyContent: "center",
  },
});

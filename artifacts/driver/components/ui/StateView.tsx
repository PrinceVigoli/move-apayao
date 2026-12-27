import React from "react";
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { space, typography } from "@/constants/theme";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";

export type StateKind = "loading" | "empty" | "error" | "offline";

export interface StateAction {
  /** Use "Try again" for every retry. */
  title: string;
  onPress: () => void;
  variant?: "default" | "outline";
  loading?: boolean;
  disabled?: boolean;
}

interface StateViewProps {
  kind: StateKind;
  title: string;
  body?: string;
  /** Override the kind's icon. */
  icon?: React.ComponentProps<typeof Feather>["name"];
  action?: StateAction;
  /** A second, quieter action (ghost). */
  secondaryAction?: StateAction;
  /**
   * Rendered first, above the icon. Screens that must keep the SOS button
   * reachable in every state put `<SosButton />` here.
   */
  leading?: React.ReactNode;
  /**
   * An error or "No signal" is read out when it comes. Pass false for an error
   * on a page that asks again by itself: it would be read out at every try.
   */
  announce?: boolean;
  /** Fill the parent and centre vertically (whole-screen states). */
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
}

const ICONS: Record<Exclude<StateKind, "loading">, React.ComponentProps<typeof Feather>["name"]> = {
  empty: "inbox",
  error: "alert-circle",
  offline: "wifi-off",
};

/**
 * One look for loading, empty, error and offline states, on a whole screen
 * or inside a card. Errors are announced (accessibilityRole "alert"), a
 * loading state is a labelled spinner, and retries read "Try again".
 *
 *   <StateView kind="error" title="Couldn't load your trips."
 *     body="Check your signal and try again."
 *     action={{ title: "Try again", onPress: () => refetch() }} />
 */
export function StateView({
  kind,
  title,
  body,
  icon,
  action,
  secondaryAction,
  leading,
  announce = true,
  fill = false,
  style,
}: StateViewProps) {
  const colors = useColors();
  const isProblem = kind === "error" || kind === "offline";
  const isRead = isProblem && announce;
  return (
    <View
      style={[styles.wrap, fill && styles.fill, fill && { backgroundColor: colors.background }, style]}
    >
      {leading}
      <View
        style={styles.inner}
        // Without it Android has the texts beside this view, and says nothing.
        collapsable={false}
        accessible={kind === "loading"}
        accessibilityLabel={kind === "loading" ? title : undefined}
        accessibilityRole={isProblem ? "alert" : undefined}
        accessibilityLiveRegion={isRead ? "polite" : "none"}
      >
        {kind === "loading" ? (
          <ActivityIndicator size="large" color={colors.accent} />
        ) : (
          <Feather
            name={icon ?? ICONS[kind]}
            size={36}
            color={kind === "error" ? colors.destructiveText : colors.mutedForeground}
          />
        )}
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {title}
        </Text>
        {body ? <Text style={[styles.body, { color: colors.mutedForeground }]}>{body}</Text> : null}
      </View>
      {action ? (
        <Button
          title={action.title}
          variant={action.variant ?? "outline"}
          onPress={action.onPress}
          loading={action.loading}
          disabled={action.disabled}
          wrap
          style={styles.action}
        />
      ) : null}
      {secondaryAction ? (
        <Button
          title={secondaryAction.title}
          variant="ghost"
          onPress={secondaryAction.onPress}
          loading={secondaryAction.loading}
          disabled={secondaryAction.disabled}
          wrap
          style={styles.action}
        />
      ) : null}
    </View>
  );
}

/**
 * Placeholder rows while a list loads: card-shaped skeletons, hidden from
 * screen readers (pair it with an accessible "Loading…" label on the screen,
 * or use StateView kind "loading" for a labelled state).
 */
export function SkeletonList({ rows = 3, rowHeight = 72 }: { rows?: number; rowHeight?: number }) {
  return (
    <View
      style={styles.skeletons}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} style={{ height: rowHeight, width: "100%" }} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: "center",
    gap: space.lg,
    paddingVertical: space.xxxl,
    paddingHorizontal: space.xxl,
  },
  fill: { flex: 1, justifyContent: "center" },
  inner: { alignItems: "center", gap: space.sm, maxWidth: 420 },
  title: { ...typography.h3, textAlign: "center" },
  body: { ...typography.bodySm, textAlign: "center" },
  action: { alignSelf: "stretch", maxWidth: 420, width: "100%" },
  skeletons: { gap: space.md },
});

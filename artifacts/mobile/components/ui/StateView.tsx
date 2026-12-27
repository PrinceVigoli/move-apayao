import React from "react";
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { radius, spacing } from "@/constants/theme";

/** A Feather icon, or the e-jeep's own (Feather has no jeepney). */
type StateIcon = React.ComponentProps<typeof Feather>["name"] | "jeepney";

/**
 * Loading / empty / error states with one look across the app.
 *
 * - `LoadingState`: spinner + optional label; announced to screen readers.
 * - `EmptyState`: icon, title, body, optional action.
 * - `ErrorState`: plain message + Retry button bound to the screen's existing
 *   `refetch` (pass it as onRetry; this component never fetches by itself).
 *
 * `inline` renders without the card surface, for use inside another card.
 */

export function LoadingState({
  label,
  inline,
  style,
}: {
  /** Visible text under the spinner ("Loading departures…"). */
  label?: string;
  inline?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  return (
    <View
      style={[styles.center, !inline && styles.block, style]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? "Loading"}
      accessibilityLiveRegion="polite"
    >
      <ActivityIndicator size="large" color={colors.primary} />
      {!!label && (
        <AppText variant="bodySm" tone="muted" center>
          {label}
        </AppText>
      )}
    </View>
  );
}

function StateCard({
  icon,
  iconTone,
  title,
  body,
  children,
  inline,
  style,
  live,
}: {
  icon: StateIcon;
  iconTone: "brand" | "destructive";
  title: string;
  body?: string;
  children?: React.ReactNode;
  inline?: boolean;
  style?: StyleProp<ViewStyle>;
  live?: boolean;
}) {
  const colors = useColors();
  const tone = colors.tones[iconTone];
  return (
    <View
      style={[
        styles.card,
        !inline && {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderWidth: StyleSheet.hairlineWidth,
        },
        style,
      ]}
    >
      <View style={[styles.iconWrap, { backgroundColor: tone.bg }]}>
        {icon === "jeepney" ? (
          <MaterialCommunityIcons name={icon} size={28} color={tone.fg} />
        ) : (
          <Feather name={icon} size={26} color={tone.fg} />
        )}
      </View>
      {/* Not the button: it turns with each try to load again. */}
      <View style={styles.words} accessibilityLiveRegion={live ? "polite" : undefined} collapsable={false}>
        <AppText variant="subtitle" center accessibilityRole="header">
          {title}
        </AppText>
        {!!body && (
          <AppText variant="bodySm" tone="muted" center>
            {body}
          </AppText>
        )}
      </View>
      {children}
    </View>
  );
}

export function EmptyState({
  icon = "inbox",
  title,
  body,
  action,
  inline,
  style,
}: {
  icon?: StateIcon;
  title: string;
  body?: string;
  /** Optional next step ("Reserve a place"). */
  action?: { label: string; onPress: () => void; variant?: "default" | "outline" };
  inline?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <StateCard icon={icon} iconTone="brand" title={title} body={body} inline={inline} style={style}>
      {action && (
        <Button
          title={action.label}
          variant={action.variant ?? "outline"}
          onPress={action.onPress}
          style={styles.action}
        />
      )}
    </StateCard>
  );
}

export function ErrorState({
  title = "Something went wrong",
  message = "Check your connection and try again.",
  onRetry,
  retryLabel = "Try again",
  retrying,
  icon = "wifi-off",
  inline,
  style,
}: {
  title?: string;
  message?: string;
  /** The screen's existing refetch. Omit to hide the button. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Shows a spinner in the button (e.g. query.isRefetching). */
  retrying?: boolean;
  icon?: StateIcon;
  inline?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <StateCard
      icon={icon}
      iconTone="destructive"
      title={title}
      body={message}
      inline={inline}
      style={style}
      live
    >
      {onRetry && (
        <Button
          title={retryLabel}
          variant="outline"
          onPress={onRetry}
          loading={retrying}
          style={styles.action}
        />
      )}
    </StateCard>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center", gap: spacing.sm },
  block: { paddingVertical: spacing.xxl },
  card: {
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.xl,
    borderRadius: radius.lg,
  },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xxs,
  },
  words: { alignItems: "center", gap: spacing.xs },
  action: { alignSelf: "stretch", marginTop: spacing.xs },
});

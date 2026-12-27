import React from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { space, typography } from "@/constants/theme";
import { driverTabBarHeight } from "@/lib/tab-bar";

/**
 * Bottom padding that clears the floating tab bar plus the SOS overlay slot
 * above it, for tab screens' scroll content.
 */
export function useTabScreenBottomPadding(): number {
  const insets = useSafeAreaInsets();
  return driverTabBarHeight(insets.bottom, Platform.OS === "web") + 88;
}

interface TabScreenProps {
  children: React.ReactNode;
  /** Pull to refresh (tint it with colors.accent). */
  refreshControl?: React.ReactElement<RefreshControlProps>;
  /** Extra styles for the scroll content (keeps the token paddings unless overridden). */
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** Render children in a plain View instead of a ScrollView (e.g. a FlatList screen). */
  scroll?: boolean;
}

/**
 * Scaffold for a tab screen: background colour, top inset + 16, screenX side
 * padding, and bottom padding that clears the tab bar and the SOS slot.
 * The Home tab keeps its own paddings (its location chip offsets depend on
 * them).
 */
export function TabScreen({ children, refreshControl, contentContainerStyle, scroll = true }: TabScreenProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bottom = useTabScreenBottomPadding();
  const padding: ViewStyle = {
    paddingTop: (scroll ? 0 : insets.top) + space.lg,
    paddingHorizontal: space.screenX,
    paddingBottom: bottom,
  };
  if (!scroll) {
    return (
      <View style={[styles.page, { backgroundColor: colors.background }, padding, contentContainerStyle]}>
        {children}
      </View>
    );
  }
  return (
    // The page begins below the phone's clock, so nothing scrolls through it.
    <View style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top }]}>
      <ScrollView
        style={styles.page}
        contentContainerStyle={[padding, contentContainerStyle]}
        refreshControl={refreshControl}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </View>
  );
}

interface PageTitleProps {
  title: string;
  /** Small uppercase line above the title. */
  eyebrow?: string;
  subtitle?: string;
  /** A control on the right of the title (e.g. Export), at least 48 dp. */
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** The title block at the top of a tab screen; the title is the screen's header. */
export function PageTitle({ title, eyebrow, subtitle, right, style }: PageTitleProps) {
  const colors = useColors();
  return (
    <View style={[styles.titleRow, style]}>
      <View style={styles.titleCol}>
        {eyebrow ? (
          <Text style={[styles.eyebrow, { color: colors.primaryText }]}>{eyebrow}</Text>
        ) : null}
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>{subtitle}</Text>
        ) : null}
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

/**
 * A section heading inside a screen (marked as a header for screen readers).
 * - group (default): quiet uppercase label over a group of settings rows.
 * - section: a content section ("By day", "Daily runs"), `typography.section`.
 */
export function SectionTitle({
  title,
  variant = "group",
  style,
}: {
  title: string;
  variant?: "group" | "section";
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const isSection = variant === "section";
  return (
    <View style={[styles.section, style]}>
      <Text
        accessibilityRole="header"
        style={[
          isSection ? styles.sectionHeading : styles.sectionText,
          { color: isSection ? colors.foreground : colors.mutedForeground },
        ]}
      >
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.md,
    marginBottom: space.xl,
  },
  titleCol: { flex: 1, gap: space.xs },
  eyebrow: { ...typography.overline },
  title: { ...typography.title },
  subtitle: { ...typography.bodySm },
  // May shrink so a wide control (Export at a large font size) wraps its own
  // label instead of squeezing the title to a word per line.
  right: { flexShrink: 1, maxWidth: "45%" },
  section: { marginTop: space.xxl, marginBottom: space.sm },
  sectionText: { ...typography.overline },
  sectionHeading: { ...typography.section },
});

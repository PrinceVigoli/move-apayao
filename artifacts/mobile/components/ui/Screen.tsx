import React from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { GUTTER, TAB_BAR_CLEARANCE, spacing } from "@/constants/theme";

export interface ScreenProps {
  children: React.ReactNode;
  /** A long form's main button: always in view under the scrolling content, clear of the phone's own bar. */
  footer?: React.ReactNode;
  /** Scrollable content (default) or a fixed View (maps, chat). */
  scroll?: boolean;
  /**
   * The screen sits under the absolutely-positioned tab bar: pad the bottom
   * by insets.bottom + TAB_BAR_CLEARANCE so the last item is reachable.
   */
  tabBar?: boolean;
  /** Pad the top by the status-bar inset. Default true. */
  safeTop?: boolean;
  /** Vertical gap between direct children. Default spacing.lg (20). */
  gap?: number;
  /** Horizontal padding. Default GUTTER (20). */
  gutter?: number;
  /**
   * Pull-to-refresh: pass both, from usePullToRefresh() so the spinner shows
   * only for a user pull (never bind this to `isRefetching` on a polled
   * query). `onRefresh` should call existing refetch()es.
   */
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Extra styles for the scroll content / inner view. */
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** Passed through to the ScrollView (keyboardShouldPersistTaps, etc.). */
  scrollViewProps?: Omit<ScrollViewProps, "contentContainerStyle" | "refreshControl">;
  style?: StyleProp<ViewStyle>;
}

/**
 * Page wrapper: app background, safe-area top padding, the standard 20dp
 * gutter, consistent vertical rhythm, optional pull-to-refresh and tab-bar
 * clearance. Replaces the hand-rolled `paddingTop: insets.top + 6/8/12/16`
 * and `paddingBottom: insets.bottom + 90/110/120` in each screen.
 */
export function Screen({
  children,
  footer,
  scroll = true,
  tabBar,
  safeTop = true,
  gap = spacing.lg,
  gutter = GUTTER,
  refreshing,
  onRefresh,
  contentContainerStyle,
  scrollViewProps,
  style,
}: ScreenProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const top = safeTop ? insets.top : 0;
  const padding: ViewStyle = {
    paddingHorizontal: gutter,
    paddingTop: (scroll ? 0 : top) + spacing.sm,
    paddingBottom: footer ? spacing.lg : insets.bottom + (tabBar ? TAB_BAR_CLEARANCE : spacing.xl),
    gap,
  };

  if (!scroll) {
    return (
      <View
        style={[styles.flex, { backgroundColor: colors.background }, padding, style, contentContainerStyle]}
      >
        {children}
      </View>
    );
  }

  return (
    // The page begins below the phone's clock, so nothing scrolls through it.
    <View style={[styles.flex, { backgroundColor: colors.background, paddingTop: top }, style]}>
      <ScrollView
        {...scrollViewProps}
        style={styles.flex}
        contentContainerStyle={[padding, contentContainerStyle]}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={!!refreshing}
              onRefresh={onRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          ) : undefined
        }
      >
        {children}
      </ScrollView>
      {footer ? (
        <View
          style={[
            styles.footer,
            { borderTopColor: colors.border, paddingHorizontal: gutter, paddingBottom: insets.bottom + spacing.sm },
          ]}
        >
          {footer}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm, gap: spacing.xs },
});

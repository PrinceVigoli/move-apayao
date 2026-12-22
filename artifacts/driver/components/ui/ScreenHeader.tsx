import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { minTarget, space, typography } from "@/constants/theme";

interface ScreenHeaderProps {
  title: string;
  /** Back action. Omit to hide the back button (the title stays centred). */
  onBack?: () => void;
  /** Spoken label of the back button. Defaults to "Back". */
  backLabel?: string;
  /** Up to one 48 dp control on the right (e.g. an export or help button). */
  right?: React.ReactNode;
  /** Add the top safe-area inset (default true). Pass false inside a padded page. */
  insetTop?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Header for pushed (non-tab) screens: a 48 dp back button, a centred title
 * marked as the screen's header, and an optional right slot.
 *
 * Not for navigate or chat: their headers carry the SOS and call controls
 * and keep their own layout.
 */
export function ScreenHeader({
  title,
  onBack,
  backLabel = "Back",
  right,
  insetTop = true,
  style,
}: ScreenHeaderProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.row,
        { paddingTop: (insetTop ? insets.top : 0) + space.xs, borderBottomColor: colors.border },
        style,
      ]}
    >
      <View style={styles.side}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={backLabel}
            style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: colors.muted }]}
          >
            <Feather name="arrow-left" size={24} color={colors.foreground} />
          </Pressable>
        ) : null}
      </View>
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.foreground }]}
        numberOfLines={2}
      >
        {title}
      </Text>
      <View style={[styles.side, styles.sideRight]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.sm,
    paddingBottom: space.xs,
    minHeight: minTarget + space.sm,
  },
  side: { width: minTarget, minHeight: minTarget, justifyContent: "center" },
  sideRight: { alignItems: "flex-end" },
  iconBtn: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.h3, flex: 1, textAlign: "center", paddingHorizontal: space.xs },
});

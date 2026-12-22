import React from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { radius, space, typography } from "@/constants/theme";

interface BottomSheetProps {
  visible: boolean;
  /** Android back button / iOS swipe. Required: every sheet must be closable. */
  onRequestClose: () => void;
  /** Sheet title (role header). Omit only when the content brings its own. */
  title?: string;
  subtitle?: string;
  children: React.ReactNode;
  /**
   * Tapping the dimmed area calls this. Leave unset to keep the area inert
   * (sheets that must not close by accident, or that never closed this way).
   */
  onScrimPress?: () => void;
  /** Wrap the body in a ScrollView (long or keyboard-bearing sheets). Default true. */
  scroll?: boolean;
  /** Lift the sheet above the keyboard on iOS (sheets with a text field). */
  keyboardAvoiding?: boolean;
  /** "slide" (default) or "fade", as the sheet used before. */
  animationType?: "slide" | "fade";
  /** Gap between body children. Default 12. */
  gap?: number;
  contentStyle?: StyleProp<ViewStyle>;
}

/**
 * The shell every bottom sheet uses: shared scrim, top corners radius.xl, a
 * grabber, a header title, and bottom padding of insets.bottom + 16 so the
 * last button never sits under Android's gesture or navigation bar
 * (edgeToEdge). The sheet is modal for screen readers.
 *
 * Behaviour stays with the caller: what closes it, what each button does.
 */
export function BottomSheet({
  visible,
  onRequestClose,
  title,
  subtitle,
  children,
  onScrimPress,
  scroll = true,
  keyboardAvoiding = false,
  animationType = "slide",
  gap = space.md,
  contentStyle,
}: BottomSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const header = (
    <>
      <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />
      {title ? (
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {title}
        </Text>
      ) : null}
      {subtitle ? (
        <Text
          style={[
            styles.subtitle,
            { color: colors.mutedForeground, marginTop: gap >= space.sm ? -space.xs : 2 },
          ]}
        >
          {subtitle}
        </Text>
      ) : null}
    </>
  );

  const body = scroll ? (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[{ gap }, contentStyle]}
      showsVerticalScrollIndicator={false}
    >
      {header}
      {children}
    </ScrollView>
  ) : (
    <View style={[{ gap }, contentStyle]}>
      {header}
      {children}
    </View>
  );

  const sheet = (
    <View style={[styles.backdrop, { backgroundColor: colors.scrim }]}>
      {onScrimPress ? (
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onScrimPress}
          accessibilityElementsHidden
          importantForAccessibility="no"
        />
      ) : null}
      <View
        accessibilityViewIsModal
        style={[
          styles.sheet,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            paddingBottom: insets.bottom + space.lg,
          },
        ]}
      >
        {body}
      </View>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType={animationType} onRequestClose={onRequestClose}>
      {keyboardAvoiding ? (
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          {sheet}
        </KeyboardAvoidingView>
      ) : (
        sheet
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    maxHeight: "92%",
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
  },
  grabber: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: space.sm,
  },
  title: { ...typography.h2 },
  subtitle: { ...typography.bodySm },
});

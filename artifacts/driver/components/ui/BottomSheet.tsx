import React from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useModalInsets } from "@/hooks/useModalInsets";
import { useShowEnd } from "@/hooks/useShowEnd";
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
   * The buttons of a sheet that can be longer than the phone: always in view
   * under the part that scrolls. In a sheet that always fits they stay in `children`.
   */
  footer?: React.ReactNode;
  /** Turns true when a field appears at the end of the content: it moves into view. */
  showEnd?: boolean;
  /**
   * Tapping the dimmed area calls this. Leave unset to keep the area inert
   * (sheets that must not close by accident, or that never closed this way).
   */
  onScrimPress?: () => void;
  /** Wrap the body in a ScrollView (long or keyboard-bearing sheets). Default true. */
  scroll?: boolean;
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
 * (edgeToEdge). The sheet is modal for screen readers. It goes up above the
 * keyboard: Android draws the app behind it, so the sheet itself makes room.
 *
 * Behaviour stays with the caller: what closes it, what each button does.
 */
export function BottomSheet({
  visible,
  onRequestClose,
  title,
  subtitle,
  children,
  footer,
  showEnd = false,
  onScrimPress,
  scroll = true,
  animationType = "slide",
  gap = space.md,
  contentStyle,
}: BottomSheetProps) {
  const colors = useColors();
  const insets = useModalInsets();
  const end = useShowEnd(showEnd);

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
      {...end}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[{ gap }, footer ? styles.aboveFooter : null, contentStyle]}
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
        {footer ? (
          <View style={[styles.footer, { borderTopColor: colors.border, gap: gap || space.md }]}>{footer}</View>
        ) : null}
      </View>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType={animationType} onRequestClose={onRequestClose}>
      {/* The keyboard's height has the phone's bar in it, and the sheet keeps clear of that bar already. */}
      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={-insets.bottom}>
        {sheet}
      </KeyboardAvoidingView>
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
  aboveFooter: { paddingBottom: space.md },
  footer: {
    borderTopWidth: 1,
    marginHorizontal: -space.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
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

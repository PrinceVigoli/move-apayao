import React from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useModalInsets } from "@/hooks/useModalInsets";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { radius, spacing } from "@/constants/theme";

export interface BottomSheetProps {
  children: React.ReactNode;
  /**
   * The buttons of a sheet that can be longer than the phone: always in view
   * under `children` (a ScrollView then). In a sheet that always fits they
   * stay in `children`.
   */
  footer?: React.ReactNode;
  /**
   * Called when the scrim behind the sheet is tapped. Pass the SAME close
   * handler the Modal already uses for onRequestClose. Omit to make the scrim
   * inert (non-dismissable sheets).
   */
  onBackdropPress?: () => void;
  /** Optional heading rendered above the children (announced as a header). */
  title?: string;
  /** Optional line under the title. */
  subtitle?: string;
  /** Show the drag handle. Default true. */
  handle?: boolean;
  /** Max height of the sheet. Default "90%". */
  maxHeight?: ViewStyle["maxHeight"];
  style?: StyleProp<ViewStyle>;
}

/**
 * Visual shell for a bottom sheet: scrim, rounded top, drag handle and safe
 * area padding. It is PRESENTATION ONLY — it does not own visibility. Put it
 * inside the screen's existing `<Modal transparent animationType="slide">`
 * (and KeyboardAvoidingView if there is one), keep the Modal's props as they
 * are, and pass the Modal's close handler as `onBackdropPress`:
 *
 *   <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
 *     <BottomSheet onBackdropPress={close} title="Cancel this ride?">
 *       <ScrollView>…</ScrollView>
 *     </BottomSheet>
 *   </Modal>
 *
 * The scrim is hidden from screen readers (the sheet's own buttons close
 * it) and the sheet is marked accessibilityViewIsModal.
 */
export function BottomSheet({
  children,
  footer,
  onBackdropPress,
  title,
  subtitle,
  handle = true,
  maxHeight = "90%",
  style,
}: BottomSheetProps) {
  const colors = useColors();
  const insets = useModalInsets();
  return (
    <View style={[styles.overlay, { backgroundColor: colors.scrim }]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onBackdropPress}
        disabled={!onBackdropPress}
        importantForAccessibility="no"
        accessibilityElementsHidden
      />
      <View
        accessibilityViewIsModal
        style={[
          styles.sheet,
          {
            backgroundColor: colors.card,
            maxHeight,
            paddingBottom: insets.bottom + spacing.md,
          },
          style,
        ]}
      >
        {handle && (
          <View
            style={[styles.handle, { backgroundColor: colors.borderStrong }]}
            importantForAccessibility="no"
            accessibilityElementsHidden
          />
        )}
        {(title || subtitle) && (
          <View style={styles.header}>
            {!!title && (
              <AppText variant="headline" accessibilityRole="header">
                {title}
              </AppText>
            )}
            {!!subtitle && (
              <AppText variant="bodySm" tone="muted">
                {subtitle}
              </AppText>
            )}
          </View>
        )}
        {children}
        {footer ? <View style={[styles.footer, { borderTopColor: colors.border }]}>{footer}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  handle: {
    alignSelf: "center",
    width: 40,
    height: 5,
    borderRadius: radius.pill,
    marginBottom: spacing.sm,
    opacity: 0.6,
  },
  header: { gap: spacing.xxs, marginBottom: spacing.md },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginHorizontal: -spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
});

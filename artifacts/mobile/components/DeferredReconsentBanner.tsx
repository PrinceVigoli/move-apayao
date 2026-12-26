import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";

/**
 * Non-blocking notice while re-consent waits for an active ride to end
 * (resolvePassengerGate deferral). It floats over the top of the screen,
 * below the no-signal bar when that shows, and never takes touches, so live
 * tracking stays usable.
 */
export function DeferredReconsentBanner({
  rideActive,
  offlineBannerHeight,
}: {
  /** True: a ride is active. False: not known yet, so the copy stays neutral. */
  rideActive: boolean;
  /** The no-signal bar's height, 0 while it is hidden. */
  offlineBannerHeight: number;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const text = rideActive
    ? "We've updated our terms and privacy notice. You can review them after your ride."
    : "We've updated our terms and privacy notice. Please review them when you're free.";
  return (
    <View pointerEvents="none" style={[styles.overlay, { top: insets.top + offlineBannerHeight }]}>
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        collapsable={false}
        style={[styles.bar, { backgroundColor: colors.secondary, borderColor: colors.border }]}
      >
        <Text style={[styles.text, { color: colors.foreground }]}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 0, right: 0, zIndex: 999, elevation: 999 },
  bar: { paddingVertical: 6, paddingHorizontal: 16, borderBottomWidth: 1, alignItems: "center" },
  text: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 18, textAlign: "center" },
});

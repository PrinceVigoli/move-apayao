import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import type { DriverGate } from "@/lib/driver-gates";

/**
 * Banner copy for a deferred gate. `work`: deferred by known active work.
 * `unknown`: active work is not known yet, so the copy must not mention a
 * trip or run. Later gates add a line.
 */
const DEFERRED_COPY: Partial<Record<DriverGate, { work: string; unknown: string }>> = {
  reconsent: {
    work: "We've updated our terms and privacy notice. You can review them when this trip or run ends.",
    unknown: "We've updated our terms and privacy notice. Please review them when you're free.",
  },
  municipality: {
    work: "Choose your municipality when this trip or run ends.",
    unknown: "Please choose your municipality when you're free.",
  },
};

/**
 * Non-blocking notice for a gate deferred by active work (review B1). It
 * floats over the top of the screen, below the offline banner when that
 * shows, and never takes touches, so the trip, run and SOS controls stay
 * usable.
 */
export function DeferredGateBanner({
  gate,
  workUnknown,
  belowOfflineBanner,
}: {
  gate: DriverGate;
  workUnknown: boolean;
  belowOfflineBanner: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const copy = DEFERRED_COPY[gate];
  const text = copy ? (workUnknown ? copy.unknown : copy.work) : undefined;
  if (!text) return null;
  return (
    <View pointerEvents="none" style={[styles.overlay, { top: insets.top + (belowOfflineBanner ? 30 : 0) }]}>
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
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
  text: { fontFamily: "Inter_500Medium", fontSize: 12, textAlign: "center" },
});

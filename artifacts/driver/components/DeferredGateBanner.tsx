import React, { useEffect, useLayoutEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { typography } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { OFFLINE_BANNER_HEIGHT, topBanners } from "@/lib/home-layout";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { workVariantFor } from "@/lib/driver-mode";
import type { DriverGate } from "@/lib/driver-gates";
import { LOCATION_DEFERRED_UNKNOWN, locationDeferredWorkCopy } from "@/lib/location-gate";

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
 * shows, and never takes touches, so the header controls of the trip, run,
 * navigation and chat screens (back, recenter, the maneuver card) stay
 * usable. The location gate's "Open settings" action is a separate chip
 * placed by each screen away from its controls (LocationSettingsChip, I1).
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
  const location = {
    work: locationDeferredWorkCopy(workVariantFor(useDriverGate().mode, APP_VARIANT)),
    unknown: LOCATION_DEFERRED_UNKNOWN,
  };
  const copy = gate === "location" ? location : DEFERRED_COPY[gate];
  const text = copy ? (workUnknown ? copy.unknown : copy.work) : undefined;
  // Location lost mid-trip must be heard, not only seen. Android reads the
  // live region below; iOS has none, so announce there (no double reading).
  const announce = gate === "location" && Platform.OS !== "android" ? text : undefined;
  useEffect(() => {
    if (announce) AccessibilityInfo.announceForAccessibility(announce);
  }, [announce]);
  const hidden = !text;
  // Layout effect: it runs before the new bar reports its height, never after.
  useLayoutEffect(() => {
    if (hidden) topBanners.set("gate", 0);
    return () => topBanners.set("gate", 0);
  }, [hidden]);
  if (hidden) return null;
  return (
    <View pointerEvents="none" style={[styles.overlay, { top: insets.top + (belowOfflineBanner ? OFFLINE_BANNER_HEIGHT : 0) }]}>
      <View
        onLayout={(e) => topBanners.set("gate", e.nativeEvent.layout.height)}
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
  text: { ...typography.caption, textAlign: "center" },
});

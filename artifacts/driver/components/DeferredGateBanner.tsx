import React, { useEffect, useRef } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import type { DriverGate } from "@/lib/driver-gates";
import { LOCATION_DEFERRED_UNKNOWN, LOCATION_DEFERRED_WORK } from "@/lib/location-gate";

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
  location: { work: LOCATION_DEFERRED_WORK, unknown: LOCATION_DEFERRED_UNKNOWN },
};

/**
 * Non-blocking notice for a gate deferred by active work (review B1). It
 * floats over the top of the screen, below the offline banner when that
 * shows, so the trip, run and SOS controls stay usable. It takes no touches,
 * except that a banner with `onOpenSettings` (the location gate, review B2)
 * is one 44 pt button that opens the location settings; the rest of the
 * screen stays touchable around it.
 */
export function DeferredGateBanner({
  gate,
  workUnknown,
  belowOfflineBanner,
  onOpenSettings,
}: {
  gate: DriverGate;
  workUnknown: boolean;
  belowOfflineBanner: boolean;
  onOpenSettings?: () => Promise<void>;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // Single flight (rule 7).
  const opening = useRef(false);
  const copy = DEFERRED_COPY[gate];
  const text = copy ? (workUnknown ? copy.unknown : copy.work) : undefined;
  // Location lost mid-trip must be heard, not only seen (live regions are
  // Android only).
  const announce = gate === "location" ? text : undefined;
  useEffect(() => {
    if (announce) AccessibilityInfo.announceForAccessibility(announce);
  }, [announce]);
  if (!text) return null;
  const top = insets.top + (belowOfflineBanner ? 30 : 0);
  const barStyle = [styles.bar, { backgroundColor: colors.secondary, borderColor: colors.border }];

  if (onOpenSettings) {
    const open = () => {
      if (opening.current) return;
      opening.current = true;
      onOpenSettings()
        .catch(() => undefined)
        .finally(() => {
          opening.current = false;
        });
    };
    return (
      <View pointerEvents="box-none" style={[styles.overlay, { top }]}>
        <Pressable
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`${text}. Open settings`}
          accessibilityHint="Opens your location settings"
          accessibilityLiveRegion="polite"
          style={({ pressed }) => [barStyle, styles.actionBar, pressed && { opacity: 0.7 }]}
        >
          <Text style={[styles.text, { color: colors.foreground }]}>
            {text}{" "}
            <Text style={[styles.action, { color: colors.foreground }]}>Open settings</Text>
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View pointerEvents="none" style={[styles.overlay, { top }]}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={barStyle}>
        <Text style={[styles.text, { color: colors.foreground }]}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 0, right: 0, zIndex: 999, elevation: 999 },
  bar: { paddingVertical: 6, paddingHorizontal: 16, borderBottomWidth: 1, alignItems: "center" },
  actionBar: { minHeight: 44, justifyContent: "center" },
  text: { fontFamily: "Inter_500Medium", fontSize: 12, textAlign: "center" },
  action: { fontFamily: "Inter_700Bold", textDecorationLine: "underline" },
});

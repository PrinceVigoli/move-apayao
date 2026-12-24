import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useIsOffline } from "@/lib/network";
import { NO_SIGNAL_BANNER, SIGNAL_BACK_BANNER } from "@/lib/offline-errors";
import { typography } from "@/constants/theme";

export type OfflineBannerStatus = "offline" | "back-online" | "hidden";

const BACK_ONLINE_MS = 2000;

/**
 * "offline" while the device has no connection; "back-online" for 2 seconds
 * after it returns; otherwise "hidden".
 */
export function useOfflineBannerStatus(): OfflineBannerStatus {
  const offline = useIsOffline();
  const [showBackOnline, setShowBackOnline] = useState(false);
  const wasOffline = useRef(false);

  useEffect(() => {
    if (offline) {
      wasOffline.current = true;
      setShowBackOnline(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setShowBackOnline(true);
    const timer = setTimeout(() => setShowBackOnline(false), BACK_ONLINE_MS);
    return () => clearTimeout(timer);
  }, [offline]);

  if (offline) return "offline";
  return showBackOnline ? "back-online" : "hidden";
}

/**
 * Slim bar overlaid at the top of signed-in screens, below the status bar
 * (offset by the real top inset). It floats over content and does not change
 * any screen's layout.
 */
export function OfflineBanner({ status }: { status: OfflineBannerStatus }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (status === "hidden") return null;

  const isOffline = status === "offline";
  const background = isOffline ? colors.warning : colors.success;
  const foreground = isOffline ? colors.warningForeground : colors.successForeground;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.overlay, { top: insets.top }]}
    >
      <View
        pointerEvents="none"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.bar, { backgroundColor: background }]}
      >
        <Text style={[styles.text, { color: foreground }]}>
          {isOffline ? NO_SIGNAL_BANNER : SIGNAL_BACK_BANNER}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 1000,
    elevation: 1000,
  },
  bar: {
    paddingVertical: 6,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  // caption is 13/18: with the 6 dp padding the bar stays 30 dp tall, which
  // DeferredGateBanner uses to sit below it.
  text: { ...typography.caption, textAlign: "center" },
});

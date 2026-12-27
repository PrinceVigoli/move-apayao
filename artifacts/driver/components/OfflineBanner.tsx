import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useIsOffline } from "@/lib/network";
import { NO_SIGNAL_BANNER, SIGNAL_BACK_BANNER } from "@/lib/offline-errors";
import { topBanners } from "@/lib/home-layout";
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
 * Slim bar at the top of signed-in screens, below the status bar (offset by
 * the real top inset). It is drawn over them, and they start below it
 * (lib/home-layout.ts topBanners).
 */
export function OfflineBanner({ status }: { status: OfflineBannerStatus }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const hidden = status === "hidden";
  // Layout effect: it runs before the new bar reports its height, never after.
  useLayoutEffect(() => {
    if (hidden) topBanners.set("signal", 0);
    return () => topBanners.set("signal", 0);
  }, [hidden]);
  if (hidden) return null;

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
        onLayout={(e) => topBanners.set("signal", e.nativeEvent.layout.height)}
        collapsable={false}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.bar, { backgroundColor: background }]}
      >
        {/* With both bars there, larger text leaves a small phone no room for its page. */}
        <Text maxFontSizeMultiplier={1.3} style={[styles.text, { color: foreground }]}>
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
  text: { ...typography.caption, textAlign: "center" },
});

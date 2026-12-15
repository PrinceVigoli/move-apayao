import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useIsOffline } from "@/lib/network";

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
 * Slim bar for the top of signed-in screens. It sits below the status bar, so
 * it pads for the top safe-area inset itself.
 */
export function OfflineBanner({ status }: { status: OfflineBannerStatus }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (status === "hidden") return null;

  const isOffline = status === "offline";
  const background = isOffline ? colors.warning : colors.success;
  const foreground = isOffline ? colors.accentForeground : colors.successForeground;

  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.bar, { backgroundColor: background, paddingTop: insets.top + 6 }]}
    >
      <Text style={[styles.text, { color: foreground }]}>
        {isOffline ? "You're offline. Showing saved information." : "Back online"}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingBottom: 6,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  text: {
    fontFamily: "Inter_500Medium",
    fontSize: 13,
  },
});

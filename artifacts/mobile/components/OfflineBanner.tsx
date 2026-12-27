import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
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
 * Slim bar overlaid at the top of signed-in screens, below the status bar
 * (offset by the real top inset). It reports its real height, so the caller
 * can start the screens and maps below it; it is taller with large text.
 */
export function OfflineBanner({
  status,
  onHeight,
}: {
  status: OfflineBannerStatus;
  onHeight?: (height: number) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (status === "hidden") return null;

  const isOffline = status === "offline";
  const background = isOffline ? colors.warning : colors.success;
  const foreground = isOffline ? colors.accentForeground : colors.successForeground;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.overlay, { top: insets.top }]}
    >
      <View
        pointerEvents="none"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        collapsable={false}
        onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
        style={[styles.bar, { backgroundColor: background }]}
      >
        <Feather
          name={isOffline ? "wifi-off" : "wifi"}
          size={14}
          color={foreground}
          importantForAccessibility="no"
          accessibilityElementsHidden
        />
        <Text style={[styles.text, { color: foreground }]}>
          {isOffline ? "No signal. Showing saved information." : "Back online"}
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
    minHeight: 30,
    paddingVertical: 6,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  text: {
    fontFamily: "Inter_600SemiBold",
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
});

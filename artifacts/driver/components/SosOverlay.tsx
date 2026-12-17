import React, { useEffect, useState } from "react";
import { Keyboard, Platform, StyleSheet, View } from "react-native";
import { useSegments } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SosButton } from "@/components/SosButton";
import { sosOverlayPlacement } from "@/lib/sos-core";
import { driverTabBarHeight } from "@/lib/tab-bar";

/**
 * The shared SOS slot (Task 44 review I3, C16): one compact SOS button
 * floating over every signed-in screen that has no SOS of its own (Trips,
 * Earnings, Charging, Profile, account, legal). Screens that place their
 * own (Home/Runs, trip, trip chat header, navigate, pre-shift check) and the auth
 * screens get none, so no screen shows two. Gates carry their own.
 *
 * Tabs: bottom right, just above the floating tab bar. Elsewhere: right
 * edge, a little above the middle, clear of the headers, the top banners
 * (offline, deferred gate) and the bottom actions (chat composer).
 * `box-none`: only the button itself takes touches.
 */
export function SosOverlay() {
  const segments = useSegments() as readonly string[];
  const insets = useSafeAreaInsets();
  const placement = sosOverlayPlacement(segments);
  // Fix round 2: out of the way while typing (account fields). The tab bar
  // hides with the keyboard too (tabBarHideOnKeyboard), so does this slot.
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  if (!placement || keyboardOpen) return null;
  const position =
    placement === "tabs"
      ? { right: 16, bottom: driverTabBarHeight(insets.bottom, Platform.OS === "web") + 16 }
      : { right: 12, top: "38%" as const };
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={[styles.slot, position]} pointerEvents="box-none">
        <SosButton />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    position: "absolute",
    borderRadius: 26,
    elevation: 8,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
});

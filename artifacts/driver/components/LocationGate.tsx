import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  BackHandler,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { OfflineBanner, useOfflineBannerStatus } from "@/components/OfflineBanner";
import { useColors } from "@/hooks/useColors";
import { space, typography } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { workVariantFor } from "@/lib/driver-mode";
import {
  LOCATION_GATE_TITLE,
  locationGateBody,
  locationSettingsTarget,
  type LocationGateState,
} from "@/lib/location-gate";

export type LocationOffState = Exclude<LocationGateState, "ok">;

export const LOCATION_OFF_REASON: Record<LocationOffState, string> = {
  no_permission: "Location permission is off for MOVE.",
  services_off: "Your phone's location is off.",
};

/**
 * Opens the settings page that fixes `state`. Phone location off on Android:
 * the system location page through `Linking.sendIntent` (no intent-launcher
 * package), falling back to the app's settings; otherwise the app's settings.
 */
export async function openLocationSettings(state: LocationOffState): Promise<void> {
  if (locationSettingsTarget(state, Platform.OS) === "location_source_settings") {
    try {
      await Linking.sendIntent("android.settings.LOCATION_SOURCE_SETTINGS");
      return;
    } catch {
      /* fall back to the app's settings below */
    }
  }
  await Linking.openSettings();
}

/**
 * Full-screen "Turn on location" gate (Part 16), the last of the driver
 * gates (lib/driver-gates.ts). It shows only while the driver has no active
 * work; by then the driver has been taken offline (DriverStatusContext's
 * suspended path). The app re-checks on its own (return to the app, every
 * 30 s, background task errors), so the gate clears without a tap once
 * location is back. Android back does nothing.
 *
 * `sos` is the slot for the SOS button (Task 44): SOS stays reachable on every
 * gate screen.
 */
export function LocationGate({
  state,
  onTryAgain,
  onSignOut,
  sos,
}: {
  state: LocationOffState;
  onTryAgain: () => Promise<unknown>;
  onSignOut: () => Promise<unknown> | void;
  sos?: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const body = locationGateBody(workVariantFor(useDriverGate().mode, APP_VARIANT));
  const bannerStatus = useOfflineBannerStatus();
  // Single flight (rule 7): one action at a time.
  const [busy, setBusy] = useState<"settings" | "retry" | "signout" | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${LOCATION_GATE_TITLE}. ${LOCATION_OFF_REASON[state]}`);
  }, [state]);

  // Single flight for every button, Sign out included (rule 7, M6): the ref
  // is set synchronously, so a double tap runs the action once.
  const run = async (key: "settings" | "retry" | "signout", action: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await action();
    } catch {
      /* nothing to open, or the check failed: the gate stays */
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  };

  return (
    <View
      style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}
      accessibilityViewIsModal
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingTop: 40,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 24,
        }}
      >
        {sos}
        <View
          style={[styles.icon, { backgroundColor: colors.card }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Feather name="map-pin" size={34} color={colors.accent} />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {LOCATION_GATE_TITLE}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>{body}</Text>
        <Text accessibilityLiveRegion="polite" style={[styles.reason, { color: colors.foreground }]}>
          {LOCATION_OFF_REASON[state]}
        </Text>
        <Button
          title="Open settings"
          size="lg"
          loading={busy === "settings"}
          disabled={busy !== null && busy !== "settings"}
          accessibilityHint={
            state === "services_off"
              ? "Opens your phone's location settings"
              : "Opens the app settings so you can allow location"
          }
          onPress={() => void run("settings", () => openLocationSettings(state))}
          style={{ marginTop: 20 }}
        />
        <Button
          title="Try again"
          variant="outline"
          size="lg"
          loading={busy === "retry"}
          disabled={busy !== null && busy !== "retry"}
          accessibilityHint="Checks your location again"
          onPress={() => void run("retry", onTryAgain)}
          style={{ marginTop: 10 }}
        />
        <Button
          title="Sign out"
          variant="ghost"
          size="lg"
          loading={busy === "signout"}
          disabled={busy !== null && busy !== "signout"}
          onPress={() => void run("signout", async () => onSignOut())}
          style={{ marginTop: 10 }}
        />
      </ScrollView>
      <OfflineBanner status={bannerStatus} />
    </View>
  );
}

const styles = StyleSheet.create({
  icon: {
    alignSelf: "center",
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, textAlign: "center", marginTop: space.md },
  body: { ...typography.body, textAlign: "center", marginTop: space.sm },
  reason: { ...typography.bodyStrong, textAlign: "center", marginTop: space.md },
});

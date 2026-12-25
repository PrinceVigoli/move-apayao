import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Location from "expo-location";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import type { LocationState } from "@/hooks/useLocation";
import { Button } from "@/components/ui/Button";
import {
  TRIKE_LOCATION_GATE_BODY,
  TRIKE_LOCATION_GATE_TITLE,
  locationGateState,
  locationSettingsTarget,
  type LocationGateState,
} from "@/lib/location-gate";

type BlockedGate = Exclude<LocationGateState, "ok">;

const REASON: Record<BlockedGate, string> = {
  no_permission: "Location permission is off for MOVE.",
  services_off: "Your phone's location is off.",
};

/** Opens the settings page that fixes `gate` (Part 16 ruling: no intent launcher). */
export async function openLocationSettings(gate: BlockedGate): Promise<void> {
  if (locationSettingsTarget(gate, Platform.OS) === "location_source_settings") {
    try {
      await Linking.sendIntent("android.settings.LOCATION_SOURCE_SETTINGS");
      return;
    } catch {
      /* fall back to the app's settings below */
    }
  }
  await Linking.openSettings();
}

/** After a tap: asks for location, or opens the settings page that turns it on. */
export async function turnOnLocation(location: LocationState): Promise<void> {
  const gate = locationGateState(location);
  // Allowed, but there is no position yet: try again.
  if (gate === "ok") return location.refresh();
  if (gate === "no_permission") {
    const { canAskAgain } = await Location.getForegroundPermissionsAsync();
    if (canAskAgain) return location.refresh();
  }
  await openLocationSettings(gate);
}

/**
 * The trike booking location gate (Part 16, passenger copy). Fills the
 * booking area it is placed in; the service switch above it stays usable, so
 * the passenger can still go to the e-jeep. Re-checks are the screen's job
 * (AppState, focus, 30 s); "Try again" re-requests the permission and a fix.
 */
export function TrikeLocationGate({
  gate,
  onTryAgain,
  onBack,
}: {
  gate: BlockedGate;
  onTryAgain: () => Promise<void>;
  onBack: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // Single flight (rule 7): one action at a time.
  const [busy, setBusy] = useState<"settings" | "retry" | null>(null);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(
      `${TRIKE_LOCATION_GATE_TITLE}. ${REASON[gate]}`,
    );
  }, [gate]);

  const run = async (key: "settings" | "retry", action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch {
      /* nothing to open, or the check failed: the gate stays */
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, paddingTop: insets.top }]}
      accessibilityViewIsModal
    >
      <ScrollView
        // Clear the floating tab bar, as the booking sheet does.
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + 90 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View
          style={[styles.icon, { backgroundColor: colors.secondary }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Feather name="map-pin" size={34} color={colors.primaryStrong} />
        </View>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.foreground }]}
        >
          {TRIKE_LOCATION_GATE_TITLE}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          {TRIKE_LOCATION_GATE_BODY}
        </Text>
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.reason, { color: colors.foreground }]}
        >
          {REASON[gate]}
        </Text>
        <View style={styles.actions}>
          <Button
            title="Open settings"
            size="lg"
            loading={busy === "settings"}
            disabled={busy !== null && busy !== "settings"}
            accessibilityHint={
              gate === "services_off"
                ? "Opens your phone's location settings"
                : "Opens the app settings so you can allow location"
            }
            onPress={() => void run("settings", () => openLocationSettings(gate))}
          />
          <Button
            title="Try again"
            variant="outline"
            size="lg"
            loading={busy === "retry"}
            disabled={busy !== null && busy !== "retry"}
            accessibilityHint="Checks your location again"
            onPress={() => void run("retry", onTryAgain)}
          />
          <Button
            title="Back"
            variant="ghost"
            disabled={busy !== null}
            onPress={onBack}
          />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 32,
    gap: 12,
  },
  icon: {
    alignSelf: "center",
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  body: {
    fontSize: 16,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 24,
  },
  reason: {
    fontSize: 15,
    lineHeight: 22,
    fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  actions: { gap: 10, marginTop: 12 },
});

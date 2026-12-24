import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { minTarget, radius, space, typography } from "@/constants/theme";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { openLocationSettings } from "@/components/LocationGate";
import { LOCATION_SETTINGS_CHIP_LABEL, deferredBannerGate } from "@/lib/location-gate";

/** Location is off during active work: the chip shows. */
export function useLocationSettingsNeeded(): boolean {
  const gate = useDriverGate();
  return (
    gate.locationState !== null &&
    deferredBannerGate({ gate: gate.gate, deferred: gate.deferred, locationOff: gate.locationOff }) === "location"
  );
}

/**
 * The "Open settings" action of the deferred location gate (review B2, I1):
 * a compact 48 dp chip, shown only while location is off and the gate is
 * deferred by active work. The top banner stays text only and touch-free;
 * each active-work screen places this chip itself, clear of its own
 * controls (see the Task 41 report, fix round 1). Renders nothing otherwise.
 */
export function LocationSettingsChip({ style }: { style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const state = useDriverGate().locationState;
  const needed = useLocationSettingsNeeded();
  // Single flight (rule 7).
  const opening = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!needed || state === null) return null;

  const open = () => {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    openLocationSettings(state)
      .catch(() => undefined)
      .finally(() => {
        opening.current = false;
        setBusy(false);
      });
  };

  return (
    <Pressable
      onPress={open}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={LOCATION_SETTINGS_CHIP_LABEL}
      accessibilityHint={
        state === "services_off"
          ? "Opens your phone's location settings"
          : "Opens the app settings so you can allow location"
      }
      accessibilityState={{ disabled: busy, busy }}
      hitSlop={4}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: colors.card, borderColor: colors.destructiveText },
        (pressed || busy) && { opacity: 0.7 },
        style,
      ]}
    >
      <Feather name="map-pin" size={16} color={colors.destructiveText} />
      <Text style={[styles.label, { color: colors.foreground }]} numberOfLines={2}>
        {LOCATION_SETTINGS_CHIP_LABEL}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: space.sm,
    minHeight: minTarget,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  label: { ...typography.label, flexShrink: 1 },
});

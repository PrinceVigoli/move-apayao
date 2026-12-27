import React from "react";
import { StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { AppText } from "@/components/ui/AppText";
import { TapOnce } from "@/components/ui/TapOnce";
import { radius, shadow, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { SERVICE_NAMES } from "@/lib/home-view";
import type { ServiceKind } from "@/lib/live-map";
import { MAP_LINES, VEHICLE_PINS } from "@/lib/map-tokens";
import { vehicleIconName } from "@/lib/vehicle-icon";

/** The edge is the colour of the ride's pins and line on the map. */
const LOOK: Record<ServiceKind, { edge: string; text: string }> = {
  ejeep: { edge: MAP_LINES.ejeep.fill, text: MAP_LINES.ejeep.arrow },
  etrike: { edge: MAP_LINES.etrike.fill, text: MAP_LINES.etrike.fill },
  ctrike: { edge: VEHICLE_PINS.ctrike.fill, text: VEHICLE_PINS.ctrike.fill },
};

export interface ServiceButtonProps {
  service: ServiceKind;
  /** "2 online", "none now"…; empty when an old server cannot tell. */
  count: string;
  /** Another service is chosen, or this one has nobody online. */
  dimmed: boolean;
  selected: boolean;
  /** One under the other, for large text. */
  stacked: boolean;
  hint: string;
  onPress: () => void;
}

/** One of the three rides at the top of Home. */
export function ServiceButton({ service, count, dimmed, selected, stacked, hint, onPress }: ServiceButtonProps) {
  const colors = useColors();
  const look = LOOK[service];
  const color = dimmed ? colors.mutedForeground : colors.foreground;
  return (
    <TapOnce
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[SERVICE_NAMES[service], count === "—" ? "" : count].filter(Boolean).join(", ")}
      accessibilityHint={hint}
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.button,
        stacked && styles.stacked,
        {
          backgroundColor: pressed ? colors.secondary : colors.card,
          borderColor: dimmed ? colors.border : look.edge,
        },
      ]}
    >
      <View style={styles.name}>
        <MaterialCommunityIcons name={vehicleIconName({ serviceClass: service })} size={20} color={color} />
        <AppText variant="label" style={{ color }}>
          {SERVICE_NAMES[service]}
        </AppText>
      </View>
      {count !== "" && (
        <AppText variant="caption" style={{ color: dimmed ? colors.mutedForeground : look.text }}>
          {count}
        </AppText>
      )}
    </TapOnce>
  );
}

const styles = StyleSheet.create({
  button: {
    flex: 1,
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xxs,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    borderWidth: 2,
    ...shadow.raised,
  },
  // In a column, size from content (flex: 1 would use a 0 basis).
  stacked: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
  },
  name: { flexDirection: "row", alignItems: "center", gap: spacing.xxs },
});

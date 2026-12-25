import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/ui/AppText";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { spokenPlate, type TripDriverView } from "@/lib/trip-view";

export interface PlateBoxesProps {
  driver: Pick<TripDriverView, "plate" | "colour" | "swatch">;
  /** Side by side and lower, for the panel over the map. */
  compact?: boolean;
}

/**
 * Plate and colour of the c-trike that is at the pickup, big enough to check
 * from a few steps away: it is the only check before getting in.
 */
export function PlateBoxes({ driver: { plate, colour, swatch }, compact = false }: PlateBoxesProps) {
  const colors = useColors();
  // Over the map one line, so the panel keeps its height when the driver arrives.
  // More than 20 letters would get too small to read on it.
  const colourLines = (colour ?? "").length > 20 ? 2 : 1;
  return (
    <View style={compact ? styles.row : styles.column}>
      <View
        style={[styles.plateBox, compact && styles.compactBox, { borderColor: colors.foreground }]}
        accessible
        accessibilityLabel={plate ? `Plate ${spokenPlate(plate)}` : "Plate not set"}
      >
        <AppText variant="overline" tone="muted">
          Plate
        </AppText>
        {plate ? (
          <AppText style={[styles.plate, compact && styles.compactPlate]} numberOfLines={1} adjustsFontSizeToFit>
            {plate}
          </AppText>
        ) : (
          <AppText variant="subtitle">Not set</AppText>
        )}
      </View>
      <View
        style={[styles.colourBox, compact && styles.compactBox, { backgroundColor: colors.secondary }]}
        accessible
        accessibilityLabel={`Colour ${colour ?? "not set"}`}
      >
        <AppText variant="overline" tone="muted">
          Colour
        </AppText>
        <View style={[styles.colourRow, compact && styles.compactColourRow]}>
          <AppText
            variant={compact ? "headline" : "title"}
            center
            style={compact && styles.compactColour}
            numberOfLines={compact ? colourLines : undefined}
            adjustsFontSizeToFit={compact}
          >
            {colour ?? "Not set"}
          </AppText>
          {swatch && (
            <View
              style={[
                styles.swatch,
                compact && styles.compactSwatch,
                { backgroundColor: swatch, borderColor: colors.borderStrong },
              ]}
            />
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: spacing.sm },
  row: { flexDirection: "row", gap: spacing.xs },
  plateBox: {
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignItems: "center",
  },
  plate: { fontFamily: "Inter_700Bold", fontSize: 40, lineHeight: 48, letterSpacing: 2 },
  colourBox: {
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignItems: "center",
  },
  colourRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" },
  swatch: { width: 24, height: 24, borderRadius: radius.pill, borderWidth: 1 },
  compactBox: { flex: 1, justifyContent: "center", paddingHorizontal: spacing.xs, paddingVertical: 2 },
  compactPlate: { fontSize: 24, lineHeight: 28, letterSpacing: 1 },
  compactColourRow: { flexWrap: "nowrap" },
  compactColour: { flexShrink: 1 },
  compactSwatch: { width: 20, height: 20 },
});

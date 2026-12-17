import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { Municipality } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { MUNICIPALITY_LABEL } from "@/lib/municipality";

/** The seven towns of Apayao, from the generated OpenAPI enum (Part 14). */
export const MUNICIPALITY_OPTIONS: readonly Municipality[] = Object.values(Municipality);

/**
 * Required single choice of the driver's municipality, used by sign-up and
 * the municipality gate. A radio group: each town is a 48 pt row with its
 * own label and checked state for screen readers.
 */
export function MunicipalityPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: Municipality | null;
  onChange: (next: Municipality) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <View>
      <Text
        nativeID="municipality-label"
        style={[styles.label, { color: colors.mutedForeground }]}
      >
        {MUNICIPALITY_LABEL.toUpperCase()}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={MUNICIPALITY_LABEL}
        style={styles.grid}
      >
        {MUNICIPALITY_OPTIONS.map((town) => {
          const checked = value === town;
          return (
            <Pressable
              key={town}
              onPress={() => onChange(town)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled }}
              accessibilityLabel={`${MUNICIPALITY_LABEL}: ${town}`}
              style={[
                styles.option,
                {
                  borderColor: checked ? colors.accent : colors.border,
                  backgroundColor: checked ? colors.secondary : colors.card,
                  opacity: disabled ? 0.6 : 1,
                },
              ]}
            >
              <Feather
                name={checked ? "check-circle" : "circle"}
                size={18}
                color={checked ? colors.accent : colors.mutedForeground}
              />
              <Text style={[styles.town, { color: colors.foreground }]}>{town}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    fontFamily: "Inter_600SemiBold",
    fontSize: 11,
    letterSpacing: 1,
    marginBottom: 12,
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  option: {
    width: "48%",
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  town: { flex: 1, fontFamily: "Inter_600SemiBold", fontSize: 14 },
});

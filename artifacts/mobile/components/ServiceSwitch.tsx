import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useColors } from "@/hooks/useColors";
import type { ServiceChoice } from "@/hooks/useServiceChoice";

const OPTIONS: { value: ServiceChoice; label: string }[] = [
  { value: "ejeep", label: "E-jeep" },
  { value: "trike", label: "Trike" },
];

export function ServiceSwitch({
  value,
  onChange,
}: {
  value: ServiceChoice;
  onChange: (service: ServiceChoice) => void;
}) {
  const colors = useColors();
  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.track,
        { backgroundColor: colors.secondary, borderColor: colors.border },
      ]}
    >
      {OPTIONS.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              if (selected) return;
              Haptics.selectionAsync();
              onChange(option.value);
            }}
            style={[
              styles.segment,
              selected && { backgroundColor: colors.primary },
            ]}
          >
            <Text
              style={[
                styles.label,
                {
                  color: selected
                    ? colors.primaryForeground
                    : colors.primaryStrong,
                },
              ]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  segment: {
    flex: 1,
    minHeight: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});

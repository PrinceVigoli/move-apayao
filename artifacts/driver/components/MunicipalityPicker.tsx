import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Municipality } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { minTarget, space, typography } from "@/constants/theme";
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
        {MUNICIPALITY_LABEL}
      </Text>
      <ChoiceGroup label={MUNICIPALITY_LABEL}>
        {MUNICIPALITY_OPTIONS.map((town) => (
          <ChoiceChip
            key={town}
            variant="card"
            label={town}
            selected={value === town}
            onPress={() => onChange(town)}
            disabled={disabled}
            accessibilityLabel={`${MUNICIPALITY_LABEL}: ${town}`}
            style={styles.option}
          />
        ))}
      </ChoiceGroup>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...typography.overline, marginBottom: space.md },
  option: {
    flexGrow: 1,
    flexBasis: "45%",
    minHeight: minTarget,
    paddingHorizontal: space.md,
    paddingVertical: 10,
  },
});

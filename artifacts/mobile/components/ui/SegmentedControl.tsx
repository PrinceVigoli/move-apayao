import React from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { MIN_TARGET, radius } from "@/constants/theme";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: FeatherName;
  accessibilityLabel?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  /**
   * Called with the newly chosen value. Not called when the selected segment
   * is tapped again. Haptics/side effects stay with the caller.
   */
  onChange: (value: T) => void;
  /**
   * `tab` (default) when the segments switch what the screen shows (service
   * switch); `radio` when they pick a value inside a form.
   */
  role?: "tab" | "radio";
  /** Spoken name of the whole control ("Service"). */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Two-to-four option switch with 48dp segments. The selected segment is a
 * primary fill with white text; unselected segments keep `primaryStrong` text
 * on the light-green track (8.8:1).
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  role = "tab",
  accessibilityLabel,
  style,
}: SegmentedControlProps<T>) {
  const colors = useColors();
  return (
    <View
      accessibilityRole={role === "tab" ? "tablist" : "radiogroup"}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.track,
        { backgroundColor: colors.secondary, borderColor: colors.border },
        style,
      ]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const fg = selected ? colors.primaryForeground : colors.primaryStrong;
        return (
          <Pressable
            key={option.value}
            accessibilityRole={role}
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityState={
              role === "tab" ? { selected } : { selected, checked: selected }
            }
            onPress={() => {
              if (selected) return;
              onChange(option.value);
            }}
            style={({ pressed }) => [
              styles.segment,
              selected
                ? { backgroundColor: colors.primary }
                : pressed && { backgroundColor: colors.muted },
            ]}
          >
            {option.icon && <Feather name={option.icon} size={17} color={fg} />}
            <AppText variant="label" style={[styles.label, { color: fg }]}>
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    borderRadius: radius.md + 2,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  segment: {
    flex: 1,
    minHeight: MIN_TARGET,
    borderRadius: radius.md - 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8,
  },
  label: { fontSize: 15, textAlign: "center", flexShrink: 1 },
});

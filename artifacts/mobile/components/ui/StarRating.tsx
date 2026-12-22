import React from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { MIN_TARGET, radius } from "@/constants/theme";

export interface StarRatingProps {
  /** Current rating 0–5 (0 = nothing chosen yet). */
  value: number;
  /**
   * Called with 1–5 when a star is tapped. Omit for a read-only display
   * ("You rated this trip"). The caller keeps its own state/haptics/submit.
   */
  onChange?: (value: number) => void;
  disabled?: boolean;
  /** Show the "4 out of 5" line under the stars. Default true. */
  showSummary?: boolean;
  style?: StyleProp<ViewStyle>;
}

const WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

/**
 * Five 48dp stars. Selection is shown by colour AND by a tinted disc behind
 * each chosen star AND by a text summary, so it never relies on colour
 * alone. Interactive stars are radios labelled "1 star" … "5 stars".
 */
export function StarRating({
  value,
  onChange,
  disabled,
  showSummary = true,
  style,
}: StarRatingProps) {
  const colors = useColors();
  const summary = value > 0 ? `${value} out of 5 · ${WORDS[value]}` : "Tap a star to rate";

  if (!onChange) {
    return (
      <View
        style={[styles.row, style]}
        accessible
        accessibilityRole="text"
        accessibilityLabel={`Rated ${value} out of 5 stars`}
      >
        {[1, 2, 3, 4, 5].map((star) => (
          <Feather
            key={star}
            name="star"
            size={20}
            color={star <= value ? colors.warningStrong : colors.borderStrong}
          />
        ))}
        {showSummary && (
          <AppText variant="label" style={styles.inlineSummary}>
            {value}/5
          </AppText>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.wrapper, style]}>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Rating">
        {[1, 2, 3, 4, 5].map((star) => {
          const on = star <= value;
          return (
            <Pressable
              key={star}
              onPress={() => onChange(star)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityLabel={`${star} star${star > 1 ? "s" : ""}`}
              accessibilityState={{
                selected: star === value,
                checked: star === value,
                disabled: !!disabled,
              }}
              style={({ pressed }) => [
                styles.star,
                {
                  backgroundColor: on
                    ? colors.secondary
                    : pressed
                      ? colors.muted
                      : "transparent",
                },
              ]}
            >
              <Feather
                name="star"
                size={30}
                color={on ? colors.primary : colors.borderStrong}
              />
            </Pressable>
          );
        })}
      </View>
      {showSummary && (
        <AppText
          variant="label"
          tone={value > 0 ? "primary" : "muted"}
          center
          accessibilityLiveRegion="polite"
        >
          {summary}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
  star: {
    width: MIN_TARGET + 4,
    height: MIN_TARGET + 4,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineSummary: { marginLeft: 6 },
});

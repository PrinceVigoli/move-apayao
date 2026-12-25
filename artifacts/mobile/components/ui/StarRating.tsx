import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { MIN_TARGET, radius } from "@/constants/theme";
import { starLine } from "@/lib/star-rating";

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
  /** Sent without a star: that line asks for one, in red (hooks/useStarNeeded.ts). */
  missing?: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  style?: StyleProp<ViewStyle>;
}

const STAR_GAP = 4;
const STAR_MAX = MIN_TARGET + 4; // 52dp
const STAR_MIN = 44; // + hitSlop keeps a 48dp target on very narrow screens

/** Star size that fits five stars (and four gaps) in `width`. */
function starSizeFor(width: number) {
  const fit = Math.floor((width - STAR_GAP * 4) / 5);
  return Math.max(STAR_MIN, Math.min(STAR_MAX, fit));
}

/**
 * Five stars, 52dp each (down to 44dp + hitSlop when the row is narrow).
 * Read-only and interactive stars share the `primary` colour. A chosen star
 * is filled and has a tinted disc behind it, the others are outlines, and a
 * text says how many, so the choice never relies on colour alone. Interactive stars are radios labelled "1 star" … "5 stars".
 */
export function StarRating({
  value,
  onChange,
  disabled,
  showSummary = true,
  missing = false,
  onLayout,
  style,
}: StarRatingProps) {
  const colors = useColors();
  const window = useWindowDimensions();
  // First guess from the window (sheet padding ~2 x 24dp), then the real
  // width once laid out, so the fifth star never runs off a narrow screen.
  const [rowWidth, setRowWidth] = useState(window.width - 48);
  const starSize = starSizeFor(rowWidth);
  const line = starLine(value, missing);

  if (!onChange) {
    return (
      <View
        style={[styles.row, style]}
        accessible
        accessibilityRole="text"
        accessibilityLabel={`Rated ${value} out of 5 stars`}
      >
        {[1, 2, 3, 4, 5].map((star) => (
          <MaterialCommunityIcons
            key={star}
            name={star <= value ? "star" : "star-outline"}
            size={20}
            color={star <= value ? colors.primary : colors.borderStrong}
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
    <View
      style={[styles.wrapper, style]}
      onLayout={(e) => {
        setRowWidth(e.nativeEvent.layout.width);
        onLayout?.(e);
      }}
    >
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Rating">
        {[1, 2, 3, 4, 5].map((star) => {
          const on = star <= value;
          return (
            <Pressable
              key={star}
              onPress={() => onChange(star)}
              disabled={disabled}
              hitSlop={starSize < MIN_TARGET ? (MIN_TARGET - starSize) / 2 : undefined}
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
                  width: starSize,
                  height: starSize,
                  backgroundColor: on
                    ? colors.secondary
                    : pressed
                      ? colors.muted
                      : "transparent",
                },
              ]}
            >
              <MaterialCommunityIcons
                name={on ? "star" : "star-outline"}
                size={Math.round(starSize * 0.58)}
                color={on ? colors.primary : colors.borderStrong}
              />
            </Pressable>
          );
        })}
      </View>
      {showSummary && (
        <AppText
          variant="label"
          tone={line.tone}
          center
          // What is missing is announced with every tap on the button.
          accessibilityLiveRegion={missing ? "none" : "polite"}
        >
          {line.text}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: STAR_GAP },
  star: {
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineSummary: { marginLeft: 6 },
});

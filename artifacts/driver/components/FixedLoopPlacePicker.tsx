import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { font, minTarget, radius, space, typography } from "@/constants/theme";

export function FixedLoopPlacePicker({
  availableSeats,
  availableStanding,
  seats,
  standing,
  onChange,
  disabled = false,
}: {
  availableSeats: number[];
  availableStanding: number[];
  seats: number[];
  standing: number[];
  onChange: (seats: number[], standing: number[]) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  const [type, setType] = useState<"seated" | "standing">("seated");
  const available = type === "seated" ? availableSeats : availableStanding;
  const selected = type === "seated" ? seats : standing;
  const capacity = type === "seated" ? 19 : 10;
  return (
    <View style={{ gap: space.lg }}>
      <View
        accessibilityRole="tablist"
        style={{
          flexDirection: "row",
          backgroundColor: colors.muted,
          padding: space.xs,
          borderRadius: radius.md,
        }}
      >
        {(["seated", "standing"] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: type === value }}
            onPress={() => setType(value)}
            style={{
              flex: 1,
              minHeight: minTarget,
              justifyContent: "center",
              alignItems: "center",
              borderRadius: radius.sm,
              backgroundColor: type === value ? colors.accent : "transparent",
            }}
          >
            <Text
              style={{
                ...typography.label,
                fontSize: 15,
                color:
                  type === value ? colors.accentForeground : colors.foreground,
              }}
            >
              {value === "seated" ? "Seated" : "Standing"} (
              {value === "seated" ? seats.length : standing.length})
            </Text>
          </Pressable>
        ))}
      </View>
      <Text style={{ ...typography.caption, color: colors.mutedForeground }}>
        {available.length} of {capacity}{" "}
        {type === "seated" ? "seats" : "standing places"} available for your
        journey
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {Array.from({ length: capacity }, (_, i) => i + 1).map((number) => {
          const free = available.includes(number),
            checked = selected.includes(number);
          return (
            <Pressable
              key={`${type}-${number}`}
              accessibilityRole="checkbox"
              accessibilityLabel={`${type === "seated" ? "Seat" : "Standing place"} ${number}${free ? "" : ", unavailable"}`}
              accessibilityState={{ checked, disabled: disabled || !free }}
              disabled={disabled || !free}
              onPress={() => {
                const next = checked
                  ? selected.filter((n) => n !== number)
                  : [...selected, number].sort((a, b) => a - b);
                onChange(
                  type === "seated" ? next : seats,
                  type === "standing" ? next : standing,
                );
              }}
              style={{
                width: "17%",
                minWidth: minTarget,
                minHeight: minTarget,
                borderRadius: radius.sm,
                borderWidth: checked ? 2 : 1.5,
                alignItems: "center",
                justifyContent: "center",
                borderColor: checked ? colors.accent : free ? colors.borderStrong : colors.border,
                backgroundColor: checked
                  ? colors.accent
                  : free
                    ? colors.card
                    : colors.muted,
                opacity: disabled ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  ...typography.label,
                  fontSize: 15,
                  color: checked
                    ? colors.accentForeground
                    : free
                      ? colors.foreground
                      : colors.mutedForeground,
                  textDecorationLine: !free ? "line-through" : "none",
                }}
              >
                {type === "seated"
                  ? String(number).padStart(2, "0")
                  : `S${number}`}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: space.lg }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {[
          ["Available", colors.card, colors.borderStrong],
          ["Taken", colors.muted, colors.border],
          ["Selected", colors.accent, colors.accent],
        ].map(([title, color, edge]) => (
          <View
            key={title}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <View
              style={{
                width: 14,
                height: 14,
                borderRadius: 4,
                backgroundColor: color,
                borderWidth: 1.5,
                borderColor: edge,
              }}
            />
            <Text style={{ ...typography.caption, color: colors.mutedForeground }}>
              {title}
            </Text>
          </View>
        ))}
      </View>
      <Text
        style={{ ...typography.caption, fontFamily: font.regular, color: colors.mutedForeground }}
      >
        Places are confirmed when your reservation succeeds. You can select both
        seated and standing places.
      </Text>
    </View>
  );
}

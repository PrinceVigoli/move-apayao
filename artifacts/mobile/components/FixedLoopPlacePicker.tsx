import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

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
    <View style={{ gap: spacing.md }}>
      <SegmentedControl
        options={(["seated", "standing"] as const).map((value) => ({
          value,
          label: `${value === "seated" ? "Seated" : "Standing"} (${value === "seated" ? seats.length : standing.length})`,
          icon: value === "seated" ? ("square" as const) : ("users" as const),
        }))}
        value={type}
        onChange={setType}
      />
      <AppText variant="bodySm" tone="muted">
        {available.length} of {capacity}{" "}
        {type === "seated" ? "seats" : "standing places"} available for your
        journey
      </AppText>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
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
              style={({ pressed }) => ({
                width: "17%",
                minWidth: MIN_TARGET,
                minHeight: MIN_TARGET + 4,
                borderRadius: radius.sm,
                borderWidth: checked ? 2 : 1,
                alignItems: "center",
                justifyContent: "center",
                borderColor: checked
                  ? colors.primaryStrong
                  : free
                    ? colors.borderStrong
                    : colors.border,
                backgroundColor: checked
                  ? colors.primary
                  : !free
                    ? colors.muted
                    : pressed
                      ? colors.secondary
                      : colors.card,
                opacity: disabled ? 0.6 : 1,
              })}
            >
              <AppText
                variant="label"
                style={{
                  fontSize: 15,
                  color: checked
                    ? colors.primaryForeground
                    : free
                      ? colors.foreground
                      : colors.mutedForeground,
                  textDecorationLine: !free ? "line-through" : "none",
                }}
              >
                {type === "seated"
                  ? String(number).padStart(2, "0")
                  : `S${number}`}
              </AppText>
            </Pressable>
          );
        })}
      </View>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.md }}
        accessible
        accessibilityLabel="Legend: available, taken, selected"
      >
        {[
          ["Available", colors.card, colors.borderStrong],
          ["Taken", colors.muted, colors.border],
          ["Selected", colors.primary, colors.primaryStrong],
        ].map(([title, color, border]) => (
          <View
            key={title}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                backgroundColor: color,
                borderWidth: 1,
                borderColor: border,
              }}
            />
            <AppText variant="caption" tone="muted">
              {title}
            </AppText>
          </View>
        ))}
      </View>
      <AppText variant="caption" tone="muted">
        Places are confirmed when your reservation succeeds. You can select both
        seated and standing places.
      </AppText>
    </View>
  );
}

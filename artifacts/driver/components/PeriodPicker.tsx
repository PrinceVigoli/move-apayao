import React, { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { formatManilaDay } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import {
  CUSTOM_MAX_DAYS,
  PERIOD_CHIPS,
  type PeriodSelection,
  type RangeDraft,
  applyRangeTap,
  clampCustomRange,
  defaultCustomRange,
  manilaToday,
  monthGrid,
} from "@/lib/earnings-view";

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Part 18 period chips: Today / This week / This month / Custom. Custom opens
 * a day-range sheet limited to CUSTOM_MAX_DAYS and to days up to today (Manila).
 * Used by the Trike Earnings tab and the E-Jeep "My work" card.
 */
export function PeriodPicker({
  selection,
  onChange,
}: {
  selection: PeriodSelection;
  onChange: (next: PeriodSelection) => void;
}) {
  const colors = useColors();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = (from: string, to: string) => {
    const today = manilaToday();
    const range = clampCustomRange(from, to, today);
    if (!range) return;
    setNotice(range.adjusted ? `Custom ranges are limited to ${CUSTOM_MAX_DAYS} days, up to today.` : null);
    onChange({ period: "custom", from: range.from, to: range.to });
    setSheetOpen(false);
  };

  return (
    <View style={{ marginBottom: 16 }}>
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {PERIOD_CHIPS.map((chip) => {
          const selected = selection.period === chip.key;
          return (
            <Pressable
              key={chip.key}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={chip.label}
              accessibilityHint={chip.key === "custom" ? "Opens a date range picker" : undefined}
              onPress={() => {
                if (chip.key === "custom") {
                  setSheetOpen(true);
                  return;
                }
                setNotice(null);
                onChange({ period: chip.key });
              }}
              style={[
                styles.chip,
                {
                  borderColor: selected ? colors.accent : colors.border,
                  backgroundColor: selected ? colors.secondary : "transparent",
                },
              ]}
            >
              <Text style={[styles.chipText, { color: colors.foreground }]}>{chip.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {notice ? (
        <Text style={[styles.notice, { color: colors.warning }]} accessibilityLiveRegion="polite">
          {notice}
        </Text>
      ) : null}
      {sheetOpen ? (
        <RangeSheet
          initial={selection.period === "custom" ? selection : defaultCustomRange(manilaToday())}
          onCancel={() => setSheetOpen(false)}
          onApply={apply}
        />
      ) : null}
    </View>
  );
}

/** The day-range sheet. The trip export reuses it with its own `maxDays` (366). */
export function RangeSheet({
  initial,
  onCancel,
  onApply,
  maxDays = CUSTOM_MAX_DAYS,
}: {
  initial: { from: string; to: string };
  onCancel: () => void;
  onApply: (from: string, to: string) => void;
  maxDays?: number;
}) {
  const colors = useColors();
  const today = manilaToday();
  const [draft, setDraft] = useState<RangeDraft>({ from: initial.from, to: initial.to });
  const [month, setMonth] = useState(() => {
    const [y, m] = initial.to.split("-").map(Number);
    return { y, m };
  });
  const [ty, tm] = today.split("-").map(Number);
  const atCurrentMonth = month.y > ty || (month.y === ty && month.m >= tm);
  // A tap more than 92 days from the start is allowed; Apply then keeps the
  // end and moves the start (clampCustomRange), and says so.

  const shift = (delta: number) =>
    setMonth(({ y, m }) => {
      const idx = y * 12 + (m - 1) + delta;
      return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
    });

  const inRange = (day: string) =>
    draft.from !== null && (draft.to ? day >= draft.from && day <= draft.to : day === draft.from);

  const summary = draft.from
    ? draft.to
      ? `${formatManilaDay(draft.from)} – ${formatManilaDay(draft.to)}`
      : `${formatManilaDay(draft.from)} – pick an end day`
    : "Pick a start day";

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sheetTitle, { color: colors.foreground }]} accessibilityRole="header">
            Custom range
          </Text>
          <Text style={[styles.sheetSub, { color: colors.mutedForeground }]}>
            Up to {maxDays} days, ending today or earlier.
          </Text>

          <View style={styles.monthRow}>
            <Pressable
              onPress={() => shift(-1)}
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              style={styles.navBtn}
              hitSlop={6}
            >
              <Feather name="chevron-left" size={22} color={colors.foreground} />
            </Pressable>
            <Text style={[styles.monthText, { color: colors.foreground }]} accessibilityRole="header">
              {MONTHS[month.m - 1]} {month.y}
            </Text>
            <Pressable
              onPress={() => shift(1)}
              disabled={atCurrentMonth}
              accessibilityRole="button"
              accessibilityLabel="Next month"
              accessibilityState={{ disabled: atCurrentMonth }}
              style={[styles.navBtn, { opacity: atCurrentMonth ? 0.3 : 1 }]}
              hitSlop={6}
            >
              <Feather name="chevron-right" size={22} color={colors.foreground} />
            </Pressable>
          </View>

          <View style={styles.week}>
            {WEEKDAYS.map((d, i) => (
              <Text
                key={i}
                style={[styles.weekday, { color: colors.mutedForeground }]}
                maxFontSizeMultiplier={1.4}
                importantForAccessibility="no"
              >
                {d}
              </Text>
            ))}
          </View>
          {monthGrid(month.y, month.m).map((week, wi) => (
            <View key={wi} style={styles.week}>
              {week.map((day, di) => {
                if (!day) return <View key={di} style={styles.cell} />;
                const disabled = day > today;
                const selected = inRange(day);
                const label = `${WEEKDAY_NAMES[di]}, ${MONTHS[month.m - 1]} ${Number(day.slice(8))}`;
                return (
                  <Pressable
                    key={day}
                    disabled={disabled}
                    onPress={() => setDraft((d) => applyRangeTap(d, day))}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ selected, disabled }}
                    style={[
                      styles.cell,
                      selected && { backgroundColor: colors.secondary, borderRadius: 10 },
                      (day === draft.from || day === draft.to) && { borderWidth: 2, borderColor: colors.accent, borderRadius: 10 },
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={1.4}
                      style={[
                        styles.dayText,
                        { color: disabled ? colors.mutedForeground : colors.foreground, opacity: disabled ? 0.4 : 1 },
                      ]}
                    >
                      {Number(day.slice(8))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}

          <Text style={[styles.summary, { color: colors.foreground }]} accessibilityLiveRegion="polite">
            {summary}
          </Text>
          <View style={styles.actions}>
            <Button title="Cancel" variant="outline" onPress={onCancel} style={{ flex: 1 }} wrap />
            <Button
              title="Apply"
              onPress={() => draft.from && onApply(draft.from, draft.to ?? draft.from)}
              disabled={!draft.from}
              style={{ flex: 1 }}
              wrap
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 22,
    borderWidth: 1,
    justifyContent: "center",
  },
  chipText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  notice: { marginTop: 8, fontSize: 13, fontFamily: "Inter_500Medium" },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    padding: 18,
    paddingBottom: 28,
  },
  sheetTitle: { fontSize: 20, fontFamily: "Inter_700Bold" },
  sheetSub: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 4, marginBottom: 12 },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  navBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  monthText: { fontSize: 16, fontFamily: "Inter_600SemiBold", flexShrink: 1, textAlign: "center" },
  week: { flexDirection: "row" },
  weekday: { flex: 1, textAlign: "center", fontSize: 12, fontFamily: "Inter_500Medium", paddingVertical: 4 },
  cell: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", margin: 1 },
  dayText: { fontSize: 15, fontFamily: "Inter_500Medium" },
  summary: { fontSize: 15, fontFamily: "Inter_600SemiBold", marginTop: 12, textAlign: "center" },
  actions: { flexDirection: "row", gap: 12, marginTop: 16 },
});

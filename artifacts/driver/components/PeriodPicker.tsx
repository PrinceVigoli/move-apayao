import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { formatManilaDay } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { font, minTarget, space, typography } from "@/constants/theme";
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
    <View style={{ marginBottom: space.lg }}>
      <ChoiceGroup label="Period">
        {PERIOD_CHIPS.map((chip) => (
          <ChoiceChip
            key={chip.key}
            label={chip.label}
            selected={selection.period === chip.key}
            accessibilityHint={chip.key === "custom" ? "Opens a date range picker" : undefined}
            onPress={() => {
              if (chip.key === "custom") {
                setSheetOpen(true);
                return;
              }
              setNotice(null);
              onChange({ period: chip.key });
            }}
          />
        ))}
      </ChoiceGroup>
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
    <BottomSheet
      visible
      onRequestClose={onCancel}
      title="Custom range"
      subtitle={`Up to ${maxDays} days, ending today or earlier.`}
      gap={0}
      footer={
        <>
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
        </>
      }
    >
          <View style={styles.sheetBody}>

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
          </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  notice: { ...typography.caption, marginTop: space.sm },
  sheetBody: { marginTop: space.md },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space.sm },
  navBtn: { width: minTarget, height: minTarget, alignItems: "center", justifyContent: "center" },
  monthText: { ...typography.bodyStrong, flexShrink: 1, textAlign: "center" },
  week: { flexDirection: "row" },
  weekday: { ...typography.overline, letterSpacing: 0, flex: 1, textAlign: "center", paddingVertical: space.xs },
  cell: { flex: 1, minHeight: 46, alignItems: "center", justifyContent: "center", margin: 1 },
  dayText: { ...typography.body, fontFamily: font.medium, fontSize: 15 },
  summary: { ...typography.bodyStrong, fontSize: 15, textAlign: "center" },
  actions: { flexDirection: "row", gap: space.md },
});

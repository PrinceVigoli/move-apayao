import React, { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { RangeSheet } from "@/components/PeriodPicker";
import { defaultCustomRange, manilaToday } from "@/lib/earnings-view";
import { useIsOffline } from "@/lib/network";
import {
  EXPORT_FORMATS,
  EXPORT_MAX_DAYS,
  EXPORT_PERIODS,
  EXPORT_OFFLINE_MESSAGE,
  type ExportFormat,
  type ExportPeriod,
  exportPeriodSummary,
  exportRangeFor,
} from "@/lib/trip-export";
import { TripExportError, downloadAndShareTripExport } from "@/lib/trip-export-download";

/**
 * "Export" button plus its sheet (Part 19): pick a period (This month / Last
 * month / This year / Custom up to 366 days) and a format (PDF / Excel), then
 * "Download". The file is fetched with the driver's token into the cache
 * folder and opened in the share sheet. Used by the Trike Trips screen and
 * the E-Jeep "My work" card; the server picks the layout from the account.
 */
export function ExportTripsButton({ style }: { style?: object }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        title="Export"
        variant="outline"
        onPress={() => setOpen(true)}
        accessibilityHint="Download your trip history as a PDF or Excel file"
        style={style}
        wrap
      />
      {open ? <ExportSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ExportSheet({ onClose }: { onClose: () => void }) {
  const colors = useColors();
  const offline = useIsOffline();
  const [period, setPeriod] = useState<ExportPeriod>("this-month");
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [format, setFormat] = useState<ExportFormat>("pdf");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const range = exportRangeFor(period, custom);

  if (picking) {
    return (
      <RangeSheet
        initial={custom ?? defaultCustomRange(manilaToday())}
        maxDays={EXPORT_MAX_DAYS}
        onCancel={() => setPicking(false)}
        onApply={(from, to) => {
          setCustom({ from, to });
          setPeriod("custom");
          setError(null);
          setPicking(false);
        }}
      />
    );
  }

  const download = async () => {
    if (busy) return;
    if (!range.ok) {
      setError(range.message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await downloadAndShareTripExport(range.from, range.to, format);
    } catch (e) {
      setError(e instanceof TripExportError ? e.message : "Could not download your trip history. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
            Export trip history
          </Text>
          <Text style={[styles.sub, { color: colors.mutedForeground }]}>
            Your own completed trips. Up to {EXPORT_MAX_DAYS} days.
          </Text>

          <Text style={[styles.label, { color: colors.foreground }]}>Period</Text>
          <View accessibilityRole="radiogroup" style={styles.chips}>
            {EXPORT_PERIODS.map((p) => (
              <Chip
                key={p.key}
                label={p.label}
                selected={period === p.key}
                hint={p.key === "custom" ? "Opens a date range picker" : undefined}
                onPress={() => {
                  setError(null);
                  if (p.key === "custom") {
                    setPicking(true);
                    return;
                  }
                  setPeriod(p.key);
                }}
              />
            ))}
          </View>
          <Text
            style={[styles.summary, { color: range.ok ? colors.foreground : colors.warning }]}
            accessibilityLiveRegion="polite"
          >
            {range.ok ? exportPeriodSummary(range.from, range.to) : range.message}
          </Text>

          <Text style={[styles.label, { color: colors.foreground }]}>Format</Text>
          <View accessibilityRole="radiogroup" style={styles.chips}>
            {EXPORT_FORMATS.map((f) => (
              <Chip key={f.key} label={f.label} selected={format === f.key} onPress={() => setFormat(f.key)} />
            ))}
          </View>

          {offline && !error ? (
            <Text style={[styles.note, { color: colors.warning }]} accessibilityLiveRegion="polite">
              {EXPORT_OFFLINE_MESSAGE}
            </Text>
          ) : null}
          {error ? (
            <Text style={[styles.note, { color: colors.destructive }]} accessibilityRole="alert" accessibilityLiveRegion="assertive">
              {error}
            </Text>
          ) : null}

          <View style={styles.actions}>
            <Button title="Close" variant="outline" onPress={onClose} style={{ flex: 1 }} wrap />
            <Button
              title="Download"
              onPress={() => void download()}
              loading={busy}
              disabled={!range.ok}
              style={{ flex: 1 }}
              wrap
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Chip({
  label,
  selected,
  onPress,
  hint,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  hint?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={[
        styles.chip,
        { borderColor: selected ? colors.accent : colors.border, backgroundColor: selected ? colors.secondary : "transparent" },
      ]}
    >
      <Text style={[styles.chipText, { color: colors.foreground }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, padding: 18, paddingBottom: 28 },
  title: { fontSize: 20, fontFamily: "Inter_700Bold" },
  sub: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 4 },
  label: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 16, marginBottom: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 22, borderWidth: 1, justifyContent: "center" },
  chipText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  summary: { fontSize: 14, fontFamily: "Inter_500Medium", marginTop: 10 },
  note: { fontSize: 14, fontFamily: "Inter_500Medium", marginTop: 14 },
  actions: { flexDirection: "row", gap: 12, marginTop: 18 },
});

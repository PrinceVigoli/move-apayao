import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { Notice } from "@/components/ui/Notice";
import { font, space, typography } from "@/constants/theme";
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
    <BottomSheet
      visible
      onRequestClose={onClose}
      title="Export trip history"
      subtitle={`Your own completed trips. Up to ${EXPORT_MAX_DAYS} days.`}
      gap={0}
    >
          <Text style={[styles.label, { color: colors.foreground }]}>Period</Text>
          <ChoiceGroup label="Period">
            {EXPORT_PERIODS.map((p) => (
              <ChoiceChip
                key={p.key}
                label={p.label}
                selected={period === p.key}
                accessibilityHint={p.key === "custom" ? "Opens a date range picker" : undefined}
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
          </ChoiceGroup>
          <Text
            style={[styles.summary, { color: range.ok ? colors.foreground : colors.warning }]}
            accessibilityLiveRegion="polite"
          >
            {range.ok ? exportPeriodSummary(range.from, range.to) : range.message}
          </Text>

          <Text style={[styles.label, { color: colors.foreground }]}>Format</Text>
          <ChoiceGroup label="Format">
            {EXPORT_FORMATS.map((f) => (
              <ChoiceChip key={f.key} label={f.label} selected={format === f.key} onPress={() => setFormat(f.key)} />
            ))}
          </ChoiceGroup>

          {offline && !error ? (
            <Notice tone="warning" icon="wifi-off" announce style={styles.note}>
              {EXPORT_OFFLINE_MESSAGE}
            </Notice>
          ) : null}
          {error ? (
            <Notice tone="error" style={styles.note}>
              {error}
            </Notice>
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
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  label: { ...typography.label, marginTop: space.lg, marginBottom: space.sm },
  summary: { ...typography.label, fontFamily: font.medium, marginTop: 10 },
  note: { marginTop: space.md },
  actions: { flexDirection: "row", gap: space.md, marginTop: space.lg },
});

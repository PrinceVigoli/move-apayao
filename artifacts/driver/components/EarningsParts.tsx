import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { WRONG_APP_BODY, WRONG_APP_TITLE } from "@/lib/wrong-app";
import { OFFLINE_ACTION_MESSAGE } from "@/lib/offline-errors";
import {
  type EarningsErrorKind,
  type MoneyLine,
  type StatItem,
  formatPeso,
  pesoA11yLabel,
} from "@/lib/earnings-view";

/**
 * Shared pieces of the Trike Earnings tab and the E-Jeep "My work" card.
 * Money values never truncate: rows wrap instead (large font sizes).
 */

export function StatGrid({ stats }: { stats: StatItem[] }) {
  const colors = useColors();
  return (
    <View style={styles.statGrid}>
      {stats.map((s) => (
        <View
          key={s.key}
          accessible
          accessibilityLabel={s.a11y}
          style={[styles.stat, { borderColor: colors.border, backgroundColor: colors.muted }]}
        >
          <Text style={[styles.statValue, { color: colors.foreground }]}>{s.value}</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>{s.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function MoneyRows({ lines, total, totalLabel }: { lines: MoneyLine[]; total?: number; totalLabel?: string }) {
  const colors = useColors();
  return (
    <View>
      {lines.map((l) => (
        <View
          key={l.key}
          accessible
          accessibilityLabel={`${l.label}, ${pesoA11yLabel(l.amount)}`}
          style={[styles.moneyRow, { borderBottomColor: colors.border }]}
        >
          <Text style={[styles.moneyLabel, { color: colors.mutedForeground }]}>{l.label}</Text>
          <Text style={[styles.moneyValue, { color: colors.foreground }]}>{formatPeso(l.amount)}</Text>
        </View>
      ))}
      {total !== undefined && totalLabel ? (
        <View accessible accessibilityLabel={`${totalLabel}, ${pesoA11yLabel(total)}`} style={styles.moneyRow}>
          <Text style={[styles.moneyLabel, styles.bold, { color: colors.foreground }]}>{totalLabel}</Text>
          <Text style={[styles.moneyValue, styles.bold, { color: colors.foreground }]}>{formatPeso(total)}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Saved data on screen while offline, or after a refresh that failed. */
export function SavedDataNote({ offline }: { offline: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.note, { borderColor: colors.warning }]} accessibilityRole="text">
      <Feather name="clock" size={15} color={colors.warning} />
      <Text style={[styles.noteText, { color: colors.foreground }]}>
        {offline
          ? "Saved information. It will update when you have signal."
          : "Couldn't refresh. Showing saved information."}
      </Text>
    </View>
  );
}

/** No data to show: offline with nothing saved, or an error answer. */
export function LoadProblem({
  kind,
  serverMessage,
  onRetry,
  onResetPeriod,
}: {
  kind: EarningsErrorKind | "offline_waiting";
  serverMessage?: string;
  onRetry: () => void;
  onResetPeriod: () => void;
}) {
  const colors = useColors();
  let title = "Couldn't load this period.";
  let body: string | null = "Please try again.";
  if (kind === "offline" || kind === "offline_waiting") {
    title = "You're offline.";
    body = kind === "offline" ? OFFLINE_ACTION_MESSAGE : "This will load when you have signal.";
  } else if (kind === "wrong_app") {
    title = WRONG_APP_TITLE;
    body = WRONG_APP_BODY;
  } else if (kind === "bad_request") {
    title = "That period can't be shown.";
    body = serverMessage ?? "Choose another period.";
  }
  return (
    <View style={styles.problem} accessibilityRole="alert">
      <Feather
        name={kind === "offline" || kind === "offline_waiting" ? "wifi-off" : "alert-circle"}
        size={36}
        color={colors.mutedForeground}
      />
      <Text style={[styles.problemTitle, { color: colors.foreground }]}>{title}</Text>
      {body ? <Text style={[styles.problemBody, { color: colors.mutedForeground }]}>{body}</Text> : null}
      {kind === "bad_request" ? (
        <Button title="Show today" variant="outline" onPress={onResetPeriod} wrap />
      ) : kind === "wrong_app" || kind === "offline_waiting" ? null : (
        <Button title="Try again" variant="outline" onPress={onRetry} wrap />
      )}
    </View>
  );
}

/** The server's `{ error }` text for a 400, if any. */
export function serverErrorText(err: unknown): string | undefined {
  const msg = (err as { data?: { error?: unknown } | null } | null)?.data?.error;
  return typeof msg === "string" && msg ? msg : undefined;
}

const styles = StyleSheet.create({
  statGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  stat: {
    flexGrow: 1,
    flexBasis: "45%",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 12,
  },
  statValue: { fontSize: 20, fontFamily: "Inter_700Bold" },
  statLabel: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 2 },
  moneyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  moneyLabel: { fontSize: 15, fontFamily: "Inter_400Regular", flexShrink: 1 },
  moneyValue: { fontSize: 15, fontFamily: "Inter_600SemiBold", marginLeft: "auto" },
  bold: { fontFamily: "Inter_700Bold" },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 14,
  },
  noteText: { flex: 1, fontSize: 13, fontFamily: "Inter_500Medium" },
  problem: { alignItems: "center", gap: 10, paddingVertical: 36, paddingHorizontal: 12 },
  problemTitle: { fontSize: 17, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  problemBody: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center" },
});

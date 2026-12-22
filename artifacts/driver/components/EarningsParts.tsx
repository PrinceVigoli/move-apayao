import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { font, space, typography } from "@/constants/theme";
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
  return (
    <StatRow>
      {stats.map((s) => (
        <StatTile
          key={s.key}
          label={s.label}
          value={s.value}
          accessibilityLabel={s.a11y}
          variant="flat"
          style={styles.stat}
        />
      ))}
    </StatRow>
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
  return (
    <Notice tone="warning" icon="clock" announce={false} style={styles.note}>
      {offline
        ? "Saved information. It will update when you have signal."
        : "Couldn't refresh. Showing saved information."}
    </Notice>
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
  const offlineKind = kind === "offline" || kind === "offline_waiting";
  return (
    <StateView
      kind={offlineKind ? "offline" : "error"}
      title={title}
      body={body ?? undefined}
      action={
        kind === "bad_request"
          ? { title: "Show today", onPress: onResetPeriod }
          : kind === "wrong_app" || kind === "offline_waiting"
            ? undefined
            : { title: "Try again", onPress: onRetry }
      }
      style={styles.problem}
    />
  );
}

/** The server's `{ error }` text for a 400, if any. */
export function serverErrorText(err: unknown): string | undefined {
  const msg = (err as { data?: { error?: unknown } | null } | null)?.data?.error;
  return typeof msg === "string" && msg ? msg : undefined;
}

const styles = StyleSheet.create({
  stat: { flexBasis: "40%" },
  moneyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: space.md,
    minHeight: 44,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  moneyLabel: { ...typography.body, fontSize: 15, flexShrink: 1 },
  moneyValue: { ...typography.bodyStrong, fontSize: 15, marginLeft: "auto" },
  bold: { fontFamily: font.bold },
  note: { marginBottom: space.md },
  problem: { paddingVertical: space.xxl, paddingHorizontal: space.md },
});

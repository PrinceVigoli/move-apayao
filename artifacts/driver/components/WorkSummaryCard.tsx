import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatManilaDay,
  getGetMyWorkSummaryQueryKey,
  useGetMyWorkSummary,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { font, space, typography } from "@/constants/theme";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { PeriodPicker } from "@/components/PeriodPicker";
import { ExportTripsButton } from "@/components/ExportTripsSheet";
import { LoadProblem, SavedDataNote, StatGrid, serverErrorText } from "@/components/EarningsParts";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { APP_VARIANT } from "@/lib/app-variant";
import { useIsOffline } from "@/lib/network";
import {
  type PeriodSelection,
  classifyEarningsError,
  formatKm,
  minutesA11yLabel,
  minutesLabel,
  retryEarnings,
  unmeasuredCaveat,
  workSummaryParams,
  workSummaryStats,
} from "@/lib/earnings-view";

/**
 * E-Jeep "My work" card (Part 18): trips, measured km, passengers and time on
 * trips for a period. No pesos: no e-jeep fare exists. LGU build only, and not
 * for an e-trike account (it has no work summary); the C-trike build never
 * calls the work-summary endpoint. While the profile is not known yet (mode
 * null, e.g. an offline cold start) the card shows as today, with its saved data.
 */
export function WorkSummaryCard({ enabled }: { enabled: boolean }) {
  const mode = useDriverGate().mode;
  if (APP_VARIANT !== "ejeep" || mode === "etrike") return null;
  return <WorkSummary enabled={enabled} />;
}

function WorkSummary({ enabled }: { enabled: boolean }) {
  const colors = useColors();
  const offline = useIsOffline();
  const [selection, setSelection] = useState<PeriodSelection>({ period: "today" });
  const params = workSummaryParams(selection);
  const query = useGetMyWorkSummary(params, {
    query: { queryKey: getGetMyWorkSummaryQueryKey(params), enabled, retry: retryEarnings },
  });
  const { data, error, isError, isPending, fetchStatus } = query;
  useRefetchOnReturn(() => query.refetch({ cancelRefetch: false }), enabled);
  const caveat = data ? unmeasuredCaveat(data.unmeasuredRuns) : null;

  return (
    <>
      <Text style={[styles.sectionTitle, { color: colors.foreground }]} accessibilityRole="header">
        My work
      </Text>
      <Card style={{ marginBottom: space.xl, gap: space.md }}>
        <PeriodPicker selection={selection} onChange={setSelection} />
        {data && (offline || isError) ? <SavedDataNote offline={offline} /> : null}
        {data ? (
          <>
            <Text style={[styles.period, { color: colors.mutedForeground }]}>
              {data.period.from === data.period.to
                ? formatManilaDay(data.period.from)
                : `${formatManilaDay(data.period.from)} – ${formatManilaDay(data.period.to)}`}
            </Text>
            <StatGrid stats={workSummaryStats(data)} />
            {caveat ? <Text style={[styles.caveat, { color: colors.mutedForeground }]}>{caveat}</Text> : null}
            {data.runs === 0 ? (
              <Text style={[styles.empty, { color: colors.mutedForeground }]}>No completed trips in this period.</Text>
            ) : data.byDay.length > 1 ? (
              <View>
                {data.byDay.map((d) => (
                  <View
                    key={d.date}
                    accessible
                    accessibilityLabel={`${formatManilaDay(d.date)}, ${d.runs} ${d.runs === 1 ? "trip" : "trips"}, ${formatKm(d.km)}, ${d.passengers} passengers, ${minutesA11yLabel(d.activeMinutes)}`}
                    style={[styles.dayRow, { borderBottomColor: colors.border }]}
                  >
                    <Text style={[styles.dayDate, { color: colors.foreground }]}>{formatManilaDay(d.date)}</Text>
                    <Text style={[styles.daySub, { color: colors.mutedForeground }]}>
                      {d.runs} {d.runs === 1 ? "trip" : "trips"} · {formatKm(d.km)} · {d.passengers} passengers ·{" "}
                      {minutesLabel(d.activeMinutes)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        ) : !enabled ? null : isPending && fetchStatus === "paused" ? (
          <LoadProblem kind="offline_waiting" onRetry={() => void query.refetch()} onResetPeriod={() => setSelection({ period: "today" })} />
        ) : isPending ? (
          <Skeleton style={{ height: 90, width: "100%" }} />
        ) : (
          <LoadProblem
            kind={classifyEarningsError(error)}
            serverMessage={serverErrorText(error)}
            onRetry={() => void query.refetch()}
            onResetPeriod={() => setSelection({ period: "today" })}
          />
        )}
        <ExportTripsButton />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { ...typography.section, marginBottom: space.md, marginTop: space.xs },
  period: { ...typography.caption },
  caveat: { ...typography.caption, fontFamily: font.regular },
  empty: { ...typography.bodySm },
  dayRow: { paddingVertical: 10, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth },
  dayDate: { ...typography.bodyStrong, fontSize: 15 },
  daySub: { ...typography.caption, fontFamily: font.regular, marginTop: 2 },
});

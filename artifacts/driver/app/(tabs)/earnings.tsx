import React, { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Redirect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  type EarningsTrip,
  formatManilaDay,
  formatManilaTime,
  getGetMyEarningsQueryKey,
  useGetMyEarnings,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { PeriodPicker } from "@/components/PeriodPicker";
import { LoadProblem, MoneyRows, SavedDataNote, StatGrid, serverErrorText } from "@/components/EarningsParts";
import { APP_VARIANT } from "@/lib/app-variant";
import { useIsOffline } from "@/lib/network";
import {
  EARNINGS_FOOTNOTE,
  type PeriodSelection,
  breakdownLines,
  classifyEarningsError,
  earningsQueryParams,
  earningsStats,
  formatKm,
  formatPeso,
  manilaDateOfIso,
  pesoA11yLabel,
  retryEarnings,
  totalsLines,
  tripKey,
  unmeasuredCaveat,
} from "@/lib/earnings-view";

/**
 * Earnings tab (Part 18). Trike build only: the E-Jeep build hides the tab and
 * never calls the trike endpoint (it has no fares; see the "My work" card on
 * Profile). The shared SOS slot (SosOverlay) floats over this tab, so the
 * screen places no SOS button of its own.
 */
export default function EarningsScreen() {
  if (APP_VARIANT !== "trike") return <Redirect href="/" />;
  return <TrikeEarnings />;
}

function TrikeEarnings() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const queryClient = useQueryClient();
  const offline = useIsOffline();
  const [selection, setSelection] = useState<PeriodSelection>({ period: "today" });

  const params = earningsQueryParams(selection);
  const query = useGetMyEarnings(params, {
    query: { queryKey: getGetMyEarningsQueryKey(params), retry: retryEarnings },
  });
  const { data, error, isError, isPending, fetchStatus, isRefetching } = query;

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [getGetMyEarningsQueryKey()[0]] });

  const errorKind = isError ? classifyEarningsError(error) : null;
  const t = data?.totals;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={refresh} tintColor={colors.primary} />
        }
        contentContainerStyle={{
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 160, // clear of the tab bar and the SOS slot
          paddingHorizontal: 16,
        }}
      >
        <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
          Earnings
        </Text>
        <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
          {data ? periodText(data.period.from, data.period.to) : " "}
        </Text>

        <PeriodPicker selection={selection} onChange={setSelection} />

        {data && (offline || isError) ? <SavedDataNote offline={offline} /> : null}

        {data && t ? (
          <>
            <Card style={styles.totalCard}>
              <View accessible accessibilityLabel={`Cash collected, ${pesoA11yLabel(t.fare)}`}>
                <Text style={[styles.totalLabel, { color: colors.mutedForeground }]}>Cash collected</Text>
                <Text style={[styles.totalValue, { color: colors.foreground }]}>{formatPeso(t.fare)}</Text>
              </View>
              {t.trips > 0 ? (
                <View style={{ marginTop: 12 }}>
                  <MoneyRows lines={totalsLines(t)} />
                </View>
              ) : null}
            </Card>

            <StatGrid stats={earningsStats(t)} />
            {unmeasuredCaveat(t.unmeasuredTrips, "trip") ? (
              <Text style={[styles.caveat, { color: colors.mutedForeground }]}>
                {unmeasuredCaveat(t.unmeasuredTrips, "trip")}
              </Text>
            ) : null}

            {t.trips === 0 ? (
              <View style={styles.empty}>
                <Feather name="inbox" size={40} color={colors.mutedForeground} />
                <Text style={[styles.emptyText, { color: colors.foreground }]}>No trips in this period</Text>
                <Text style={[styles.emptySub, { color: colors.mutedForeground }]}>
                  Completed trips will show up here.
                </Text>
              </View>
            ) : (
              <>
                <Text style={[styles.sectionTitle, { color: colors.foreground }]} accessibilityRole="header">
                  By day
                </Text>
                <View style={{ gap: 8 }}>
                  {data.byDay.map((d) => (
                    <Card
                      key={d.date}
                      style={styles.dayRow}
                      accessible
                      accessibilityLabel={`${formatManilaDay(d.date)}, ${d.trips} ${d.trips === 1 ? "trip" : "trips"}, ${formatKm(d.km)}, ${pesoA11yLabel(d.fare)}`}
                    >
                      <View style={{ flexShrink: 1 }}>
                        <Text style={[styles.dayDate, { color: colors.foreground }]}>{formatManilaDay(d.date)}</Text>
                        <Text style={[styles.daySub, { color: colors.mutedForeground }]}>
                          {d.trips} {d.trips === 1 ? "trip" : "trips"} · {formatKm(d.km)}
                        </Text>
                      </View>
                      <Text style={[styles.dayAmount, { color: colors.primaryStrong }]}>{formatPeso(d.fare)}</Text>
                    </Card>
                  ))}
                </View>

                <Text style={[styles.sectionTitle, { color: colors.foreground }]} accessibilityRole="header">
                  Trips ({data.tripsTotal})
                </Text>
                <TripRows trips={data.trips} />
                {data.nextOffset !== null ? (
                  <MoreTrips selection={selection} offset={data.nextOffset} />
                ) : null}
              </>
            )}

            <Text style={[styles.footnote, { color: colors.mutedForeground }]}>{EARNINGS_FOOTNOTE}</Text>
          </>
        ) : isPending && fetchStatus === "paused" ? (
          <LoadProblem kind="offline_waiting" onRetry={refresh} onResetPeriod={() => setSelection({ period: "today" })} />
        ) : isPending ? (
          <View style={{ gap: 12 }} accessibilityLabel="Loading earnings">
            <Card><Skeleton style={{ height: 70, width: "100%" }} /></Card>
            <Card><Skeleton style={{ height: 120, width: "100%" }} /></Card>
          </View>
        ) : (
          <LoadProblem
            kind={errorKind ?? "other"}
            serverMessage={serverErrorText(error)}
            onRetry={() => void query.refetch()}
            onResetPeriod={() => setSelection({ period: "today" })}
          />
        )}
      </ScrollView>
    </View>
  );
}

function periodText(from: string, to: string): string {
  return from === to ? formatManilaDay(from) : `${formatManilaDay(from)} – ${formatManilaDay(to)}`;
}

/** The next page of trips (its own persisted query); chains further pages. */
function MoreTrips({ selection, offset }: { selection: PeriodSelection; offset: number }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const params = earningsQueryParams(selection, offset);
  const page = useGetMyEarnings(params, {
    query: { queryKey: getGetMyEarningsQueryKey(params), enabled: open, retry: retryEarnings },
  });
  if (!open) {
    return (
      <Button title="Show more trips" variant="outline" onPress={() => setOpen(true)} style={{ marginTop: 10 }} wrap />
    );
  }
  if (page.data) {
    return (
      <View style={{ marginTop: 8 }}>
        <TripRows trips={page.data.trips} />
        {page.data.nextOffset !== null ? <MoreTrips selection={selection} offset={page.data.nextOffset} /> : null}
      </View>
    );
  }
  if (page.isError) {
    return (
      <View style={{ marginTop: 10, gap: 8 }}>
        <Text style={{ color: colors.mutedForeground }}>Couldn't load more trips.</Text>
        <Button title="Try again" variant="outline" onPress={() => void page.refetch()} wrap />
      </View>
    );
  }
  return <Skeleton style={{ height: 60, width: "100%", marginTop: 10 }} />;
}

function TripRows({ trips }: { trips: EarningsTrip[] }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  return (
    <View style={{ gap: 8 }}>
      {trips.map((trip) => {
        const key = tripKey(trip);
        return (
          <TripRow
            key={key}
            trip={trip}
            open={openKey === key}
            onToggle={() => setOpenKey((k) => (k === key ? null : key))}
          />
        );
      })}
    </View>
  );
}

function TripRow({ trip, open, onToggle }: { trip: EarningsTrip; open: boolean; onToggle: () => void }) {
  const colors = useColors();
  const place = [trip.pickupLabel, trip.dropoffLabel].filter(Boolean).join(" → ");
  const walkUp = trip.source === "walk_up";
  const when = `${formatManilaDay(manilaDateOfIso(trip.completedAt))}, ${formatManilaTime(trip.completedAt)}`;
  return (
    <Card style={{ padding: 0 }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${walkUp ? "Walk-up trip" : "Trip"}, ${when}${place ? `, ${place}` : ""}, ${pesoA11yLabel(trip.fare)}`}
        accessibilityHint={open ? "Hides the fare breakdown" : "Shows the fare breakdown"}
        style={styles.tripHead}
      >
        <View style={{ flexShrink: 1, flexGrow: 1 }}>
          <Text style={[styles.tripWhen, { color: colors.foreground }]}>
            {when}
            {walkUp ? "  · Walk-up" : ""}
          </Text>
          {place ? <Text style={[styles.tripPlace, { color: colors.mutedForeground }]}>{place}</Text> : null}
        </View>
        <Text style={[styles.tripFare, { color: colors.foreground }]}>{formatPeso(trip.fare)}</Text>
        <Feather name={open ? "chevron-up" : "chevron-down"} size={18} color={colors.mutedForeground} />
      </Pressable>
      {open ? (
        <View style={[styles.tripBody, { borderTopColor: colors.border }]}>
          <Text style={[styles.detail, { color: colors.mutedForeground }]}>
            {trip.passengers} {trip.passengers === 1 ? "passenger" : "passengers"}
            {trip.routeKm !== null ? ` · Route distance ${formatKm(trip.routeKm)}` : ""}
            {" · "}
            {trip.km !== null ? `${formatKm(trip.km)} driven` : "Distance not measured"}
          </Text>
          {/* Walk-ups have no breakdown: just "Walk-up fare (entered by you)". */}
          <MoneyRows
            lines={trip.breakdown ? breakdownLines(trip.breakdown) : []}
            total={trip.fare}
            totalLabel={trip.fareLabel}
          />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  title: { fontSize: 28, fontFamily: "Inter_700Bold" },
  subtitle: { fontSize: 14, fontFamily: "Inter_400Regular", marginBottom: 14 },
  totalCard: { marginBottom: 14 },
  totalLabel: { fontSize: 14, fontFamily: "Inter_500Medium" },
  totalValue: { fontSize: 34, fontFamily: "Inter_700Bold", marginTop: 2 },
  caveat: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 8 },
  sectionTitle: { fontSize: 18, fontFamily: "Inter_600SemiBold", marginTop: 24, marginBottom: 12 },
  dayRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 12,
    padding: 14,
  },
  dayDate: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  daySub: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 2 },
  dayAmount: { fontSize: 17, fontFamily: "Inter_700Bold", marginLeft: "auto" },
  tripHead: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    padding: 14,
    minHeight: 56,
  },
  tripWhen: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  tripPlace: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 2 },
  tripFare: { fontSize: 16, fontFamily: "Inter_700Bold", marginLeft: "auto" },
  tripBody: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingBottom: 8, paddingTop: 10 },
  detail: { fontSize: 13, fontFamily: "Inter_400Regular", marginBottom: 4 },
  empty: { alignItems: "center", paddingVertical: 36, gap: 6 },
  emptyText: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  emptySub: { fontSize: 14, fontFamily: "Inter_400Regular" },
  footnote: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 24, textAlign: "center" },
});

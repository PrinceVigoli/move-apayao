import React, { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  Linking,
} from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import {
  useListDriverChargingStations,
  getListDriverChargingStationsQueryKey,
  type DriverChargingStation,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useLocation, APAYAO_FALLBACK } from "@/hooks/useLocation";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";

import { CHARGING_CACHE_KEY as CACHE_KEY } from "@/lib/session";

function parseCache(raw: string): DriverChargingStation[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(
      (s): s is DriverChargingStation =>
        !!s &&
        typeof s === "object" &&
        typeof s.name === "string" &&
        typeof s.id === "string" &&
        Number.isFinite(s.lat) &&
        Number.isFinite(s.lon),
    );
  } catch {
    return null;
  }
}

function haversineKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function openDirections(lat: number, lon: number) {
  Linking.openURL(
    `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`,
  ).catch(() => {});
}

export default function ChargingScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const loc = useLocation();

  // The hook falls back to the Apayao centre without a fix; only send a real position.
  const hasFix = !loc.loading && !loc.isFallback;
  const params = hasFix ? { lat: loc.lat, lon: loc.lon } : undefined;

  const query = useListDriverChargingStations(params, {
    query: {
      queryKey: getListDriverChargingStationsQueryKey(params),
      enabled: !loc.loading,
    },
  });
  const { data, error, isLoading, isError, isRefetching, refetch } = query;
  // Only a failure with no HTTP status (network/offline) falls back to the saved list.
  const isNetworkError =
    isError && typeof (error as { status?: unknown } | null)?.status !== "number";

  const [cached, setCached] = useState<DriverChargingStation[] | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(CACHE_KEY)
      .then((raw) => {
        const parsed = raw ? parseCache(raw) : null;
        if (parsed) setCached(parsed);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!data) return;
    setCached(data);
    AsyncStorage.setItem(CACHE_KEY, JSON.stringify(data)).catch(() => {});
  }, [data]);

  const showingCache = isNetworkError && !data && !!cached;

  const stations = useMemo<DriverChargingStation[]>(() => {
    if (data) return data;
    if (!showingCache || !cached) return [];
    const withDistance = cached.map((s) => ({
      ...s,
      distanceKm: hasFix
        ? Math.round(haversineKm(loc.lat, loc.lon, s.lat, s.lon) * 10) / 10
        : null,
    }));
    return withDistance.sort((a, b) =>
      a.distanceKm != null && b.distanceKm != null
        ? a.distanceKm - b.distanceKm
        : a.name.localeCompare(b.name),
    );
  }, [data, showingCache, cached, hasFix, loc.lat, loc.lon]);

  const region = useMemo(() => {
    const pts = stations.map((s) => ({ latitude: s.lat, longitude: s.lon }));
    if (hasFix) pts.push({ latitude: loc.lat, longitude: loc.lon });
    if (pts.length === 0) {
      return {
        latitude: APAYAO_FALLBACK.lat,
        longitude: APAYAO_FALLBACK.lon,
        latitudeDelta: 0.3,
        longitudeDelta: 0.3,
      };
    }
    const lats = pts.map((p) => p.latitude);
    const lons = pts.map((p) => p.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    return {
      latitude: (minLat + maxLat) / 2,
      longitude: (minLon + maxLon) / 2,
      latitudeDelta: Math.max((maxLat - minLat) * 1.6, 0.02),
      longitudeDelta: Math.max((maxLon - minLon) * 1.6, 0.02),
    };
    // Frame once per list change, not on every GPS tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations, hasFix]);

  const loading = loc.loading || (isLoading && !showingCache);
  const failed = isError && !data && !showingCache;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={() => void refetch()}
            tintColor={colors.primary}
          />
        }
        contentContainerStyle={{
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 100,
          paddingHorizontal: 16,
        }}
      >
        <Text style={[styles.title, { color: colors.foreground }]}>
          Charging
        </Text>
        <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
          Charging stations for your vehicle
        </Text>

        {showingCache && (
          <View
            style={[
              styles.note,
              { backgroundColor: colors.muted, borderColor: colors.border },
            ]}
          >
            <Feather name="wifi-off" size={14} color={colors.mutedForeground} />
            <Text style={[styles.noteText, { color: colors.mutedForeground }]}>
              Showing saved list — you're offline.
            </Text>
          </View>
        )}

        {loading ? (
          <View style={{ gap: 12 }}>
            <Skeleton style={{ height: 220 }} />
            <Skeleton style={{ height: 96 }} />
            <Skeleton style={{ height: 96 }} />
          </View>
        ) : failed ? (
          <Card style={styles.stateCard}>
            <Feather name="alert-circle" size={28} color={colors.destructive} />
            <Text style={[styles.stateText, { color: colors.foreground }]}>
              Couldn't load charging stations.
            </Text>
            <Button title="Retry" onPress={() => void refetch()} />
          </Card>
        ) : stations.length === 0 ? (
          <Card style={styles.stateCard}>
            <Feather name="zap" size={28} color={colors.mutedForeground} />
            <Text style={[styles.stateText, { color: colors.mutedForeground }]}>
              No charging stations added yet.
            </Text>
          </Card>
        ) : (
          <>
            <View
              style={[styles.map, { backgroundColor: colors.muted }]}
              accessibilityLabel="Map of charging stations"
            >
              <MapView
                provider={PROVIDER_GOOGLE}
                style={StyleSheet.absoluteFill}
                initialRegion={region}
                showsUserLocation={hasFix}
                showsMyLocationButton={false}
                toolbarEnabled={false}
              >
                {stations.map((s) => (
                  <Marker
                    key={s.id}
                    coordinate={{ latitude: s.lat, longitude: s.lon }}
                    title={s.name}
                    description={s.openingHours ?? undefined}
                  />
                ))}
              </MapView>
            </View>

            <View style={{ gap: 12, marginTop: 16 }}>
              {stations.map((s) => {
                const detail = [
                  s.chargerType,
                  s.spots != null
                    ? `${s.spots} ${s.spots === 1 ? "spot" : "spots"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <Card key={s.id} style={styles.station}>
                    <View style={styles.stationHead}>
                      <Text
                        style={[styles.stationName, { color: colors.foreground }]}
                        numberOfLines={2}
                      >
                        {s.name}
                      </Text>
                      {s.distanceKm != null && (
                        <Text
                          style={[styles.distance, { color: colors.primary }]}
                        >
                          {s.distanceKm.toFixed(1)} km
                        </Text>
                      )}
                    </View>
                    {!!s.openingHours && (
                      <View style={styles.row}>
                        <Feather
                          name="clock"
                          size={14}
                          color={colors.mutedForeground}
                        />
                        <Text
                          style={[
                            styles.rowText,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {s.openingHours}
                        </Text>
                      </View>
                    )}
                    {!!detail && (
                      <View style={styles.row}>
                        <Feather
                          name="zap"
                          size={14}
                          color={colors.mutedForeground}
                        />
                        <Text
                          style={[
                            styles.rowText,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {detail}
                        </Text>
                      </View>
                    )}
                    <Button
                      title="Directions"
                      variant="outline"
                      size="sm"
                      icon={
                        <Feather
                          name="navigation"
                          size={14}
                          color={colors.primaryStrong}
                        />
                      }
                      onPress={() => openDirections(s.lat, s.lon)}
                    />
                  </Card>
                );
              })}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  title: { fontSize: 28, fontWeight: "700" },
  subtitle: { fontSize: 14, marginTop: 4, marginBottom: 16 },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 12,
  },
  noteText: { fontSize: 13, flex: 1 },
  map: { height: 220, borderRadius: 16, overflow: "hidden" },
  station: { padding: 14, gap: 8 },
  stationHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
  },
  stationName: { fontSize: 16, fontWeight: "600", flex: 1 },
  distance: { fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowText: { fontSize: 13, flex: 1 },
  stateCard: { padding: 24, alignItems: "center", gap: 12 },
  stateText: { fontSize: 15, textAlign: "center" },
});

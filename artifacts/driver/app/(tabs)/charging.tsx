import React, { useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, RefreshControl, Linking } from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import AsyncStorage from "@react-native-async-storage/async-storage";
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
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { PageTitle, TabScreen } from "@/components/ui/TabScreen";
import { font, radius, space, typography } from "@/constants/theme";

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
    <TabScreen
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => void refetch()}
          tintColor={colors.accent}
        />
      }
    >
      <PageTitle title="Charging" subtitle="Charging stations for your vehicle" />

      {showingCache && (
        <Notice tone="warning" icon="wifi-off" announce={false} style={styles.note}>
          Saved list. It will update when you have signal.
        </Notice>
      )}

      {loading ? (
        <View
          style={{ gap: space.md }}
          accessible
          accessibilityLabel="Loading charging stations"
        >
          <Skeleton style={{ height: 220 }} />
          <Skeleton style={{ height: 96 }} />
          <Skeleton style={{ height: 96 }} />
        </View>
      ) : failed ? (
        <Card>
          <StateView
            kind="error"
            title="Couldn't load charging stations."
            body="Check your signal and try again."
            action={{ title: "Try again", onPress: () => void refetch() }}
            style={styles.state}
          />
        </Card>
      ) : stations.length === 0 ? (
        <Card>
          <StateView
            kind="empty"
            icon="zap"
            title="No charging stations yet"
            body="Stations will show here once they are added. Pull down to check again."
            style={styles.state}
          />
        </Card>
      ) : (
        <>
          <View
            style={[styles.map, { backgroundColor: colors.muted, borderColor: colors.border }]}
            accessible
            accessibilityLabel={`Map of ${stations.length} charging ${stations.length === 1 ? "station" : "stations"}. The list below has the same stations.`}
          >
            <MapView
              provider={PROVIDER_GOOGLE}
              style={StyleSheet.absoluteFill}
              initialRegion={region}
              showsUserLocation={hasFix}
              showsMyLocationButton={false}
              toolbarEnabled={false}
              // L1: inside the page scroll, so dragging on the map scrolls the page.
              scrollEnabled={false}
              zoomEnabled={false}
              rotateEnabled={false}
              pitchEnabled={false}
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

          <View style={{ gap: space.md, marginTop: space.lg }}>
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
                      accessibilityRole="header"
                    >
                      {s.name}
                    </Text>
                    {s.distanceKm != null && (
                      <Text style={[styles.distance, { color: colors.primaryText }]}>
                        {s.distanceKm.toFixed(1)} km
                      </Text>
                    )}
                  </View>
                  {!!s.openingHours && (
                    <View style={styles.row}>
                      <Feather name="clock" size={16} color={colors.mutedForeground} />
                      <Text style={[styles.rowText, { color: colors.mutedForeground }]}>
                        {s.openingHours}
                      </Text>
                    </View>
                  )}
                  {!!detail && (
                    <View style={styles.row}>
                      <Feather name="zap" size={16} color={colors.mutedForeground} />
                      <Text style={[styles.rowText, { color: colors.mutedForeground }]}>
                        {detail}
                      </Text>
                    </View>
                  )}
                  <Button
                    title="Directions"
                    variant="outline"
                    accessibilityLabel={`Directions to ${s.name}`}
                    accessibilityHint="Opens Google Maps"
                    icon={<Feather name="external-link" size={16} color={colors.foreground} />}
                    onPress={() => openDirections(s.lat, s.lon)}
                    style={styles.directions}
                  />
                </Card>
              );
            })}
          </View>
        </>
      )}
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  note: { marginBottom: space.md },
  state: { paddingVertical: space.lg, paddingHorizontal: space.sm },
  map: { height: 220, borderRadius: radius.lg, borderWidth: 1, overflow: "hidden" },
  station: { gap: space.sm },
  stationHead: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "flex-start",
    columnGap: space.sm,
  },
  stationName: { ...typography.h3, flex: 1, minWidth: 160 },
  distance: { ...typography.h3, fontFamily: font.bold },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  rowText: { ...typography.bodySm, flex: 1 },
  directions: { marginTop: space.xs },
});

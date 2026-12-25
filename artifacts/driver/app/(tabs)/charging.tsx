import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, RefreshControl, Linking } from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import { Feather } from "@expo/vector-icons";
import {
  useListDriverChargingStations,
  getListDriverChargingStationsQueryKey,
  type DriverChargingStation,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useLocation, APAYAO_FALLBACK } from "@/hooks/useLocation";
import { useMapCamera } from "@/hooks/useMapCamera";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { useRefetchOnReturn } from "@/hooks/useRefetchOnReturn";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { PageTitle, TabScreen } from "@/components/ui/TabScreen";
import { LguVehiclePin } from "@/components/LguVehiclePin";
import { NAME_BUBBLE, PinMarker } from "@/components/PinMarker";
import { font, radius, space, typography } from "@/constants/theme";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { useNoAnswer } from "@/hooks/useDataView";
import { chargingView, parseStations, savedStations, stationsByDistance } from "@/lib/charging-view";
import { dataView } from "@/lib/lgu-signal";
import { LIGHT_MAP_STYLE } from "@/lib/map-style";
import { useIsOffline } from "@/lib/network";
import { CHARGING_CACHE_KEY as CACHE_KEY } from "@/lib/session";

function openDirections(lat: number, lon: number) {
  Linking.openURL(
    `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`,
  ).catch(() => {});
}

export default function ChargingScreen() {
  const colors = useColors();
  const loc = useLocation();
  const queryClient = useQueryClient();
  const deviceOffline = useIsOffline();
  // The LGU build draws the driver's own vehicle; the C-trike build, or an
  // account not known yet, the phone's blue dot.
  const mode = useDriverGate().mode;
  const vehicle = mode === "ejeep" || mode === "etrike" ? mode : null;

  // The hook falls back to the Apayao centre without a fix; only send a real position.
  const hasFix = !loc.loading && !loc.isFallback;
  const params = hasFix ? { lat: loc.lat, lon: loc.lon } : undefined;

  const query = useListDriverChargingStations(params, {
    query: {
      queryKey: getListDriverChargingStationsQueryKey(params),
      enabled: !loc.loading,
    },
  });
  const { data, refetch } = query;
  const offline = useNoAnswer(query) || deviceOffline;

  useRefetchOnReturn(() => {
    void loc.refresh();
    // The first time the list waits for the position.
    if (!loc.loading) void refetch({ cancelRefetch: false });
  });
  // Spinner only for a pull of the driver, not each time the tab opens.
  const pull = usePullToRefresh(() => Promise.all([loc.refresh(), refetch()]));

  // At a new place the list is asked for again. Until it is there the last one stays.
  const loaded = useRef(data);
  if (data) loaded.current = data;

  // This tab's own copy of the last list; undefined until it is read.
  const [cached, setCached] = useState<DriverChargingStation[] | null>();

  useEffect(() => {
    AsyncStorage.getItem(CACHE_KEY)
      .catch(() => null)
      // A list loaded meanwhile is newer.
      .then((raw) => setCached((now) => now ?? parseStations<DriverChargingStation>(raw)));
  }, []);

  useEffect(() => {
    if (!data) return;
    setCached(data);
    AsyncStorage.setItem(CACHE_KEY, JSON.stringify(data)).catch(() => {});
  }, [data]);

  // Answers saved for other positions (the position is part of the request).
  const saved = savedStations(
    cached,
    data
      ? []
      : queryClient
          .getQueryCache()
          .findAll({ queryKey: [getListDriverChargingStationsQueryKey()[0]] })
          .map((q) => ({ data: q.state.data, updatedAt: q.state.dataUpdatedAt })),
  );
  const view = chargingView({ view: dataView(query, offline), data: loaded.current, saved });
  const listed = view.kind === "list" ? view.stations : null;

  const stations = useMemo<DriverChargingStation[]>(() => {
    if (!listed) return [];
    // The server's own list already has the distances from here.
    return listed === data ? listed : stationsByDistance(listed, hasFix ? { lat: loc.lat, lon: loc.lon } : null);
  }, [data, listed, hasFix, loc.lat, loc.lon]);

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
  }, [stations, hasFix, loc.lat, loc.lon]);

  const map = useRef<MapView | null>(null);
  const camera = useMapCamera(map);
  // Counts, because the map is a new one after "No signal" and the like.
  const [mapsReady, setMapsReady] = useState(0);
  // Android leaves out the region a map opens with (lib/map-camera.ts).
  useEffect(() => {
    if (mapsReady > 0) camera.animateToRegion(region, 400);
  }, [camera, mapsReady, region]);

  return (
    <TabScreen
      refreshControl={
        <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={colors.accent} />
      }
    >
      <PageTitle title="Charging" subtitle="Charging stations for your vehicle" />

      {view.kind === "list" && view.saved && (
        <Notice tone="warning" icon="wifi-off" announce={false} style={styles.note}>
          Saved list. It will update when you have signal.
        </Notice>
      )}

      {view.kind === "loading" ? (
        <View
          style={{ gap: space.md }}
          accessible
          accessibilityLabel="Loading charging stations"
        >
          <Skeleton style={{ height: 220 }} />
          <Skeleton style={{ height: 96 }} />
          <Skeleton style={{ height: 96 }} />
        </View>
      ) : view.kind === "no_signal" ? (
        <Card>
          <StateView
            kind="offline"
            title="No signal"
            body="The list will load when it's back."
            // The phone may not have noticed the signal is back.
            action={
              offline || query.fetchStatus === "paused"
                ? undefined
                : { title: "Try again", onPress: () => void refetch() }
            }
            style={styles.state}
          />
        </Card>
      ) : view.kind === "error" ? (
        <Card>
          <StateView
            kind="error"
            title="Couldn't load charging stations."
            body="Please try again."
            action={{ title: "Try again", onPress: () => void refetch() }}
            style={styles.state}
          />
        </Card>
      ) : view.kind === "empty" ? (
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
            onLayout={camera.onLayout}
            accessible
            accessibilityLabel={`Map of ${stations.length} charging ${stations.length === 1 ? "station" : "stations"}. The list below has the same stations.`}
          >
            <MapView
              ref={map}
              provider={PROVIDER_GOOGLE}
              style={StyleSheet.absoluteFill}
              initialRegion={region}
              onMapReady={() => setMapsReady((n) => n + 1)}
              mapType="standard"
              userInterfaceStyle="light"
              customMapStyle={LIGHT_MAP_STYLE}
              showsUserLocation={hasFix && !vehicle}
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
                  identifier={NAME_BUBBLE}
                  coordinate={{ latitude: s.lat, longitude: s.lon }}
                  title={s.name}
                  description={s.openingHours ?? undefined}
                />
              ))}
              {hasFix && vehicle && (
                <PinMarker
                  key={vehicle}
                  coordinate={{ latitude: loc.lat, longitude: loc.lon }}
                  accessibilityLabel={vehicle === "etrike" ? "Your e-trike" : "Your e-jeep"}
                  anchor={{ x: 0.5, y: 0.5 }}
                >
                  <LguVehiclePin mode={vehicle} />
                </PinMarker>
              )}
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

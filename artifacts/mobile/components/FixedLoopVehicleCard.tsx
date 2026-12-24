import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import {
  fixedLoopDirection,
  formatManilaTime,
  type FixedLoopRun,
  type FixedLoopService,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useFixedLoopLiveStatus } from "@/hooks/useFixedLoopLive";
import { AppMap } from "@/components/map/AppMap";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { StatusPill } from "@/components/ui/StatusPill";
import type { StatusTone } from "@/constants/colors";
import { radius, spacing } from "@/constants/theme";
import { ejeepPin } from "@/lib/ejeep-booking";
import { HOME_REGION } from "@/lib/home-view";
import { homeLines, homeStops, type HomeView } from "@/lib/live-map";
import { vehicleIconName } from "@/lib/vehicle-icon";

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const statusLabels: Record<string, string> = {
  off_duty: "Off duty",
  scheduled: "Ready for service",
  boarding: "Boarding",
  on_route: "On route",
};
const statusTones: Record<string, StatusTone> = {
  off_duty: "neutral",
  scheduled: "success",
  boarding: "success",
  on_route: "brand",
};
export function FixedLoopVehicleCard({
  service,
  routes,
  noUpdate = false,
  map = true,
  nextRun,
  onReserve,
  departuresLoading,
  departuresError,
  onRetryDepartures,
}: {
  service: FixedLoopService;
  /** The road and stops to draw under the e-jeep. */
  routes?: MapRoutesResponse;
  /** The phone has no new answer: what the e-jeep does now is not known. */
  noUpdate?: boolean;
  map?: boolean;
  nextRun?: FixedLoopRun;
  onReserve?: () => void;
  departuresLoading?: boolean;
  departuresError?: boolean;
  onRetryDepartures?: () => void;
}) {
  const live = useFixedLoopLiveStatus();
  const colors = useColors();
  const pin = ejeepPin(service);
  const point = pin && { latitude: pin.latitude, longitude: pin.longitude };
  const displayRun = nextRun ?? service.activeRun;
  const direction = displayRun?.direction ?? "to_asc";
  const [lines, stops] = useMemo(() => {
    const view: HomeView = { filter: "ejeep", routeId: null, direction };
    return [homeLines(routes, view), homeStops(routes, view)];
  }, [routes, direction]);
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.secondary, borderColor: colors.border },
      ]}
    >
      <View style={styles.body}>
        <View style={styles.headRow}>
          <View style={[styles.vehicleIcon, { backgroundColor: colors.primary }]}>
            <MaterialCommunityIcons
              name={vehicleIconName({ serviceClass: "ejeep" })}
              size={34}
              color={colors.primaryForeground}
            />
          </View>
          <View style={styles.headText}>
            <StatusPill
              status={noUpdate ? "no_update" : service.vehicleStatus}
              label={noUpdate ? "No update" : statusLabels[service.vehicleStatus] || service.vehicleStatus}
              tone={noUpdate ? "neutral" : statusTones[service.vehicleStatus]}
            />
            <AppText variant="headline" accessibilityRole="header">
              {displayRun
                ? fixedLoopDirection(displayRun.direction)
                : "Pudtol ↔ ASC"}
            </AppText>
            <AppText variant="bodySm" tone="muted">
              {displayRun?.direction === "to_pudtol"
                ? "Via national highway"
                : "Via Payanan Road"}
            </AppText>
          </View>
        </View>
        <View style={styles.lineRow}>
          <Feather name="circle" size={14} color={colors.primaryStrong} />
          <AppText variant="label">
            {displayRun?.direction === "to_pudtol" ? "ASC" : "Pudtol"}
          </AppText>
          <View style={[styles.line, { backgroundColor: colors.primary }]} />
          <Feather name="map-pin" size={16} color={colors.primaryStrong} />
          <AppText variant="label">
            {displayRun?.direction === "to_pudtol" ? "Pudtol" : "ASC"}
          </AppText>
        </View>
        {onReserve && (
          <View
            style={[styles.nextBlock, { borderTopColor: colors.border }]}
          >
            <AppText variant="overline" tone="muted">
              Next departure today
            </AppText>
            <AppText
              variant={nextRun ? "numeral" : "headline"}
              tone="primary"
            >
              {departuresLoading
                ? "Finding departures…"
                : departuresError
                  ? "Schedule unavailable"
                  : nextRun
                    ? formatManilaTime(nextRun.departureAt)
                    : "See upcoming departures"}
            </AppText>
            <AppText variant="bodySm" tone="muted">
              {service.seatedCapacity} seats · {service.standingCapacity}{" "}
              standing capacity
            </AppText>
            {departuresError && onRetryDepartures && (
              <Button
                title="Retry schedule"
                variant="outline"
                size="sm"
                onPress={onRetryDepartures}
                style={styles.retry}
              />
            )}
          </View>
        )}
        {onReserve && (
          <Button
            title="Reserve a place"
            size="lg"
            onPress={onReserve}
            icon={
              <Feather
                name="arrow-right"
                size={20}
                color={colors.primaryForeground}
              />
            }
          />
        )}
        <AppText variant="caption" tone="muted">
          {service.unitLabel}
          {!onReserve
            ? ` · ${service.seatedCapacity} seats + ${service.standingCapacity} standing`
            : ""}
        </AppText>
      </View>
      {map && pin && point && (
        <View style={styles.map}>
          <AppMap
            insets={NO_INSETS}
            initialRegion={{ ...HOME_REGION, ...point }}
            focus={{ key: "ejeep", type: "follow", point }}
            lines={lines}
            stops={stops}
            vehicles={[pin]}
            onRecenter={() => undefined}
            recenterLabel="Center on the e-jeep"
            accessibilityLabel="Map with the e-jeep and its stops"
            style={styles.flex}
          />
        </View>
      )}
      {map && (
        <View style={[styles.mapCaption, { paddingTop: point ? spacing.sm : 0 }]}>
          <Feather
            name={point ? "navigation" : "info"}
            size={16}
            color={colors.primaryStrong}
            style={styles.captionIcon}
          />
          <AppText variant="caption" tone="muted" style={styles.flex}>
            {point
              ? live.connected
                ? "Live E-jeep location"
                : "E-jeep location · updating…"
              : noUpdate
                ? "Can't update where the e-jeep is right now. You can still see the timetable."
                : service.vehicleStatus === "off_duty"
                  ? "The driver is off duty. Live location appears when the driver goes online and shares GPS. You can still reserve a departure."
                  : "Waiting for a recent GPS update from the driver. You can still reserve a scheduled departure."}
          </AppText>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.xl, overflow: "hidden", borderWidth: 1 },
  body: { padding: spacing.lg, gap: spacing.md + 2 },
  headRow: { flexDirection: "row", alignItems: "center", gap: spacing.md - 2 },
  vehicleIcon: {
    width: 60,
    height: 60,
    borderRadius: radius.lg,
    justifyContent: "center",
    alignItems: "center",
  },
  headText: { flex: 1, gap: spacing.xxs + 2 },
  lineRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  line: { flex: 1, height: 2, borderRadius: 1 },
  nextBlock: { borderTopWidth: 1, paddingTop: spacing.md, gap: spacing.xxs + 2 },
  retry: { alignSelf: "flex-start", marginTop: spacing.xxs },
  map: { height: 240 },
  mapCaption: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  captionIcon: { marginTop: 1 },
  flex: { flex: 1 },
});

import React, { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import {
  getGetMapCtrikeQueryKey,
  useGetMapCtrike,
  type MapLiveResponse,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ListRow } from "@/components/ui/ListRow";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { GONE_COPY, openVehicle, vehiclePopup, type OpenVehicle, type PopupButton } from "@/lib/home-popup";
import type { ServiceKind } from "@/lib/live-map";
import type { LatLng } from "@/lib/map-focus";
import { VEHICLE_PINS } from "@/lib/map-tokens";
import { vehicleIconName } from "@/lib/vehicle-icon";

const ICON_SIZE = 48;

interface LiveContext {
  live: MapLiveResponse | null;
  routes: MapRoutesResponse | undefined;
  user: LatLng | null;
}

/** The tapped vehicle: what it is, and how to ride it. */
export function VehiclePopupCard({ open, onClose, ...context }: LiveContext & { open: OpenVehicle; onClose: () => void }) {
  const { vehicle } = open;
  const driverId = vehicle.service === "ctrike" ? vehicle.data.driverId : "";
  const view = vehiclePopup(open, context);
  // The photo is too big for the live map's own answer.
  const driver = useGetMapCtrike(driverId, {
    query: {
      queryKey: getGetMapCtrikeQueryKey(driverId),
      enabled: driverId !== "" && !view.gone && context.live !== null,
      retry: false,
    },
  });
  const left = driverId !== "" && (driver.error as { status?: number } | null)?.status === 404;
  if (view.gone || left) {
    return (
      <PopupCard title={GONE_COPY} onClose={onClose}>
        <Button title="Close" variant="outline" size="lg" onPress={onClose} />
      </PopupCard>
    );
  }
  return (
    <PopupCard
      title={view.title}
      lines={view.lines}
      note={view.note}
      buttons={view.buttons}
      onClose={onClose}
      leading={
        driverId === "" ? (
          <VehicleIcon service={vehicle.service} />
        ) : (
          <DriverPhoto
            key={driverId}
            url={driver.data?.driver.avatarUrl ?? null}
            initial={vehicle.service === "ctrike" ? (vehicle.data.firstName?.trim()[0] ?? null) : null}
          />
        )
      }
    />
  );
}

/** The tapped pins lie on top of each other. */
export function WhichOneCard({
  pinIds,
  onChoose,
  onClose,
  ...context
}: LiveContext & { pinIds: string[]; onChoose: (pinId: string) => void; onClose: () => void }) {
  const { live } = context;
  const found = live ? pinIds.flatMap((id) => openVehicle(live, id) ?? []) : [];
  if (found.length === 0) {
    return (
      <PopupCard title={live ? "These rides are no longer online." : "Can't update live rides"} onClose={onClose}>
        <Button title="Close" variant="outline" size="lg" onPress={onClose} />
      </PopupCard>
    );
  }
  return (
    <PopupCard title="Which one?" onClose={onClose}>
      <View>
        {found.map((open, i) => {
          const view = vehiclePopup(open, context);
          return (
            <ListRow
              key={open.pinId}
              title={view.title}
              subtitle={view.lines.join(" · ")}
              leading={<VehicleIcon service={open.vehicle.service} />}
              onPress={() => onChoose(open.pinId)}
              divider={i < found.length - 1}
            />
          );
        })}
      </View>
    </PopupCard>
  );
}

/** One pop-up: takes the place of "Where to?" in the sheet. The text scrolls, the buttons stay in view. */
export function PopupCard({
  title,
  lines = [],
  note,
  buttons = [],
  leading,
  onClose,
  children,
}: {
  title: string;
  lines?: string[];
  note?: string | null;
  buttons?: PopupButton[];
  leading?: React.ReactNode;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  return (
    <View style={styles.card}>
      <ScrollView contentContainerStyle={styles.words} bounces={false}>
        <View style={styles.header}>
          {leading}
          <View style={styles.text}>
            {/* Not the lines: the way to a vehicle changes all the time. */}
            <View accessibilityLiveRegion="polite" collapsable={false}>
              <AppText variant="subtitle" accessibilityRole="header">
                {title}
              </AppText>
            </View>
            {lines.map((line) => (
              <AppText key={line} variant="bodySm" tone="muted">
                {line}
              </AppText>
            ))}
          </View>
          <IconButton icon="x" accessibilityLabel="Close" onPress={onClose} />
        </View>
        {!!note && <AppText variant="bodySm">{note}</AppText>}
        {children}
      </ScrollView>
      {buttons.length > 0 && (
        <View style={styles.buttons}>
          {buttons.map((button, i) => (
            <Button
              key={button.title}
              title={button.title}
              variant={i === 0 ? "default" : "outline"}
              size="lg"
              style={styles.button}
              onPress={() => router.push({ pathname: button.pathname, params: button.params } as never)}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function VehicleIcon({ service }: { service: ServiceKind }) {
  const look = VEHICLE_PINS[service];
  return (
    <View
      style={[styles.icon, { backgroundColor: look.fill }]}
      accessible
      accessibilityLabel={service === "ejeep" ? "E-jeep" : service === "etrike" ? "E-trike" : "C-trike"}
    >
      <MaterialCommunityIcons name={vehicleIconName({ serviceClass: service })} size={26} color={look.icon} />
    </View>
  );
}

function DriverPhoto({ url, initial }: { url: string | null; initial: string | null }) {
  const colors = useColors();
  // A photo that fails to load falls back to the initial.
  const [failed, setFailed] = useState(false);
  return (
    <View
      style={[styles.icon, { backgroundColor: colors.secondary }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {url && !failed ? (
        <Image
          source={{ uri: url }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="memory"
          onError={() => setFailed(true)}
        />
      ) : initial ? (
        <AppText variant="headline" tone="primary">
          {initial.toUpperCase()}
        </AppText>
      ) : (
        <Feather name="user" size={22} color={colors.primaryStrong} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexShrink: 1, padding: spacing.md, gap: spacing.sm },
  words: { gap: spacing.sm },
  header: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  text: { flex: 1, gap: 2 },
  icon: {
    width: ICON_SIZE,
    height: ICON_SIZE,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  button: { flexGrow: 1, flexBasis: 140 },
});

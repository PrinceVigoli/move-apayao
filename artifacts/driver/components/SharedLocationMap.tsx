import React from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RouteMap } from "@/components/RouteMap";
import { SosButton } from "@/components/SosButton";
import { minTarget, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { sharedPlaceText, type LatLon } from "@/lib/navigation";
import type { VehicleIconName } from "@/lib/vehicle-icon";

interface SharedLocationMapProps {
  visible: boolean;
  /** The place the passenger sent. */
  point: LatLon | null;
  /** Null when the driver's position is not known. */
  driver: LatLon | null;
  driverIcon: VehicleIconName;
  onClose: () => void;
}

const toMap = (p: LatLon) => ({ latitude: p.lat, longitude: p.lon });

/** A place the passenger shared in the chat, on MOVE's own full-screen map. */
export function SharedLocationMap({ visible, point, driver, driverIcon, onClose }: SharedLocationMapProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (!point) return null;
  const where = sharedPlaceText(driver, point);
  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View accessibilityViewIsModal style={[styles.page, { backgroundColor: colors.background }]}>
        <View
          style={[
            styles.header,
            { paddingTop: insets.top + space.sm, backgroundColor: colors.card, borderBottomColor: colors.border },
          ]}
        >
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Back to chat"
            hitSlop={4}
            style={styles.back}
          >
            <Feather name="chevron-left" size={26} color={colors.foreground} />
          </Pressable>
          <View style={styles.titleCol}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
              Passenger's location
            </Text>
            {where ? <Text style={[styles.where, { color: colors.primaryText }]}>{where}</Text> : null}
          </View>
          {/* This page covers the chat's own SOS button. */}
          <SosButton />
        </View>
        <View style={[styles.map, { paddingBottom: insets.bottom }]}>
          <RouteMap
            place={{ point: toMap(point), title: "Passenger's location" }}
            driver={driver ? toMap(driver) : null}
            driverIcon={driverIcon}
            accessibilityLabel={`Map of the passenger's location${where ? `, ${where}` : ""}`}
            style={styles.map}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingLeft: space.xs,
    paddingRight: space.md,
    paddingBottom: space.sm,
    borderBottomWidth: 1,
  },
  back: { width: minTarget, height: minTarget, alignItems: "center", justifyContent: "center" },
  titleCol: { flex: 1, gap: 2 },
  title: { ...typography.h3 },
  where: { ...typography.bodyStrong },
  map: { flex: 1 },
});

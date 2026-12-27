import React from "react";
import { StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { lguVehiclePin } from "@/lib/map-style";
import { vehicleIconName } from "@/lib/vehicle-icon";

/** The driver's own vehicle on a map: an amber e-jeep or a blue e-trike. Goes inside a Marker. */
export function LguVehiclePin({ mode }: { mode: "ejeep" | "etrike" }) {
  return (
    <View style={[styles.pin, { backgroundColor: lguVehiclePin[mode], borderColor: lguVehiclePin.edge }]}>
      <MaterialCommunityIcons name={vehicleIconName({ serviceClass: mode })} size={24} color={lguVehiclePin.icon} />
    </View>
  );
}

const styles = StyleSheet.create({
  pin: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },
});

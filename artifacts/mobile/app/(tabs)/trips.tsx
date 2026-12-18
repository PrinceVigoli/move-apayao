import React from "react";
import { View } from "react-native";
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useServiceChoice } from "@/hooks/useServiceChoice";
import { ServiceSwitch } from "@/components/ServiceSwitch";
import FixedLoopBookingScreen from "@/components/FixedLoopBookingScreen";
import OnDemandBookingScreen from "@/components/OnDemandBookingScreen";

export default function BookScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { service, setService } = useServiceChoice();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: 8,
          backgroundColor: colors.background,
          zIndex: 2,
        }}
      >
        <ServiceSwitch value={service} onChange={setService} />
      </View>
      {/* The switch already clears the status bar; the screens below must not
          add the top inset a second time. */}
      <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
        <View style={{ flex: 1 }}>
          {service === "ejeep" ? (
            <FixedLoopBookingScreen />
          ) : (
            <OnDemandBookingScreen />
          )}
        </View>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

import React from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { useSavedEtrikeRoute } from "@/hooks/useSavedEtrikeRoute";
import { APP_VARIANT } from "@/lib/app-variant";
import { homeTabTitle } from "@/lib/driver-mode";
import { driverTabBarHeight } from "@/lib/tab-bar";
import { font } from "@/constants/theme";
import { RideOfferWatcher } from "@/components/RideOfferWatcher";
import { receivesRideOffers } from "@/lib/ride-offer";

/**
 * Tab label. The bar has a fixed height (the SOS slot and the Home chip are
 * placed from driverTabBarHeight), so the label follows the system font size
 * only up to 1.3x instead of clipping at the largest sizes.
 */
function TabLabel({
  color,
  position,
  children,
}: {
  color: string;
  position: "beside-icon" | "below-icon";
  children: string;
}) {
  return (
    <Text
      maxFontSizeMultiplier={1.3}
      numberOfLines={1}
      style={[
        styles.tabLabel,
        { color },
        position === "beside-icon" && styles.tabLabelBeside,
      ]}
    >
      {children}
    </Text>
  );
}

export default function DriverTabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // The build decides the tabs: LGU hides Trips and Earnings, C-trike shows the on-demand set.
  const fixedLoop = APP_VARIANT === "ejeep";
  // The account decides the home tab's title: Trips (e-jeep), Route (e-trike) or Home (C-trike).
  // Without signal the profile is not there: a saved route is an e-trike driver's.
  const savedRoute = useSavedEtrikeRoute(useAuth().user?.id);
  const mode = useDriverGate().mode ?? (savedRoute ? "etrike" : null);
  const isWeb = Platform.OS === "web";
  const tabBarBottomInset = isWeb ? 0 : insets.bottom;
  const tabBarHeight = driverTabBarHeight(insets.bottom, isWeb);

  return (
    <>
    {/* C-trike only: a new ride offer opens by itself from any tab (D1). */}
    {receivesRideOffers(APP_VARIANT) && <RideOfferWatcher />}
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.mutedForeground,
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarLabel: (props) => <TabLabel {...props} />,
        tabBarStyle: {
          position: "absolute",
          // One colour: the same as tabBarBackground below, which paints over it.
          backgroundColor: colors.background,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          elevation: 12,
          height: tabBarHeight,
          paddingTop: 7,
          paddingBottom: isWeb ? 8 : Math.max(tabBarBottomInset, 8),
        },
        tabBarBackground: () => (
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.background },
            ]}
          />
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: homeTabTitle(mode),
          tabBarAccessibilityLabel: homeTabTitle(mode),
          tabBarIcon: ({ color }) => (
            <Feather name="navigation" size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: "Trips",
          tabBarAccessibilityLabel: "Trips",
          href: fixedLoop ? null : undefined,
          tabBarIcon: ({ color }) => (
            <Feather name="map" size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="charging"
        options={{
          title: "Charging",
          tabBarAccessibilityLabel: "Charging",
          tabBarIcon: ({ color }) => (
            <Feather name="battery-charging" size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="earnings"
        options={{
          title: "Earnings",
          tabBarAccessibilityLabel: "Earnings",
          href: fixedLoop ? null : undefined,
          tabBarIcon: ({ color }) => (
            <MaterialCommunityIcons name="currency-php" size={22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarAccessibilityLabel: "Profile",
          tabBarIcon: ({ color }) => (
            <Feather name="user" size={22} color={color} />
          ),
        }}
      />
    </Tabs>
    </>
  );
}

const styles = StyleSheet.create({
  tabLabel: { fontFamily: font.semibold, fontSize: 12, textAlign: "center" },
  tabLabelBeside: { fontSize: 13, marginStart: 5 },
});

import React from "react";
import { Platform, StyleSheet, Text, useColorScheme, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Feather } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Tabs } from "expo-router";
import { Icon, Label, NativeTabs } from "expo-router/unstable-native-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView } from "expo-symbols";
import { PASSENGER_TABS, tabBarHeight } from "@/lib/tabs";

function NativeTabLayout() {
  return (
    <NativeTabs>
      {PASSENGER_TABS.map((tab) => (
        <NativeTabs.Trigger key={tab.name} name={tab.name}>
          <Icon sf={tab.sf} />
          <Label>{tab.title}</Label>
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}

/** The bar has a fixed height, so its words follow the phone's text size only up to 1.3 times. */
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
      style={[styles.tabLabel, { color }, position === "beside-icon" && styles.tabLabelBeside]}
    >
      {children}
    </Text>
  );
}

function ClassicTabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";
  const tabBarBottomInset = isWeb ? 0 : insets.bottom;

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primaryStrong,
        tabBarInactiveTintColor: colors.mutedForeground,
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarLabel: (props) => <TabLabel {...props} />,
        tabBarStyle: {
          position: "absolute",
          backgroundColor: isIOS ? "transparent" : colors.card,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          elevation: 10,
          height: tabBarHeight(Platform.OS, insets.bottom),
          paddingTop: 7,
          paddingBottom: isWeb ? 8 : Math.max(tabBarBottomInset, 8),
        },
        tabBarBackground: () =>
          isIOS ? (
            <BlurView
              intensity={100}
              tint={isDark ? "dark" : "light"}
              style={StyleSheet.absoluteFill}
            />
          ) : isWeb ? (
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: colors.card },
              ]}
            />
          ) : null,
      }}
    >
      {PASSENGER_TABS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarAccessibilityLabel: tab.title,
            tabBarIcon: ({ color }) =>
              isIOS ? (
                <SymbolView name={tab.sf.default} tintColor={color} size={24} />
              ) : (
                <Feather name={tab.feather} size={22} color={color} />
              ),
          }}
        />
      ))}
    </Tabs>
  );
}

export default function TabLayout() {
  if (isLiquidGlassAvailable()) {
    return <NativeTabLayout />;
  }
  return <ClassicTabLayout />;
}

const styles = StyleSheet.create({
  tabLabel: { fontFamily: "Inter_600SemiBold", fontSize: 12, textAlign: "center" },
  tabLabelBeside: { fontSize: 13, marginStart: 5 },
});

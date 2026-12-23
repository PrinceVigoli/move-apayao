import React from "react";
import { Linking, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { space } from "@/constants/theme";
import { APP_VARIANT } from "@/lib/app-variant";
import { workVariantFor } from "@/lib/driver-mode";
import { alwaysLocationPrompt } from "@/lib/location-gate";

/**
 * D6: while online with only "while using the app" (or one-time) location,
 * a short prompt to set location to "Allow all the time", with a button to
 * the app's settings. Nothing otherwise.
 */
export function AlwaysLocationNotice({ style }: { style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const { needsAlwaysLocation } = useDriverStatus();
  const mode = useDriverGate().mode;
  if (!needsAlwaysLocation) return null;
  const prompt = alwaysLocationPrompt(workVariantFor(mode, APP_VARIANT), Platform.OS);
  return (
    <View style={[styles.wrap, style]}>
      <Notice tone="warning" icon="map-pin" title={prompt.title} announce={false}>
        {prompt.body}
      </Notice>
      <Button
        title={prompt.action}
        variant="outline"
        wrap
        icon={<Feather name="settings" size={17} color={colors.foreground} />}
        onPress={() => { void Linking.openSettings(); }}
        accessibilityHint="Opens this app's settings, where you can set location to all the time"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
});

import React, { useCallback, useEffect, useState } from "react";
import { AppState, Linking, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useFocusEffect } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { space } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { ringAllowed } from "@/lib/offer-ring";

/** C-trike Home while online: ride requests make no sound on this phone. Nothing when they do. */
export function RingOffNotice({ style }: { style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const [off, setOff] = useState(false);
  const check = useCallback(() => {
    ringAllowed()
      .then((allowed) => setOff(!allowed))
      .catch(() => undefined);
  }, []);
  // Looked at again on the way back from the phone's settings.
  useFocusEffect(check);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => sub.remove();
  }, [check]);
  if (!off) return null;
  return (
    <View style={[styles.wrap, style]}>
      <Notice tone="warning" icon="bell-off" announce={false}>
        Turn on notifications to hear ride requests
      </Notice>
      <Button
        title="Open settings"
        variant="outline"
        icon={<Feather name="settings" size={17} color={colors.foreground} />}
        onPress={() => {
          void Linking.openSettings();
        }}
        accessibilityHint="Opens this app's settings, where you can turn on notifications"
      />
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { gap: space.sm } });

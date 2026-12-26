import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { space } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import type { RingNoticeState } from "@/hooks/useRingSilence";
import { RING_NOTICE } from "@/lib/offer-ring-core";

/** C-trike Home while online: ride requests make no sound on this phone. Nothing when they do. */
export function RingOffNotice({ ring, style }: { ring: RingNoticeState; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  if (!ring.why) return null;
  const { text, button, hint } = RING_NOTICE[ring.why];
  return (
    <View style={[styles.wrap, style]}>
      {/* A quiet phone can be what the driver wants: that one can be closed. */}
      <Notice
        tone="warning"
        icon="bell-off"
        announce={false}
        onDismiss={ring.why === "notifications_off" ? undefined : ring.close}
      >
        {text}
      </Notice>
      <Button
        title={button}
        variant="outline"
        icon={
          <Feather name={ring.why === "too_quiet" ? "volume-2" : "settings"} size={17} color={colors.foreground} />
        }
        onPress={ring.fix}
        accessibilityHint={hint}
      />
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { gap: space.sm } });

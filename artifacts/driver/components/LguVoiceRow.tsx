import React, { useCallback, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { Card } from "@/components/ui/Card";
import { ListRow } from "@/components/ui/ListRow";
import { space, withAlpha } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { lguVoiceFound, lguVoiceSwitch, prepareLguVoice, setLguVoice } from "@/lib/lgu-voice";

/** Profile → "Voice" of the LGU app. Not there on a phone without an English voice. */
export function LguVoiceRow() {
  const colors = useColors();
  const on = useSyncExternalStore(lguVoiceSwitch.subscribe, lguVoiceSwitch.isOn, lguVoiceSwitch.isOn);
  const [ready, setReady] = useState(lguVoiceFound);
  useFocusEffect(
    useCallback(() => {
      let left = false;
      void prepareLguVoice().then((found) => {
        if (!left) setReady(found);
      });
      return () => {
        left = true;
      };
    }, []),
  );
  if (!ready) return null;
  return (
    <Card padding={space.sm} style={styles.card}>
      <Pressable
        onPress={() => setLguVoice(!on)}
        accessibilityRole="switch"
        accessibilityLabel="Voice"
        accessibilityHint="Says when passengers are ahead"
        accessibilityState={{ checked: on }}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      >
        {/* The switch around it says all of this already. */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <ListRow
            icon="volume-2"
            label="Voice"
            subtitle="Says when passengers are ahead"
            trailing={
              <View
                style={[
                  styles.track,
                  {
                    backgroundColor: on ? colors.accent : withAlpha(colors.foreground, 0.22),
                    alignItems: on ? "flex-end" : "flex-start",
                  },
                ]}
              >
                <View style={[styles.knob, { backgroundColor: on ? colors.accentForeground : colors.foreground }]} />
              </View>
            }
          />
        </View>
      </Pressable>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: space.xs, marginTop: space.md },
  track: { width: 52, height: 30, borderRadius: 15, padding: 3, justifyContent: "center" },
  knob: { width: 24, height: 24, borderRadius: 12 },
});

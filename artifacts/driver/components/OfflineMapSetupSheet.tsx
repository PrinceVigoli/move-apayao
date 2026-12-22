import React, { useCallback, useEffect, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Notice } from "@/components/ui/Notice";
import { space, typography } from "@/constants/theme";

const STORAGE_KEY = "moveapayao.offlineMapSetup";
const DONE = "done";
const LATER_PREFIX = "later:";
const LATER_DELAY_MS = 3 * 24 * 60 * 60 * 1000;
const MAPS_URL = "https://www.google.com/maps/@18.29,121.36,11z";

/**
 * Whether the setup sheet should appear. Pure so the rule is easy to check:
 * show when nothing is stored, or when "later" was chosen at least 3 days ago.
 * Anything else (including "done" and unreadable values) stays hidden.
 */
export function shouldShowOfflineMapPrompt(stored: string | null, now: number): boolean {
  if (stored == null) return true;
  if (!stored.startsWith(LATER_PREFIX)) return false;
  const since = Date.parse(stored.slice(LATER_PREFIX.length));
  if (!Number.isFinite(since)) return false;
  return now - since >= LATER_DELAY_MS;
}

/** `autoShow: false` is for the Profile row, which only opens the sheet on tap. */
export function useOfflineMapPrompt({ autoShow = true }: { autoShow?: boolean } = {}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!autoShow) return;
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((stored) => {
        if (!cancelled && shouldShowOfflineMapPrompt(stored, Date.now())) setVisible(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [autoShow]);

  const open = useCallback(() => setVisible(true), []);
  const markDone = useCallback(() => {
    setVisible(false);
    AsyncStorage.setItem(STORAGE_KEY, DONE).catch(() => {});
  }, []);
  const remindLater = useCallback(() => {
    setVisible(false);
    AsyncStorage.setItem(STORAGE_KEY, `${LATER_PREFIX}${new Date().toISOString()}`).catch(() => {});
  }, []);

  return { visible, open, markDone, remindLater };
}

const STEPS = [
  "Connect to Wi-Fi.",
  "Tap Open Google Maps below.",
  "In Google Maps, tap your profile picture, then Offline maps, then Select your own map.",
  "Move the box so it covers Pudtol, Luna and the places you drive to, then tap Download.",
];

interface Props {
  visible: boolean;
  onDone: () => void;
  onLater: () => void;
}

export function OfflineMapSetupSheet({ visible, onDone, onLater }: Props) {
  const colors = useColors();
  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onLater}
      title="Save the Apayao map for offline use"
      subtitle="Signal drops in many parts of Apayao. Save the map in Google Maps once, on Wi-Fi, so directions keep working without signal."
      scroll
      gap={space.sm}
    >
      <View style={styles.steps}>
        {STEPS.map((step, i) => (
          <View key={step} style={styles.step}>
            <View style={[styles.stepNum, { backgroundColor: colors.secondary }]}>
              <Text maxFontSizeMultiplier={1.2} style={[styles.stepNumText, { color: colors.primaryText }]}>
                {i + 1}
              </Text>
            </View>
            <Text style={[styles.stepText, { color: colors.foreground }]}>{step}</Text>
          </View>
        ))}
      </View>
      <Notice tone="info" icon="refresh-cw" announce={false}>
        Keep Auto-update on in Offline maps settings so the saved map stays current.
      </Notice>
      <Button
        title="Open Google Maps"
        size="lg"
        icon={<Feather name="external-link" size={18} color={colors.accentForeground} />}
        accessibilityHint="Opens Google Maps"
        onPress={() => {
          Linking.openURL(MAPS_URL).catch(() => {});
        }}
        style={{ marginTop: space.sm }}
      />
      <Button title="I've saved the map" variant="outline" size="lg" onPress={onDone} />
      <Button title="Remind me later" variant="ghost" onPress={onLater} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  steps: { gap: space.sm, marginTop: space.xs },
  step: { flexDirection: "row", gap: space.md, alignItems: "flex-start" },
  stepNum: { minWidth: 26, minHeight: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  stepNumText: { ...typography.label },
  stepText: { ...typography.body, fontSize: 15, lineHeight: 22, flex: 1 },
});

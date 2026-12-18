import React, { useCallback, useEffect, useState } from "react";
import { Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";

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
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onLater}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.card, paddingBottom: insets.bottom + 20 },
          ]}
        >
          <View style={[styles.iconWrap, { backgroundColor: colors.secondary }]}>
            <Feather name="map" size={24} color={colors.accent} />
          </View>
          <Text style={[styles.title, { color: colors.foreground }]}>
            Save the Apayao map for offline use
          </Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Signal drops in many parts of Apayao. Save the map in Google Maps once, on Wi-Fi, so directions keep working without signal.
          </Text>
          {STEPS.map((step, i) => (
            <View key={step} style={styles.step}>
              <Text style={[styles.stepNum, { color: colors.primaryStrong }]}>{i + 1}</Text>
              <Text style={[styles.stepText, { color: colors.foreground }]}>{step}</Text>
            </View>
          ))}
          <Text style={[styles.note, { color: colors.mutedForeground }]}>
            Keep Auto-update on in Offline maps settings so the saved map stays current.
          </Text>
          <Button
            title="Open Google Maps"
            onPress={() => {
              Linking.openURL(MAPS_URL).catch(() => {});
            }}
            style={{ marginTop: 16 }}
          />
          <Button title="I've saved the map" variant="outline" onPress={onDone} style={{ marginTop: 10 }} />
          <Pressable
            onPress={onLater}
            accessibilityRole="button"
            style={styles.later}
            hitSlop={8}
          >
            <Text style={{ color: colors.mutedForeground, fontFamily: "Inter_600SemiBold" }}>
              Remind me later
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.5)" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22 },
  iconWrap: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  title: { fontFamily: "Inter_700Bold", fontSize: 19 },
  body: { fontFamily: "Inter_400Regular", fontSize: 14, marginTop: 6, marginBottom: 14, lineHeight: 20 },
  step: { flexDirection: "row", gap: 10, paddingVertical: 4 },
  stepNum: { fontFamily: "Inter_700Bold", fontSize: 14, width: 16 },
  stepText: { flex: 1, fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 20 },
  note: { fontFamily: "Inter_400Regular", fontSize: 13, lineHeight: 18, marginTop: 10 },
  later: { alignItems: "center", paddingVertical: 14 },
});

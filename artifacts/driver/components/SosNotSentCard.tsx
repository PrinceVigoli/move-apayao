import React, { useCallback, useEffect, useState } from "react";
import { Alert, AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useOfficePhone } from "@/lib/office-phone";
import {
  SOS_CALL_911,
  SOS_CALL_OFFICE,
  SOS_NOT_SENT_DISMISS,
  SOS_NOT_SENT_TITLE,
  SOS_SEND_SMS,
  sosNotDelivered,
  sosNotSentBody,
  sosSmsText,
  sosSmsUrl,
  takesSms,
  type SosLocalState,
} from "@/lib/sos-core";
import { forgetStoredSosAnyOwner, readStoredSosAnyOwner } from "@/lib/sos-outbox";

const SOS_RED = "#c81e1e";

/**
 * The sign-in screens (Task 44 review I4): an SOS stored on this phone that
 * never reached the office (the session expired, or the driver signed out
 * anyway) is shown, never silently paused. Signing in as the same driver
 * sends it; until then Call 911 and, while this phone has the office number
 * (a sign-out clears it), the office: a call, and the Part 17 SMS to a mobile.
 * Nothing shows when no such SOS is stored.
 */
export function SosNotSentCard() {
  const [sos, setSos] = useState<SosLocalState | null>(null);
  const officePhone = useOfficePhone();

  const load = useCallback(() => {
    void readStoredSosAnyOwner()
      .catch(() => null)
      .then((s) => setSos(sosNotDelivered(s) ? s : null));
  }, []);

  useEffect(() => {
    load();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") load();
    });
    return () => sub.remove();
  }, [load]);

  if (!sos) return null;

  const call = (phone: string) => void Linking.openURL(`tel:${phone}`).catch(() => undefined);
  const sendSms = () => {
    if (!officePhone) return;
    const text = sosSmsText({ driverName: sos.driverName, plate: sos.plate, fix: sos.fix });
    void Linking.openURL(sosSmsUrl(officePhone, text, Platform.OS)).catch(() => undefined);
  };
  const dismiss = () =>
    Alert.alert(SOS_NOT_SENT_TITLE, "Remove this SOS from the phone? It will not be sent.", [
      { text: "Keep", style: "cancel" },
      {
        text: SOS_NOT_SENT_DISMISS,
        style: "destructive",
        onPress: () => void forgetStoredSosAnyOwner().then(load),
      },
    ]);

  return (
    <View style={styles.card} collapsable={false} accessibilityLiveRegion="polite">
      <Text style={styles.title} accessibilityRole="header">
        {SOS_NOT_SENT_TITLE}
      </Text>
      <Text style={styles.body}>{sosNotSentBody(sos.driverName)}</Text>
      <View style={styles.row}>
        <Pressable onPress={() => call("911")} accessibilityRole="button" style={[styles.btn, styles.primary]}>
          <Text style={styles.primaryText}>{SOS_CALL_911}</Text>
        </Pressable>
        {officePhone && (
          <Pressable
            onPress={() => call(officePhone)}
            accessibilityRole="button"
            style={[styles.btn, styles.secondary]}
          >
            <Text style={styles.secondaryText}>{SOS_CALL_OFFICE}</Text>
          </Pressable>
        )}
        {takesSms(officePhone) && (
          <Pressable onPress={sendSms} accessibilityRole="button" style={[styles.btn, styles.secondary]}>
            <Text style={styles.secondaryText}>{SOS_SEND_SMS}</Text>
          </Pressable>
        )}
      </View>
      <Pressable onPress={dismiss} accessibilityRole="button" hitSlop={8} style={styles.dismiss}>
        <Text style={styles.dismissText}>{SOS_NOT_SENT_DISMISS}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 2,
    borderColor: SOS_RED,
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
    backgroundColor: "#fff5f5",
  },
  title: { color: SOS_RED, fontFamily: "Inter_700Bold", fontSize: 17 },
  body: { color: "#3f1d1d", fontFamily: "Inter_500Medium", fontSize: 14, marginTop: 4 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  btn: { minHeight: 48, paddingHorizontal: 16, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: SOS_RED },
  primaryText: { color: "#ffffff", fontFamily: "Inter_700Bold", fontSize: 15 },
  secondary: { borderWidth: 1.5, borderColor: SOS_RED, backgroundColor: "#ffffff" },
  secondaryText: { color: SOS_RED, fontFamily: "Inter_700Bold", fontSize: 15 },
  dismiss: { alignSelf: "flex-start", marginTop: 10, minHeight: 44, justifyContent: "center" },
  dismissText: { color: "#6b7280", fontFamily: "Inter_600SemiBold", fontSize: 14 },
});

import React, { useRef, useState } from "react";
import { Alert, Linking, Modal, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { SosButton } from "@/components/SosButton";
import { SUPPORT_PHONE, useSos } from "@/contexts/SosContext";
import {
  SOS_ACKNOWLEDGED,
  SOS_ARM_BODY,
  SOS_ARM_TITLE,
  SOS_CALL_911,
  SOS_CALL_OFFICE,
  SOS_CANCEL,
  SOS_CANCEL_CONFIRM_BODY,
  SOS_CANCEL_CONFIRM_TITLE,
  SOS_CANCEL_NEEDS_SIGNAL,
  SOS_CANCEL_PENDING,
  SOS_NO_SIGNAL,
  SOS_REFUSED,
  SOS_SEND_SMS,
  SOS_SENDING_BODY,
  SOS_SENDING_TITLE,
  SOS_SENT_BODY,
  SOS_SENT_TITLE,
  canCancelSos,
  showNoSignal,
  showSmsFallback,
  sosSmsText,
  sosSmsUrl,
} from "@/lib/sos-core";

const SOS_RED = "#c81e1e";

function openUrl(url: string) {
  Linking.openURL(url).catch(() => undefined);
}

/**
 * The full-screen SOS layer (Part 17), above every screen and gate.
 *
 * - No SOS yet (the trip "Emergency" button): the large hold button and
 *   "Call 911".
 * - Sending: "Sending SOS…", and "No signal — still trying" while the raise
 *   gets no answer, with "Send SMS instead" when a support number is set.
 * - Open: "SOS sent" and the office line, "Call 911", "Call MOVE office",
 *   and "I'm safe — cancel SOS" after a confirmation.
 *
 * "Back to app" only hides the layer: the SOS keeps running and every SOS
 * button reopens it, so a trip or run is never stranded (rule 13).
 */
export function SosScreen() {
  const sos = useSos();
  const insets = useSafeAreaInsets();
  const asking = useRef(false);
  const [askingCancel, setAskingCancel] = useState(false);
  const state = sos.sos;

  const confirmCancel = () => {
    // Single flight (rule 7): one confirmation at a time.
    if (asking.current) return;
    asking.current = true;
    setAskingCancel(true);
    const done = () => {
      asking.current = false;
      setAskingCancel(false);
    };
    Alert.alert(
      SOS_CANCEL_CONFIRM_TITLE,
      SOS_CANCEL_CONFIRM_BODY,
      [
        { text: "Keep SOS", style: "cancel", onPress: done },
        {
          text: "I'm safe",
          style: "destructive",
          onPress: () => {
            void sos.cancel().finally(done);
          },
        },
      ],
      { cancelable: true, onDismiss: done },
    );
  };

  const sendSms = () => {
    if (!SUPPORT_PHONE) return;
    const text = sosSmsText({ driverName: sos.driverName, plate: sos.plate, fix: state?.fix ?? null });
    openUrl(sosSmsUrl(SUPPORT_PHONE, text, Platform.OS));
  };

  const noSignal = showNoSignal({ deviceOffline: sos.deviceOffline, state });
  const sms = showSmsFallback({ supportPhone: SUPPORT_PHONE, deviceOffline: sos.deviceOffline, state });
  const cancellable = canCancelSos({ state, confirmedThisSession: sos.confirmedThisSession });

  let title = SOS_ARM_TITLE;
  let body = SOS_ARM_BODY;
  if (state?.phase === "refused") {
    title = "SOS not sent";
    body = SOS_REFUSED;
  } else if (state?.phase === "sending") {
    title = SOS_SENDING_TITLE;
    body = SOS_SENDING_BODY;
  } else if (state?.phase === "open") {
    title = SOS_SENT_TITLE;
    body = SOS_SENT_BODY;
  }

  return (
    <Modal
      visible={sos.visible}
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={sos.hide}
    >
      <ScrollView
        style={{ flex: 1, backgroundColor: "#fff5f5" }}
        contentContainerStyle={[
          styles.page,
          { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 32 },
        ]}
        accessibilityViewIsModal
      >
        {state ? (
          <View style={styles.badge} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Feather name={state.phase === "open" ? "check" : "alert-triangle"} size={44} color="#ffffff" />
          </View>
        ) : (
          <SosButton size="large" style={{ alignSelf: "center" }} />
        )}
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        <Text style={styles.body} accessibilityLiveRegion="polite">
          {body}
        </Text>
        {state?.phase === "open" && state.acknowledged && (
          <Text style={styles.ack} accessibilityLiveRegion="polite">
            {SOS_ACKNOWLEDGED}
          </Text>
        )}
        {noSignal && (
          <Text style={styles.warn} accessibilityRole="alert" accessibilityLiveRegion="assertive">
            {SOS_NO_SIGNAL}
          </Text>
        )}
        {state?.cancelRequested && (
          <Text style={styles.note} accessibilityLiveRegion="polite">
            {SOS_CANCEL_PENDING}
          </Text>
        )}

        <View style={styles.actions}>
          <Button
            title={SOS_CALL_911}
            variant="destructive"
            size="lg"
            onPress={() => openUrl("tel:911")}
            icon={<Feather name="phone" size={18} color="#fff" />}
            accessibilityHint="Calls the national emergency hotline"
          />
          {SUPPORT_PHONE && state && state.phase !== "refused" && (
            <Button
              title={SOS_CALL_OFFICE}
              variant="outline"
              size="lg"
              onPress={() => openUrl(`tel:${SUPPORT_PHONE}`)}
              icon={<Feather name="phone-call" size={18} color={SOS_RED} />}
            />
          )}
          {sms && (
            <Button
              title={SOS_SEND_SMS}
              variant="outline"
              size="lg"
              onPress={sendSms}
              icon={<Feather name="message-square" size={18} color={SOS_RED} />}
              accessibilityHint="Opens your messages with your name, plate and location filled in"
            />
          )}
          {state && state.phase !== "refused" && !state.cancelRequested && (
            <>
              <Button
                title={SOS_CANCEL}
                variant="secondary"
                size="lg"
                onPress={confirmCancel}
                loading={askingCancel}
                disabled={!cancellable}
                wrap
                accessibilityHint="Asks you to confirm before telling the office you are safe"
              />
              {!cancellable && <Text style={styles.note}>{SOS_CANCEL_NEEDS_SIGNAL}</Text>}
            </>
          )}
          {state?.phase === "refused" ? (
            <Button title="Close" variant="ghost" size="lg" onPress={() => void sos.dismissRefused()} />
          ) : (
            <Button
              title={state ? "Back to app" : "Close"}
              variant="ghost"
              size="lg"
              onPress={sos.hide}
              accessibilityHint={state ? "Your SOS stays active. Tap the SOS button to return here." : undefined}
            />
          )}
        </View>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 24, gap: 14 },
  badge: {
    alignSelf: "center",
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: SOS_RED,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontFamily: "Inter_700Bold", fontSize: 30, color: "#7f1d1d", textAlign: "center", marginTop: 8 },
  body: { fontFamily: "Inter_500Medium", fontSize: 18, lineHeight: 26, color: "#1f2937", textAlign: "center" },
  ack: { fontFamily: "Inter_600SemiBold", fontSize: 16, color: "#166534", textAlign: "center" },
  warn: { fontFamily: "Inter_700Bold", fontSize: 17, lineHeight: 24, color: SOS_RED, textAlign: "center" },
  note: { fontFamily: "Inter_400Regular", fontSize: 14, color: "#4b5563", textAlign: "center" },
  actions: { gap: 12, marginTop: 12 },
});

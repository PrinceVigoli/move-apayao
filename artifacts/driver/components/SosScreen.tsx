import React, { useRef, useState } from "react";
import { Alert, Linking, Modal, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useModalInsets } from "@/hooks/useModalInsets";
import { Feather } from "@expo/vector-icons";
import { SosActionButton } from "@/components/SosActionButton";
import { SosButton } from "@/components/SosButton";
import { useSos } from "@/contexts/SosContext";
import { useOfficePhone } from "@/lib/office-phone";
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
  SOS_PAGE_BG,
  SOS_RED,
  SOS_REFUSED,
  SOS_SEND_SMS,
  SOS_SENDING_BODY,
  SOS_SENDING_TITLE,
  SOS_SENT_TITLE,
  canCancelSos,
  showNoSignal,
  showSmsFallback,
  sosSentBody,
  sosSmsText,
  sosSmsUrl,
} from "@/lib/sos-core";

function openUrl(url: string) {
  Linking.openURL(url).catch(() => undefined);
}

/**
 * The full-screen SOS layer (Part 17), above every screen and gate.
 *
 * - No SOS yet (a tap on any SOS button): the large hold button and
 *   "Call 911".
 * - Sending: "Sending SOS…", and "No signal — still trying" while the raise
 *   gets no answer, with "Send SMS instead" when the office number is a mobile.
 * - Open: "SOS sent" and the office line, "Call 911", "Call MOVE office",
 *   and "I'm safe — cancel SOS" after a confirmation.
 * - The office's buttons show when this phone knows its number; nothing else
 *   here waits for it.
 *
 * "Back to app" only hides the layer: the SOS keeps running and every SOS
 * button reopens it, so a trip or run is never stranded (rule 13).
 */
export function SosScreen() {
  const sos = useSos();
  const officePhone = useOfficePhone();
  const insets = useModalInsets();
  // With large text the sentences would push "Call 911" out of view on a small phone.
  const callFirst = useWindowDimensions().fontScale >= 1.3;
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
    if (!officePhone) return;
    const text = sosSmsText({ driverName: sos.driverName, plate: sos.plate, fix: state?.fix ?? null });
    openUrl(sosSmsUrl(officePhone, text, Platform.OS));
  };

  const noSignal = showNoSignal({ deviceOffline: sos.deviceOffline, state });
  const sms = showSmsFallback({ supportPhone: officePhone, deviceOffline: sos.deviceOffline, state });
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
    body = sosSentBody(state);
  }

  const call911 = (
    <SosActionButton
      title={SOS_CALL_911}
      tone="solid"
      onPress={() => openUrl("tel:911")}
      icon="phone"
      a11yHint="Calls the national emergency hotline"
    />
  );

  return (
    <Modal
      visible={sos.visible}
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={sos.hide}
    >
      <View style={{ flex: 1, backgroundColor: SOS_PAGE_BG, paddingTop: insets.top }} accessibilityViewIsModal>
        <ScrollView
          contentContainerStyle={[
            styles.page,
            { paddingTop: 32, paddingBottom: insets.bottom + 32 },
          ]}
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
          {callFirst && call911}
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
            {!callFirst && call911}
            {officePhone && state && state.phase !== "refused" && (
              <SosActionButton
                title={SOS_CALL_OFFICE}
                tone="outline"
                onPress={() => openUrl(`tel:${officePhone}`)}
                icon="phone-call"
              />
            )}
            {sms && (
              <SosActionButton
                title={SOS_SEND_SMS}
                tone="outline"
                onPress={sendSms}
                icon="message-square"
                a11yHint="Opens your messages with your name, plate and location filled in"
              />
            )}
            {state && state.phase !== "refused" && !state.cancelRequested && (
              <>
                <SosActionButton
                  title={SOS_CANCEL}
                  tone="outline"
                  onPress={confirmCancel}
                  loading={askingCancel}
                  disabled={!cancellable}
                  a11yHint="Asks you to confirm before telling the office you are safe"
                />
                {!cancellable && <Text style={styles.note}>{SOS_CANCEL_NEEDS_SIGNAL}</Text>}
              </>
            )}
            {state?.phase === "refused" ? (
              <SosActionButton title="Close" tone="plain" onPress={() => void sos.dismissRefused()} />
            ) : (
              <SosActionButton
                title={state ? "Back to app" : "Close"}
                tone="plain"
                onPress={sos.hide}
                a11yHint={state ? "Your SOS stays active. Tap the SOS button to return here." : undefined}
              />
            )}
          </View>
        </ScrollView>
      </View>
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

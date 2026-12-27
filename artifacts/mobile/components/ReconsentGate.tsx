import React, { useRef, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { useModalInsets } from "@/hooks/useModalInsets";
import {
  getGetProfileQueryKey,
  recordConsent,
  useRecordConsent,
  type ProfileResponse,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import {
  CONSENT_INCOMPLETE_MESSAGE,
  ConsentBlock,
  consentComplete,
  errorAfterTicks,
  type ConsentChoices,
} from "@/components/ConsentBlock";
import { OfflineBanner, useOfflineBannerStatus } from "@/components/OfflineBanner";
import { LegalDocumentView } from "@/components/LegalDocumentView";
import { useColors } from "@/hooks/useColors";
import { useOpenBox } from "@/hooks/useOpenBox";
import { spacing } from "@/constants/theme";
import type { LegalDocumentKey } from "@workspace/legal-content";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import { ANSWER_TIMEOUT_MS, answerWithin, offlineAwareErrorMessage } from "@/lib/offline-errors";

export const RECONSENT_TITLE = "We've updated our terms and privacy notice";

/**
 * Full-screen re-consent gate, shown when the stored Terms or Privacy version
 * is older than this build's. Mounted only when resolvePassengerGate returns
 * "reconsent", so it always comes before the required-rating prompt. No skip;
 * Android back does nothing; Sign out is always available. Offline, the
 * banner says so and "Agree and continue" reports the offline message, so the
 * passenger can retry once signal returns. The ticked boxes live with the
 * caller (`consent`/`onConsentChange`), so a remount keeps them.
 */
export function ReconsentGate({
  showAge,
  consent,
  onConsentChange,
  onSignOut,
}: {
  showAge: boolean;
  consent: ConsentChoices;
  onConsentChange: (next: ConsentChoices) => void;
  onSignOut: () => void;
}) {
  const colors = useColors();
  const insets = useModalInsets();
  const queryClient = useQueryClient();
  const bannerStatus = useOfflineBannerStatus();
  const [barHeight, setBarHeight] = useState(0);
  // Nothing else can be reached while it sends, so never without a limit.
  const record = useRecordConsent({
    mutation: { mutationFn: ({ data }) => answerWithin(recordConsent(data), ANSWER_TIMEOUT_MS) },
  });
  const [error, setError] = useState<string | null>(null);
  // The Terms and Privacy open inside this modal: a route pushed from here
  // would sit under it. Closing the reader never closes the gate or touches
  // the ticks, which live with the caller.
  const [legalDoc, setLegalDoc] = useState<LegalDocumentKey | null>(null);
  const openBox = useOpenBox(consent, showAge);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);

  const agree = async () => {
    if (inFlight.current) return;
    setError(null);
    if (!consentComplete(consent, showAge)) {
      // The button is always in view, the boxes may not be.
      setError(CONSENT_INCOMPLETE_MESSAGE);
      openBox.show(bannerStatus === "hidden" ? 0 : barHeight);
      return;
    }
    inFlight.current = true;
    try {
      const res = await record.mutateAsync({
        data: {
          termsVersion: TERMS_VERSION,
          privacyVersion: PRIVACY_VERSION,
          acceptedTerms: true,
          acceptedPrivacy: true,
          ...(showAge ? { ageConfirmed: true as const } : {}),
        },
      });
      queryClient.setQueryData<ProfileResponse>(getGetProfileQueryKey(), (old) =>
        old ? { ...old, user: res.user } : old,
      );
      void queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
    } catch (err) {
      const serverMsg = (err as { data?: { error?: unknown } } | null)?.data?.error;
      setError(
        typeof serverMsg === "string"
          ? serverMsg
          : offlineAwareErrorMessage(err, "Could not save your answer. Please try again."),
      );
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={() => setLegalDoc(null)}
    >
      {/* For the Terms and Privacy pages in here. */}
      <SafeAreaInsetsContext.Provider value={insets}>
      {legalDoc ? (
        <LegalDocumentView
          doc={legalDoc}
          onClose={() => setLegalDoc(null)}
          onOpenDocument={setLegalDoc}
        />
      ) : (
      <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
        <ScrollView
          {...openBox.scroll}
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingTop: 40,
            paddingBottom: 24,
            paddingHorizontal: 24,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <Feather name="file-text" size={40} color={colors.primary} style={{ alignSelf: "center" }} />
          <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">{RECONSENT_TITLE}</Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Please read the summary and agree to keep using MOVE Apayao.
          </Text>
          <ConsentBlock
            value={consent}
            onChange={(next) => {
              onConsentChange(next);
              setError((old) => errorAfterTicks(old, next, showAge));
            }}
            showAge={showAge}
            onOpenDocument={setLegalDoc}
            onPlace={openBox.onPlace}
          />
        </ScrollView>
        {/* The page is longer than the phone, and nothing else closes it. */}
        <View style={[styles.foot, { borderTopColor: colors.border, paddingBottom: insets.bottom + spacing.md }]}>
          {error && (
            <Text style={[styles.error, { color: colors.destructive }]} accessibilityRole="alert" numberOfLines={3}>
              {error}
            </Text>
          )}
          <Button
            title="Agree and continue"
            size="lg"
            loading={record.isPending}
            disabled={record.isPending}
            onPress={() => void agree()}
          />
          <Button
            title="Sign out"
            variant="outline"
            size="lg"
            disabled={record.isPending}
            onPress={onSignOut}
          />
        </View>
        <OfflineBanner status={bannerStatus} onHeight={setBarHeight} />
      </View>
      )}
      </SafeAreaInsetsContext.Provider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 24, lineHeight: 30, fontFamily: "Inter_700Bold", textAlign: "center", marginTop: 12 },
  body: { fontSize: 16, lineHeight: 24, fontFamily: "Inter_400Regular", textAlign: "center", marginTop: 8 },
  foot: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 24,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
  error: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_600SemiBold", textAlign: "center" },
});

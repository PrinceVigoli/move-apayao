import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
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
import { space, typography } from "@/constants/theme";
import type { LegalDocumentKey } from "@workspace/legal-content";
import { topBanners } from "@/lib/home-layout";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { ANSWER_TIMEOUT_MS, withinTime } from "@/lib/within-time";

export const RECONSENT_TITLE = "We've updated our terms and privacy notice";

/**
 * Full-screen re-consent gate, shown when the stored Terms or Privacy version
 * is older than this build's. No skip; Android back does nothing; Sign out is
 * always available. Offline, the banner says so and "Agree and continue"
 * reports the offline message, so the driver can retry once signal returns.
 * Shown only when resolveDriverGate returns it without deferral.
 *
 * The ticked boxes live with the caller (`consent`/`onConsentChange`), so a
 * remount (the gate briefly deferred) keeps them.
 *
 * `sos` is the slot for the SOS button (Task 44): SOS stays reachable on every
 * gate screen.
 */
export function ReconsentGate({
  showAge,
  consent,
  onConsentChange,
  onSignOut,
  sos,
}: {
  showAge: boolean;
  consent: ConsentChoices;
  onConsentChange: (next: ConsentChoices) => void;
  onSignOut: () => void;
  sos?: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const bannerStatus = useOfflineBannerStatus();
  // This page is outside the frame that moves the other screens below the bar.
  const barHeight = useSyncExternalStore(topBanners.subscribe, topBanners.height, topBanners.height);
  const record = useRecordConsent({
    mutation: { mutationFn: ({ data }) => withinTime(recordConsent(data), ANSWER_TIMEOUT_MS) },
  });
  const [error, setError] = useState<string | null>(null);
  // The Terms and Privacy open inside this gate: it replaces the whole
  // navigator, so a pushed route has nowhere to show. Closing the reader never
  // dismisses the gate or touches the ticks, which live with the caller.
  const [legalDoc, setLegalDoc] = useState<LegalDocumentKey | null>(null);
  const openBox = useOpenBox(consent, showAge);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);

  useEffect(() => {
    // Back closes the reader if it is open; otherwise it does nothing.
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setLegalDoc(null);
      return true;
    });
    return () => sub.remove();
  }, []);

  const agree = async () => {
    if (inFlight.current) return;
    setError(null);
    if (!consentComplete(consent, showAge)) {
      // The button is always in view, the boxes may not be.
      setError(CONSENT_INCOMPLETE_MESSAGE);
      openBox.show(0); // the page begins below the bar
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

  if (legalDoc) {
    return (
      <LegalDocumentView
        doc={legalDoc}
        onClose={() => setLegalDoc(null)}
        onOpenDocument={setLegalDoc}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top + barHeight }}>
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
        {sos}
        <Feather name="file-text" size={40} color={colors.accent} style={{ alignSelf: "center" }} />
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {RECONSENT_TITLE}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          Please read the summary and agree to continue driving.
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
      <View style={[styles.foot, { borderTopColor: colors.border, paddingBottom: insets.bottom + space.lg }]}>
        {error && (
          <Text
            style={[styles.error, { color: colors.destructiveText }]}
            accessibilityRole="alert"
            numberOfLines={3}
            maxFontSizeMultiplier={1.7}
          >
            {error}
          </Text>
        )}
        <Button
          title="Agree and continue"
          size="lg"
          wrap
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
      <OfflineBanner status={bannerStatus} />
    </View>
  );
}

const styles = StyleSheet.create({
  title: { ...typography.title, textAlign: "center", marginTop: space.md },
  body: { ...typography.body, textAlign: "center", marginTop: space.sm },
  foot: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 24,
    paddingTop: space.md,
    gap: space.md,
  },
  error: { ...typography.bodyStrong, textAlign: "center" },
});

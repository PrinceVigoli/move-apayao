import React, { useEffect, useState } from "react";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  getGetProfileQueryKey,
  useRecordConsent,
  type ProfileResponse,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import {
  CONSENT_INCOMPLETE_MESSAGE,
  ConsentBlock,
  NO_CONSENT,
  consentComplete,
} from "@/components/ConsentBlock";
import { OfflineBanner, useOfflineBannerStatus } from "@/components/OfflineBanner";
import { useColors } from "@/hooks/useColors";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";

export const RECONSENT_TITLE = "We've updated our terms and privacy notice";

/**
 * Full-screen re-consent gate, shown when the stored Terms or Privacy version
 * is older than this build's. No skip; Android back does nothing; Sign out is
 * always available. Offline, the banner says so and "Agree and continue"
 * reports the offline message, so the driver can retry once signal returns.
 * Shown only when resolveDriverGate returns it without deferral.
 *
 * `sos` is the slot for the SOS button (Task 44): SOS stays reachable on every
 * gate screen.
 */
export function ReconsentGate({
  showAge,
  onSignOut,
  sos,
}: {
  showAge: boolean;
  onSignOut: () => void;
  sos?: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const bannerStatus = useOfflineBannerStatus();
  const record = useRecordConsent();
  const [consent, setConsent] = useState(NO_CONSENT);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);

  const agree = async () => {
    if (record.isPending) return;
    setError(null);
    if (!consentComplete(consent, showAge)) {
      setError(CONSENT_INCOMPLETE_MESSAGE);
      return;
    }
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
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 40,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 24,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {sos}
        <Feather name="file-text" size={40} color={colors.accent} style={{ alignSelf: "center" }} />
        <Text style={[styles.title, { color: colors.foreground }]}>{RECONSENT_TITLE}</Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          Please read the summary and agree to continue driving.
        </Text>
        <ConsentBlock value={consent} onChange={setConsent} showAge={showAge} />
        {error && (
          <Text style={[styles.error, { color: colors.destructive }]} accessibilityRole="alert">
            {error}
          </Text>
        )}
        <Button
          title="Agree and continue"
          size="lg"
          loading={record.isPending}
          disabled={record.isPending}
          onPress={() => void agree()}
          style={{ marginTop: 20 }}
        />
        <Button
          title="Sign out"
          variant="outline"
          size="lg"
          disabled={record.isPending}
          onPress={onSignOut}
          style={{ marginTop: 10 }}
        />
      </ScrollView>
      <OfflineBanner status={bannerStatus} />
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontFamily: "Inter_700Bold", textAlign: "center", marginTop: 12 },
  body: { fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center", marginTop: 8 },
  error: { fontSize: 13, fontFamily: "Inter_500Medium", textAlign: "center", marginTop: 14 },
});

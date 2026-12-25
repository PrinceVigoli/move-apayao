import React, { useEffect, useRef, useState } from "react";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  getGetProfileQueryKey,
  setMyMunicipality,
  useSetMyMunicipality,
  type Municipality,
  type ProfileResponse,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import { MUNICIPALITY_OPTIONS, MunicipalityPicker } from "@/components/MunicipalityPicker";
import { OfflineBanner, useOfflineBannerStatus } from "@/components/OfflineBanner";
import { useColors } from "@/hooks/useColors";
import {
  MUNICIPALITY_GATE_BODY,
  MUNICIPALITY_GATE_TITLE,
  MUNICIPALITY_REQUIRED_MESSAGE,
  MUNICIPALITY_SAVE_FAILED,
  isMunicipalityChoice,
} from "@/lib/municipality";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { ANSWER_TIMEOUT_MS, withinTime } from "@/lib/within-time";

/**
 * Full-screen "Choose your municipality" gate (Part 14), for a driver whose
 * profile, fetched this session, has no municipality. It sits after the
 * wrong-app and re-consent gates (lib/driver-gates.ts); while it is up the
 * driver is suspended and can't go online. No skip: the only ways out are
 * saving a town or signing out, and Android back does nothing. The server
 * sets the town only while it is null, so the gate shows once.
 *
 * `sos` is the slot for the SOS button (Task 44): SOS stays reachable on every
 * gate screen.
 */
export function MunicipalityGate({
  onSignOut,
  sos,
}: {
  onSignOut: () => void;
  sos?: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const bannerStatus = useOfflineBannerStatus();
  const save = useSetMyMunicipality({
    mutation: { mutationFn: ({ data }) => withinTime(setMyMunicipality(data), ANSWER_TIMEOUT_MS) },
  });
  const [choice, setChoice] = useState<Municipality | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);

  const refreshProfile = () => {
    // Every screen, the Profile tab included, reads the generated key.
    void queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
  };

  const submit = async () => {
    if (inFlight.current) return;
    setError(null);
    if (!isMunicipalityChoice(choice, MUNICIPALITY_OPTIONS)) {
      setError(MUNICIPALITY_REQUIRED_MESSAGE);
      return;
    }
    inFlight.current = true;
    try {
      const res = await save.mutateAsync({ data: { municipality: choice } });
      // Close the gate now from the server's answer; the refetch confirms it.
      queryClient.setQueryData<ProfileResponse>(getGetProfileQueryKey(), (old) =>
        old ? { ...old, driverProfile: res.profile } : old,
      );
      refreshProfile();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      const serverMsg = (err as { data?: { error?: unknown } } | null)?.data?.error;
      // 409: the town was already set (for example by the office). Re-read
      // the profile, which closes the gate, and say why.
      if (status === 409) refreshProfile();
      setError(
        typeof serverMsg === "string"
          ? serverMsg
          : offlineAwareErrorMessage(err, MUNICIPALITY_SAVE_FAILED),
      );
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
      <ScrollView
        contentContainerStyle={{
          paddingTop: 40,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 24,
        }}
      >
        {sos}
        <Feather name="map-pin" size={40} color={colors.accent} style={{ alignSelf: "center" }} />
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          {MUNICIPALITY_GATE_TITLE}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>{MUNICIPALITY_GATE_BODY}</Text>
        <MunicipalityPicker
          value={choice}
          onChange={(next) => {
            setChoice(next);
            setError(null);
          }}
          disabled={save.isPending}
        />
        {error && (
          <Text style={[styles.error, { color: colors.destructiveText }]} accessibilityRole="alert">
            {error}
          </Text>
        )}
        <Button
          title="Save"
          size="lg"
          loading={save.isPending}
          disabled={save.isPending}
          onPress={() => void submit()}
          style={{ marginTop: 20 }}
        />
        <Button
          title="Sign out"
          variant="outline"
          size="lg"
          disabled={save.isPending}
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
  body: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginTop: 8,
    marginBottom: 20,
    lineHeight: 20,
  },
  error: { fontSize: 15, lineHeight: 21, fontFamily: "Inter_500Medium", textAlign: "center", marginTop: 14 },
});

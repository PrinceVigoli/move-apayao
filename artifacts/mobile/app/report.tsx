import React, { useEffect, useRef, useState } from "react";
import { Alert, AppState, Linking, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { createIncident, useCreateIncident } from "@workspace/api-client-react";
import { turnOnLocation } from "@/components/TrikeLocationGate";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { FormField } from "@/components/ui/FormField";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useLocation } from "@/hooks/useLocation";
import { contactSupport } from "@/lib/legal";
import { ANSWER_TIMEOUT_MS, answerWithin, offlineAwareErrorMessage } from "@/lib/offline-errors";
import { isSerious, REPORT_DETAILS_MAX, reportDescription, reportMissing } from "@/lib/report";

// How the driver behaved belongs to the stars after a trip; this page is for
// what happened at a place.
const TYPES = [
  { value: "accident", label: "Road accident", icon: "alert-octagon" },
  { value: "flood", label: "Flooded road", icon: "cloud-rain" },
  { value: "fleet_issue", label: "Problem with a vehicle", icon: "tool" },
] as const;

const LEVELS = [
  { value: "low", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "Serious" },
  { value: "critical", label: "Very serious" },
] as const;

const call911 = () => {
  Linking.openURL("tel:911").catch(() =>
    Alert.alert("Could not open the phone", "Dial 911 yourself."),
  );
};

export default function ReportScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { tripId: tripIdParam } = useLocalSearchParams<{ tripId?: string }>();
  const tripId = tripIdParam ? Number(tripIdParam) : undefined;
  const location = useLocation();
  const { lat, lon, isFallback, loading: finding } = location;
  const locationRef = useRef(location);
  locationRef.current = location;
  useEffect(() => {
    // Back from the phone's settings, where location may have been turned on.
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void locationRef.current.recheck();
    });
    return () => sub.remove();
  }, []);
  const askLocation = () => void turnOnLocation(location).catch(() => undefined);

  // Nothing is chosen for them: a quick "Send" must not say "accident".
  const [type, setType] = useState<(typeof TYPES)[number]["value"] | null>(null);
  const [severity, setSeverity] = useState<(typeof LEVELS)[number]["value"] | null>(null);
  const [description, setDescription] = useState("");
  const missing = reportMissing({ type, severity, details: description, located: !isFallback });

  const report = useCreateIncident({
    mutation: { mutationFn: ({ data }) => answerWithin(createIncident(data), ANSWER_TIMEOUT_MS) },
  });
  const sending = report.isPending;

  const submit = () => {
    if (!type || !severity || missing) return;
    if (isFallback && isSerious(severity)) {
      Alert.alert(
        "We need your location",
        finding
          ? "We are still finding it. Wait a moment and send the report again, or call 911 now."
          : "Turn on location, then send the report again, or call 911 now.",
        [
          { text: "Close", style: "cancel" },
          ...(finding ? [] : [{ text: "Turn on location", onPress: askLocation }]),
          { text: "Call 911", style: "destructive", onPress: call911 },
        ],
      );
      return;
    }
    report.mutate(
      {
        data: {
          type,
          severity,
          lat,
          lon,
          description: reportDescription(description, !isFallback),
          tripId: Number.isFinite(tripId) ? tripId : undefined,
        },
      },
      {
        onSuccess: () => {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          Alert.alert("Report sent", "Thank you. The MOVE Apayao team has your report.", [
            { text: "OK", onPress: () => router.back() },
          ]);
        },
        onError: (error) =>
          Alert.alert(
            "Report not sent",
            `${offlineAwareErrorMessage(error, "Try again in a moment.")} Your report is still here.`,
          ),
      },
    );
  };

  return (
    <KeyboardAvoidingView
      style={[styles.page, { backgroundColor: colors.background }]}
      behavior="padding"
      // The keyboard's height has the phone's bar in it, and the foot keeps clear of that bar already.
      keyboardVerticalOffset={-insets.bottom}
    >
      <Screen
        gap={spacing.lg}
        scrollViewProps={{ keyboardShouldPersistTaps: "handled" }}
        footer={
          <>
            {missing && (
              <AppText variant="bodySm" tone="muted" accessibilityLiveRegion="polite">
                {missing}
              </AppText>
            )}
            <Button
              title="Send report"
              size="lg"
              onPress={submit}
              loading={sending}
              disabled={missing !== null}
              icon={<Feather name="send" size={18} color={missing ? colors.mutedForeground : colors.primaryForeground} />}
            />
          </>
        }
      >
        <ScreenHeader title="Report a ride issue" onBack={() => router.back()} />
        <ListRow
          appearance="card"
          tone="destructive"
          icon="phone-call"
          title="Call 911"
          subtitle="If someone is hurt or in danger, call first."
          onPress={call911}
        />

        <View style={styles.group}>
          <AppText variant="label" accessibilityRole="header">
            What happened?
          </AppText>
          <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="What happened?">
            {TYPES.map((option) => (
              <ChoiceChip
                key={option.value}
                label={option.label}
                icon={option.icon}
                selected={type === option.value}
                disabled={sending}
                onPress={() => setType(option.value)}
              />
            ))}
          </View>
        </View>

        <View style={styles.group}>
          <AppText variant="label" accessibilityRole="header">
            How serious is it?
          </AppText>
          <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="How serious is it?">
            {LEVELS.map((option) => (
              <ChoiceChip
                key={option.value}
                label={option.label}
                selected={severity === option.value}
                disabled={sending}
                onPress={() => setSeverity(option.value)}
              />
            ))}
          </View>
        </View>

        <FormField
          label="Tell us more (you can skip this)"
          value={description}
          onChangeText={setDescription}
          editable={!sending}
          multiline
          maxLength={REPORT_DETAILS_MAX}
          placeholder="Where was it, and what did you see?"
          style={styles.details}
        />

        {isFallback ? (
          <InlineNotice
            tone="warning"
            icon="map-pin"
            action={finding ? undefined : { label: "Turn on location", onPress: askLocation }}
          >
            {finding
              ? "Finding your location…"
              : "We don't know where you are. Write the place above, or turn on location."}
          </InlineNotice>
        ) : (
          <InlineNotice tone="info" icon="map-pin">
            Your location now is sent with the report.
          </InlineNotice>
        )}

        <ListRow
          appearance="card"
          icon="mail"
          title="Something else?"
          subtitle="A lost item, the fare or the driver: email the MOVE Apayao team."
          onPress={contactSupport}
        />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  group: { gap: spacing.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  details: { minHeight: 120 },
});

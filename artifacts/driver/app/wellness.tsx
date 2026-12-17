import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetMyWellnessQueryKey,
  getGetProfileQueryKey,
  useGetMyWellness,
  useGiveWellnessConsent,
  useLinkWellnessWatch,
  useWithdrawWellness,
  type MyWellness,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useSessionData } from "@/hooks/useSessionData";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { APP_VARIANT } from "@/lib/app-variant";
import { isWrongAppError } from "@/lib/wrong-app";
import {
  PAIRING_CODE_LENGTH,
  WELLNESS_CONSENT_NOTE,
  WELLNESS_DELETED_ITEMS,
  WELLNESS_OFF_MESSAGE,
  formatPairingCode,
  isCompletePairingCode,
  lastSummaryAgo,
  normalisePairingCodeInput,
  pairingCodeA11yLabel,
  pairingCodeProblem,
  wellnessErrorView,
  wellnessHourRows,
  wellnessRefetchInterval,
  wellnessScreenState,
  type WellnessAction,
} from "@/lib/wellness-view";

/**
 * Profile → Driver wellness (Part 13, Task 31). E-Jeep Driver app only.
 *
 * States: consent note → link the watch with its code → waiting for the
 * watch → sharing (last 24 h), and "Turn off and delete my wellness data"
 * behind a confirm. Monitoring only: no alerts, prompts or verdicts.
 *
 * Rule 16: every action uses the status fetched this session (the query is
 * never persisted). Rule 7: one request per action at a time, and no other
 * wellness action while one is in flight. The pairing code lives only in
 * this screen's state; mutations are never saved to disk.
 */
export default function WellnessScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          style={styles.back}
        >
          <Feather name="arrow-left" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
          Driver wellness
        </Text>
        <View style={styles.back} />
      </View>
      {APP_VARIANT === "ejeep" ? (
        <WellnessBody bottomInset={insets.bottom} />
      ) : (
        <View style={styles.body}>
          <Text style={[styles.p, { color: colors.mutedForeground }]}>
            Driver wellness is for e-jeep drivers in MOVE E-Jeep Driver.
          </Text>
        </View>
      )}
    </View>
  );
}

function WellnessBody({ bottomInset }: { bottomInset: number }) {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { isAuthenticated } = useAuth();
  const queryKey = getGetMyWellnessQueryKey();

  const query = useGetMyWellness({
    query: {
      queryKey,
      enabled: isAuthenticated,
      retry: (count, err) => !isWrongAppError(err) && count < 2,
      refetchInterval: (q) => wellnessRefetchInterval(q.state.data as MyWellness | undefined),
    },
  });
  const wellness = useSessionData(query, isAuthenticated);

  const consent = useGiveWellnessConsent();
  const link = useLinkWellnessWatch();
  const withdraw = useWithdrawWellness();

  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  // Rule 7: one request per action key, even if two taps land before the
  // button re-renders as busy.
  const inFlight = useRef<WellnessAction | null>(null);
  const busy = consent.isPending || link.isPending || withdraw.isPending;

  const accept = (next: MyWellness) => {
    queryClient.setQueryData(queryKey, next);
  };

  const fail = (error: unknown, action: WellnessAction) => {
    if (isWrongAppError(error)) {
      // The wrong-app gate takes over once the profile is re-read.
      void queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
    }
    const view = wellnessErrorView(error, action);
    if (view.refetch) void query.refetch();
    if (action === "link") setCodeError(view.message);
    else Alert.alert(view.title, view.message);
  };

  const run = (action: WellnessAction, start: (done: () => void) => void) => {
    if (inFlight.current || busy) return;
    inFlight.current = action;
    start(() => {
      inFlight.current = null;
    });
  };

  const turnOn = () => {
    if (!wellness) return;
    // Send the version of the note on screen: the state is "consent" only
    // when it equals the bundled note's version.
    const consentVersion = wellness.consentVersion;
    run("consent", (done) =>
      consent.mutate(
        { data: { consentVersion } },
        { onSuccess: accept, onError: (e) => fail(e, "consent"), onSettled: done },
      ),
    );
  };

  const submitCode = () => {
    const problem = pairingCodeProblem(code);
    if (problem) {
      setCodeError(problem);
      return;
    }
    setCodeError(null);
    run("link", (done) =>
      link.mutate(
        { data: { code } },
        {
          onSuccess: (next) => {
            setCode("");
            accept(next);
          },
          onError: (e) => fail(e, "link"),
          onSettled: done,
        },
      ),
    );
  };

  const confirmWithdraw = () => {
    if (busy || inFlight.current) return;
    Alert.alert(
      "Turn off and delete?",
      "Sharing stops now. Your heart-rate summaries are deleted, your watch is disconnected and your agreement is withdrawn. This can't be undone.",
      [
        { text: "Keep sharing", style: "cancel" },
        {
          text: "Turn off and delete",
          style: "destructive",
          onPress: () =>
            run("withdraw", (done) =>
              withdraw.mutate(undefined, {
                onSuccess: (next) => {
                  setCode("");
                  setCodeError(null);
                  accept(next);
                  setDeleted(true);
                },
                onError: (e) => fail(e, "withdraw"),
                onSettled: done,
              }),
            ),
        },
      ],
    );
  };

  const deleteSection = (
    <View style={styles.deleteBlock}>
      <Button
        title="Turn off and delete my wellness data"
        variant="destructive"
        onPress={confirmWithdraw}
        loading={withdraw.isPending}
        disabled={busy && !withdraw.isPending}
        accessibilityHint="Asks you to confirm, then stops sharing and deletes your wellness data"
        wrap
      />
    </View>
  );

  const scroll = (children: React.ReactNode) => (
    <ScrollView
      contentContainerStyle={[styles.body, { paddingBottom: bottomInset + 40 }]}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );

  if (deleted) {
    return scroll(
      <Card style={styles.card}>
        <View style={styles.iconLine}>
          <Feather name="check-circle" size={20} color={colors.primaryStrong} />
          <Text
            style={[styles.h2, { color: colors.foreground }]}
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
          >
            Wellness sharing is off
          </Text>
        </View>
        <Text style={[styles.p, { color: colors.mutedForeground }]}>We deleted:</Text>
        {WELLNESS_DELETED_ITEMS.map((item) => (
          <Text key={item} style={[styles.bullet, { color: colors.foreground }]}>
            {"•"} {item}
          </Text>
        ))}
        <Text style={[styles.p, { color: colors.mutedForeground }]}>
          You can remove MOVE Wellness from your watch. You can turn sharing on again at any time.
        </Text>
        <Button title="Done" onPress={() => router.back()} wrap />
      </Card>,
    );
  }

  if (!wellness) {
    if (query.isError) {
      const view = wellnessErrorView(query.error, "load");
      return scroll(
        <Card style={styles.card}>
          <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
            {view.title}
          </Text>
          <Text style={[styles.p, { color: colors.mutedForeground }]}>{view.message}</Text>
          <Button title="Try again" variant="outline" onPress={() => void query.refetch()} loading={query.isFetching} />
        </Card>,
      );
    }
    return scroll(
      <View accessibilityLabel="Loading driver wellness" accessible>
        <Skeleton style={{ height: 140, marginBottom: 16 }} />
        <Skeleton style={{ height: 56 }} />
      </View>,
    );
  }

  const state = wellnessScreenState(wellness);

  switch (state.kind) {
    case "off":
      return scroll(
        <>
          <Card style={styles.card}>
            <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
              Driver wellness is paused
            </Text>
            <Text style={[styles.p, { color: colors.mutedForeground }]}>{WELLNESS_OFF_MESSAGE}</Text>
          </Card>
          {state.canDelete && deleteSection}
        </>,
      );

    case "update_app":
      return scroll(
        <>
          <Card style={styles.card}>
            <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
              Update the app to continue
            </Text>
            <Text style={[styles.p, { color: colors.mutedForeground }]}>
              The wellness note has changed. Update MOVE E-Jeep Driver to read the new note before turning sharing on.
            </Text>
          </Card>
          {state.canDelete && deleteSection}
        </>,
      );

    case "consent":
      return scroll(
        <>
          {state.outdated && (
            <Card style={styles.card}>
              <Text style={[styles.p, { color: colors.foreground }]} accessibilityLiveRegion="polite">
                The wellness note has changed since you agreed. Sharing is paused until you read it and turn it on again.
              </Text>
            </Card>
          )}
          <Card style={styles.card}>
            <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
              {WELLNESS_CONSENT_NOTE.title}
            </Text>
            <Text style={[styles.p, { color: colors.foreground }]}>{WELLNESS_CONSENT_NOTE.intro}</Text>
            {WELLNESS_CONSENT_NOTE.points.map((point) => (
              <View key={point.label} style={styles.point} accessible accessibilityLabel={`${point.label}: ${point.text}`}>
                <Text style={[styles.pointLabel, { color: colors.foreground }]}>{point.label}</Text>
                <Text style={[styles.p, { color: colors.mutedForeground }]}>{point.text}</Text>
              </View>
            ))}
            <Pressable
              onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "privacy" } })}
              accessibilityRole="link"
              style={styles.linkRow}
            >
              <Text style={[styles.link, { color: colors.primaryStrong }]}>Read the Privacy Notice</Text>
            </Pressable>
            <Button
              title="Turn on wellness sharing"
              onPress={turnOn}
              loading={consent.isPending}
              disabled={busy && !consent.isPending}
              accessibilityHint="You agree to share heart-rate summaries as described above"
              wrap
            />
          </Card>
          {state.outdated && deleteSection}
        </>,
      );

    case "link": {
      const complete = isCompletePairingCode(code);
      return scroll(
        <>
          <Card style={styles.card}>
            <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
              Link your Garmin watch
            </Text>
            {[
              "Install MOVE Wellness on your watch.",
              "Open MOVE Wellness on the watch. It shows a 6-character code.",
              "Type the code shown on the watch here.",
            ].map((step, i) => (
              <View key={step} style={styles.step} accessible accessibilityLabel={`Step ${i + 1}: ${step}`}>
                <Text style={[styles.stepNum, { color: colors.primaryStrong }]}>{i + 1}.</Text>
                <Text style={[styles.p, styles.stepText, { color: colors.foreground }]}>{step}</Text>
              </View>
            ))}
            <Text style={[styles.inputLabel, { color: colors.foreground }]} nativeID="wellness-code-label">
              Code from your watch
            </Text>
            <TextInput
              value={code}
              onChangeText={(t) => {
                setCode(normalisePairingCodeInput(t));
                if (codeError) setCodeError(null);
              }}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              importantForAutofill="no"
              keyboardType="default"
              returnKeyType="done"
              onSubmitEditing={submitCode}
              maxLength={PAIRING_CODE_LENGTH + 4}
              placeholder="ABC 234"
              placeholderTextColor={colors.mutedForeground}
              editable={!link.isPending}
              accessibilityLabel="Code from your watch"
              accessibilityLabelledBy="wellness-code-label"
              accessibilityHint={`Type the ${PAIRING_CODE_LENGTH} letters and numbers shown on your watch`}
              style={[
                styles.input,
                {
                  color: colors.foreground,
                  borderColor: codeError ? colors.destructive : colors.input,
                  backgroundColor: colors.card,
                },
              ]}
            />
            {code.length > 0 && (
              <Text
                style={[styles.small, { color: colors.mutedForeground }]}
                accessibilityLabel={`You typed ${pairingCodeA11yLabel(code)}`}
              >
                {formatPairingCode(code)} ({code.length} of {PAIRING_CODE_LENGTH})
              </Text>
            )}
            {codeError && (
              <Text
                style={[styles.error, { color: colors.destructive }]}
                accessibilityLiveRegion="assertive"
                accessibilityRole="alert"
              >
                {codeError}
              </Text>
            )}
            <Button
              title="Link watch"
              onPress={submitCode}
              loading={link.isPending}
              disabled={!complete || (busy && !link.isPending)}
              accessibilityHint={complete ? undefined : `Type all ${PAIRING_CODE_LENGTH} characters first`}
              wrap
            />
          </Card>
          {deleteSection}
        </>,
      );
    }

    case "waiting":
      return scroll(
        <>
          <Card style={styles.card}>
            <View style={styles.iconLine} accessible accessibilityLiveRegion="polite">
              <ActivityIndicator color={colors.primaryStrong} />
              <Text style={[styles.h2, { color: colors.foreground }]}>Waiting for your watch…</Text>
            </View>
            <Text style={[styles.p, { color: colors.mutedForeground }]}>
              Keep MOVE Wellness open on your watch, with your phone nearby. This usually takes a few seconds.
            </Text>
          </Card>
          {deleteSection}
        </>,
      );

    case "linked": {
      const rows = wellnessHourRows(wellness.summaries);
      const ago = lastSummaryAgo(wellness.summaries, Date.now());
      return scroll(
        <>
          <Card style={styles.card}>
            <View style={styles.iconLine}>
              <Feather name="watch" size={20} color={colors.primaryStrong} />
              <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
                Sharing
              </Text>
            </View>
            <Text style={[styles.p, { color: colors.mutedForeground }]}>
              Your watch sends a heart-rate summary about every 5 minutes while you are online.
            </Text>
            {ago && <Text style={[styles.small, { color: colors.mutedForeground }]}>{ago}</Text>}
            {state.newWatchPending && (
              <View style={styles.iconLine} accessible accessibilityLiveRegion="polite">
                <ActivityIndicator color={colors.primaryStrong} size="small" />
                <Text style={[styles.p, { color: colors.foreground }]}>Waiting for your new watch…</Text>
              </View>
            )}
          </Card>

          <Text style={[styles.section, { color: colors.foreground }]} accessibilityRole="header">
            Last 24 hours
          </Text>
          <Card style={styles.card}>
            {rows.length === 0 ? (
              <Text style={[styles.p, { color: colors.mutedForeground }]}>
                No summaries in the last 24 hours. Summaries arrive only while you are online with your watch.
              </Text>
            ) : (
              <>
                <Text style={[styles.small, { color: colors.mutedForeground }]}>
                  Beats per minute for each hour: average, then lowest to highest.
                </Text>
                {rows.map((r, i) => (
                  <View
                    key={r.key}
                    accessible
                    accessibilityLabel={r.a11yLabel}
                    style={[
                      styles.hourRow,
                      { borderBottomColor: colors.border, borderBottomWidth: i === rows.length - 1 ? 0 : 1 },
                    ]}
                  >
                    <Text style={[styles.hourLabel, { color: colors.foreground }]}>{r.label}</Text>
                    <Text style={[styles.hourValue, { color: colors.foreground }]}>
                      {r.avgBpm} bpm
                      <Text style={{ color: colors.mutedForeground }}>
                        {"  "}
                        {r.minBpm}–{r.maxBpm}
                      </Text>
                    </Text>
                  </View>
                ))}
              </>
            )}
          </Card>
          {deleteSection}
        </>,
      );
    }
  }
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  back: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, textAlign: "center", fontSize: 18, fontFamily: "Inter_700Bold" },
  body: { padding: 18 },
  card: { padding: 16, gap: 10, marginBottom: 16 },
  h2: { fontSize: 17, fontFamily: "Inter_700Bold", flexShrink: 1 },
  p: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular" },
  small: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_500Medium" },
  bullet: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_500Medium", paddingLeft: 4 },
  point: { gap: 2 },
  pointLabel: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  linkRow: { minHeight: 44, justifyContent: "center" },
  link: { fontSize: 14, fontFamily: "Inter_600SemiBold", textDecorationLine: "underline" },
  step: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  stepNum: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_700Bold", minWidth: 18 },
  stepText: { flex: 1 },
  inputLabel: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 6 },
  input: {
    minHeight: 52,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 22,
    letterSpacing: 4,
    fontFamily: "Inter_700Bold",
  },
  error: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_500Medium" },
  iconLine: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  section: { fontSize: 17, fontFamily: "Inter_600SemiBold", marginBottom: 10, marginTop: 4 },
  hourRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
  },
  hourLabel: { fontSize: 14, fontFamily: "Inter_500Medium" },
  hourValue: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  deleteBlock: { marginTop: 4, marginBottom: 16 },
});

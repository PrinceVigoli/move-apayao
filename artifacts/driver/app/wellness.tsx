import React, { useEffect, useRef, useState } from "react";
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
  getGetMyWellnessLeftoverQueryKey,
  getGetMyWellnessQueryKey,
  getGetProfileQueryKey,
  useGetMyWellness,
  useGetMyWellnessLeftover,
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
  PAIRING_EXPIRED_MESSAGE,
  TRIKE_WELLNESS_CONFIRM,
  TRIKE_WELLNESS_INTRO,
  TRIKE_WELLNESS_NO_DATA,
  WELLNESS_CONSENT_NOTE,
  WELLNESS_DELETED_ITEMS,
  formatPairingCode,
  isCompletePairingCode,
  lastSummaryAgo,
  normalisePairingCodeInput,
  pairingCodeA11yLabel,
  pairingCodeProblem,
  pairingOutcome,
  trikeWellnessScreenState,
  wellnessErrorView,
  wellnessOffMessage,
  wellnessHourRows,
  wellnessRefetchInterval,
  wellnessScreenState,
  type WellnessAction,
} from "@/lib/wellness-view";

/**
 * Profile → Driver wellness (Part 13, Task 31). The E-Jeep Driver app has
 * the full screen below; the Trike app only deletes data left from e-jeep
 * driving (TrikeWellnessBody).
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
        <TrikeWellnessBody bottomInset={insets.bottom} />
      )}
    </View>
  );
}

/**
 * Trike build: delete only, for a driver moved from e-jeep who still has
 * wellness data (owner decision: delete in the app, not on reclass). Reads
 * the yes/no leftover check (this session, never persisted) and sends the
 * same DELETE as "Turn off and delete". One request at a time (rule 7).
 */
function TrikeWellnessBody({ bottomInset }: { bottomInset: number }) {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { isAuthenticated } = useAuth();
  const leftoverKey = getGetMyWellnessLeftoverQueryKey();

  const query = useGetMyWellnessLeftover({
    query: { queryKey: leftoverKey, enabled: isAuthenticated, retry: (count) => count < 2 },
  });
  const leftover = useSessionData(query, isAuthenticated);

  // At the hook level (as M3 above), so the Profile row follows even if
  // this screen closes before the answer arrives.
  const withdraw = useWithdrawWellness({
    mutation: {
      onSuccess: () => {
        queryClient.setQueryData(leftoverKey, { hasData: false });
      },
      onSettled: () => queryClient.invalidateQueries({ queryKey: leftoverKey }),
    },
  });

  const [deleted, setDeleted] = useState(false);
  const confirmOpen = useRef(false);
  const inFlight = useRef(false);

  const runDelete = () => {
    if (inFlight.current || withdraw.isPending) return;
    inFlight.current = true;
    withdraw.mutate(undefined, {
      onSuccess: () => setDeleted(true),
      onError: (e) => {
        const view = wellnessErrorView(e, "delete");
        Alert.alert(view.title, view.message);
      },
      onSettled: () => {
        inFlight.current = false;
      },
    });
  };

  const confirmDelete = () => {
    if (withdraw.isPending || inFlight.current || confirmOpen.current) return;
    confirmOpen.current = true;
    Alert.alert(
      TRIKE_WELLNESS_CONFIRM.title,
      TRIKE_WELLNESS_CONFIRM.message,
      [
        {
          text: TRIKE_WELLNESS_CONFIRM.cancel,
          style: "cancel",
          onPress: () => {
            confirmOpen.current = false;
          },
        },
        {
          text: TRIKE_WELLNESS_CONFIRM.confirm,
          style: "destructive",
          onPress: () => {
            confirmOpen.current = false;
            runDelete();
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          confirmOpen.current = false;
        },
      },
    );
  };

  const state = trikeWellnessScreenState({ leftover, loadFailed: query.isError, deleted });
  const deletedList = WELLNESS_DELETED_ITEMS.map((item) => (
    <Text key={item} style={[styles.bullet, { color: colors.foreground }]}>
      {"•"} {item}
    </Text>
  ));

  let content: React.ReactNode;
  switch (state.kind) {
    case "loading":
      content = (
        <View accessibilityLabel="Loading driver wellness" accessible>
          <Skeleton style={{ height: 140 }} />
        </View>
      );
      break;
    case "error": {
      const view = wellnessErrorView(query.error, "load");
      content = (
        <Card style={styles.card}>
          <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
            {view.title}
          </Text>
          <Text style={[styles.p, { color: colors.mutedForeground }]}>{view.message}</Text>
          <Button title="Try again" variant="outline" onPress={() => void query.refetch()} loading={query.isFetching} />
        </Card>
      );
      break;
    }
    case "none":
      content = (
        <Card style={styles.card}>
          <Text style={[styles.p, { color: colors.foreground }]}>{TRIKE_WELLNESS_NO_DATA}</Text>
        </Card>
      );
      break;
    case "delete":
      content = (
        <>
          <Card style={styles.card}>
            <Text style={[styles.p, { color: colors.foreground }]}>{TRIKE_WELLNESS_INTRO}</Text>
            <Text style={[styles.p, { color: colors.mutedForeground }]}>This deletes:</Text>
            {deletedList}
          </Card>
          <View style={styles.deleteBlock}>
            <Button
              title="Delete my wellness data"
              variant="destructive"
              onPress={confirmDelete}
              loading={withdraw.isPending}
              accessibilityHint="Asks you to confirm, then deletes your wellness data"
              wrap
            />
          </View>
        </>
      );
      break;
    case "deleted":
      content = (
        <Card style={styles.card}>
          <View style={styles.iconLine}>
            <Feather name="check-circle" size={20} color={colors.primaryStrong} />
            <Text
              style={[styles.h2, { color: colors.foreground }]}
              accessibilityRole="header"
              accessibilityLiveRegion="polite"
            >
              Deleted
            </Text>
          </View>
          <Text style={[styles.p, { color: colors.mutedForeground }]}>We deleted:</Text>
          {deletedList}
          <Text style={[styles.p, { color: colors.mutedForeground }]}>You can remove MOVE Wellness from your watch.</Text>
          <Button title="Done" onPress={() => router.back()} wrap />
        </Card>
      );
      break;
  }

  return (
    <ScrollView contentContainerStyle={[styles.body, { paddingBottom: bottomInset + 40 }]}>{content}</ScrollView>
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
      // M1: stops after a failed fetch (3 attempts with the retries);
      // "Try again" below resumes it.
      refetchInterval: (q) =>
        wellnessRefetchInterval(q.state.data as MyWellness | undefined, {
          status: q.state.status,
          failureCount: q.state.fetchFailureCount,
        }),
    },
  });
  const wellness = useSessionData(query, isAuthenticated);

  // M3: cache update and invalidation at the hook level (mutation options
  // live on the mutation), so they still run if this screen closes before
  // the answer arrives, and the Profile row (same query key) follows.
  const sync = {
    onSuccess: (next: MyWellness) => {
      queryClient.setQueryData(queryKey, next);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  };
  const consent = useGiveWellnessConsent({ mutation: sync });
  const link = useLinkWellnessWatch({ mutation: sync });
  const withdraw = useWithdrawWellness({ mutation: sync });

  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  // I2: the code form in the linked state ("Link a different watch").
  const [relinking, setRelinking] = useState(false);
  // M2: a code that was waiting for the watch and then disappeared.
  const [expired, setExpired] = useState(false);
  const lastPairing = useRef<{ pairingPending: boolean; linkedAt: string | null } | null>(null);
  useEffect(() => {
    if (!wellness) return;
    // A withdrawal also clears the pending code: that is not an expiry.
    const outcome = wellness.consent.consented ? pairingOutcome(lastPairing.current, wellness) : null;
    if (outcome === "expired") setExpired(true);
    if (outcome === "linked") setExpired(false);
    lastPairing.current = { pairingPending: wellness.pairingPending, linkedAt: wellness.linkedAt };
  }, [wellness]);
  // M10: one confirm dialog at a time.
  const confirmOpen = useRef(false);
  // Rule 7: one request per action key, even if two taps land before the
  // button re-renders as busy.
  const inFlight = useRef<WellnessAction | null>(null);
  const busy = consent.isPending || link.isPending || withdraw.isPending;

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
        { onError: (e) => fail(e, "consent"), onSettled: done },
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
    setExpired(false);
    run("link", (done) =>
      link.mutate(
        { data: { code } },
        {
          onSuccess: () => {
            setCode("");
            setRelinking(false);
          },
          onError: (e) => fail(e, "link"),
          onSettled: done,
        },
      ),
    );
  };

  const confirmWithdraw = () => {
    if (busy || inFlight.current || confirmOpen.current) return;
    confirmOpen.current = true;
    Alert.alert(
      "Turn off and delete?",
      "Sharing stops now. Your heart-rate summaries are deleted, your watch is disconnected and your agreement is withdrawn. This can't be undone.",
      [
        {
          text: "Keep sharing",
          style: "cancel",
          onPress: () => {
            confirmOpen.current = false;
          },
        },
        {
          text: "Turn off and delete",
          style: "destructive",
          onPress: () => {
            confirmOpen.current = false;
            run("withdraw", (done) =>
              withdraw.mutate(undefined, {
                onSuccess: () => {
                  setCode("");
                  setCodeError(null);
                  setRelinking(false);
                  setExpired(false);
                  setDeleted(true);
                },
                onError: (e) => fail(e, "withdraw"),
                onSettled: done,
              }),
            );
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          confirmOpen.current = false;
        },
      },
    );
  };

  // The steps, code input and "Link watch" (link state, and I2 re-link).
  const codeForm = (relink: boolean) => {
    const complete = isCompletePairingCode(code);
    return (
      <>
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
        {expired && (
          <Text style={[styles.p, { color: colors.foreground }]} accessibilityLiveRegion="polite">
            {PAIRING_EXPIRED_MESSAGE}
          </Text>
        )}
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
          title={relink ? "Link this watch instead" : "Link watch"}
          onPress={submitCode}
          loading={link.isPending}
          disabled={!complete || (busy && !link.isPending)}
          accessibilityHint={
            complete
              ? relink
                ? "Your current watch stops sharing once this one is linked"
                : undefined
              : `Type all ${PAIRING_CODE_LENGTH} characters first`
          }
          wrap
        />
      </>
    );
  };

  // M1: polling stopped after failed checks; the driver resumes it.
  const pollProblem =
    wellness && query.isError && wellness.pairingPending ? (
      <Card style={styles.card}>
        <Text style={[styles.p, { color: colors.foreground }]} accessibilityLiveRegion="polite">
          {wellnessErrorView(query.error, "load").message} We stopped checking whether your watch is linked.
        </Text>
        <Button
          title="Try again"
          variant="outline"
          onPress={() => void query.refetch()}
          loading={query.isFetching}
        />
      </Card>
    ) : null;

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
            <Text style={[styles.p, { color: colors.mutedForeground }]}>{wellnessOffMessage(state.canDelete)}</Text>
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

    case "link":
      return scroll(
        <>
          <Card style={styles.card}>
            <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
              Link your Garmin watch
            </Text>
            {codeForm(false)}
          </Card>
          {deleteSection}
        </>,
      );

    case "waiting":
      return scroll(
        <>
          {pollProblem}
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
      const now = Date.now();
      const rows = wellnessHourRows(wellness.summaries, now);
      const ago = lastSummaryAgo(wellness.summaries, now);
      return scroll(
        <>
          {pollProblem}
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
            {expired && !relinking && (
              <Text style={[styles.p, { color: colors.foreground }]} accessibilityLiveRegion="polite">
                {PAIRING_EXPIRED_MESSAGE} Your current watch is still sharing.
              </Text>
            )}
          </Card>

          {/* I2: replace the watch without deleting data or consent. */}
          {relinking ? (
            <Card style={styles.card}>
              <Text style={[styles.h2, { color: colors.foreground }]} accessibilityRole="header">
                Link a different watch
              </Text>
              <Text style={[styles.p, { color: colors.foreground }]}>
                Your current watch will stop sharing once the new one is linked.
              </Text>
              {codeForm(true)}
              <Button
                title="Cancel"
                variant="ghost"
                onPress={() => {
                  setRelinking(false);
                  setCode("");
                  setCodeError(null);
                }}
                disabled={link.isPending}
              />
            </Card>
          ) : (
            <View style={styles.deleteBlock}>
              <Button
                title="Link a different watch"
                variant="outline"
                onPress={() => {
                  setCode("");
                  setCodeError(null);
                  setRelinking(true);
                }}
                disabled={busy || state.newWatchPending}
                accessibilityHint="Your current watch will stop sharing once the new one is linked"
                wrap
              />
            </View>
          )}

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

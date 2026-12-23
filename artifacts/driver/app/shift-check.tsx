import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentWalkUpTripQueryKey,
  getGetMyShiftCheckQueryKey,
  getGetMyTerminalQueueQueryKey,
  getGetProfileQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  getProfile,
  useGetMyShiftCheck,
  useGetProfile,
  useSubmitMyShiftCheck,
  type ProfileResponse,
  type ShiftCheck,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import { SosButton } from "@/components/SosButton";
import { Notice } from "@/components/ui/Notice";
import { font, minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useSessionData } from "@/hooks/useSessionData";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import { OFFLINE_ACTION_MESSAGE, isOfflineFailure } from "@/lib/offline-errors";
import { uuidV4 } from "@/lib/trike-home";
import { setShiftCheckScreenOpen } from "@/lib/shift-check-nav";
import { APP_VARIANT } from "@/lib/app-variant";
import { workVariantFor } from "@/lib/driver-mode";
import {
  SHIFT_CHECK_CLOSE,
  SHIFT_CHECK_COMPLETE,
  SHIFT_CHECK_GO_ONLINE,
  SHIFT_CHECK_NOTE_LABEL,
  SHIFT_CHECK_NOTE_MAX,
  SHIFT_CHECK_RETAKE,
  SHIFT_CHECK_SUBMIT,
  SHIFT_CHECK_TITLE,
  SHIFT_CHECK_UNANSWERED,
  afterFailAction,
  afterPassAction,
  buildSubmitBody,
  failOutcome,
  failOutcomeLine,
  failureAnnouncement,
  failureMessages,
  manilaDateOf,
  parseShiftCheckReason,
  shiftCheckIntro,
  submitErrorMessage,
  submitOnce,
  validateAnswers,
  type AfterPassAction,
  type ShiftCheckReason,
} from "@/lib/shift-check";

type Phase = "form" | "passed" | "failed";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * "Pre-shift check" (Part 15, Task 39). Opened by "Go online" when today's
 * check has not passed, by any SHIFT_CHECK_REQUIRED 409 (lib/shift-check-nav),
 * by the shift restore, and on E-Jeep by opening Runs before a shift. Every
 * item is Yes or No with nothing pre-selected. The checklist comes from this
 * session's GET (rule 16; never persisted). The server decides pass or fail
 * and what today is.
 */
export default function ShiftCheckScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ reason?: string }>();
  const reason: ShiftCheckReason = parseShiftCheckReason(params.reason);
  const { isOnline, goOnline, applyServerOffline } = useDriverStatus();
  const gate = useDriverGate();
  const variant = workVariantFor(gate.mode, APP_VARIANT);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    setShiftCheckScreenOpen(true);
    return () => {
      mounted.current = false;
      setShiftCheckScreenOpen(false);
    };
  }, []);
  // Read at the moment a submit lands, not from the render that started it.
  const onlineRef = useRef(isOnline);
  onlineRef.current = isOnline;
  const workRef = useRef(gate.activeWork);
  workRef.current = gate.activeWork;

  const statusQuery = useGetMyShiftCheck({
    query: {
      queryKey: getGetMyShiftCheckQueryKey(),
      staleTime: 0,
      refetchOnMount: "always",
    },
  });
  const status = useSessionData(statusQuery, true);
  // The server's shift state as the screen opens, for the already-passed
  // path (review I1). Never from an earlier session (rule 16).
  const profileQuery = useGetProfile({
    query: { queryKey: getGetProfileQueryKey(), staleTime: 0, refetchOnMount: "always" },
  });
  const openProfile = useSessionData(profileQuery, true);
  const items = status?.items ?? [];
  const groups = status?.groups ?? [];

  const submit = useSubmitMyShiftCheck();
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>("form");
  const [failedItems, setFailedItems] = useState<string[]>([]);
  const [failLine, setFailLine] = useState<string>("");
  const [passAction, setPassAction] = useState<AfterPassAction>("none");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [goingOnline, setGoingOnline] = useState(false);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);
  const submittedHere = useRef(false);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const hasWork = (): boolean | "unknown" => {
    const w = workRef.current;
    if (w === "unknown") return "unknown";
    return w.trip || w.run || w.walkUp || w.sos;
  };

  // After any submit the server may have ended the shift, held the driver or
  // withdrawn an offer: re-read availability (the profile), trips, the
  // walk-up, the queue and the runs. Returns this fetch of the profile.
  const refreshAfterSubmit = async (): Promise<ProfileResponse | null> => {
    void queryClient.invalidateQueries({ queryKey: getGetMyShiftCheckQueryKey() });
    void queryClient.invalidateQueries({
      predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/trips"),
    });
    void queryClient.invalidateQueries({ queryKey: getGetCurrentWalkUpTripQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetMyTerminalQueueQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getListFixedLoopOperatorRunsQueryKey() });
    try {
      return await queryClient.fetchQuery({
        queryKey: getGetProfileQueryKey(),
        queryFn: () => getProfile(),
        staleTime: 0,
      });
    } catch {
      return null;
    }
  };

  const showPassed = async (action: AfterPassAction) => {
    setPassAction(action);
    setPhase("passed");
    AccessibilityInfo.announceForAccessibility(SHIFT_CHECK_COMPLETE);
    if (action !== "continue_go_online") return;
    // The driver tapped "Go online": carry on (Part 15).
    setGoingOnline(true);
    try {
      await goOnline();
    } finally {
      if (mounted.current) {
        setGoingOnline(false);
        close();
      }
    }
  };

  const afterSubmit = async (check: ShiftCheck) => {
    const appOnline = onlineRef.current;
    const profile = await refreshAfterSubmit();
    const shift = profile?.driverProfile ?? null;
    if (!check.passed && afterFailAction({ appOnline, profile: shift }) === "apply_server_offline") {
      // Runs even when the screen was closed meanwhile (Android back): the
      // server ended the idle shift, so the app must follow (review M3).
      await applyServerOffline();
    }
    if (!mounted.current) return;
    if (check.passed) {
      await showPassed(
        afterPassAction({
          reason,
          appOnline: onlineRef.current,
          profile: shift,
          hasActiveWork: hasWork(),
          // The server's Manila date of this attempt (I1).
          today: check.manilaDate,
          variant,
        }),
      );
      return;
    }
    const line = failOutcomeLine(failOutcome({ appOnline, profile: shift }), variant);
    setFailedItems(check.failedItems);
    setFailLine(line);
    setPhase("failed");
    AccessibilityInfo.announceForAccessibility(
      `${failureAnnouncement(failureMessages(items, check.failedItems))} ${line}`,
    );
  };

  const onSubmit = async () => {
    if (inFlight.current || !status) return;
    if (!validateAnswers(items, answers).complete) {
      setError(SHIFT_CHECK_UNANSWERED);
      AccessibilityInfo.announceForAccessibility(SHIFT_CHECK_UNANSWERED);
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      // A new clientRequestId for this tap, reused only for its own
      // automatic retries (rule 6). The 2xx is awaited before anything goes
      // online (A11); 201 and a 200 replay are both success.
      const { result } = await submitOnce({
        mint: uuidV4,
        send: (clientRequestId) => {
          const body = buildSubmitBody(items, answers, note, clientRequestId);
          if (!body) throw new Error(SHIFT_CHECK_UNANSWERED);
          return submit.mutateAsync({ data: body });
        },
        wait: (attempt) => sleep(1_000 * (attempt + 1)),
        aborted: () => !mounted.current,
      });
      submittedHere.current = true;
      await afterSubmit(result.check);
    } catch (e) {
      if (!mounted.current) return;
      const message = submitErrorMessage(e, isOfflineFailure(e) ? OFFLINE_ACTION_MESSAGE : null);
      setError(message);
      AccessibilityInfo.announceForAccessibility(message);
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  };

  const onRetake = () => {
    if (inFlight.current) return;
    // A fresh form; the next Submit mints a new clientRequestId.
    setAnswers({});
    setNote("");
    setFailedItems([]);
    setFailLine("");
    setError(null);
    setPhase("form");
  };

  const onGoOnline = async () => {
    if (goingOnline) return;
    setGoingOnline(true);
    try {
      await goOnline();
    } finally {
      if (mounted.current) {
        setGoingOnline(false);
        close();
      }
    }
  };

  // Already passed today when the screen opened (a check done a moment ago,
  // or a 409 that raced it): show it, and only offer going online.
  const alreadyPassed = phase === "form" && !submittedHere.current && status?.today?.passed === true;
  const alreadyAt = status?.today ? Date.parse(status.today.checkedAt) : NaN;
  const alreadyAction: AfterPassAction = alreadyPassed
    ? afterPassAction({
        reason: reason === "go_online" ? "check" : reason,
        appOnline: isOnline,
        // This session's profile, fetched as the screen opened (I1).
        profile: openProfile?.driverProfile ?? null,
        hasActiveWork: hasWork(),
        // The Manila day of the server's own check time.
        today: manilaDateOf(Number.isFinite(alreadyAt) ? alreadyAt : Date.now()),
        variant,
      })
    : "none";

  const answered = validateAnswers(items, answers);
  const lastFailedToday = phase === "form" && status?.today && !status.today.passed;
  const messages = failureMessages(items, failedItems);
  const labelOf = (id: string) => items.find((i) => i.id === id)?.label ?? id;

  const renderPassed = (action: AfterPassAction) => (
    <View style={styles.result}>
      <Feather name="check-circle" size={48} color={colors.success} />
      <Text accessibilityRole="header" style={[styles.resultTitle, { color: colors.foreground }]}>
        {SHIFT_CHECK_COMPLETE}
      </Text>
      {action === "continue_go_online" ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.accent} />
          <Text style={[styles.body, { color: colors.mutedForeground }]}>Going online…</Text>
        </View>
      ) : (
        <View style={styles.actions}>
          {action === "prompt_go_online" && (
            <Button title={SHIFT_CHECK_GO_ONLINE} size="lg" loading={goingOnline} onPress={onGoOnline} />
          )}
          <Button
            title={SHIFT_CHECK_CLOSE}
            variant="outline"
            size="lg"
            disabled={goingOnline}
            onPress={close}
          />
        </View>
      )}
    </View>
  );

  let body: React.ReactNode;
  if (!status) {
    body = statusQuery.isError ? (
      <View style={styles.result}>
        <Feather name="wifi-off" size={40} color={colors.mutedForeground} />
        <Text style={[styles.message, { color: colors.foreground }]}>
          Could not load the checklist. Check your connection and try again.
        </Text>
        <View style={styles.actions}>
          <Button title="Try again" onPress={() => void statusQuery.refetch()} />
          <Button title={SHIFT_CHECK_CLOSE} variant="outline" onPress={close} />
        </View>
      </View>
    ) : (
      <View style={styles.result}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="Loading the checklist" />
      </View>
    );
  } else if (phase === "passed") {
    body = renderPassed(passAction);
  } else if (alreadyPassed) {
    body = renderPassed(alreadyAction);
  } else if (phase === "failed") {
    body = (
      <View style={styles.result}>
        <Feather name="alert-triangle" size={44} color={colors.warning} />
        <Text accessibilityRole="header" style={[styles.resultTitle, { color: colors.foreground }]}>
          Check not passed
        </Text>
        <View accessibilityRole="alert" style={{ gap: 10, alignSelf: "stretch" }}>
          {messages.map((m) => (
            <Text key={m} style={[styles.message, { color: colors.foreground }]}>
              {m}
            </Text>
          ))}
        </View>
        {failedItems.length > 0 && (
          <View style={[styles.failedBox, { borderColor: colors.border, backgroundColor: colors.card }]}>
            <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>Answered No</Text>
            {failedItems.map((id) => (
              <Text key={id} style={[styles.body, { color: colors.foreground }]}>
                • {labelOf(id)}
              </Text>
            ))}
          </View>
        )}
        <Text style={[styles.body, { color: colors.foreground, textAlign: "center" }]}>
          {failLine}
        </Text>
        <View style={styles.actions}>
          <Button title={SHIFT_CHECK_RETAKE} size="lg" loading={pending} onPress={onRetake} />
          <Button title={SHIFT_CHECK_CLOSE} variant="outline" size="lg" onPress={close} />
        </View>
      </View>
    );
  } else {
    body = (
      <View style={{ gap: 22 }}>
        {lastFailedToday && (
          <Notice tone="warning" announce={false}>
            Your last check today did not pass. Retake it once the problem is fixed.
          </Notice>
        )}
        {groups.map((group) => (
          <View key={group.id} style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={[styles.groupLabel, { color: colors.mutedForeground }]}>
              {group.label}
            </Text>
            {items
              .filter((item) => item.group === group.id)
              .map((item) => (
                <View
                  key={item.id}
                  style={[styles.item, { backgroundColor: colors.card, borderColor: colors.border }]}
                >
                  <Text style={[styles.itemLabel, { color: colors.foreground }]}>{item.label}</Text>
                  <View accessibilityRole="radiogroup" accessibilityLabel={item.label} style={styles.choices}>
                    {([true, false] as const).map((value) => {
                      const selected = answers[item.id] === value;
                      const word = value ? "Yes" : "No";
                      const tint = value ? colors.success : colors.warning;
                      return (
                        <Pressable
                          key={word}
                          accessibilityRole="radio"
                          accessibilityLabel={`${word}: ${item.label}`}
                          accessibilityState={{ checked: selected, disabled: pending }}
                          disabled={pending}
                          hitSlop={4}
                          onPress={() => setAnswers((prev) => ({ ...prev, [item.id]: value }))}
                          style={[
                            styles.choice,
                            {
                              borderColor: selected ? tint : colors.borderStrong,
                              backgroundColor: selected ? withAlpha(tint, 0.15) : "transparent",
                            },
                          ]}
                        >
                          <Feather
                            name={selected ? (value ? "check" : "x") : "circle"}
                            size={16}
                            color={selected ? tint : colors.mutedForeground}
                          />
                          <Text style={[styles.choiceText, { color: selected ? colors.foreground : colors.mutedForeground }]}>
                            {word}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))}
          </View>
        ))}
        <View style={{ gap: 8 }}>
          <Text nativeID="shift-check-note" style={[styles.groupLabel, { color: colors.mutedForeground }]}>
            {SHIFT_CHECK_NOTE_LABEL}
          </Text>
          <TextInput
            accessibilityLabel={SHIFT_CHECK_NOTE_LABEL}
            accessibilityLabelledBy="shift-check-note"
            value={note}
            onChangeText={setNote}
            editable={!pending}
            multiline
            maxLength={SHIFT_CHECK_NOTE_MAX}
            placeholder="Anything the office should know"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.note,
              { color: colors.foreground, borderColor: colors.borderStrong, backgroundColor: colors.card },
            ]}
          />
          <Text style={[styles.caption, { color: colors.mutedForeground, alignSelf: "flex-end" }]}>
            {note.length}/{SHIFT_CHECK_NOTE_MAX}
          </Text>
        </View>
        {error && (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[styles.body, { color: colors.destructiveText }]}
          >
            {error}
          </Text>
        )}
        {!answered.complete && (
          <Text style={[styles.caption, { color: colors.mutedForeground }]}>
            {answered.missing.length} of {items.length} items still to answer.
          </Text>
        )}
        <Button
          title={SHIFT_CHECK_SUBMIT}
          size="lg"
          loading={pending}
          disabled={!answered.complete}
          accessibilityHint={answered.complete ? undefined : SHIFT_CHECK_UNANSWERED}
          onPress={() => void onSubmit()}
        />
      </View>
    );
  }

  return (
    <View style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        {/* Task 44: SOS stays reachable on the pre-shift check (Part 17). */}
        <SosButton />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={SHIFT_CHECK_CLOSE}
          disabled={pending || goingOnline}
          onPress={close}
          style={styles.closeButton}
        >
          <Feather name="x" size={24} color={colors.foreground} />
        </Pressable>
      </View>
      <ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 40, gap: 18 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ gap: 6 }}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
            {SHIFT_CHECK_TITLE}
          </Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            {shiftCheckIntro(reason)}
          </Text>
        </View>
        {body}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12 },
  closeButton: { minWidth: minTarget, minHeight: minTarget, alignItems: "center", justifyContent: "center" },
  title: { ...typography.title, fontSize: 26, lineHeight: 32 },
  body: { ...typography.body, fontSize: 15, lineHeight: 21 },
  caption: { ...typography.caption },
  groupLabel: { ...typography.overline, fontSize: 13 },
  item: { borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: space.md },
  itemLabel: { ...typography.body, fontFamily: font.medium, lineHeight: 22 },
  choices: { flexDirection: "row", gap: 10 },
  choice: {
    flex: 1,
    minHeight: minTarget,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
  },
  choiceText: { ...typography.bodyStrong, fontFamily: font.semibold },
  note: {
    minHeight: 88,
    borderWidth: 1.5,
    borderRadius: radius.sm,
    padding: space.md,
    fontSize: 15,
    fontFamily: font.regular,
    textAlignVertical: "top",
  },
  result: { alignItems: "center", gap: space.lg, paddingVertical: space.xxl },
  resultTitle: { ...typography.h2, fontSize: 22, textAlign: "center" },
  message: { ...typography.body, lineHeight: 23, textAlign: "center" },
  failedBox: { alignSelf: "stretch", borderWidth: 1, borderRadius: radius.md, padding: 14, gap: 6 },
  actions: { alignSelf: "stretch", gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
});

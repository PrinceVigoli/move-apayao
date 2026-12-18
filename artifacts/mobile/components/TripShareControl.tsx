import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, Share, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetTripShareStatusQueryKey,
  useCreateTripShareLink,
  useGetTripShareStatus,
  useRevokeTripShareLink,
  type TripShareStatus,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import {
  SHARE_ACTIVE_LABEL,
  SHARE_AGAIN_WARNING,
  SHARE_FIRST_USE_NOTE,
  SHARE_STOP_LABEL,
  canShare,
  createSingleFlight,
  firstUseNoteKey,
  isTrikeClass,
  isTripEnded,
  shareErrorMessage,
  shareExpiryLabel,
  shareMessage,
  shareUiState,
  type ShareQueryState,
} from "@/lib/trip-share";

type Choice = "continue" | "privacy" | "cancel";

function ask(
  title: string,
  message: string,
  confirm: string,
  options: { destructive?: boolean; privacy?: boolean } = {},
): Promise<Choice> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve("cancel") },
        ...(options.privacy ? [{ text: "Privacy notice", onPress: () => resolve("privacy") }] : []),
        {
          text: confirm,
          style: options.destructive ? ("destructive" as const) : ("default" as const),
          onPress: () => resolve("continue"),
        },
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    );
  });
}

interface Props {
  tripId: number;
  /** The passenger's own id (the trip's passenger): keys the first-use note. */
  passengerId: string;
  status: string;
  vehicleClass: string | null | undefined;
  /** The trip status was confirmed this app session (`tripStatusConfirmed`, rule 16). */
  tripFresh: boolean;
}

/**
 * "Share trip" for trike trips (Part 21). Single-flight (rule 7, A10): one
 * request at a time across Share and Stop, and the buttons are disabled while
 * one runs. The share URL is handed to the OS share sheet and never stored.
 *
 * Not on web: react-native-web's Alert can't show the confirmations, and the
 * passenger app ships as a native app.
 */
export function TripShareControl(props: Props) {
  if (Platform.OS === "web") return null;
  return <TripShareControlNative {...props} />;
}

function TripShareControlNative({ tripId, passengerId, status, vehicleClass, tripFresh }: Props) {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const statusKey = getGetTripShareStatusQueryKey(tripId);
  const trike = isTrikeClass(vehicleClass);
  const ended = isTripEnded(status);
  const queryEnabled = !!tripId && trike && (canShare(status, vehicleClass) || ended);
  const shareQuery = useGetTripShareStatus(tripId, {
    query: { queryKey: statusKey, enabled: queryEnabled, retry: 1 },
  });
  // gcTime 0: the result (which holds the URL) is dropped as soon as it is used.
  const create = useCreateTripShareLink({ mutation: { gcTime: 0 } });
  const revoke = useRevokeTripShareLink({ mutation: { gcTime: 0 } });

  const [busy, setBusy] = useState(false);
  const flight = useRef(createSingleFlight(setBusy)).current;
  // The latest status, read again after the dialogs close (M-5).
  const shareableRef = useRef(false);
  shareableRef.current = canShare(status, vehicleClass) && tripFresh;

  const { refetch } = shareQuery;
  // The server recomputes the expiry when the trip ends (30 minutes after).
  // The first run is skipped: the query fetches on mount by itself (M-3).
  const lastStatus = useRef(status);
  useEffect(() => {
    if (lastStatus.current === status) return;
    lastStatus.current = status;
    if (queryEnabled) void refetch();
  }, [status, queryEnabled, refetch]);

  // When the link should have expired, ask the server again. The device clock
  // only schedules the refetch; the server's `active` decides (rule 9).
  const expiresAt = shareQuery.data?.active ? shareQuery.data.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const wait = Date.parse(expiresAt) - Date.now();
    if (Number.isNaN(wait)) return;
    const timer = setTimeout(() => void refetch(), Math.max(5_000, Math.min(wait + 1000, 2_147_000_000)));
    return () => clearTimeout(timer);
  }, [expiresAt, refetch]);

  // Stop any in-flight status fetch first so its older answer can't overwrite
  // the result of a create or revoke (M-2).
  const setStatus = useCallback(
    async (next: TripShareStatus) => {
      await queryClient.cancelQueries({ queryKey: statusKey });
      queryClient.setQueryData(statusKey, next);
    },
    [queryClient, statusKey],
  );

  const onShare = useCallback(
    (again: boolean) =>
      flight.run(async () => {
        const noteKey = firstUseNoteKey(passengerId);
        let seen = false;
        try {
          seen = (await AsyncStorage.getItem(noteKey)) === "1";
        } catch {
          seen = false; // can't tell: show the note again
        }
        if (!seen) {
          const choice = await ask("Share your trip", SHARE_FIRST_USE_NOTE, "Continue", { privacy: true });
          if (choice === "privacy") {
            router.push({ pathname: "/legal/[doc]", params: { doc: "privacy" } });
            return;
          }
          if (choice !== "continue") return;
          AsyncStorage.setItem(noteKey, "1").catch(() => undefined);
        }
        if (again) {
          const choice = await ask("Share a new link?", SHARE_AGAIN_WARNING, "Share new link");
          if (choice !== "continue") return;
        }
        // The trip may have ended while a dialog was open.
        if (!shareableRef.current) return;
        let link: { url: string; expiresAt: string };
        try {
          link = await create.mutateAsync({ id: tripId });
        } catch (error) {
          void refetch();
          Alert.alert("Couldn't share your trip", shareErrorMessage(error));
          return;
        }
        await setStatus({ active: true, expiresAt: link.expiresAt });
        try {
          const result = await Share.share({ message: shareMessage(link.url) });
          if (result.action === Share.dismissedAction) {
            Alert.alert(
              "Link not sent",
              "Your trip link is on, but you didn't send it. Tap Share again to send a new one, or Stop sharing.",
            );
          }
        } catch {
          Alert.alert(
            "Couldn't open sharing",
            "Your trip link is on, but the share menu didn't open. Tap Share again to send a new one, or Stop sharing.",
          );
        } finally {
          create.reset();
        }
      }),
    [flight, passengerId, router, create, tripId, refetch, setStatus],
  );

  const onStop = useCallback(
    () =>
      flight.run(async () => {
        const choice = await ask(
          "Stop sharing?",
          "The link will stop working right away.",
          SHARE_STOP_LABEL,
          { destructive: true },
        );
        if (choice !== "continue") return;
        try {
          await revoke.mutateAsync({ id: tripId });
          await setStatus({ active: false, expiresAt: null });
        } catch (error) {
          void refetch();
          Alert.alert("Couldn't stop sharing", shareErrorMessage(error));
        } finally {
          revoke.reset();
        }
      }),
    [flight, revoke, tripId, setStatus, refetch],
  );

  const shareQueryState: ShareQueryState =
    shareQuery.fetchStatus === "paused" && shareQuery.data === undefined
      ? "paused"
      : shareQuery.status;

  const ui = shareUiState({
    status,
    vehicleClass,
    tripFresh,
    share: shareQuery.data,
    shareQuery: shareQueryState,
  });

  if (ui.kind === "hidden") return null;

  if (ui.kind === "active") {
    const expiry = shareExpiryLabel(ui.expiresAt, status);
    return (
      <View style={[styles.card, { backgroundColor: colors.secondary }]}>
        <View style={styles.activeRow}>
          <Feather name="share-2" size={16} color={colors.primary} />
          <Text style={[styles.activeText, { color: colors.foreground }]}>{SHARE_ACTIVE_LABEL} · </Text>
          <Pressable
            onPress={() => void onStop()}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={SHARE_STOP_LABEL}
            accessibilityHint="Ends the trip link right away"
            accessibilityState={{ disabled: busy, busy }}
            hitSlop={8}
            style={styles.linkButton}
          >
            <Text style={[styles.linkText, { color: busy ? colors.mutedForeground : colors.destructive }]}>
              {SHARE_STOP_LABEL}
            </Text>
          </Pressable>
          {busy && (
            <ActivityIndicator size="small" color={colors.primary} accessibilityLabel="Updating trip sharing" />
          )}
        </View>
        {expiry && <Text style={[styles.hint, { color: colors.mutedForeground }]}>{expiry}</Text>}
        {ui.canShareAgain && (
          <Pressable
            onPress={() => void onShare(true)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Share again"
            accessibilityHint="Makes a new link. The link you sent before stops working."
            accessibilityState={{ disabled: busy, busy }}
            hitSlop={8}
            style={styles.linkButton}
          >
            <Text style={[styles.linkText, { color: busy ? colors.mutedForeground : colors.primary }]}>
              Share again
            </Text>
          </Pressable>
        )}
      </View>
    );
  }

  if (ui.kind === "unknown") {
    return (
      <View style={[styles.card, { backgroundColor: colors.secondary }]}>
        <View style={styles.activeRow}>
          <Feather name="alert-circle" size={16} color={colors.mutedForeground} />
          <Text style={[styles.activeText, { color: colors.foreground }]}>Couldn't check trip sharing · </Text>
          <Pressable
            onPress={() => void refetch()}
            disabled={busy || shareQuery.isFetching}
            accessibilityRole="button"
            accessibilityLabel="Retry checking trip sharing"
            accessibilityState={{ disabled: busy || shareQuery.isFetching, busy: shareQuery.isFetching }}
            hitSlop={8}
            style={styles.linkButton}
          >
            <Text style={[styles.linkText, { color: colors.primary }]}>Retry</Text>
          </Pressable>
          {(busy || shareQuery.isFetching) && (
            <ActivityIndicator size="small" color={colors.primary} accessibilityLabel="Checking trip sharing" />
          )}
        </View>
        {ui.canShareAgain && (
          <Pressable
            onPress={() => void onShare(true)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Share trip"
            accessibilityHint="Makes a new link. If you already sent one, it stops working."
            accessibilityState={{ disabled: busy, busy }}
            hitSlop={8}
            style={styles.linkButton}
          >
            <Text style={[styles.linkText, { color: busy ? colors.mutedForeground : colors.primary }]}>
              Share trip
            </Text>
          </Pressable>
        )}
      </View>
    );
  }

  const disabled = busy || ui.kind !== "ready";
  const caption =
    ui.kind === "reconnect" ? "Reconnect to share your trip." : ui.kind === "checking" ? "Checking trip sharing…" : null;
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => void onShare(false)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel="Share trip"
        accessibilityHint={caption ?? "Sends family or friends a link to follow this ride live"}
        accessibilityState={{ disabled, busy }}
        style={[styles.shareButton, { borderColor: colors.primary, opacity: disabled ? 0.55 : 1 }]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.primary} accessibilityLabel="Sharing trip" />
        ) : (
          <Feather name="share-2" size={17} color={colors.primary} />
        )}
        <Text style={[styles.shareText, { color: colors.primary }]}>Share trip</Text>
      </Pressable>
      {caption && (
        <Text
          style={[styles.hint, styles.center, { color: colors.mutedForeground }]}
          importantForAccessibility="no"
          accessibilityElementsHidden
        >
          {caption}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 10 },
  shareButton: {
    minHeight: 46,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  shareText: { fontFamily: "Inter_700Bold", fontSize: 13 },
  card: { marginTop: 10, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  activeRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  activeText: { fontFamily: "Inter_600SemiBold", fontSize: 13, flexShrink: 1 },
  linkButton: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
  linkText: { fontFamily: "Inter_700Bold", fontSize: 13, textDecorationLine: "underline" },
  hint: { fontFamily: "Inter_400Regular", fontSize: 12 },
  center: { textAlign: "center", marginTop: 4 },
});

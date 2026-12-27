import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, AppState } from "react-native";
import * as Location from "expo-location";
import * as Haptics from "expo-haptics";
import { useQuery } from "@tanstack/react-query";
import {
  getGetMyActiveSosQueryKey,
  getGetProfileQueryKey,
  getMyActiveSos,
  useGetProfile,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsOffline } from "@/lib/network";
import { isWrongAppError } from "@/lib/wrong-app";
import { askForPositionsAgain, setSosLocationReason } from "@/lib/location-task";
import { getSessionUserId } from "@/lib/session";
import { uuidV4 } from "@/lib/trike-home";
import {
  applyPoll,
  drainSos,
  forgetSos,
  readSos,
  requestCancel,
  storeNewSos,
  subscribeSos,
} from "@/lib/sos-outbox";
import {
  SOS_ACTIVE_POLL_MS,
  SOS_CLOSED_BODY,
  SOS_CLOSED_TITLE,
  SOS_SENT_TITLE,
  SOS_TICK_MS,
  closedByOffice,
  sosIsActive,
  sosLocationReasonFor,
  sosOwnerFrom,
  sosSentBody,
  type SosFix,
  type SosLocalState,
} from "@/lib/sos-core";

const FRESH_FIX_TIMEOUT_MS = 10_000;

interface SosValue {
  /** The stored SOS of the signed-in driver, or null. */
  sos: SosLocalState | null;
  /** An SOS is sending or open (defers gates, keeps location on). */
  active: boolean;
  /** The full-screen SOS layer is showing. */
  visible: boolean;
  /** The SOS was raised or confirmed by the server this app session (rule 16). */
  confirmedThisSession: boolean;
  deviceOffline: boolean;
  driverName: string | null;
  plate: string | null;
  /** Shows the SOS layer: the open SOS, or the hold button (trip "Emergency"). */
  open: () => void;
  /** Hides the layer; an open SOS keeps running (rule 13: never strand work). */
  hide: () => void;
  /** The 3 s hold completed. Single flight: one hold, one SOS. */
  trigger: () => Promise<void>;
  /** "I'm safe" was confirmed. Stored, then sent (retried) by the outbox. */
  cancel: () => Promise<void>;
  /** Forgets a refused SOS (403) after the driver read the message. */
  dismissRefused: () => Promise<void>;
}

const SosContext = createContext<SosValue | undefined>(undefined);

async function foregroundAllowed(): Promise<boolean> {
  const perm = await Location.getForegroundPermissionsAsync().catch(() => null);
  return perm?.status === "granted";
}

function toFix(pos: Location.LocationObject | null): SosFix | null {
  if (!pos) return null;
  const { latitude, longitude, accuracy } = pos.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    lat: latitude,
    lon: longitude,
    accuracyM: typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    capturedAt: pos.timestamp,
  };
}

/**
 * The office closed the SOS. Android drops a box that is asked for while the
 * phone is locked or another app is in front: it comes when the driver is back.
 */
function tellClosed(): void {
  const show = () => Alert.alert(SOS_CLOSED_TITLE, SOS_CLOSED_BODY);
  if (AppState.currentState === "active") return show();
  const sub = AppState.addEventListener("change", (next) => {
    if (next !== "active") return;
    sub.remove();
    show();
  });
}

/** A fix without waiting: the last known one, at most a minute old. */
async function quickFix(): Promise<SosFix | null> {
  if (!(await foregroundAllowed())) return null;
  return toFix(await Location.getLastKnownPositionAsync({ maxAge: 60_000 }).catch(() => null));
}

/** A place came, so Location is on: updates that began without it ask now, before the phone goes back into a pocket. */
function here(pos: Location.LocationObject): SosFix | null {
  void askForPositionsAgain().catch(() => undefined);
  return toFix(pos);
}

/**
 * A fresh fix for a due send. One-off reads, never a watch, so no second
 * watcher runs beside the shift's (the background task covers the rest).
 * Location off sends nothing: the raise then goes without a position, and at
 * once. Android's own "turn on location" question would hold it back.
 */
async function freshFix(step: "raise" | "location"): Promise<SosFix | null> {
  if (!(await foregroundAllowed())) return null;
  const recent = await Location.getLastKnownPositionAsync({ maxAge: 20_000 }).catch(() => null);
  if (recent) return here(recent);
  if ((await Location.hasServicesEnabledAsync().catch(() => null)) === false) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left: { remove(): void } | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), FRESH_FIX_TIMEOUT_MS);
    // Timers stand still behind the call to 911 and while the phone is locked: the alert does not wait there.
    if (step !== "raise") return;
    if (AppState.currentState !== "active") return resolve(null);
    left = AppState.addEventListener("change", (next) => {
      if (next !== "active") resolve(null);
    });
  });
  const pos = await Promise.race([
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
      mayShowUserSettingsDialog: false,
    }).catch(() => null),
    timeout,
  ]);
  clearTimeout(timer);
  left?.remove();
  return pos && here(pos);
}

/**
 * Owns the driver SOS (Part 17) for the whole app: the stored record, the
 * outbox timer, the active-SOS poll, the background-location reason and the
 * full-screen layer's visibility. Mount inside AuthProvider, above
 * DriverGateProvider (gates read `active`). No gate, shift or app check
 * applies to it (C16).
 */
export function SosProvider({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, isLoading } = useAuth();
  // Fix round 2 (Critical): a session restored at startup has no `user`, so
  // the owner comes from the stored session user id (no network needed).
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (isLoading || !isAuthenticated) {
      setSessionUserId(null);
      return;
    }
    void getSessionUserId()
      .catch(() => null)
      .then((id) => {
        if (live) setSessionUserId(id);
      });
    return () => {
      live = false;
    };
  }, [isLoading, isAuthenticated, user?.id]);
  const ownerId = sosOwnerFrom({ isLoading, isAuthenticated, sessionUserId, userId: user?.id ?? null });
  const deviceOffline = useIsOffline();
  const [sos, setSos] = useState<SosLocalState | null>(null);
  const [visible, setVisible] = useState(false);
  const [confirmedThisSession, setConfirmed] = useState(false);
  // Whose stored record has been read: until then "no SOS" is unknown, not
  // false, so a cold start never stops a task running for an open SOS.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const triggering = useRef(false);
  const ownerRef = useRef(ownerId);
  ownerRef.current = ownerId;
  const sosRef = useRef(sos);
  sosRef.current = sos;

  // The stored SOS of this driver, at app start and at every sign-in.
  // Reopening the app with an SOS stored returns to the SOS screen.
  useEffect(() => {
    setSos(null);
    setConfirmed(false);
    setVisible(false);
    setLoadedFor(null);
    if (!ownerId) return;
    let live = true;
    void readSos().then((stored) => {
      if (!live || ownerRef.current !== ownerId) return;
      setSos(stored);
      setLoadedFor(ownerId);
      if (stored) setVisible(true);
      // Restored from storage: send what is due at once (B6, app start).
      if (stored) void drainSos(freshFix);
    });
    return () => {
      live = false;
    };
  }, [ownerId]);

  // Every change the outbox makes in this runtime.
  useEffect(
    () =>
      subscribeSos((state, event) => {
        if (state && state.ownerId !== ownerRef.current) return;
        const before = sosRef.current;
        setSos(state);
        if (state && event === "accepted") {
          setConfirmed(true);
          setVisible(true);
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
          AccessibilityInfo.announceForAccessibility(`${SOS_SENT_TITLE}. ${sosSentBody(state)}`);
        } else if (event === "updated") {
          setConfirmed(true);
        } else if (event === "closed") {
          setVisible(false);
          // The box is read out by itself.
          if (closedByOffice(before)) tellClosed();
          else AccessibilityInfo.announceForAccessibility("Your SOS is closed.");
        }
      }),
    [],
  );

  const active = sosIsActive(sos);

  // Rule 15: the background task runs while the SOS is open, on shift or not.
  // Off (review I2) also stops a task a headless runtime left running for an
  // SOS that has since closed, unless a shift is saved.
  // Fix round 2: never "off" while auth loads or before the record is read.
  const reason = sosLocationReasonFor({ isLoading, isAuthenticated, ownerId, loadedFor, active });
  useEffect(() => {
    if (reason === null) return;
    setSosLocationReason(reason).catch((e: unknown) =>
      console.warn("[sos] background location:", e instanceof Error ? e.message : e),
    );
  }, [reason]);

  // The outbox timer while the app runs: raise every 15 s until accepted,
  // a location every 30 s, the cancel. Each send decides its own cadence,
  // shared with the background task through the stored record.
  useEffect(() => {
    if (!active || !ownerId) return;
    void drainSos(freshFix);
    const timer = setInterval(() => void drainSos(freshFix), SOS_TICK_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void drainSos(freshFix);
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [active, ownerId]);
  // Signal is back: send now instead of at the next tick.
  useEffect(() => {
    if (active && !deviceOffline) void drainSos(freshFix);
  }, [active, deviceOffline]);

  // GET /drivers/me/sos/active: once per session (restores an SOS this phone
  // lost), then every 30 s while one is open, to learn the office resolved
  // it. Never persisted (rule 16). `requestedAt` orders it against the raise.
  const poll = useQuery({
    queryKey: [...getGetMyActiveSosQueryKey(), ownerId],
    queryFn: async ({ signal }) => {
      const requestedAt = Date.now();
      const res = await getMyActiveSos({ signal });
      return { sos: res.sos, requestedAt };
    },
    enabled: !!ownerId,
    refetchInterval: active ? SOS_ACTIVE_POLL_MS : false,
    staleTime: 0,
    retry: false,
  });
  const pollData = poll.data;
  useEffect(() => {
    if (!pollData || !ownerId) return;
    void applyPoll(ownerId, pollData).then((applied) => {
      // The server confirmed this SOS open during this session.
      if (applied.state?.phase === "open" && pollData.sos && applied.state.sosId === pollData.sos.id) {
        if (ownerRef.current === ownerId) setConfirmed(true);
      }
    });
  }, [pollData, ownerId]);

  // The driver's name and plate for the SMS text (display only).
  // Same options as the gate's profile query, so a wrong-app 403 is not retried.
  const profile = useGetProfile({
    query: {
      queryKey: getGetProfileQueryKey(),
      enabled: isAuthenticated,
      retry: (count, err) => !isWrongAppError(err) && count < 3,
    },
  });
  const driverName = profile.data?.user.fullName ?? user?.fullName ?? null;
  const plate = profile.data?.driverProfile?.plateNumber ?? null;
  // Stored with the SOS for the sign-in screen's SMS text (review I4).
  const identityRef = useRef({ driverName, plate });
  identityRef.current = { driverName, plate };

  const trigger = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner || triggering.current) return;
    triggering.current = true;
    try {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
      setVisible(true);
      // A fresh request id per deliberate trigger (A8); a stored SOS is kept.
      const fix = await quickFix().catch(() => null);
      const stored = await storeNewSos({ ownerId: owner, fix, ...identityRef.current, mintId: uuidV4 });
      setSos(stored);
      setConfirmed(true);
      AccessibilityInfo.announceForAccessibility("Sending SOS.");
      void drainSos(freshFix);
    } finally {
      triggering.current = false;
    }
  }, []);

  const cancelling = useRef(false);
  const cancel = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner || cancelling.current) return;
    cancelling.current = true;
    try {
      const next = await requestCancel(owner);
      setSos(next);
      void drainSos();
    } finally {
      cancelling.current = false;
    }
  }, []);

  const dismissRefused = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner) return;
    await forgetSos(owner);
    setVisible(false);
  }, []);

  const open = useCallback(() => setVisible(true), []);
  const hide = useCallback(() => setVisible(false), []);

  const value = useMemo<SosValue>(
    () => ({
      sos,
      active,
      visible: visible && !!ownerId,
      confirmedThisSession,
      deviceOffline,
      driverName,
      plate,
      open,
      hide,
      trigger,
      cancel,
      dismissRefused,
    }),
    [sos, active, visible, ownerId, confirmedThisSession, deviceOffline, driverName, plate, open, hide, trigger, cancel, dismissRefused],
  );

  return <SosContext.Provider value={value}>{children}</SosContext.Provider>;
}

export function useSos(): SosValue {
  const ctx = useContext(SosContext);
  if (!ctx) throw new Error("useSos must be used within SosProvider");
  return ctx;
}

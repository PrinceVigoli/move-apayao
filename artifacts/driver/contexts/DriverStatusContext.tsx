import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import { AppState } from "react-native";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useKeepAwake } from "expo-keep-awake";
import {
  useUpdateDriverAvailability,
  useUpdateDriverLocation,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverGate } from "@/contexts/DriverGateContext";
import {
  SHIFT_ONLINE_KEY,
  lastBackgroundFixAtMs,
  setActiveWorkLocationReason,
  setPreciseLocation,
  startBackgroundLocation,
  stopBackgroundLocation,
} from "@/lib/location-task";
import {
  activeWorkLocationWanted,
  keepaliveFixMaySend,
  preciseLocationWanted,
  stationaryKeepaliveDue,
} from "@/lib/location-mode";
import { APP_VARIANT } from "@/lib/app-variant";
import { goOnlineLocationError, shouldRestoreShift } from "@/lib/location-gate";
import { shiftWords } from "@/lib/shift-words";
import { shownDuty, type ShownDuty } from "@/lib/shown-duty";
import { enqueuePoints, flushLocationQueue } from "@/lib/location-queue";
import { toQueuePoint } from "@/lib/location-queue-core";
import { isOfflineFailure, offlineAwareErrorMessage } from "@/lib/offline-errors";
import { useIsOffline } from "@/lib/network";
import { isWrongAppError } from "@/lib/wrong-app";
import { newWorkBlockedMessage, type DriverActiveWork } from "@/lib/driver-gates";
import {
  bringBackOnServer,
  restoreDecision,
  restoreServerResult,
  restoreStartFailedAction,
} from "@/lib/shift-restore";
import {
  cancelPendingOffline,
  markWentOffline,
  offlineGeneration,
  syncPendingOffline,
} from "@/lib/pending-offline";

type Coords = { lat: number; lon: number };

/** "Start duty" in the LGU build, "Go online" in the C-trike build. */
const WORDS = shiftWords(APP_VARIANT);

interface DriverStatusValue {
  /** The shift runs: positions are shared and work can come in. What a screen says is `duty`. */
  isOnline: boolean;
  /** What the screens say: a saved shift that still has to be brought back is "on" too. */
  duty: ShownDuty;
  location: Coords | null;
  /** True while a go-online/offline request is in flight. */
  toggling: boolean;
  error: string | null;
  /**
   * Online with only "while using the app" (or one-time) location: the
   * screens show the "Allow all the time" prompt with Open settings (D6).
   */
  needsAlwaysLocation: boolean;
  /** True while a saved shift is being restored after an app start (B3). It locks only starting: dutyBusy. */
  restoring: boolean;
  /** Goes straight online (no check first). Resolves true once online. */
  goOnline: () => Promise<boolean>;
  goOffline: () => Promise<void>;
  /**
   * The server already ended the shift (a trip cancel for vehicle_problem or
   * driver_emergency, Part 23): show the driver offline here too.
   */
  applyServerOffline: () => Promise<void>;
}

const DriverStatusContext = createContext<DriverStatusValue | undefined>(
  undefined,
);

/**
 * Owns the driver's online/offline state and, while online, continuously
 * broadcasts GPS to the backend (PUT /drivers/location) so passengers can see
 * and match with them. Going offline flips availability off and stops pings.
 *
 * Broadcasting uses an OS-level BACKGROUND location task (expo-task-manager),
 * so pings continue when the app is backgrounded or the phone is locked. A
 * foreground watch runs in parallel purely to move the on-screen marker while
 * the app is open. Requires the background-location permission + the native
 * foreground-service config in app.json (both are set up).
 */
export function DriverStatusProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  // A gated driver (wrong app, re-consent, ...) must not broadcast location or
  // restore its shift. Gates other than wrong-app are deferred while the
  // driver has active work, so a trip or run keeps broadcasting (review B1).
  const gate = useDriverGate();
  const suspended = gate.stopsBroadcasting;
  const decided = gate.decided;
  // Task 41: location off, even while that gate is deferred by active work.
  const locationOff = gate.locationOff;
  const recheckLocationRef = useRef(gate.recheckLocation);
  recheckLocationRef.current = gate.recheckLocation;
  // Task 36: a deferred re-consent or municipality gate blocks going online.
  // Location keeps its own fresh check below (with its own messages).
  const gateDecisionRef = useRef({ gate: gate.gate, blocksNewWork: gate.blocksNewWork });
  gateDecisionRef.current = { gate: gate.gate, blocksNewWork: gate.blocksNewWork };
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const goOnlineInFlight = useRef(false);
  const [isOnline, setIsOnline] = useState(false);
  // The shift saved on this phone, until it is brought back or ended. Read at
  // once: the restore itself waits for the profile, which takes long without
  // signal, and until then a driver on duty must not read "Off duty".
  const [savedShift, setSavedShift] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!isAuthenticated) return;
    let stale = false;
    void AsyncStorage.getItem(SHIFT_ONLINE_KEY)
      .catch(() => null)
      .then((saved) => {
        // The restore, or the driver, may already have decided it.
        if (!stale) setSavedShift((known) => known ?? saved === "1");
      });
    return () => {
      stale = true;
      setSavedShift(undefined);
    };
  }, [isAuthenticated]);
  const duty = shownDuty({ online: isOnline, savedShift, locationOff });
  const [location, setLocation] = useState<Coords | null>(null);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  // D6: background ("Always") location was not granted for this shift.
  const [noAlwaysLocation, setNoAlwaysLocation] = useState(false);
  const deviceOffline = useIsOffline();

  // Read by async work (go-online, the restore) when it lands, so a decision
  // uses the state of that moment rather than the render that started it.
  const authRef = useRef(isAuthenticated);
  authRef.current = isAuthenticated;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const decidedRef = useRef(decided);
  decidedRef.current = decided;
  const locationOffRef = useRef(locationOff);
  locationOffRef.current = locationOff;
  const isOnlineRef = useRef(false);
  isOnlineRef.current = isOnline;
  const workRef = useRef<DriverActiveWork | "unknown">(gate.activeWork);
  workRef.current = gate.activeWork;

  const watchRef = useRef<Location.LocationSubscription | null>(null);
  const latestCoords = useRef<Coords | null>(null);
  const backgroundEnabledRef = useRef(false);
  // When the foreground watch last sent a fix (only without background).
  const lastForegroundSentAtRef = useRef<number | null>(null);

  const updateAvailability = useUpdateDriverAvailability();
  const updateLocation = useUpdateDriverLocation();

  // Keep the device awake only while on shift.
  useKeepAwake(isOnline ? "driver-online" : undefined);

  // Foreground watch: updates the on-screen marker while the app is open.
  // The actual backend pings are sent by the BACKGROUND task, which keeps
  // broadcasting even when the app is backgrounded or the phone is locked.
  // Without "Always" the watch sends instead, through the same offline queue
  // as the task (race review B5): queue the fix first, send it live, then
  // upload the backlog, so a fix taken with no signal is not lost.
  const ensureWatch = useCallback(async () => {
    if (watchRef.current) return;
    watchRef.current = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        distanceInterval: 10,
        timeInterval: 4000,
        // It starts by itself, also behind an SOS: only going online may ask for Location.
        mayShowUserSettingsDialog: false,
      },
      (pos) => {
        const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        latestCoords.current = c;
        setLocation(c);
        if (!backgroundEnabledRef.current) {
          lastForegroundSentAtRef.current = Date.now();
          const point = toQueuePoint(pos);
          if (!point) return;
          void enqueuePoints([point])
            .catch(() => undefined)
            .then(() => updateLocation.mutateAsync({ data: point }).catch(() => undefined))
            .then(() => flushLocationQueue());
        }
      },
    );
  }, [updateLocation]);

  const startBroadcasting = useCallback(async (backgroundAllowed: boolean) => {
    backgroundEnabledRef.current = backgroundAllowed;
    await ensureWatch();
    // Start OS-level updates only when the user granted background access.
    // Foreground-only users still publish through the watcher.
    if (backgroundAllowed) await startBackgroundLocation();
  }, [ensureWatch]);

  // Final review B-I1: true while active work (a trip, run or walk-up known
  // this session) holds the location task. Read by go-offline.
  const activeWorkHeldRef = useRef(false);

  /**
   * Stops the shift's broadcasting. `keepForActiveWork` (go-offline): while
   * active work holds the location task, the trail goes on (rule 15): only
   * the shift reason is dropped and the foreground watch stays, so a
   * foreground-only driver keeps sending too. Sign-out and gates stop all.
   */
  const stopBroadcasting = useCallback((opts?: { keepForActiveWork?: boolean }) => {
    const keep = opts?.keepForActiveWork === true && activeWorkHeldRef.current;
    if (!keep) {
      if (watchRef.current) {
        watchRef.current.remove();
        watchRef.current = null;
      }
      backgroundEnabledRef.current = false;
    }
    // Fire-and-forget: drop the shift reason. The task keeps running while
    // active work or an SOS still holds it.
    void stopBackgroundLocation();
  }, []);

  const goOnline = useCallback(async (): Promise<boolean> => {
    if (goOnlineInFlight.current) return false;
    goOnlineInFlight.current = true;
    const wasOnline = isOnlineRef.current;
    setError(null);
    setToggling(true);
    try {
      const decision = gateDecisionRef.current;
      const blocked = decision.gate === "location" ? null : newWorkBlockedMessage(decision);
      if (blocked && !wasOnline) {
        setError(blocked);
        return false;
      }
      const fg = await Location.requestForegroundPermissionsAsync();
      if (fg.status !== "granted") {
        setError(WORDS.locationNeeded);
        void recheckLocationRef.current();
        return false;
      }
      // Task 41: the location gate blocks new work even while it is deferred
      // to a banner. Checked fresh here, not from the last 30 s result, and
      // before anything reaches the server.
      const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => null);
      const locationError = goOnlineLocationError({ permission: fg.status, servicesEnabled }, WORDS.locationOff);
      if (locationError) {
        setError(locationError);
        void recheckLocationRef.current();
        return false;
      }
      // An earlier go-offline still waiting to be sent must not reach the
      // server after this go-online.
      await cancelPendingOffline();

      // Background permission lets us keep broadcasting when the app is
      // backgrounded or the phone is locked. If the driver only grants
      // "while using", we still go online — pings just pause when the app
      // isn't foregrounded (and resume when they reopen it).
      const bg = await Location.requestBackgroundPermissionsAsync();
      // D6: no longer an error line; the screens show the "Allow all the
      // time" prompt with an Open settings button while this is set.
      setNoAlwaysLocation(bg.status !== "granted");

      // Seed an immediate fix so the backend has a position right away.
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      latestCoords.current = c;
      setLocation(c);

      // Send the fresh fix before opening the shift. The server refuses to put
      // stale coordinates into the dispatch pool.
      await updateLocation.mutateAsync({ data: { lat: c.lat, lon: c.lon } });
      await updateAvailability.mutateAsync({ data: { isAvailable: true } });

      await startBroadcasting(bg.status === "granted");
      await AsyncStorage.setItem(SHIFT_ONLINE_KEY, "1");
      setIsOnline(true);
      return true;
    } catch (e) {
      // An older server's refusal (lib/older-server-check.ts) lands here
      // too: a plain message (offlineAwareErrorMessage), no other screen.
      if (!wasOnline) {
        stopBroadcasting();
        // Don't leave the account marked available; sent with retries.
        await markWentOffline().catch(() => undefined);
      }
      setError(offlineAwareErrorMessage(e, WORDS.startFailed));
      return false;
    } finally {
      goOnlineInFlight.current = false;
      setToggling(false);
    }
  }, [startBroadcasting, stopBroadcasting, updateAvailability, updateLocation]);

  // Going offline is local-first and never blocked by a lack of signal: stop
  // broadcasting and forget the shift at once, then tell the server in the
  // background, retried until it is heard (lib/pending-offline.ts). If it is
  // never heard, the server drops the driver from dispatch once their
  // location goes stale. Queued GPS is uploaded best effort.
  const endedByDriver = useRef(false);
  const goOffline = useCallback(async () => {
    // Read before any await: a go-online tapped in the gap below must win.
    const startedIn = offlineGeneration();
    // A saved shift that is about to be brought back must stay ended.
    endedByDriver.current = true;
    setError(null);
    // Final review B-I1 (race review B4): with active work the trail goes on;
    // only the shift ends.
    stopBroadcasting({ keepForActiveWork: true });
    setIsOnline(false);
    setSavedShift(false);
    await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
    await markWentOffline(startedIn).catch(() => undefined);
    void flushLocationQueue();
  }, [stopBroadcasting]);

  // The server ended the shift itself (endDriverShift in the cancel). Local
  // state follows. The server is told all the same: the "available" of a
  // restore may have reached it after the cancel, and a repeat is harmless.
  // The cancel ended the only active trip, so no other reason keeps the
  // location task running.
  //
  // Idempotent: every step is safe to repeat, and concurrent calls (a 200
  // and a refetch that both show the offline cancel) share one run.
  const serverOfflineRun = useRef<Promise<void> | null>(null);
  const applyServerOffline = useCallback(() => {
    if (serverOfflineRun.current) return serverOfflineRun.current;
    const startedIn = offlineGeneration();
    const run = (async () => {
      // As in goOffline: a restore still running must not bring it back.
      endedByDriver.current = true;
      setError(null);
      stopBroadcasting();
      setIsOnline(false);
      setSavedShift(false);
      await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
      await markWentOffline(startedIn).catch(() => undefined);
      void flushLocationQueue();
    })().finally(() => {
      serverOfflineRun.current = null;
    });
    serverOfflineRun.current = run;
    return run;
  }, [stopBroadcasting]);

  // Restore an intentionally active shift after an app restart. This is
  // separate from `isAvailable`: a matched/on-trip driver is still online and
  // must keep broadcasting even though matching correctly marks them busy.
  //
  // Review B3 (Task 39): the restore re-runs go-online against the server
  // and adopts the answer (restoreDecision): confirmed resumes; 403
  // wrong-app is left to the gate; a network failure or a refusal keeps
  // broadcasting only for active work. Work, or work not known yet, is never
  // stranded (rule 13).
  //
  // Review M11 (Task 41): one restore runs at a time. A run whose conditions
  // changed while it awaited (location flipped, a go-online landed) does not
  // tear down broadcasting that someone else may now share; it stops it only
  // when signed out or gated, and asks for a new run if one is still wanted.
  const restoreInFlight = useRef(false);
  const [restoreRetry, setRestoreRetry] = useState(0);
  const restoreWanted = () =>
    authRef.current &&
    !endedByDriver.current &&
    !isOnlineRef.current &&
    !suspendedRef.current &&
    decidedRef.current &&
    shouldRestoreShift({ locationOff: locationOffRef.current });
  const workNow = (): boolean | "unknown" => {
    const w = workRef.current;
    return w === "unknown" ? "unknown" : w.trip || w.run || w.walkUp || w.sos;
  };
  // A restore that failed after it may have told the server "available":
  // idle, end the shift on both sides; with work (or work unknown), keep the
  // saved shift (rule 13). Either way the driver is told to go online again.
  const reconcileRestoreFailure = async (startedIn: number) => {
    // A go-online landed, or is landing, and owns the shift now: leave its
    // broadcasting and saved shift alone (it cancels pending offlines, which
    // moves the generation on).
    if (isOnlineRef.current || goOnlineInFlight.current || offlineGeneration() !== startedIn) return;
    // Ended meanwhile, on the server too: for the driver nothing went wrong.
    if (endedByDriver.current) {
      stopBroadcasting({ keepForActiveWork: true });
      return;
    }
    if (restoreStartFailedAction(workNow()) === "offline") {
      stopBroadcasting();
      await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
      await markWentOffline(startedIn).catch(() => undefined);
    }
    // Signed out or gated meanwhile: those paths tear down and show their own state.
    if (authRef.current && !suspendedRef.current) {
      setError(WORDS.restoreFailed);
    }
  };
  const runRestoreRef = useRef<() => Promise<"done" | "stale">>(async () => "done");
  runRestoreRef.current = async () => {
    endedByDriver.current = false;
    const saved = await AsyncStorage.getItem(SHIFT_ONLINE_KEY).catch(() => null);
    if (saved !== "1") return "done";
    if (!restoreWanted()) return "stale";
    setSavedShift(true);
    // Read before any await, as goOffline does: a go-online after this point
    // must win over a go-offline this restore queues.
    const startedIn = offlineGeneration();
    setRestoring(true);
    // Set once the shift is shown online: a later throw must not end it.
    let resumed = false;
    try {
      let err: unknown = null;
      let fixed = false;
      try {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
          mayShowUserSettingsDialog: false,
        });
        const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        latestCoords.current = c;
        setLocation(c);
        fixed = true;
      } catch (e) {
        // The fix failed because location is off (checked before the first
        // gate answer came in): keep the saved shift. The gate now knows;
        // idle, it takes the driver offline, and with active work the
        // restore runs again once location is back.
        const fresh = await recheckLocationRef.current().catch(() => null);
        if (fresh && goOnlineLocationError(fresh)) return "done";
        err = e;
      }
      if (!restoreWanted()) return "stale";
      if (fixed && latestCoords.current) {
        const { lat, lon } = latestCoords.current;
        const sent = await bringBackOnServer({
          sendPosition: () => updateLocation.mutateAsync({ data: { lat, lon } }),
          sendAvailable: () => updateAvailability.mutateAsync({ data: { isAvailable: true } }),
          wanted: restoreWanted,
          ended: () => endedByDriver.current || suspendedRef.current,
          takeBack: () => markWentOffline(startedIn),
        });
        if (sent.stale) return "stale";
        err = sent.error;
      }
      // No fix at all: as unreachable as a network failure.
      const serverResult = fixed
        ? restoreServerResult(err, { isWrongApp: isWrongAppError, isOffline: isOfflineFailure })
        : "network";
      const decision = restoreDecision({ saved: true, serverResult, activeWork: workNow() });
      switch (decision) {
        case "resume":
        case "resume_local": {
          try {
            const bg = await Location.getBackgroundPermissionsAsync();
            setNoAlwaysLocation(bg.status !== "granted");
            await startBroadcasting(bg.status === "granted");
          } catch (e) {
            // The server may already have the driver available: reconcile
            // instead of leaving it on while the app shows offline.
            console.warn("[shift] restore could not start location sharing:", e instanceof Error ? e.message : e);
            await reconcileRestoreFailure(startedIn);
            return "done";
          }
          if (!restoreWanted()) {
            // Signed out, gated or ended meanwhile: those paths stop
            // broadcasting, but may have run before this start. Otherwise
            // leave it running for whoever is online now, or for the next
            // restore.
            if (!authRef.current || suspendedRef.current) stopBroadcasting();
            else if (endedByDriver.current) stopBroadcasting({ keepForActiveWork: true });
            return "stale";
          }
          setIsOnline(true);
          resumed = true;
          return "done";
        }
        case "offline":
          await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
          await markWentOffline(startedIn).catch(() => undefined);
          setError(offlineAwareErrorMessage(err, WORDS.restoreFailed));
          return "done";
        case "wait_gate":
        case "none":
          return "done";
      }
    } catch (e) {
      // Backstop: anything else that throws after the server may have been
      // told "available" is reconciled the same way, not only logged.
      console.warn("[shift] restore failed:", e instanceof Error ? e.message : e);
      if (!resumed) await reconcileRestoreFailure(startedIn);
      return "done";
    } finally {
      setRestoring(false);
    }
  };
  useEffect(() => {
    // Wait for the profile to decide whether this account belongs to this app.
    if (!isAuthenticated || isOnline || suspended || !decided) return;
    // Task 41 (B2): with location off (the gate deferred by active work) a
    // restore cannot get a fix. Wait and keep the saved shift; this effect
    // runs again when location comes back.
    if (!shouldRestoreShift({ locationOff })) return;
    // The running restore re-checks when it lands (M11).
    if (restoreInFlight.current) return;
    restoreInFlight.current = true;
    void runRestoreRef
      .current()
      .catch((e: unknown) => {
        console.warn("[shift] restore failed:", e instanceof Error ? e.message : e);
        return "done" as const;
      })
      .then((outcome) => {
        restoreInFlight.current = false;
        // Brought back, or it could not be: either way it is decided.
        if (outcome === "done") setSavedShift(false);
        if (outcome === "stale" && restoreWanted()) setRestoreRetry((n) => n + 1);
      });
    // restoreWanted reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, isOnline, suspended, decided, locationOff, restoreRetry]);

  // If the user logs out (or is gated as a wrong-app account), tear everything
  // down: stop the watch and background task and forget the saved shift.
  useEffect(() => {
    if (suspended) {
      // Task 41 reuses this path for location lost while idle: stop
      // broadcasting, end the shift on the server (which also leaves the
      // terminal queue) and forget the saved shift. Only reached when no
      // active work defers the gate (rule 13). Idempotent: once offline
      // with no saved shift, nothing is sent again.
      //
      // Read the ordering marker before any await, as goOffline does: a
      // go-online after this point must win over this go-offline (M3).
      const startedIn = offlineGeneration();
      stopBroadcasting();
      const wasOnline = isOnline;
      if (wasOnline) setIsOnline(false);
      setSavedShift(false);
      void AsyncStorage.getItem(SHIFT_ONLINE_KEY)
        .then(async (saved) => {
          await AsyncStorage.removeItem(SHIFT_ONLINE_KEY);
          // A shift saved but not restored yet (the gate came first after a
          // restart) is still open on the server too. Going offline is
          // local-first and retried until heard (rule 17).
          if (wasOnline || saved === "1") await markWentOffline(startedIn);
        })
        .catch(() => undefined);
      return;
    }
    // Signed out (not merely still loading the session at app start, when
    // isAuthenticated is briefly false): forget any saved shift, online or
    // not. A restore waiting for location keeps the key while signed in, and
    // it must never carry over to the next account on this phone (M5).
    if (!authLoading && !isAuthenticated) {
      // Unconditional (idempotent): a restore cut short by the sign-out may
      // have started broadcasting without going online (M11).
      stopBroadcasting();
      if (isOnline) setIsOnline(false);
      void AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
    }
  }, [authLoading, isAuthenticated, isOnline, suspended, stopBroadcasting]);

  useEffect(() => stopBroadcasting, [stopBroadcasting]);

  // Part 24: during active work (a trip accepted, arrived or in_progress, a
  // run boarding or on_route) the location task uses BestForNavigation on
  // the 5 s timer with no distance interval, so a stationary vehicle keeps
  // reporting (fix round 1). It reverts when the work ends, the driver goes
  // offline or signs out. This only restarts a running task through the one
  // start/stop/restart path in location-task.ts; it never starts or stops
  // broadcasting (rule 15).
  const precise = preciseLocationWanted({
    signedIn: isAuthenticated,
    online: isOnline,
    work: gate.activeWork,
  });
  useEffect(() => {
    setPreciseLocation(precise).catch((e: unknown) =>
      console.warn(
        "[bg-location] precision change failed:",
        e instanceof Error ? e.message : e,
      ),
    );
  }, [precise]);
  // Unmount: back to the normal cadence.
  useEffect(
    () => () => {
      setPreciseLocation(false).catch(() => undefined);
    },
    [],
  );

  // Final review B-I1 (rule 15): active work is its own location reason, so
  // going offline mid-trip (or a run, or a walk-up) never stops the trail.
  // Null while the work is not known yet: keep what is held. When the work
  // ends while offline, the foreground watch goes too (the reason's removal
  // stops the task unless the shift or an SOS holds it).
  const activeWorkWanted = activeWorkLocationWanted({
    signedIn: isAuthenticated,
    suspended,
    work: gate.activeWork,
  });
  useEffect(() => {
    if (activeWorkWanted === null) return;
    activeWorkHeldRef.current = activeWorkWanted;
    const report = (e: unknown) =>
      console.warn("[bg-location] active-work reason failed:", e instanceof Error ? e.message : e);
    setActiveWorkLocationReason(activeWorkWanted).catch(report);
    if (!activeWorkWanted) {
      if (!isOnlineRef.current && !restoreInFlight.current && watchRef.current) {
        watchRef.current.remove();
        watchRef.current = null;
        backgroundEnabledRef.current = false;
      }
      return;
    }
    // Offline with active work and no watch (a cold start after going
    // offline mid-trip): the watch carries the trail for a foreground-only
    // driver, and moves the marker for everyone.
    if (!isOnlineRef.current && !watchRef.current) {
      void Location.getBackgroundPermissionsAsync()
        .then((bg) => {
          if (!activeWorkHeldRef.current || watchRef.current) return;
          backgroundEnabledRef.current = bg.status === "granted";
          return ensureWatch();
        })
        .catch(report);
    }
    // Keep the headless marker fresh while the work goes on.
    const refresh = setInterval(() => {
      setActiveWorkLocationReason(true).catch(report);
    }, 30 * 60_000);
    return () => clearInterval(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkWanted]);

  // Backstop: while precise, if the OS sent no fix for 45 s, send a one-off
  // fix so the arrival and no-show checks see a fresh position. Runs while
  // the app's JS is alive. A fix that lands after going offline, signing
  // out or the work ending is dropped (latches read at send time).
  const updateLocationRef = useRef(updateLocation.mutate);
  updateLocationRef.current = updateLocation.mutate;
  const signedInRef = useRef(isAuthenticated);
  signedInRef.current = isAuthenticated;
  const onlineRef = isOnlineRef;
  const deviceOfflineRef = useRef(deviceOffline);
  deviceOfflineRef.current = deviceOffline;
  useEffect(() => {
    if (!precise) return;
    let inFlight = false;
    let cancelled = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      // No signal: the point would not be queued, so it would be lost.
      if (deviceOfflineRef.current) return;
      const sent = [lastBackgroundFixAtMs(), lastForegroundSentAtRef.current]
        .filter((t): t is number => t !== null);
      const lastFixAtMs = sent.length ? Math.max(...sent) : null;
      if (!stationaryKeepaliveDue({ precise: true, lastFixAtMs, nowMs: Date.now() })) return;
      inFlight = true;
      Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.BestForNavigation,
        // Otherwise Android opens its own "turn on location" question, again and again, also over an SOS.
        mayShowUserSettingsDialog: false,
      })
        .then((pos) => {
          if (
            !keepaliveFixMaySend({
              cancelled,
              signedIn: signedInRef.current,
              online: onlineRef.current,
            })
          )
            return;
          const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          latestCoords.current = c;
          setLocation(c);
          lastForegroundSentAtRef.current = Date.now();
          updateLocationRef.current({
            data: {
              lat: c.lat,
              lon: c.lon,
              capturedAt: new Date(pos.timestamp).toISOString(),
              accuracyM: pos.coords.accuracy,
              speedMps: pos.coords.speed,
              headingDegrees: pos.coords.heading,
              devicePointId: `${Math.round(pos.timestamp)}:${c.lat.toFixed(6)}:${c.lon.toFixed(6)}`,
              isMocked: pos.mocked ?? false,
            },
          });
        })
        .catch((e: unknown) =>
          console.warn(
            "[bg-location] keepalive fix failed:",
            e instanceof Error ? e.message : e,
          ),
        )
        .finally(() => {
          inFlight = false;
        });
    }, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [precise]);

  // D6: back from the phone's settings with "Allow all the time" granted,
  // the prompt goes away and the shift starts sharing in the background too.
  useEffect(() => {
    if (!isOnline || !noAlwaysLocation) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void Location.getBackgroundPermissionsAsync()
        .then(async (bg) => {
          if (bg.status !== "granted") return;
          setNoAlwaysLocation(false);
          if (isOnlineRef.current && !backgroundEnabledRef.current) await startBroadcasting(true);
        })
        .catch((e: unknown) => {
          console.warn("[shift] could not start background sharing:", e instanceof Error ? e.message : e);
        });
    });
    return () => sub.remove();
  }, [isOnline, noAlwaysLocation, startBroadcasting]);

  // Upload queued GPS points whenever the app returns to the foreground.
  useEffect(() => {
    if (!isAuthenticated || suspended) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void flushLocationQueue();
    });
    return () => sub.remove();
  }, [isAuthenticated, suspended]);

  // Send a go-offline the server has not heard yet: at sign-in or app start
  // (it is stored across restarts), when signal returns, and on returning to
  // the foreground. Between those it retries with backoff on its own.
  useEffect(() => {
    if (!isAuthenticated || deviceOffline) return;
    syncPendingOffline();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") syncPendingOffline();
    });
    return () => sub.remove();
  }, [isAuthenticated, deviceOffline]);

  return (
    <DriverStatusContext.Provider
      value={{
        isOnline,
        duty,
        location,
        toggling,
        error,
        needsAlwaysLocation: isOnline && noAlwaysLocation,
        restoring,
        goOnline,
        goOffline,
        applyServerOffline,
      }}
    >
      {children}
    </DriverStatusContext.Provider>
  );
}

export function useDriverStatus(): DriverStatusValue {
  const ctx = useContext(DriverStatusContext);
  if (!ctx)
    throw new Error("useDriverStatus must be used within DriverStatusProvider");
  return ctx;
}

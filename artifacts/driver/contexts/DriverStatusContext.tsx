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
  lastBackgroundFixAtMs,
  setPreciseLocation,
  startBackgroundLocation,
  stopBackgroundLocation,
} from "@/lib/location-task";
import {
  keepaliveFixMaySend,
  preciseLocationWanted,
  stationaryKeepaliveDue,
} from "@/lib/location-mode";
import { goOnlineLocationError, shouldRestoreShift } from "@/lib/location-gate";
import { flushLocationQueue } from "@/lib/location-queue";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { useIsOffline } from "@/lib/network";
import {
  cancelPendingOffline,
  markWentOffline,
  offlineGeneration,
  syncPendingOffline,
} from "@/lib/pending-offline";

type Coords = { lat: number; lon: number };

interface DriverStatusValue {
  isOnline: boolean;
  location: Coords | null;
  /** True while a go-online/offline request is in flight. */
  toggling: boolean;
  error: string | null;
  goOnline: () => Promise<void>;
  goOffline: () => Promise<void>;
  /**
   * The server already ended the shift (a trip cancel for vehicle_problem or
   * driver_emergency, Part 23): show the driver offline here too, without
   * another go-offline request.
   */
  applyServerOffline: () => Promise<void>;
}

const DriverStatusContext = createContext<DriverStatusValue | undefined>(
  undefined,
);
const SHIFT_ONLINE_KEY = "moveapayao.driverShiftOnline";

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
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const goOnlineInFlight = useRef(false);
  const [isOnline, setIsOnline] = useState(false);
  const [location, setLocation] = useState<Coords | null>(null);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deviceOffline = useIsOffline();

  const watchRef = useRef<Location.LocationSubscription | null>(null);
  const latestCoords = useRef<Coords | null>(null);
  const backgroundEnabledRef = useRef(false);
  // When the foreground watch last sent a fix (only without background).
  const lastForegroundSentAtRef = useRef<number | null>(null);

  const updateAvailability = useUpdateDriverAvailability();
  const updateLocation = useUpdateDriverLocation();

  // Keep the device awake only while on shift.
  useKeepAwake(isOnline ? "driver-online" : undefined);

  const startBroadcasting = useCallback(async (backgroundAllowed: boolean) => {
    backgroundEnabledRef.current = backgroundAllowed;
    // Foreground watch: updates the on-screen marker while the app is open.
    // The actual backend pings are sent by the BACKGROUND task below, which
    // keeps broadcasting even when the app is backgrounded or the phone is
    // locked.
    if (!watchRef.current) {
      watchRef.current = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          distanceInterval: 10,
          timeInterval: 4000,
        },
        (pos) => {
          const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          latestCoords.current = c;
          setLocation(c);
          if (!backgroundEnabledRef.current) {
            lastForegroundSentAtRef.current = Date.now();
            updateLocation.mutate({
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
          }
        },
      );
    }

    // Start OS-level updates only when the user granted background access.
    // Foreground-only users still publish through the watcher above.
    if (backgroundAllowed) await startBackgroundLocation();
  }, [updateLocation]);

  const stopBroadcasting = useCallback(() => {
    if (watchRef.current) {
      watchRef.current.remove();
      watchRef.current = null;
    }
    // Fire-and-forget: stop the background task too.
    backgroundEnabledRef.current = false;
    void stopBackgroundLocation();
  }, []);

  const goOnline = useCallback(async () => {
    if (goOnlineInFlight.current) return;
    goOnlineInFlight.current = true;
    setError(null);
    setToggling(true);
    try {
      const fg = await Location.requestForegroundPermissionsAsync();
      if (fg.status !== "granted") {
        setError("Location permission is required to go online.");
        void recheckLocationRef.current();
        return;
      }
      // Task 41: the location gate blocks new work even while it is deferred
      // to a banner. Checked fresh here, not from the last 30 s result, and
      // before anything reaches the server.
      const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => null);
      const locationError = goOnlineLocationError({ permission: fg.status, servicesEnabled });
      if (locationError) {
        setError(locationError);
        void recheckLocationRef.current();
        return;
      }
      // An earlier go-offline still waiting to be sent must not reach the
      // server after this go-online.
      await cancelPendingOffline();

      // Background permission lets us keep broadcasting when the app is
      // backgrounded or the phone is locked. If the driver only grants
      // "while using", we still go online — pings just pause when the app
      // isn't foregrounded (and resume when they reopen it).
      const bg = await Location.requestBackgroundPermissionsAsync();
      if (bg.status !== "granted") {
        setError(
          'Tip: allow location "Always" so you keep receiving rides when the app is in the background.',
        );
      }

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
    } catch (e) {
      stopBroadcasting();
      // Don't leave the account marked available; sent with retries.
      await markWentOffline().catch(() => undefined);
      setError(offlineAwareErrorMessage(e, "Could not go online."));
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
  const goOffline = useCallback(async () => {
    // Read before any await: a go-online tapped in the gap below must win.
    const startedIn = offlineGeneration();
    setError(null);
    stopBroadcasting();
    setIsOnline(false);
    await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
    await markWentOffline(startedIn).catch(() => undefined);
    void flushLocationQueue();
  }, [stopBroadcasting]);

  // The server ended the shift itself (endDriverShift in the cancel). Local
  // state follows; nothing is queued for the server, which already knows.
  // The cancel ended the only active trip, so no other reason keeps the
  // location task running.
  //
  // Idempotent: every step is safe to repeat, and concurrent calls (a 200
  // and a refetch that both show the offline cancel) share one run.
  const serverOfflineRun = useRef<Promise<void> | null>(null);
  const applyServerOffline = useCallback(() => {
    if (serverOfflineRun.current) return serverOfflineRun.current;
    const run = (async () => {
      setError(null);
      stopBroadcasting();
      setIsOnline(false);
      await AsyncStorage.removeItem(SHIFT_ONLINE_KEY).catch(() => undefined);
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
  useEffect(() => {
    // Wait for the profile to decide whether this account belongs to this app.
    if (!isAuthenticated || isOnline || suspended || !decided) return;
    // Task 41 (B2): with location off (the gate deferred by active work) a
    // restore cannot get a fix. Wait and keep the saved shift; this effect
    // runs again when location comes back.
    if (!shouldRestoreShift({ locationOff })) return;
    let cancelled = false;
    void AsyncStorage.getItem(SHIFT_ONLINE_KEY).then(async (saved) => {
      if (cancelled || saved !== "1") return;
      try {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        if (cancelled) return;
        const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        latestCoords.current = c;
        setLocation(c);
        const bg = await Location.getBackgroundPermissionsAsync();
        if (cancelled) return;
        await startBroadcasting(bg.status === "granted");
        if (cancelled) {
          stopBroadcasting();
          return;
        }
        setIsOnline(true);
      } catch (e) {
        // The fix failed because location is off (checked before the first
        // gate answer came in): keep the saved shift. The gate now knows;
        // idle, it takes the driver offline, and with active work the
        // restore runs again once location is back.
        const fresh = await recheckLocationRef.current().catch(() => null);
        if (fresh && goOnlineLocationError(fresh)) return;
        await AsyncStorage.removeItem(SHIFT_ONLINE_KEY);
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not restore your shift.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, isOnline, suspended, decided, locationOff, startBroadcasting, stopBroadcasting]);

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
      if (isOnline) {
        stopBroadcasting();
        setIsOnline(false);
      }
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

  // Backstop: while precise, if the OS sent no fix for 45 s, send a one-off
  // fix so the arrival and no-show checks see a fresh position. Runs while
  // the app's JS is alive. A fix that lands after going offline, signing
  // out or the work ending is dropped (latches read at send time).
  const updateLocationRef = useRef(updateLocation.mutate);
  updateLocationRef.current = updateLocation.mutate;
  const signedInRef = useRef(isAuthenticated);
  signedInRef.current = isAuthenticated;
  const onlineRef = useRef(isOnline);
  onlineRef.current = isOnline;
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
      value={{ isOnline, location, toggling, error, goOnline, goOffline, applyServerOffline }}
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

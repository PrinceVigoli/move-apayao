import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Location from "expo-location";
import { askForPositionsAgain, onBackgroundLocationError } from "@/lib/location-task";
import {
  LOCATION_OFF_RECHECK_MS,
  LOCATION_RECHECK_MS,
  locationGateState,
  shouldAskLocationPermission,
  type LocationCheck,
} from "@/lib/location-gate";

/**
 * The location gate's input (Part 16): foreground permission and the phone's
 * location services, checked when enabled (sign-in, app start), on every
 * return to the foreground, every 30 s while the app is in the foreground
 * (every 5 s while the phone's location is off), and at once when the
 * background location task reports an error.
 *
 * Reads permission and services only; it starts no location watch (the
 * broadcast watch and background task stay in DriverStatusContext and
 * lib/location-task.ts). `null` until the first check this session, and
 * after sign-out, so the gate never shows on a guess.
 *
 * `recheck({ ask: true })` is "Try again": it shows the OS prompt again while
 * the OS still allows it. Checks are single flight; a call during a check
 * shares it, except a "Try again" that must prompt, which runs after it.
 */
export function useLocationGateCheck(enabled: boolean): {
  check: LocationCheck | null;
  recheck: (opts?: { ask?: boolean }) => Promise<LocationCheck | null>;
} {
  const [check, setCheck] = useState<LocationCheck | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  // Bumped on enable/disable, so a check started under an older session
  // never writes its answer into a newer one.
  const sessionRef = useRef(0);
  const inFlight = useRef<{ promise: Promise<LocationCheck | null>; ask: boolean } | null>(null);

  const runCheck = useCallback(async (ask: boolean): Promise<LocationCheck | null> => {
    const session = sessionRef.current;
    try {
      let perm = await Location.getForegroundPermissionsAsync();
      if (shouldAskLocationPermission({ status: perm.status, canAskAgain: perm.canAskAgain, userAction: ask })) {
        perm = await Location.requestForegroundPermissionsAsync();
      }
      let servicesEnabled: boolean | null;
      try {
        servicesEnabled = await Location.hasServicesEnabledAsync();
      } catch {
        servicesEnabled = null;
      }
      const next: LocationCheck = { permission: perm.status, servicesEnabled };
      if (!enabledRef.current || session !== sessionRef.current) return null;
      // An SOS or a ride whose positions began while Location was off.
      if (locationGateState(next) === "ok") {
        askForPositionsAgain().catch((e: unknown) =>
          console.warn("[bg-location] asking again failed:", e instanceof Error ? e.message : e),
        );
      }
      setCheck((prev) =>
        prev && prev.permission === next.permission && prev.servicesEnabled === next.servicesEnabled
          ? prev
          : next,
      );
      return next;
    } catch (e) {
      // The permission API failed: keep the last answer rather than guess.
      console.warn("[location-gate] check failed:", e instanceof Error ? e.message : e);
      return null;
    }
  }, []);

  const recheck = useCallback(
    async (opts?: { ask?: boolean }): Promise<LocationCheck | null> => {
      if (!enabledRef.current) return null;
      const ask = opts?.ask === true;
      const running = inFlight.current;
      if (running) {
        if (!ask || running.ask) return running.promise;
        await running.promise;
        // Another caller may have started the next check meanwhile.
        if (inFlight.current) return recheck(opts);
      }
      const promise = runCheck(ask).finally(() => {
        if (inFlight.current?.promise === promise) inFlight.current = null;
      });
      inFlight.current = { promise, ask };
      return promise;
    },
    [runCheck],
  );

  useEffect(() => {
    sessionRef.current += 1;
    // A check from the previous session must not be shared into this one.
    inFlight.current = null;
    if (!enabled) {
      setCheck(null);
      return;
    }
    void recheck();
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active") void recheck();
    });
    // Foreground only: in the background the task error signal below and
    // the check on return cover it.
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void recheck();
    }, LOCATION_RECHECK_MS);
    const unsubscribeTask = onBackgroundLocationError(() => void recheck());
    return () => {
      appStateSub.remove();
      clearInterval(timer);
      unsubscribeTask();
    };
  }, [enabled, recheck]);

  // Turned on again in the phone's quick panel: the app stays in front, so
  // nothing else says so, and the driver waits for "Location is off" to go.
  const servicesOff = check !== null && locationGateState(check) === "services_off";
  useEffect(() => {
    if (!enabled || !servicesOff) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void recheck();
    }, LOCATION_OFF_RECHECK_MS);
    return () => clearInterval(timer);
  }, [enabled, servicesOff, recheck]);

  return { check, recheck };
}

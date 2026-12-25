import { useEffect, useState, useCallback, useRef } from "react";
import { Platform } from "react-native";
import * as Location from "expo-location";
import { betterFix, fixWatchDeadline, type Fix } from "@/lib/pickup-precision";
import { shouldRefixAfterRecheck } from "@/lib/location-gate";

// Apayao provincial center — used as a safe fallback when the device has not
// yet returned a fix or the user denied the location permission. Keeps the UI
// populated (weather, nearby drivers) instead of showing nothing.
export const APAYAO_FALLBACK = { lat: 18.3121, lon: 121.3214 } as const;

export type LocationState = {
  lat: number;
  lon: number;
  /** True while the first fix is being acquired. */
  loading: boolean;
  /** True until the search has ended: after a first fix a better one may still come (`precise`). */
  settling: boolean;
  /** 'granted' | 'denied' | 'undetermined' — mirrors expo-location. */
  permission: Location.PermissionStatus | "undetermined";
  /** True when lat/lon are the Apayao fallback rather than a real device fix. */
  isFallback: boolean;
  /** Horizontal accuracy (m) of the current real fix; null when unknown/fallback. */
  accuracyM: number | null;
  /** When the current real fix was taken (ms since epoch); null when none. */
  fixedAtMs: number | null;
  /**
   * Whether the phone's location services are on: null until checked, or
   * when the check is unavailable (web) or failed.
   */
  servicesEnabled: boolean | null;
  /** Human-readable error, if any. */
  error: string | null;
  /** Manually re-request a fresh fix (e.g. pull-to-refresh). */
  refresh: () => Promise<void>;
  /**
   * Re-read the permission and the location services without prompting
   * (return to the app, the trike gate's timer). Starts a new fix only when
   * location just became usable again (`shouldRefixAfterRecheck`). Skipped
   * while a load is running.
   */
  recheck: () => Promise<void>;
};

function fixFrom(pos: Location.LocationObject): Fix {
  return {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracyM: pos.coords.accuracy ?? null,
    fixedAtMs: pos.timestamp ?? Date.now(),
  };
}

/**
 * Returns the device's current coordinates, requesting permission on mount.
 *
 * Works in Expo Go and EAS builds — expo-location is a config-plugin-free
 * module, so no native rebuild is required beyond the one already produced by
 * `eas build`. On web it falls back to the browser geolocation API that
 * expo-location wraps; if anything fails we degrade to the Apayao center so the
 * rest of the screen still has usable coordinates.
 *
 * `precise` (pickup and booking, Part 24): `Accuracy.High` (`BestForNavigation`
 * on iOS), watched for 10 s from the first fix, keeping the best fix. Each
 * improvement is published, so the pickup pin and the accuracy circle
 * tighten as the GPS settles. With no fix in 20 s it falls back to one
 * `getCurrentPositionAsync`; if that fails too, `error` is set. Other screens keep the cheaper single `Balanced` fix.
 *
 * `ask: false` (Home): no permission prompt when the screen opens. A fix is
 * taken only if location is already allowed; `refresh` asks.
 */
export function useLocation(options: { precise?: boolean; ask?: boolean } = {}): LocationState {
  const precise = options.precise === true;
  const ask = options.ask !== false;
  const [lat, setLat] = useState<number>(APAYAO_FALLBACK.lat);
  const [lon, setLon] = useState<number>(APAYAO_FALLBACK.lon);
  const [loading, setLoading] = useState<boolean>(ask);
  const [settling, setSettling] = useState<boolean>(ask);
  const [permission, setPermissionState] =
    useState<LocationState["permission"]>("undetermined");
  const [servicesEnabled, setServicesEnabledState] = useState<boolean | null>(
    null,
  );
  // Mirrors for recheck(), which compares before and after.
  const permissionRef = useRef<LocationState["permission"]>("undetermined");
  const servicesRef = useRef<boolean | null>(null);
  const setPermission = useCallback((p: LocationState["permission"]) => {
    permissionRef.current = p;
    setPermissionState(p);
  }, []);
  const setServicesEnabled = useCallback((s: boolean | null) => {
    servicesRef.current = s;
    setServicesEnabledState(s);
  }, []);
  // True while load() runs; recheck() stays out of its way.
  const loadingRef = useRef(false);
  const [isFallback, setIsFallback] = useState<boolean>(true);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [fixedAtMs, setFixedAtMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The running best-fix watch, if any. One at a time: a refresh stops it.
  const watchRef = useRef<{ stop: () => void } | null>(null);
  const mountedRef = useRef(true);

  const stopWatch = useCallback(() => {
    watchRef.current?.stop();
    watchRef.current = null;
  }, []);

  const applyFix = useCallback((fix: Fix) => {
    setLat(fix.lat);
    setLon(fix.lon);
    setAccuracyM(fix.accuracyM);
    setFixedAtMs(fix.fixedAtMs);
    setIsFallback(false);
  }, []);

  // Waits up to FIRST_FIX_TIMEOUT_MS for a first fix, then keeps the best fix
  // for FIX_WATCH_MS from that first fix, publishing each improvement
  // (fixWatchDeadline). Never rejects. Resolves with:
  // - "fix": at least one fix was published;
  // - "no_fix": the first-fix wait timed out or the watch failed;
  // - "stopped": a refresh or unmount stopped it.
  const watchBestFix = useCallback(
    () =>
      new Promise<"fix" | "no_fix" | "stopped">((resolve) => {
        let best: Fix | null = null;
        let done = false;
        let sub: Location.LocationSubscription | null = null;
        const startedAtMs = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: "fix" | "no_fix" | "stopped") => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          sub?.remove();
          sub = null;
          if (watchRef.current === handle) watchRef.current = null;
          resolve(result);
        };
        const handle = { stop: () => finish("stopped") };
        watchRef.current = handle;
        const schedule = (firstFixAtMs: number | null) => {
          clearTimeout(timer);
          const deadline = fixWatchDeadline({ startedAtMs, firstFixAtMs });
          timer = setTimeout(
            () => finish(deadline.kind === "window_end" ? "fix" : "no_fix"),
            Math.max(0, deadline.atMs - Date.now()),
          );
        };
        schedule(null);
        Location.watchPositionAsync(
          {
            accuracy:
              Platform.OS === "ios"
                ? Location.Accuracy.BestForNavigation
                : Location.Accuracy.High,
            timeInterval: 1000,
            distanceInterval: 0,
          },
          (pos) => {
            if (done || !mountedRef.current) return;
            // The improvement window starts at the first fix.
            if (best === null) schedule(Date.now());
            const next = betterFix(best, fixFrom(pos));
            if (next === best) return;
            best = next;
            applyFix(next);
            // The first fix ends the "Finding your location" state.
            setLoading(false);
          },
        )
          .then((s) => {
            if (done) s.remove();
            else sub = s;
          })
          .catch(() => finish(best === null ? "no_fix" : "fix"));
      }),
    [applyFix],
  );

  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadingRef.current = true;
    stopWatch();
    setLoading(true);
    setSettling(true);
    setError(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (!mountedRef.current) return;
      setPermission(status);

      if (status !== "granted") {
        // Keep the fallback coordinates so weather / nearby still render.
        setIsFallback(true);
        setError("Location permission denied. Showing Apayao area.");
        return;
      }

      // Phone location off (Part 16): no fix can come, so say so rather
      // than wait out the 20 s first-fix timeout. A failed check (web) is
      // "unknown" and the fix attempt below decides.
      const services = await Location.hasServicesEnabledAsync().catch(
        () => null,
      );
      if (!mountedRef.current) return;
      setServicesEnabled(services);
      if (services === false) {
        setIsFallback(true);
        setAccuracyM(null);
        setFixedAtMs(null);
        setError("Location services are off. Showing Apayao area.");
        return;
      }

      if (precise) {
        const result = await watchBestFix();
        if (result !== "no_fix" || !mountedRef.current) return;
        // No fix in 20 s (or the watch failed): one plain request, as before
        // Part 24. If it throws, the catch below sets `error`, so the screen
        // shows why and can retry via refresh().
      }

      const pos = await Location.getCurrentPositionAsync({
        accuracy: precise ? Location.Accuracy.High : Location.Accuracy.Balanced,
      });
      if (!mountedRef.current) return;
      applyFix(fixFrom(pos));
    } catch (e) {
      if (!mountedRef.current) return;
      setIsFallback(true);
      setAccuracyM(null);
      setFixedAtMs(null);
      setError(
        e instanceof Error ? e.message : "Could not determine your location.",
      );
    } finally {
      // A refresh stopped this one: the new search is still running.
      if (seq === loadSeqRef.current) {
        loadingRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
          setSettling(false);
        }
      }
    }
  }, [
    precise,
    applyFix,
    stopWatch,
    watchBestFix,
    setPermission,
    setServicesEnabled,
  ]);

  const recheck = useCallback(async () => {
    if (loadingRef.current) return;
    try {
      const [{ status }, services] = await Promise.all([
        Location.getForegroundPermissionsAsync(),
        Location.hasServicesEnabledAsync().catch(() => null),
      ]);
      // A load that started meanwhile has the fresher answer.
      if (!mountedRef.current || loadingRef.current) return;
      const before = {
        permission: permissionRef.current,
        servicesEnabled: servicesRef.current,
      };
      const after = { permission: status, servicesEnabled: services };
      setPermission(status);
      setServicesEnabled(services);
      if (shouldRefixAfterRecheck({ before, after })) void load();
    } catch {
      /* keep the last known state; the next re-check tries again */
    }
  }, [load, setPermission, setServicesEnabled]);

  useEffect(() => {
    mountedRef.current = true;
    void (ask ? load() : recheck());
    return () => {
      mountedRef.current = false;
      stopWatch();
    };
  }, [ask, load, recheck, stopWatch]);

  return {
    lat,
    lon,
    loading,
    settling,
    permission,
    isFallback,
    accuracyM,
    fixedAtMs,
    servicesEnabled,
    error,
    refresh: load,
    recheck,
  };
}

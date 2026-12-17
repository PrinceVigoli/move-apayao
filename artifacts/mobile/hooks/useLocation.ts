import { useEffect, useState, useCallback, useRef } from "react";
import { Platform } from "react-native";
import * as Location from "expo-location";
import { betterFix, fixWatchDeadline, type Fix } from "@/lib/pickup-precision";

// Apayao provincial center — used as a safe fallback when the device has not
// yet returned a fix or the user denied the location permission. Keeps the UI
// populated (weather, nearby drivers) instead of showing nothing.
export const APAYAO_FALLBACK = { lat: 18.3121, lon: 121.3214 } as const;

export type LocationState = {
  lat: number;
  lon: number;
  /** True while the first fix is being acquired. */
  loading: boolean;
  /** 'granted' | 'denied' | 'undetermined' — mirrors expo-location. */
  permission: Location.PermissionStatus | "undetermined";
  /** True when lat/lon are the Apayao fallback rather than a real device fix. */
  isFallback: boolean;
  /** Horizontal accuracy (m) of the current real fix; null when unknown/fallback. */
  accuracyM: number | null;
  /** When the current real fix was taken (ms since epoch); null when none. */
  fixedAtMs: number | null;
  /** Human-readable error, if any. */
  error: string | null;
  /** Manually re-request a fresh fix (e.g. pull-to-refresh). */
  refresh: () => Promise<void>;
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
 */
export function useLocation(options: { precise?: boolean } = {}): LocationState {
  const precise = options.precise === true;
  const [lat, setLat] = useState<number>(APAYAO_FALLBACK.lat);
  const [lon, setLon] = useState<number>(APAYAO_FALLBACK.lon);
  const [loading, setLoading] = useState<boolean>(true);
  const [permission, setPermission] =
    useState<LocationState["permission"]>("undetermined");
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

  const load = useCallback(async () => {
    stopWatch();
    setLoading(true);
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
      if (mountedRef.current) setLoading(false);
    }
  }, [precise, applyFix, stopWatch, watchBestFix]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
      stopWatch();
    };
  }, [load, stopWatch]);

  return {
    lat,
    lon,
    loading,
    permission,
    isFallback,
    accuracyM,
    fixedAtMs,
    error,
    refresh: load,
  };
}

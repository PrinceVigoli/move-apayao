import { useEffect, useState, useCallback } from "react";
import * as Location from "expo-location";
import { nextPlace, placeReader, type Place } from "@/lib/own-place";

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
  /** Human-readable error, if any. */
  error: string | null;
  /**
   * Reads the position again (the page comes back, pull-to-refresh). The last
   * good one stays meanwhile, and also when no new one can be had.
   */
  refresh: () => Promise<void>;
};

/**
 * Returns the device's current coordinates, requesting permission on mount.
 *
 * Works in Expo Go and EAS builds — expo-location is a config-plugin-free
 * module, so no native rebuild is required beyond the one already produced by
 * `eas build`. On web it falls back to the browser geolocation API that
 * expo-location wraps; if anything fails we degrade to the Apayao center so the
 * rest of the screen still has usable coordinates.
 */
export function useLocation(): LocationState {
  const [place, setPlace] = useState<Place | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [permission, setPermission] =
    useState<LocationState["permission"]>("undetermined");
  const [error, setError] = useState<string | null>(null);

  const [read] = useState(() =>
    placeReader(
      {
        granted: async (ask) => {
          const { status } = ask
            ? await Location.requestForegroundPermissionsAsync()
            : await Location.getForegroundPermissionsAsync();
          setPermission(status);
          return status === "granted";
        },
        current: async (ask) => {
          const { coords } = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
            mayShowUserSettingsDialog: ask,
          });
          return { lat: coords.latitude, lon: coords.longitude };
        },
      },
      (now) => setPlace((known) => nextPlace(known, now)),
    ),
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      await read();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not determine your location.",
      );
    } finally {
      setLoading(false);
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  // Without a place the fallback coordinates, so weather / nearby still render.
  const { lat, lon } = place ?? APAYAO_FALLBACK;
  return { lat, lon, loading, permission, isFallback: !place, error, refresh: load };
}

import { Linking, Platform } from "react-native";

/**
 * Hands navigation off to the phone's maps app (Google Maps on Android).
 * The E-Jeep app's trip screen uses it directly; the Trike app keeps it only
 * as the fallback when in-app navigation is unavailable (Part 25).
 */
export function openExternalNavigation(lat: number, lon: number, label: string): void {
  const q = encodeURIComponent(label);
  const url = Platform.select({
    ios: `maps://?daddr=${lat},${lon}&q=${q}`,
    android: `google.navigation:q=${lat},${lon}`,
    default: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`,
  });
  Linking.openURL(url as string).catch(() =>
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`),
  );
}

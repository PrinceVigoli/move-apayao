import { useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useScreenVisible } from "@/hooks/useTripChat";
import type { MapPoint } from "@/lib/map-region";
import { withinTime } from "@/lib/within-time";
import {
  chooseHomePosition,
  isNewLocation,
  lookForHomeFix,
  newerFix,
  startPoint,
  type HomeFix,
  type HomeFixReader,
  type HomePosition,
} from "@/lib/home-position";

/** Without a fix Android takes up to half a minute to say so; a late one is its last known position. */
const FIX_WAIT_MS = 8_000;

const phone: HomeFixReader & { wait: (ms: number) => Promise<void> } = {
  granted: async () => (await Location.getForegroundPermissionsAsync()).granted,
  last: async () => {
    const pos = await Location.getLastKnownPositionAsync();
    return pos && { lat: pos.coords.latitude, lon: pos.coords.longitude, at: pos.timestamp };
  },
  current: async () => {
    const pos = await withinTime(
      Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
        // Otherwise Android opens its own "turn on location" question.
        mayShowUserSettingsDialog: false,
      }),
      FIX_WAIT_MS,
    );
    return { lat: pos.coords.latitude, lon: pos.coords.longitude };
  },
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * The driver's own position for the Home map, on duty or not. Off duty it is
 * read each time Home comes to the front, until the phone knows it. It asks
 * the driver for nothing, tracks nothing in the background and sends nothing.
 * It never waits for the server. `near`: where the map opens until then.
 */
export function useHomePosition(): HomePosition & { near: MapPoint | null } {
  const { isOnline, location } = useDriverStatus();
  const visible = useScreenVisible();
  const [saved, setSaved] = useState<HomeFix | null>(null);
  const live = isOnline ? location : null;

  // The shift's last position, kept for after "Go offline". The status
  // context keeps it too, but not when it was taken.
  const seen = useRef(location);
  useEffect(() => {
    if (location && isNewLocation({ location, seen: seen.current, isOnline })) {
      setSaved({ ...location, at: Date.now() });
    }
    seen.current = location;
  }, [location, isOnline]);

  const read = visible && !live;
  useEffect(() => {
    if (!read) return;
    let stale = false;
    void lookForHomeFix(phone, {
      // A new object even without a new fix, so an old position is checked again.
      found: (fix) => setSaved((known) => (known || fix ? { ...newerFix(known, fix)! } : null)),
      stopped: () => stale,
    });
    return () => {
      stale = true;
    };
  }, [read]);

  return { ...chooseHomePosition({ live, saved, now: Date.now() }), near: startPoint(saved) };
}

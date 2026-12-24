import { useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useScreenVisible } from "@/hooks/useTripChat";
import {
  HOME_POSITION_MAX_AGE_MS,
  chooseHomePosition,
  isNewLocation,
  newerFix,
  readHomeFix,
  type HomeFix,
  type HomeFixReader,
  type HomePosition,
} from "@/lib/home-position";

const phone: HomeFixReader = {
  granted: async () => (await Location.getForegroundPermissionsAsync()).granted,
  last: async () => {
    const pos = await Location.getLastKnownPositionAsync({ maxAge: HOME_POSITION_MAX_AGE_MS });
    return pos && { lat: pos.coords.latitude, lon: pos.coords.longitude, at: pos.timestamp };
  },
  current: async () => {
    const pos = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
      // Otherwise Android opens its own "turn on location" question.
      mayShowUserSettingsDialog: false,
    });
    return { lat: pos.coords.latitude, lon: pos.coords.longitude };
  },
  now: () => Date.now(),
};

/**
 * The driver's own position for the Home map, on duty or not. Off duty it is
 * read once each time Home comes to the front. It asks for nothing, tracks
 * nothing in the background and sends nothing.
 */
export function useHomePosition(): HomePosition {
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
    void readHomeFix(phone).then((fix) => {
      // A new object even without a new fix, so an old position is checked again.
      if (!stale) setSaved((known) => (known || fix ? { ...newerFix(known, fix)! } : null));
    });
    return () => {
      stale = true;
    };
  }, [read]);

  return chooseHomePosition({ live, saved, now: Date.now() });
}

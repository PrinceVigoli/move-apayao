import { useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import {
  INITIAL_TYPING_LOCK,
  TYPING_LOCK_STATUSES,
  nextTypingLock,
  type SpeedFix,
} from "@/lib/chat-driving";

const TICK_MS = 1_000;

/**
 * Part 26 driver road safety: true while the chat's text box must be locked
 * (the trip, as fetched this session, is accepted or in progress and the
 * vehicle is moving above 10 km/h). The rule itself, with its jitter filter
 * and hysteresis, is the pure `nextTypingLock` (lib/chat-driving.ts).
 *
 * Speed comes from a foreground position watch that runs only while the chat
 * screen is visible, the same pattern as the navigation screen's guidance
 * watch. It never starts, stops or reconfigures the background location task
 * or its notification. DriverStatusContext's own watch is not reused: it keeps
 * only lat/lon, reports only after 10 m of movement (so a stopped vehicle gets
 * no fresh reading), and runs only while the driver is online.
 *
 * Permission is never requested here (the driver granted it to go online).
 * Without it there is no fresh speed, and per the spec the box stays unlocked.
 */
export function useTypingLock(visible: boolean, status: string | null | undefined): boolean {
  const applies = visible && !!status && TYPING_LOCK_STATUSES.includes(status);
  const [locked, setLocked] = useState(false);
  const state = useRef(INITIAL_TYPING_LOCK);
  const fix = useRef<SpeedFix | null>(null);
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    if (!applies) {
      state.current = INITIAL_TYPING_LOCK;
      fix.current = null;
      setLocked(false);
      return;
    }
    let cancelled = false;
    let sub: Location.LocationSubscription | null = null;
    const step = () => {
      state.current = nextTypingLock(state.current, {
        status: statusRef.current,
        fix: fix.current,
        nowMs: Date.now(),
      });
      setLocked(state.current.locked);
    };
    void (async () => {
      const perm = await Location.getForegroundPermissionsAsync();
      if (cancelled || !perm.granted) return;
      const s = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0 },
        (pos) => {
          fix.current = { speedMps: pos.coords.speed, atMs: pos.timestamp, accuracyM: pos.coords.accuracy };
          step();
        },
      );
      if (cancelled) s.remove();
      else sub = s;
    })().catch(() => undefined);
    // A fix that stops coming must still go stale (and unlock after the hold).
    const timer = setInterval(step, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      sub?.remove();
    };
  }, [applies]);

  return applies && locked;
}

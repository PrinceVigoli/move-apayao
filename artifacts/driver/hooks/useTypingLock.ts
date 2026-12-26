import { useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import {
  INITIAL_TYPING_LOCK,
  SPEED_FRESH_MS,
  TYPING_LOCK_STATUSES,
  latestSpeedFix,
  nextTypingLock,
  pausedTypingLock,
  recordSpeedFix,
  type SpeedFix,
  type TypingLockState,
} from "@/lib/chat-driving";

const TICK_MS = 1_000;

/** A position from expo-location as a speed fix (shared with the navigation screen). */
export function speedFixFrom(pos: Location.LocationObject): SpeedFix {
  return { speedMps: pos.coords.speed, atMs: pos.timestamp, accuracyM: pos.coords.accuracy };
}

/**
 * Part 26 driver road safety: true while the chat's text box must be locked
 * (the trip, as fetched this session, is accepted or in progress and the
 * latest fresh speed is above 10 km/h). The rule is the pure `nextTypingLock`
 * (lib/chat-driving.ts): it locks on the first fresh fast fix and unlocks
 * with hysteresis.
 *
 * Review I1, no typeable window while moving:
 * - The first evaluation uses the newest speed fix any screen recorded (the
 *   navigation screen's guidance watch, the chat's own watch) and then the
 *   last known position (at most 10 s old), so opening the chat from the
 *   navigation banner at speed is locked on its first render.
 * - A brief visibility loss keeps the lock state (pausedTypingLock); the
 *   speed going stale lifts it in the usual way.
 *
 * Speed comes from a foreground position watch that runs only while the chat
 * screen is visible, like the navigation screen's guidance watch. It never
 * starts, stops or reconfigures the background location task or its
 * notification. Permission is never requested here (the driver granted it to
 * go online); without it there is no fresh speed and the box stays unlocked.
 */
export function useTypingLock(visible: boolean, status: string | null | undefined): boolean {
  const lockStatus = !!status && TYPING_LOCK_STATUSES.includes(status);
  const applies = visible && lockStatus;
  const state = useRef<TypingLockState>(INITIAL_TYPING_LOCK);
  const statusRef = useRef(status);
  statusRef.current = status;

  const evaluate = (): TypingLockState =>
    nextTypingLock(state.current, { status: statusRef.current, fix: latestSpeedFix(), nowMs: Date.now() });
  // Seeded on the first render from the newest recorded fix.
  const [locked, setLocked] = useState(() => {
    state.current = evaluate();
    return state.current.locked;
  });

  useEffect(() => {
    if (!applies) {
      state.current = pausedTypingLock(state.current, statusRef.current);
      if (!state.current.locked) setLocked(false);
      return;
    }
    let cancelled = false;
    let sub: Location.LocationSubscription | null = null;
    const step = () => {
      state.current = evaluate();
      setLocked(state.current.locked);
    };
    step();
    void (async () => {
      const perm = await Location.getForegroundPermissionsAsync();
      if (cancelled || !perm.granted) return;
      const last = await Location.getLastKnownPositionAsync({ maxAge: SPEED_FRESH_MS }).catch(() => null);
      if (cancelled) return;
      if (last) {
        recordSpeedFix(speedFixFrom(last));
        step();
      }
      const s = await Location.watchPositionAsync(
        // Android's own "turn on location" question pauses the app: this effect would open it again and again.
        { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0, mayShowUserSettingsDialog: false },
        (pos) => {
          recordSpeedFix(speedFixFrom(pos));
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
    // evaluate reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applies]);

  return lockStatus && locked;
}

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { useScreenVisible } from "@/hooks/useTripChat";
import {
  FINISHED_RIDE_MS,
  clearFinishedRide,
  getFinishedRide,
  subscribeFinishedRide,
  type FinishedRide,
} from "@/lib/finished-ride";
import { paidLineMsLeft } from "@/lib/paid-line";
import { hasSession } from "@/lib/session";

/**
 * The ride whose "₱67 received" is on the C-trike Home now. It goes after some
 * seconds in front of the driver, at once for a ride request, and does not
 * come back.
 */
export function useFinishedRide({
  detailsOpen,
  setDetailsOpen,
  request,
}: {
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
  /** A ride request waits for an answer. */
  request: boolean;
}): FinishedRide | null {
  const ride = useSyncExternalStore(subscribeFinishedRide, getFinishedRide, getFinishedRide);
  const inFront = useScreenVisible() && !detailsOpen;
  // Drawn only from when Home is in front, so that the screen reader says it, once.
  const [shown, setShown] = useState<FinishedRide | null>(null);
  const [staysMs, setStaysMs] = useState(FINISHED_RIDE_MS);
  const seenMs = useRef(0);

  useEffect(() => {
    if (!ride) return;
    // Opened before the ride, they would lie over the line.
    setDetailsOpen(false);
    seenMs.current = 0;
    let current = true;
    // Who needs longer to read can tell the phone so.
    AccessibilityInfo.getRecommendedTimeoutMillis?.(FINISHED_RIDE_MS)
      .then((ms) => {
        if (current) setStaysMs(ms);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [ride, setDetailsOpen]);

  useEffect(() => {
    if (ride && request) clearFinishedRide();
  }, [ride, request]);

  useEffect(() => {
    if (!ride || !inFront) return;
    const since = Date.now();
    const left = paidLineMsLeft({ ageMs: since - ride.finishedAt, seenMs: seenMs.current, staysMs });
    if (left === 0) {
      clearFinishedRide();
      return;
    }
    setShown(ride);
    const timer = setTimeout(clearFinishedRide, left);
    return () => {
      clearTimeout(timer);
      seenMs.current += Math.max(0, Date.now() - since);
    };
  }, [ride, inFront, staysMs]);

  // Signed out: the next driver on this phone must not read it.
  useEffect(
    () => () => {
      if (!hasSession()) clearFinishedRide();
    },
    [],
  );

  return ride !== null && ride === shown ? ride : null;
}

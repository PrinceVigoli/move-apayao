import { useEffect, useState } from "react";
import { offerClock } from "@/lib/ride-offer";

type OfferLike = {
  id?: number;
  status?: string;
  offerExpiresAt?: string | null;
  matchedAt?: string | null;
} | null | undefined;

/**
 * Seconds left on a "matched" trip offer, ticking every second. The offer's
 * length is the server's (offerExpiresAt minus matchedAt: 30 s terminal
 * offer, 30 s nearest offer); the time it has run is measured on the device
 * since the app first saw it (lib/ride-offer.ts offerClock), so a phone
 * clock set wrong neither ends the offer at once nor stretches it.
 */
export function useOfferSecondsLeft(trip: OfferLike): number {
  const id = trip?.id ?? 0;
  const status = trip?.status;
  const offerExpiresAt = trip?.offerExpiresAt ?? null;
  const matchedAt = trip?.matchedAt ?? null;
  // Lazy first value, so the first frame never shows 0.
  const [seconds, setSeconds] = useState(() =>
    status === "matched" ? offerClock.secondsLeft({ id, offerExpiresAt, matchedAt }, Date.now()) : 0,
  );
  useEffect(() => {
    if (status !== "matched") {
      setSeconds(0);
      return;
    }
    const update = () => setSeconds(offerClock.secondsLeft({ id, offerExpiresAt, matchedAt }, Date.now()));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [id, status, offerExpiresAt, matchedAt]);
  return seconds;
}
